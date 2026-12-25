#!/usr/bin/env node
/**
 * AutoGLM（智谱AI输入法）简体→繁体（台湾正体）补丁脚本
 *
 * 原理：解包 app.asar → 在语音识别最终结果的代码路径插入 opencc-js
 *       简→繁转换（s2twp，词组级）→ 重新打包并替换。
 *
 * 用法：node patch.cjs          （正常打补丁，会自动结束并重启 AutoGLM）
 *       node patch.cjs --check  （只检查当前是否已打补丁，不做任何修改）
 *
 * 繁简切换：补丁每次输出前读取 mode.txt（t=转繁体，s=不转换）。set-traditional.vbs /
 *           set-simplified.vbs 各写入一个值，可放到 Stream Deck 的「Open」按键上；
 *           模式被改写时输入法会弹一次自带的提示，并记一行到 mode.log。
 *
 * 录音太短提示：按住超过 0.12 秒、不到 1 秒就松开时，原版会在面板上弹「转录错误／录音时长低于阈值」
 *           的对话框挡住视线 5 秒。补丁默认把它关掉（见 S2T_TOO_SHORT_DIALOG）。
 *
 * 放哪里都行：本文件夹可以放在任何位置（包括 iCloud Drive 这类同步盘），所有路径都按
 *           「脚本所在目录」和「当前用户的环境变量」推导，换电脑不用改脚本。
 *           mode.txt / mode.log 是每台电脑各自的状态，放在 %LOCALAPPDATA%\AutoGLM-s2t，
 *           不随同步盘走（否则在 A 机切换会连带改掉 B 机）。
 *           目标电脑需要：Windows + AutoGLM（默认安装位置）+ Node.js。
 *           依赖：@electron/asar（node_modules）和 opencc-js 库（本目录自带的 opencc-js 文件夹，
 *           或 npm install 装到 node_modules 里的）——从 git 克隆的话先运行 npm install。
 *
 * 若 AutoGLM 更新后代码结构变化导致锚点找不到，脚本会安全退出并提示，
 * 不会破坏安装。回滚：把 resources/app.asar.bak-s2t 复制回 app.asar，
 * 并将 app.asar.unpacked.bak-s2t 复制回 app.asar.unpacked。
 */
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const TOOLS = __dirname;
const LOCAL = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
const APP_DIR = path.join(LOCAL, "Programs", "AutoGLM");
const RES = path.join(APP_DIR, "resources");
const STATE_DIR = path.join(LOCAL, "AutoGLM-s2t");
const WORK = path.join(os.tmpdir(), "autoglm-s2t-work");
const ASAR = path.join(TOOLS, "node_modules", "@electron", "asar", "bin", "asar.mjs");
// opencc-js 库的位置：优先用本目录自带的副本（iCloud 那份就是这样带的），否则用 npm install 装的那份
const OPENCC_DIRS = [path.join(TOOLS, "opencc-js"), path.join(TOOLS, "node_modules", "opencc-js")];

const UNPACK_DIRS = [
  "node_modules/@jitsi/robotjs",
  "node_modules/@tailwindcss/oxide/node_modules/@tailwindcss/oxide-win32-x64-msvc",
  "node_modules/@teddyzhu/clipboard/node_modules/@teddyzhu/clipboard-win32-x64-msvc",
  "node_modules/lightningcss/node_modules/lightningcss-win32-x64-msvc",
  "node_modules/node-get-selected-text/node_modules/node-get-selected-text-win32-x64-msvc",
];

const RECORD_REL = "dist-electron\\app\\contexts\\settings\\record.js";
const PATCH1_OLD = 'import { ASRWSClient } from "../../api/ws.js";';
// 这些词只转字形、不替换成台湾用语（如 刷新 不转成 重新整理）。
// 注意：已打补丁时脚本会直接跳过，所以改完这个数组要先把安装还原成原版、再重打才会生效。
const S2T_KEEP = ["刷新", "调用", "数据", "视频", "缓存", "代码", "绑定", "运行", "图标", "端口"];
// 录音太短（按住超过 0.12 秒、不到 1 秒就松开）时，弹不弹「转录错误／录音时长低于阈值」对话框。
// 原版会弹；false = 不弹，安静收尾。改它和改 S2T_KEEP 一样，要还原成原版再重打才生效。
const S2T_TOO_SHORT_DIALOG = false;
const S2T_MODE_FILE = path.join(STATE_DIR, "mode.txt");
const S2T_MODE_LOG = path.join(STATE_DIR, "mode.log");
// 启动器内容保持纯 ASCII：WSH 按系统代码页读取 .vbs，不认 UTF-8
const vbsBody = (mode, label) =>
  [
    "' AutoGLM voice output mode: writes the mode file read by the patched app (" + mode + " = " + label + ").",
    "' Safe to run repeatedly; shows no window. Point a Stream Deck \"Open\" action at this file.",
    "' The mode file is per-PC state in %LOCALAPPDATA%\\AutoGLM-s2t, kept out of cloud-synced folders.",
    "Option Explicit",
    "Dim sh, fso, stateDir, ts",
    'Set sh = CreateObject("WScript.Shell")',
    'Set fso = CreateObject("Scripting.FileSystemObject")',
    'stateDir = fso.BuildPath(sh.ExpandEnvironmentStrings("%LOCALAPPDATA%"), "AutoGLM-s2t")',
    "If Not fso.FolderExists(stateDir) Then fso.CreateFolder stateDir",
    "Set ts = fso.CreateTextFile(fso.BuildPath(stateDir, \"mode.txt\"), True)",
    'ts.Write "' + mode + '"',
    "ts.Close",
    "",
  ].join("\r\n");
const S2T_LAUNCHERS = [
  ["set-traditional.vbs", vbsBody("t", "Traditional")],
  ["set-simplified.vbs", vbsBody("s", "Simplified")],
];
const PATCH1_NEW = [
  'import __OpenCC from "opencc-js";',
  'import __s2tFs from "fs";',
  `const __s2tKeep = ${JSON.stringify(S2T_KEEP)};`,
  'const __s2tRe = __s2tKeep.length ? new RegExp("(" + __s2tKeep.slice().sort((a, b) => b.length - a.length).join("|") + ")") : null;',
  `const __s2tModeFile = ${JSON.stringify(S2T_MODE_FILE)};`,
  'let __s2tConv = null, __s2tChar = null, __s2tMode = "t";',
  // 模式文件每次输出前读一次：t=转繁体，s=不转换；读不到就沿用上一次的值（默认 t）
  'const __s2tReadMode = () => { try { return __s2tFs.readFileSync(__s2tModeFile, "utf8").trim() === "s" ? "s" : "t"; } catch (e) { return __s2tMode; } };',
  'const __s2t = (t) => { try { __s2tMode = __s2tReadMode(); if (__s2tMode === "s") return t; if (!__s2tConv) { __s2tConv = __OpenCC.Converter({ from: "cn", to: "twp" }); __s2tChar = __OpenCC.Converter({ from: "cn", to: "tw" }); } if (!__s2tRe) return __s2tConv(t); return t.split(__s2tRe).map((s, i) => (i % 2 ? __s2tChar(s) : __s2tConv(s))).join(""); } catch (e) { return t; } };',
  // 监视模式文件：被改写时弹一次输入法自带的提示（recorder.app.showToast），并记一行到 mode.log 便于排查
  `const __s2tLog = (m) => { try { __s2tFs.appendFileSync(${JSON.stringify(S2T_MODE_LOG)}, new Date().toISOString() + " " + m + "\\n"); if (__s2tFs.statSync(${JSON.stringify(S2T_MODE_LOG)}).size > 65536) __s2tFs.writeFileSync(${JSON.stringify(S2T_MODE_LOG)}, ""); } catch (e) { /* 日志写不了就算了 */ } };`,
  'const __s2tNotify = () => { try { const m = __s2tReadMode(); __s2tMode = m; __s2tLog("mode=" + m); recorder?.app?.showToast?.({ text: m === "s" ? "語音輸出：簡體" : "語音輸出：繁體" }); __s2tLog("toast=requested"); } catch (e) { __s2tLog("toast=failed " + (e && e.message)); } };',
  "let __s2tTimer = null;",
  `try { __s2tFs.watch(${JSON.stringify(STATE_DIR)}, (_e, name) => { if (!name || String(name).toLowerCase() === "mode.txt") { clearTimeout(__s2tTimer); __s2tTimer = setTimeout(() => { try { __s2tNotify(); } catch (e) { /* 提示失败不影响转换 */ } }, 120); } }).on("error", () => {}); } catch (e) { /* 监视失败不影响转换，只是没有提示 */ }`,
  PATCH1_OLD,
].join("\n");
const PATCH2_OLD =
  'else if (data.data.error_code === 660150) {\n' +
  '                            // - 660150：润色、selection、command、task 结果被风控拦截。\n' +
  '                            finalText = data.data.transcriptText;\n' +
  "                        }";
const PATCH2_NEW =
  PATCH2_OLD +
  "\n                        if (finalText)\n" +
  "                            finalText = __s2t(finalText);";
// 录音太短的「转录错误」对话框：原版在 endRecord 里两处向面板发 type:"error"，这里加一个开关把它关掉。
const PATCH3_OLD = "    static VALID_THRESHOLD = 1000;";
const PATCH3_NEW = `    static SHOW_TOO_SHORT_ERROR = ${JSON.stringify(S2T_TOO_SHORT_DIALOG)};\n` + PATCH3_OLD;
const TOO_SHORT_ERROR =
  'this.app?.sendTo(["panel"], "recordBack", {\n' +
  '                        type: "error",\n' +
  '                        title: i18n.t("lang:app_dictation_error_transcription_title"),\n' +
  '                        message: i18n.t("lang:flow_dashboard_recording_below_threshold"),';
const PATCH4_OLD = "                if (!triggerInfo.drop) {\n                    " + TOO_SHORT_ERROR;
const PATCH4_NEW =
  "                if (!triggerInfo.drop && RecorderManager.SHOW_TOO_SHORT_ERROR) {\n                    " + TOO_SHORT_ERROR;
const PATCH5_OLD = "                else {\n                    " + TOO_SHORT_ERROR;
const PATCH5_NEW = "                else if (RecorderManager.SHOW_TOO_SHORT_ERROR) {\n                    " + TOO_SHORT_ERROR;

const log = (m) => console.log(m);
let appStopped = false;
const die = (m) => {
  console.error("✗ " + m);
  // 已经把 AutoGLM 结束掉了，就别把它留在关闭状态
  if (appStopped) {
    log("    正在重新启动 AutoGLM …");
    relaunchApp();
  }
  process.exit(1);
};
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function rmrf(p) {
  fs.rmSync(p, { recursive: true, force: true });
}
// 直接用 node 跑 asar 的入口、不经 cmd：路径里有空格或中文也不会出错
function runAsar(args) {
  const r = spawnSync(process.execPath, [ASAR, ...args], { encoding: "utf8" });
  if (r.status !== 0) die("asar 命令失败: asar " + args.join(" ") + "\n" + (r.stdout || "") + (r.stderr || ""));
  return r.stdout;
}
const isRunning = () =>
  /AutoGLM\.exe/i.test(spawnSync("tasklist", ["/FI", "IMAGENAME eq AutoGLM.exe"], { encoding: "utf8" }).stdout || "");
function killApp() {
  spawnSync("taskkill", ["/IM", "AutoGLM.exe", "/F"], { encoding: "utf8" });
  // 等待文件句柄释放
  for (let waited = 0; waited < 15 && isRunning(); waited++) sleep(1000);
}
function relaunchApp() {
  const exe = path.join(APP_DIR, "AutoGLM.exe");
  // --hidden：与开机自启一致，静默启动、不弹主窗口
  const r = spawnSync(
    "powershell",
    ["-NoProfile", "-Command", "Start-Process -FilePath '" + exe + "' -ArgumentList '--hidden'"],
    { encoding: "utf8" }
  );
  if (r.status !== 0) log("    ! 重启 AutoGLM 失败，请手动启动: " + (r.stderr || r.stdout || "").trim());
}
// mode.txt 只在不存在时创建（不覆盖当前选的模式）；启动器内容不同才重写
// （Stream Deck 的按键指向这些路径，所以是原地写入而不是删了重建）
function ensureModeFiles() {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  if (!fs.existsSync(S2T_MODE_FILE)) fs.writeFileSync(S2T_MODE_FILE, "t");
  for (const [name, body] of S2T_LAUNCHERS) {
    const p = path.join(TOOLS, name);
    if (!fs.existsSync(p) || fs.readFileSync(p, "utf8") !== body) fs.writeFileSync(p, body);
  }
}

// ---------- 前置检查 ----------
const asarPath = path.join(RES, "app.asar");
if (!fs.existsSync(asarPath)) die("找不到 " + asarPath + "\n  请确认 AutoGLM 已安装，且安装在默认位置。");
if (!fs.existsSync(ASAR)) die("工具目录缺 @electron/asar（" + ASAR + "），请确认本文件夹内容完整。");
const openccDir = OPENCC_DIRS.find((dir) => fs.existsSync(path.join(dir, "package.json")));
if (!openccDir) die("找不到 opencc-js 库（本目录下的 opencc-js 文件夹，或 node_modules\\opencc-js）。\n  请确认本文件夹内容完整，或先在本目录运行 npm install。");

// ---------- 流程开始 ----------
log("=== AutoGLM 简繁补丁工具 ===");
log("工具目录: " + TOOLS);

if (process.argv.includes("--check")) {
  rmrf(WORK);
  log("[检查] 解包当前 app.asar …");
  runAsar(["extract", asarPath, path.join(WORK, "app")]);
  const rec = fs.readFileSync(path.join(WORK, "app", RECORD_REL), "utf8");
  log(
    fs.existsSync(path.join(WORK, "app", "node_modules", "opencc-js", "package.json")) && rec.includes("__s2t")
      ? "✓ 当前已打补丁"
      : "✗ 当前未打补丁"
  );
  rmrf(WORK);
  process.exit(0);
}

// 前四步只读安装文件，AutoGLM 可以照常运行；到替换文件前才结束它
rmrf(WORK);
fs.mkdirSync(path.join(WORK, "new"), { recursive: true });

log("[1/7] 解包 app.asar …");
runAsar(["extract", asarPath, path.join(WORK, "app")]);
const recordPath = path.join(WORK, "app", RECORD_REL);
if (!fs.existsSync(recordPath)) die("解包后找不到 record.js，AutoGLM 目录结构可能已变。");
let record = fs.readFileSync(recordPath, "utf8");
if (record.includes("__s2t")) {
  ensureModeFiles();
  log("✓ 当前已是补丁版，无需重打。");
  rmrf(WORK);
  process.exit(0);
}

const pkg = JSON.parse(fs.readFileSync(path.join(WORK, "app", "package.json"), "utf8"));
log("    AutoGLM 版本: " + pkg.version);

log("[2/7] 修改识别结果代码（插入简→繁转换、关掉录音太短提示）…");
if (record.split(PATCH1_OLD).length !== 2) die("锚点1未找到（版本更新导致代码变化），请联系助手重新适配补丁。");
if (record.split(PATCH2_OLD).length !== 2) die("锚点2未找到（版本更新导致代码变化），请联系助手重新适配补丁。");
if (record.split(PATCH3_OLD).length !== 2) die("锚点3未找到（版本更新导致代码变化），请联系助手重新适配补丁。");
if (record.split(PATCH4_OLD).length !== 2) die("锚点4未找到（版本更新导致代码变化），请联系助手重新适配补丁。");
if (record.split(PATCH5_OLD).length !== 2) die("锚点5未找到（版本更新导致代码变化），请联系助手重新适配补丁。");
record = record
  .replace(PATCH1_OLD, PATCH1_NEW)
  .replace(PATCH2_OLD, PATCH2_NEW)
  .replace(PATCH3_OLD, PATCH3_NEW)
  .replace(PATCH4_OLD, PATCH4_NEW)
  .replace(PATCH5_OLD, PATCH5_NEW);
fs.writeFileSync(recordPath, record);
// 语法校验：改坏的话 AutoGLM 会起不来，趁还没替换安装文件先确认一遍
const checkFile = path.join(WORK, "record-check.mjs");
fs.writeFileSync(checkFile, record);
const syntax = spawnSync(process.execPath, ["--check", checkFile], { encoding: "utf8" });
if (syntax.status !== 0)
  die("补丁后的 record.js 语法有误，已中止（安装未改动）：\n  " + (syntax.stderr || "").trim().split("\n").slice(0, 8).join("\n  "));
log("    ✓ 语法校验通过");

log("[3/7] 注入 opencc-js 转换库 …");
rmrf(path.join(WORK, "app", "node_modules", "opencc-js"));
fs.cpSync(openccDir, path.join(WORK, "app", "node_modules", "opencc-js"), { recursive: true });

log("[4/7] 重新打包 app.asar …");
const newAsar = path.join(WORK, "new", "app.asar");
runAsar(["pack", path.join(WORK, "app"), newAsar, "--unpack", "*.node", ...UNPACK_DIRS.flatMap((d) => ["--unpack-dir", d])]);

// 校验：asar 清单中的 .node 必须全部落盘到 unpacked
const listed = runAsar(["list", newAsar])
  .split(/\r?\n/)
  .filter((l) => l.endsWith(".node"))
  .map((l) => l.replace(/^\\/, "").replace(/\\/g, "/"));
const onDisk = [];
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith(".node")) onDisk.push(path.relative(path.join(WORK, "new", "app.asar.unpacked"), p).replace(/\\/g, "/"));
  }
})(path.join(WORK, "new", "app.asar.unpacked"));
const diskSet = new Set(onDisk);
const missing = listed.filter((x) => !diskSet.has(x));
if (missing.length) die("校验失败，以下原生模块未正确解包：\n  " + missing.join("\n  "));
log("    ✓ " + listed.length + " 个原生模块校验通过");

log("[5/7] 结束正在运行的 AutoGLM …");
if (isRunning()) {
  killApp();
  if (isRunning()) die("无法结束 AutoGLM（它可能正以管理员身份运行）。\n  请先在托盘图标上右键退出，再重新运行本脚本。");
  log("    已结束。");
} else {
  log("    （未检测到运行中的 AutoGLM，继续）");
}
appStopped = true;

log("[6/7] 备份并替换安装文件 …");
try {
  fs.copyFileSync(asarPath, path.join(RES, "app.asar.bak-s2t"));
  rmrf(path.join(RES, "app.asar.unpacked.bak-s2t"));
  fs.cpSync(path.join(RES, "app.asar.unpacked"), path.join(RES, "app.asar.unpacked.bak-s2t"), { recursive: true });
  fs.copyFileSync(newAsar, asarPath);
  rmrf(path.join(RES, "app.asar.unpacked"));
  fs.cpSync(path.join(WORK, "new", "app.asar.unpacked"), path.join(RES, "app.asar.unpacked"), { recursive: true });
} catch (e) {
  die("替换安装文件失败：" + (e && e.message) + "\n  可用 resources 目录下的 *.bak-s2t 备份回滚。");
}

log("[+ ] 检查繁简切换文件（mode.txt 与两个启动器）…");
ensureModeFiles();

log("[7/7] 重新启动 AutoGLM …");
relaunchApp();

rmrf(WORK);
log("");
log("✓ 完成！语音听写输出将为繁体中文（台湾正体，软件→軟體）。");
log("  回滚方法：把 resources\\app.asar.bak-s2t 复制回 app.asar，");
log("            再把 app.asar.unpacked.bak-s2t 内容复制回 app.asar.unpacked。");
log("  繁简切换：set-traditional.vbs（繁体）/ set-simplified.vbs（简体），都在 " + TOOLS);
log("  模式文件：" + S2T_MODE_FILE);
