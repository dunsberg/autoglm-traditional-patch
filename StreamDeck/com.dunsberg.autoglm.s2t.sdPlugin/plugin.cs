// AutoGLM-S2T: Stream Deck plugin with three keys:
//   繁體     com.dunsberg.autoglm.s2t.traditional   - voice output in Traditional Chinese
//   簡體     com.dunsberg.autoglm.s2t.simplified   - voice output in Simplified Chinese
//   清除 DNS com.dunsberg.autoglm.s2t.flushdns     - flush the DNS resolver cache
//
// Traditional/Simplified: the only shared state is the mode file read by the patched IME:
//   %LOCALAPPDATA%\AutoGLM-s2t\mode.txt   ("t" = Traditional, "s" = Simplified)
// Pressing a key writes that file; which key is lit is derived from it, so the display stays
// correct even when the mode was changed by something else (e.g. the .vbs launchers).
// Lit/dim is done with setImage on single-state actions, NOT with multi-state actions:
// for keys that have several states Stream Deck flips the pressed key to its next state by
// itself, and that built-in flip lands *after* a fast plugin reply - which turned "press the
// other key" into "both keys dim" until the key was pressed a second time.
//
// Flush DNS: flushing needs administrator rights (a non-elevated Clear-DnsClientCache reports
// success but leaves the cache untouched - measured). The plugin therefore runs a scheduled task
// "AutoGLM-S2T-FlushDNS" that was registered once with highest privileges and whose only action is
// this executable with "--flush-dns" (copied under Program Files, where a standard user cannot
// modify it). If the task is missing, the first press runs setup-flushdns-task.ps1 elevated, which
// is the one UAC prompt this costs per PC.
//
// Build (no external dependencies; .NET Framework 4.8 ships with Windows 10/11):
//   C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo /target:winexe /optimize+ /out:AutoGLM-S2T.exe /r:System.Web.Extensions.dll plugin.cs
// /target:winexe keeps a console window from popping up when Stream Deck launches the plugin.
// C# 5 syntax only: the compiler above does not understand newer language features.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net.WebSockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

static class Plugin
{
    private const string ActionTraditional = "com.dunsberg.autoglm.s2t.traditional";
    private const string ActionSimplified = "com.dunsberg.autoglm.s2t.simplified";
    private const string ActionFlushDns = "com.dunsberg.autoglm.s2t.flushdns";
    private const string FlushTaskName = "AutoGLM-S2T-FlushDNS";
    private const int TaskStateRunning = 4;
    private const int HResultFileNotFound = unchecked((int)0x80070002);

    private static readonly object Gate = new object();
    private static readonly Dictionary<string, string> Keys = new Dictionary<string, string>();    // context -> action UUID
    private static readonly Dictionary<string, string> Shown = new Dictionary<string, string>();   // context -> image last sent
    private static readonly Dictionary<string, string> ImageCache = new Dictionary<string, string>(); // image file -> data URI
    private static readonly SemaphoreSlim SendGate = new SemaphoreSlim(1, 1);
    private static readonly object LogGate = new object();
    private static readonly object Debounce = new object();

    private static ClientWebSocket socket;
    private static string pluginDir;
    private static string modeFile;
    private static string logFile;
    private static string lastMode = "t";
    private static Timer refreshTimer;

    private static int Main(string[] args)
    {
        InitPaths();
        if (args.Length == 1 && args[0] == "--flush-dns") return FlushDnsHelper();
        try
        {
            return Run(args);
        }
        catch (Exception e)
        {
            Log("fatal: " + e.Message);
            return 1;
        }
    }

    private static void InitPaths()
    {
        pluginDir = AppDomain.CurrentDomain.BaseDirectory;
        string local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
        if (string.IsNullOrEmpty(local)) local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        string stateDir = Path.Combine(local, "AutoGLM-s2t");
        modeFile = Path.Combine(stateDir, "mode.txt");
        logFile = Path.Combine(stateDir, "plugin.log");
    }

    private static int Run(string[] args)
    {
        // Stream Deck passes: -port <n> -pluginUUID <uuid> -registerEvent <event> -info <json>
        string port = null, pluginUuid = null, registerEvent = null;
        for (int i = 0; i < args.Length - 1; i++)
        {
            if (args[i] == "-port") port = args[i + 1];
            else if (args[i] == "-pluginUUID") pluginUuid = args[i + 1];
            else if (args[i] == "-registerEvent") registerEvent = args[i + 1];
        }
        if (port == null || pluginUuid == null || registerEvent == null)
        {
            Log("missing connection arguments (this executable is meant to be launched by Stream Deck)");
            return 2;
        }

        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(modeFile));
            if (File.Exists(logFile) && new FileInfo(logFile).Length > 65536) File.Delete(logFile);
        }
        catch (Exception e)
        {
            Log("cannot prepare state folder: " + e.Message);
        }
        Log("start pid=" + Process.GetCurrentProcess().Id + " port=" + port + " dir=" + pluginDir);

        // The display follows the real file: react to changes, and poll as a safety net
        // (the file may not exist yet, or be replaced rather than modified).
        try
        {
            FileSystemWatcher watcher = new FileSystemWatcher(Path.GetDirectoryName(modeFile), "mode.txt");
            watcher.NotifyFilter = NotifyFilters.LastWrite | NotifyFilters.FileName | NotifyFilters.Size | NotifyFilters.CreationTime;
            watcher.Changed += delegate { ScheduleRefresh(null); };
            watcher.Created += delegate { ScheduleRefresh(null); };
            watcher.Deleted += delegate { ScheduleRefresh(null); };
            watcher.Renamed += delegate { ScheduleRefresh(null); };
            watcher.EnableRaisingEvents = true;
        }
        catch (Exception e)
        {
            Log("file watcher unavailable: " + e.Message);
        }
        new Timer(ScheduleRefresh, null, 500, 500);

        using (socket = new ClientWebSocket())
        {
            socket.Options.KeepAliveInterval = TimeSpan.FromSeconds(20);
            Task connect = socket.ConnectAsync(new Uri("ws://127.0.0.1:" + port + "/"), CancellationToken.None);
            if (!connect.Wait(5000)) throw new TimeoutException("could not connect to Stream Deck");
            Log("connected");
            Send("{\"event\":\"" + registerEvent + "\",\"uuid\":\"" + pluginUuid + "\"}");
            Log("registered");

            byte[] buffer = new byte[65536];
            StringBuilder pending = new StringBuilder();
            while (socket.State == WebSocketState.Open)
            {
                WebSocketReceiveResult result;
                try
                {
                    result = socket.ReceiveAsync(new ArraySegment<byte>(buffer), CancellationToken.None).GetAwaiter().GetResult();
                }
                catch (Exception e)
                {
                    Log("connection ended: " + e.Message);
                    break;
                }
                if (result.MessageType == WebSocketMessageType.Close)
                {
                    Log("closed by Stream Deck");
                    break;
                }
                pending.Append(Encoding.UTF8.GetString(buffer, 0, result.Count));
                if (!result.EndOfMessage) continue;
                string message = pending.ToString();
                pending.Length = 0;
                try
                {
                    Handle(message);
                }
                catch (Exception e)
                {
                    Log("handle failed: " + e.Message);
                }
            }
        }
        Log("exit");
        return 0;
    }

    private static void Handle(string json)
    {
        Dictionary<string, object> message;
        try
        {
            message = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(json);
        }
        catch
        {
            return;
        }
        if (message == null) return;
        string ev = Str(message, "event");
        string context = Str(message, "context");
        string action = Str(message, "action");
        if (ev != "keyDown") Log("recv " + ev + (context != null ? " " + action : ""));
        if (ev == "willAppear")
        {
            lock (Gate)
            {
                Keys[context] = action;
                Shown.Remove(context);
            }
            Refresh();
        }
        else if (ev == "willDisappear")
        {
            lock (Gate)
            {
                Keys.Remove(context);
                Shown.Remove(context);
            }
        }
        else if (ev == "keyDown")
        {
            lock (Gate)
            {
                if (!Keys.ContainsKey(context)) return;
            }
            if (action == ActionFlushDns)
            {
                // may wait on a UAC prompt or a running task: never block the event loop
                string ctx = context;
                Task.Run(delegate { FlushDns(ctx); });
            }
            else
            {
                SetMode(action == ActionSimplified ? "s" : "t");
            }
        }
    }

    private static string Str(Dictionary<string, object> message, string key)
    {
        object value;
        if (message.TryGetValue(key, out value) && value is string) return (string)value;
        return null;
    }

    // ---------------- Traditional / Simplified ----------------

    private static void SetMode(string mode)
    {
        try
        {
            File.WriteAllText(modeFile, mode, new UTF8Encoding(false));
            Log("mode -> " + mode);
        }
        catch (Exception e)
        {
            Log("cannot write mode file: " + e.Message);
        }
        Refresh();
    }

    private static string ReadMode()
    {
        try
        {
            string text = File.ReadAllText(modeFile).Trim();
            return text == "s" ? "s" : "t";
        }
        catch
        {
            return lastMode; // missing or being rewritten: keep showing the last known mode
        }
    }

    // Bring every visible Traditional/Simplified key in line with the mode file; only sends what actually changed.
    private static void Refresh()
    {
        lastMode = ReadMode();
        List<KeyValuePair<string, string>> visible;
        lock (Gate)
        {
            visible = new List<KeyValuePair<string, string>>(Keys);
        }
        foreach (KeyValuePair<string, string> key in visible)
        {
            if (key.Value != ActionTraditional && key.Value != ActionSimplified) continue;
            bool simplified = key.Value == ActionSimplified;
            bool active = lastMode == (simplified ? "s" : "t");
            string image = (simplified ? "simplified" : "traditional") + (active ? "-on" : "-off") + "@2x.png";
            lock (Gate)
            {
                string previous;
                if (Shown.TryGetValue(key.Key, out previous) && previous == image) continue;
                Shown[key.Key] = image;
            }
            try
            {
                Log("image " + image);
                Send("{\"event\":\"setImage\",\"context\":\"" + key.Key + "\",\"payload\":{\"image\":\"" + ImageUri(image) + "\"}}");
            }
            catch (Exception e)
            {
                Log("cannot show " + image + ": " + e.Message);
            }
        }
    }

    private static string ImageUri(string file)
    {
        lock (ImageCache)
        {
            string uri;
            if (ImageCache.TryGetValue(file, out uri)) return uri;
            byte[] bytes = File.ReadAllBytes(Path.Combine(pluginDir, file));
            uri = "data:image/png;base64," + Convert.ToBase64String(bytes);
            ImageCache[file] = uri;
            return uri;
        }
    }

    private static void ScheduleRefresh(object state)
    {
        lock (Debounce)
        {
            if (refreshTimer != null) refreshTimer.Dispose();
            refreshTimer = new Timer(delegate { try { Refresh(); } catch (Exception e) { Log("refresh failed: " + e.Message); } }, null, 80, Timeout.Infinite);
        }
    }

    // ---------------- Flush DNS ----------------

    // What the scheduled task runs, elevated: hide ipconfig's console window and hand its exit code back.
    private static int FlushDnsHelper()
    {
        int code;
        try
        {
            ProcessStartInfo start = new ProcessStartInfo(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "ipconfig.exe"), "/flushdns");
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            start.RedirectStandardOutput = true;
            start.RedirectStandardError = true;
            using (Process process = Process.Start(start))
            {
                string output = process.StandardOutput.ReadToEnd() + process.StandardError.ReadToEnd();
                code = process.WaitForExit(15000) ? process.ExitCode : -1;
            }
        }
        catch (Exception e)
        {
            Log("helper: could not run ipconfig: " + e.Message);
            code = -1;
        }
        Log("helper: ipconfig /flushdns exit=" + code);
        return code;
    }

    private static void FlushDns(string context)
    {
        try
        {
            dynamic service = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service"));
            service.Connect();
            dynamic folder = service.GetFolder("\\");
            dynamic task = null;
            try
            {
                task = folder.GetTask(FlushTaskName);
            }
            catch (Exception e)
            {
                // only "no such task" means first use; anything else (e.g. access denied) must not
                // turn every key press into a UAC prompt
                if (HResult(e) != HResultFileNotFound) throw;
                Log("flush task missing: running first-time setup (one UAC prompt)");
                if (RunSetup())
                {
                    try
                    {
                        task = folder.GetTask(FlushTaskName);
                    }
                    catch (Exception e2)
                    {
                        Log("flush task still missing after setup: " + e2.Message);
                    }
                }
            }
            if (task == null)
            {
                Feedback(context, false);
                return;
            }

            DateTime before = ToTime(task.LastRunTime);
            Log("flush task found: state=" + (int)task.State + " lastRun=" + before.ToString("yyyy-MM-dd HH:mm:ss"));
            bool alreadyRunning = false;
            try
            {
                task.Run(null);
            }
            catch (Exception e)
            {
                // pressing again while the previous flush is still running is fine
                alreadyRunning = (int)task.State == TaskStateRunning;
                Log("run rejected: " + e.Message.Trim() + (alreadyRunning ? " (already running)" : ""));
            }
            Stopwatch watch = Stopwatch.StartNew();
            while (watch.ElapsedMilliseconds < 20000)
            {
                if ((int)task.State != TaskStateRunning && (alreadyRunning || ToTime(task.LastRunTime) != before)) break;
                Thread.Sleep(100);
            }
            int result = (int)task.LastTaskResult;
            Log("flush finished: lastResult=" + result + " after " + watch.ElapsedMilliseconds + " ms");
            Feedback(context, alreadyRunning || result == 0);
        }
        catch (Exception e)
        {
            Log("flush failed: " + e.Message);
            Feedback(context, false);
        }
    }

    // Registers the scheduled task. Needs administrator rights, so this is the one UAC prompt per PC.
    // Returns false only if it could not be started (UAC prompt declined); whether it worked is
    // judged by the task being there afterwards.
    private static bool RunSetup()
    {
        try
        {
            ProcessStartInfo start = new ProcessStartInfo();
            start.FileName = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "WindowsPowerShell", "v1.0", "powershell.exe");
            start.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"" + Path.Combine(pluginDir, "setup-flushdns-task.ps1") + "\"";
            start.Verb = "runas";
            start.UseShellExecute = true;
            start.WindowStyle = ProcessWindowStyle.Hidden;
            using (Process process = Process.Start(start))
            {
                bool exited = false;
                int code = -1;
                try { exited = process.WaitForExit(180000); }
                catch (Exception e) { Log("setup wait failed: " + e.Message); }
                // A non-elevated process cannot always read the exit code of an elevated one, so this
                // is for the log only: the caller goes by whether the task exists afterwards.
                try { if (exited) code = process.ExitCode; }
                catch (Exception e) { Log("setup exit code unreadable: " + e.Message); code = -2; }
                Log("setup finished: " + (exited ? "exit=" + code : "still running after 180 s"));
                return true;
            }
        }
        catch (Exception e)
        {
            // Win32Exception 1223 = the user declined the UAC prompt
            Log("setup not run (declined or failed): " + e.Message);
            return false;
        }
    }

    private static DateTime ToTime(object value)
    {
        return value is DateTime ? (DateTime)value : DateTime.MinValue;
    }

    private static int HResult(Exception e)
    {
        if (e is TargetInvocationException && e.InnerException != null) e = e.InnerException;
        return e is COMException ? ((COMException)e).ErrorCode : e.HResult;
    }

    // Stream Deck's own indicators: a green check or a yellow warning triangle on the key.
    private static void Feedback(string context, bool ok)
    {
        Send("{\"event\":\"" + (ok ? "showOk" : "showAlert") + "\",\"context\":\"" + context + "\"}");
    }

    // ---------------- shared ----------------

    private static void Send(string json)
    {
        SendGate.Wait();
        try
        {
            if (socket == null || socket.State != WebSocketState.Open) return;
            socket.SendAsync(new ArraySegment<byte>(Encoding.UTF8.GetBytes(json)), WebSocketMessageType.Text, true, CancellationToken.None).GetAwaiter().GetResult();
        }
        catch (Exception e)
        {
            Log("send failed: " + e.Message);
        }
        finally
        {
            SendGate.Release();
        }
    }

    private static void Log(string line)
    {
        if (logFile == null) return;
        try
        {
            lock (LogGate)
            {
                File.AppendAllText(logFile, DateTime.Now.ToString("HH:mm:ss.fff") + " " + line + "\r\n", new UTF8Encoding(false));
            }
        }
        catch
        {
            // logging must never take the plugin down
        }
    }
}
