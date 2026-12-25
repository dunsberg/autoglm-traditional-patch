// Mock Stream Deck host: speaks just enough of the Stream Deck SDK protocol (a WebSocket with
// text frames) to test the AutoGLM-S2T plugin without the device or the real Stream Deck app.
//
// usage: node mock_sd.js <port> <exe> <scenario> <result.json>
//   scenario "basic"  - the two mode keys (regression) + "no image for the DNS key"
//   scenario "flush"  - the DNS key: waits for showOk / showAlert
const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const [port, exe, scenario, resultFile] = process.argv.slice(2);
const pluginUuid = "MOCK-PLUGIN-UUID";
const device = "MOCK-DEVICE";
const A_T = "com.dunsberg.autoglm.s2t.traditional";
const A_S = "com.dunsberg.autoglm.s2t.simplified";
const A_D = "com.dunsberg.autoglm.s2t.flushdns";
const ctx = { [A_T]: "ctx-traditional", [A_S]: "ctx-simplified", [A_D]: "ctx-dns", unknown: "ctx-unknown" };
const modeFile = path.join(process.env.LOCALAPPDATA, "AutoGLM-s2t", "mode.txt");
const pluginDir = path.dirname(exe);

// PNG bytes of every image the plugin may send, to name what comes back
const images = {};
for (const f of fs.readdirSync(pluginDir)) {
    if (f.endsWith(".png")) images[fs.readFileSync(path.join(pluginDir, f)).toString("base64")] = f;
}

const received = [];        // every message from the plugin
const marks = [];           // scenario notes
let socket = null;
let inbound = Buffer.alloc(0);
let mark = "";

const server = http.createServer((req, res) => { res.writeHead(404); res.end(); });
server.on("upgrade", (req, sock) => {
    const accept = crypto.createHash("sha1")
        .update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    sock.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
        + "Sec-WebSocket-Accept: " + accept + "\r\n\r\n");
    socket = sock;
    sock.on("data", (chunk) => { inbound = Buffer.concat([inbound, chunk]); while (takeFrame()) { /* all */ } });
    sock.on("close", () => { marks.push({ t: Date.now(), note: "plugin closed the connection" }); });
    sock.on("error", () => { /* the plugin going away ends up here */ });
});

function takeFrame() {
    if (inbound.length < 2) return false;
    const opcode = inbound[0] & 0x0f;
    let len = inbound[1] & 0x7f;
    let off = 2;
    if (len === 126) { if (inbound.length < 4) return false; len = inbound.readUInt16BE(2); off = 4; }
    else if (len === 127) { if (inbound.length < 10) return false; len = Number(inbound.readBigUInt64BE(2)); off = 10; }
    const masked = (inbound[1] & 0x80) !== 0;
    const mask = masked ? inbound.subarray(off, off + 4) : null;
    if (masked) off += 4;
    if (inbound.length < off + len) return false;
    const payload = Buffer.alloc(len);
    for (let i = 0; i < len; i++) payload[i] = inbound[off + i] ^ (mask ? mask[i & 3] : 0);
    inbound = inbound.subarray(off + len);
    if (opcode === 1) {
        const text = payload.toString("utf8");
        let msg;
        try { msg = JSON.parse(text); } catch { msg = { event: "unparseable", text: text.slice(0, 200) }; }
        if (msg.event === "setImage") msg.image = images[msg.payload.image.replace(/^data:image\/png;base64,/, "")] || "UNKNOWN IMAGE";
        delete msg.payload;
        received.push(Object.assign({ t: Date.now(), phase: mark }, msg));
    }
    return true;
}

function send(obj) {
    const payload = Buffer.from(JSON.stringify(obj), "utf8");
    let header;
    if (payload.length < 126) header = Buffer.from([0x81, payload.length]);
    else header = Buffer.from([0x81, 126, payload.length >> 8, payload.length & 255]);
    socket.write(Buffer.concat([header, payload]));
}
const key = (event, action, context) => send({
    event, action, context, device,
    payload: { settings: {}, coordinates: { column: 0, row: 0 }, isInMultiAction: false, state: 0, userDesiredState: 1 },
});
const press = (action) => { key("keyDown", action, ctx[action]); setTimeout(() => key("keyUp", action, ctx[action]), 60); };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const readMode = () => { try { return fs.readFileSync(modeFile, "utf8").trim(); } catch { return null; } };
const since = (t) => received.filter((m) => m.t >= t);

async function waitFor(pred, timeout) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
        const hit = pred();
        if (hit) return hit;
        await sleep(100);
    }
    return null;
}

async function run() {
    await new Promise((resolve) => server.listen(Number(port), "127.0.0.1", resolve));
    const child = spawn(exe, ["-port", String(port), "-pluginUUID", pluginUuid, "-registerEvent", "registerPlugin", "-info", "{}"], { windowsHide: true, stdio: "ignore" });
    marks.push({ note: "plugin pid " + child.pid });
    const registered = await waitFor(() => received.find((m) => m.event === "registerPlugin" && m.uuid === pluginUuid), 10000);
    if (!registered) throw new Error("plugin did not register within 10 s");
    send({ event: "didReceiveDeviceList", device, deviceInfo: { name: "Mock Stream Deck", type: 1, size: { columns: 5, rows: 3 } }, plugins: [{ pluginUUID: pluginUuid }] });

    if (scenario === "basic") {
        const original = readMode();
        mark = "appear";
        let t = Date.now();
        key("willAppear", A_T, ctx[A_T]);
        key("willAppear", A_S, ctx[A_S]);
        key("willAppear", A_D, ctx[A_D]);
        await waitFor(() => [ctx[A_T], ctx[A_S]].every((c) => since(t).some((m) => m.event === "setImage" && m.context === c)), 5000);
        await sleep(1500);   // longer than the 500 ms poll: nothing may be re-sent
        const appear = since(t).filter((m) => m.event === "setImage");
        marks.push({ note: "after willAppear: " + appear.map((m) => m.context + "=" + m.image).join(", ") + " | images sent to the DNS key: "
            + appear.filter((m) => m.context === ctx[A_D]).length });

        for (const [action, mode, on, off] of [[A_S, "s", "simplified", "traditional"], [A_T, "t", "traditional", "simplified"]]) {
            mark = "press-" + mode;
            t = Date.now();
            press(action);
            const done = await waitFor(() => readMode() === mode && [ctx[A_T], ctx[A_S]].every((c) => since(t).some((m) => m.event === "setImage" && m.context === c && m.image.endsWith("-" + (c === ctx[action] ? "on" : "off") + "@2x.png"))), 5000);
            await sleep(1200);
            const sent = since(t).filter((m) => m.event === "setImage");
            marks.push({ note: "press " + mode + ": " + (done ? "ok" : "TIMEOUT") + " | mode.txt=" + readMode() + " | " + sent.map((m) => m.context + "=" + m.image).join(", ") });
        }

        mark = "press-unknown";
        t = Date.now();
        press("unknown");
        await sleep(800);
        marks.push({ note: "press on a key that never appeared: images sent=" + since(t).filter((m) => m.event === "setImage").length });

        // leave the user's mode as it was
        if (original && readMode() !== original) { mark = "restore"; await sleep(100); press(original === "s" ? A_S : A_T); await sleep(800); }
        marks.push({ note: "mode.txt at the end: " + readMode() + " (was " + original + ")" });
    }
    else if (scenario === "flush") {
        mark = "appear";
        let t = Date.now();
        key("willAppear", A_D, ctx[A_D]);
        await sleep(1500);   // longer than the 500 ms poll: the DNS key must never get a plugin image
        marks.push({ note: "after willAppear: images sent to the DNS key: " + since(t).filter((m) => m.event === "setImage").length });
        for (const round of [1, 2]) {
            mark = "dns-press-" + round;
            const before = Date.now();
            press(A_D);
            const feedback = await waitFor(() => since(before).find((m) => m.event === "showOk" || m.event === "showAlert"), 220000);
            marks.push({ note: "DNS press " + round + ": " + (feedback ? feedback.event + " after " + (feedback.t - before) + " ms" : "NO FEEDBACK within 220 s")
                + " | images sent to the DNS key: " + received.filter((m) => m.event === "setImage" && m.context === ctx[A_D]).length });
            await sleep(1500);
        }
    }
    else throw new Error("unknown scenario " + scenario);
}

let finished = false;
run().catch((e) => { marks.push({ note: "SCENARIO ERROR: " + e.message }); })
    .finally(async () => {
        finished = true;
        try { socket && socket.end(); } catch { /* already gone */ }
        await sleep(300);
        server.close();
        const out = { scenario, marks, received };
        if (resultFile) fs.writeFileSync(resultFile, JSON.stringify(out, null, 1));
        for (const m of marks) console.log(m.note);
        for (const m of received) console.log("  " + (m.phase || "-") + "  " + m.event + " " + (m.context || "") + " " + (m.image || ""));
        process.exit(0);
    });
