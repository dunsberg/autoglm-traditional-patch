#!/usr/bin/env node
/**
 * AutoGLM Traditional Chinese Patch
 * 给国内版 AutoGLM（智谱AI输入法）的语音听写输出加词组级简体→繁体（台湾正体）转换。
 *
 * 原理：解包 app.asar → 在识别最终结果的代码路径（finalText）插入 opencc-js
 *       简→繁转换（s2twp，词组级：头发→頭髮、干净→乾淨、软件→軟體）
 *       → 重新打包并替换。全程自动备份，可一键回滚。
 *
 * 用法：
 *   node patch.cjs                 打补丁（结束运行中的 AutoGLM → 打补丁 → 重启）
 *   node patch.cjs --check         只检查当前是否已打补丁，不做任何修改
 *   node patch.cjs --rollback      回滚到最近一次备份的原版
 *   node patch.cjs --app-dir <路径> 指定 AutoGLM 安装目录（默认 %LOCALAPPDATA%\Programs\AutoGLM）
 *
 * 安全性：
 *   - 打补丁前自动备份原版（app.asar.bak-s2t / app.asar.unpacked.bak-s2t）
 *   - 若 AutoGLM 更新后代码结构变化导致锚点找不到，脚本会安全退出，不会破坏安装
 *   - 已打补丁时重复运行会直接跳过
 */
const { spawnSync, spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

if (process.platform !== "win32") {
  console.error("✗ 仅支持 Windows。");
  process.exit(1);
}

const REPO_DIR = __dirname;
const APP_DIR_DEFAULT = path.join(
  process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
  "Programs",
  "AutoGLM"
);
const appDirIdx = process.argv.indexOf("--app-dir");
const APP_DIR =
  appDirIdx !== -1 && process.argv[appDirIdx + 1]
    ? path.resolve(process.argv[appDirIdx + 1])
    : process.env.AUTOGLM_DIR || APP_DIR_DEFAULT;
const RES = path.join(APP_DIR, "resources");
const WORK = path.join(REPO_DIR, "work");
const ASAR = path.join(REPO_DIR, "node_modules", ".bin", "asar.cmd");
const OPENCC_SRC = path.join(REPO_DIR, "node_modules", "opencc-js");

// 与原版 app.asar 保持一致的解包规则（原生模块需落在包外）
const UNPACK_DIRS = [
  "node_modules/@jitsi/robotjs",
  "node_modules/@tailwindcss/oxide/node_modules/@tailwindcss/oxide-win32-x64-msvc",
  "node_modules/@teddyzhu/clipboard/node_modules/@teddyzhu/clipboard-win32-x64-msvc",
  "node_modules/lightningcss/node_modules/lightningcss-win32-x64-msvc",
  "node_modules/node-get-selected-text/node_modules/node-get-selected-text-win32-x64-msvc",
];

const RECORD_REL = "dist-electron\\app\\contexts\\settings\\record.js";

// ---- 补丁锚点（针对 v1.11.6；版本更新后若失配会安全退出）----
const PATCH1_OLD = 'import { ASRWSClient } from "../../api/ws.js";';
const PATCH1_NEW =
  'import __OpenCC from "opencc-js";\n' +
  'let __s2tConv = null;\n' +
  'const __s2t = (t) => { try { if (!__s2tConv) __s2tConv = __OpenCC.Converter({ from: "cn", to: "twp" }); return __s2tConv(t); } catch (e) { return t; } };\n' +
  PATCH1_OLD;
const PATCH2_OLD =
  'else if (data.data.error_code === 660150) {\n' +
  '                            // - 660150：润色、selection、command、task 结果被风控拦截。\n' +
  '                            finalText = data.data.transcriptText;\n' +
  "                        }";
const PATCH2_NEW =
  PATCH2_OLD +
  "\n                        if (finalText)\n" +
  "                            finalText = __s2t(finalText);";

const log = (m) => console.log(m);
const die = (m) => {
  console.error("✗ " + m);
  process.exit(1);
};

const rmrf = (p) => fs.rmSync(p, { recursive: true, force: true });

function runAsar(args) {
  const r = spawnSync("cmd", ["/c", ASAR, ...args], { encoding: "utf8" });
  if (r.status !== 0)
    die("asar 命令失败: asar " + args.join(" ") + "\n" + (r.stdout || "") + (r.stderr || ""));
  return r.stdout;
}

/** 结束运行中的 AutoGLM（仅当操作的是真实安装目录时才需要） */
function killAppIfRealInstall() {
  if (!isRealInstall()) return;
  const r = spawnSync("taskkill", ["/IM", "AutoGLM.exe", "/F"], { encoding: "utf8" });
  if (r.status !== 0) {
    log("    （未检测到可结束的 AutoGLM 进程，继续）");
    return;
  }
  for (let i = 0; i < 15; i++) {
    const t = spawnSync("tasklist", ["/FI", "IMAGENAME eq AutoGLM.exe"], { encoding: "utf8" });
    if (!/AutoGLM\.exe/i.test(t.stdout || "")) break;
    spawnSync("cmd", ["/c", "timeout /t 1 >nul"]);
  }
}

const isRealInstall = () => path.resolve(APP_DIR) === path.resolve(APP_DIR_DEFAULT);

function relaunchApp() {
  if (!isRealInstall()) return false;
  spawn(path.join(APP_DIR, "AutoGLM.exe"), [], { detached: true, stdio: "ignore", shell: true }).unref();
  return true;
}

function readRecordFromWork() {
  const p = path.join(WORK, "app", RECORD_REL);
  if (!fs.existsSync(p)) die("解包后找不到 record.js，AutoGLM 目录结构可能已变。");
  return { p, content: fs.readFileSync(p, "utf8") };
}

const isPatched = (content) =>
  content.includes("__s2t") &&
  fs.existsSync(path.join(WORK, "app", "node_modules", "opencc-js", "package.json"));

// ---------- 前置检查 ----------
const asarPath = path.join(RES, "app.asar");
if (!fs.existsSync(asarPath)) die("找不到 " + asarPath + "\n  请确认 AutoGLM 安装位置，或用 --app-dir 指定。");
if (!fs.existsSync(ASAR) || !fs.existsSync(path.join(OPENCC_SRC, "package.json")))
  die("依赖未安装，请先在本目录执行: npm install");

log("=== AutoGLM 简繁补丁工具 ===");
log("目标: " + APP_DIR);

// ---------- --check ----------
if (process.argv.includes("--check")) {
  rmrf(WORK);
  log("[检查] 解包当前 app.asar …");
  runAsar(["extract", asarPath, path.join(WORK, "app")]);
  const { content } = readRecordFromWork();
  log(isPatched(content) ? "✓ 当前已打补丁" : "✗ 当前未打补丁");
  rmrf(WORK);
  process.exit(0);
}

// ---------- --rollback ----------
if (process.argv.includes("--rollback")) {
  const bakAsar = path.join(RES, "app.asar.bak-s2t");
  const bakUnpacked = path.join(RES, "app.asar.unpacked.bak-s2t");
  if (!fs.existsSync(bakAsar) || !fs.existsSync(bakUnpacked))
    die("未找到备份（app.asar.bak-s2t），无法回滚。");
  log("[回滚] 结束运行中的 AutoGLM …");
  killAppIfRealInstall();
  fs.copyFileSync(bakAsar, asarPath);
  rmrf(path.join(RES, "app.asar.unpacked"));
  fs.cpSync(bakUnpacked, path.join(RES, "app.asar.unpacked"), { recursive: true });
  relaunchApp();
  rmrf(WORK);
  log(isRealInstall() ? "✓ 已回滚到原版并重启 AutoGLM。" : "✓ 已回滚到原版。");
  process.exit(0);
}

// ---------- 打补丁主流程 ----------
log("[1/7] 结束正在运行的 AutoGLM …");
killAppIfRealInstall();

rmrf(WORK);
fs.mkdirSync(path.join(WORK, "new"), { recursive: true });

log("[2/7] 解包 app.asar …");
runAsar(["extract", asarPath, path.join(WORK, "app")]);
let { p: recordPath, content: record } = readRecordFromWork();
if (isPatched(record)) {
  log("✓ 当前已是补丁版，无需重打。");
  rmrf(WORK);
  relaunchApp();
  process.exit(0);
}

const pkg = JSON.parse(fs.readFileSync(path.join(WORK, "app", "package.json"), "utf8"));
log("    AutoGLM 版本: " + pkg.version);

log("[3/7] 修改识别结果代码（插入简→繁转换）…");
if (record.split(PATCH1_OLD).length !== 2)
  die("锚点1未找到（AutoGLM 版本更新导致代码变化）。请到仓库提 issue，勿担心：安装未被修改。");
if (record.split(PATCH2_OLD).length !== 2)
  die("锚点2未找到（AutoGLM 版本更新导致代码变化）。请到仓库提 issue，勿担心：安装未被修改。");
record = record.replace(PATCH1_OLD, PATCH1_NEW).replace(PATCH2_OLD, PATCH2_NEW);
fs.writeFileSync(recordPath, record);

log("[4/7] 注入 opencc-js 转换库 …");
rmrf(path.join(WORK, "app", "node_modules", "opencc-js"));
fs.cpSync(OPENCC_SRC, path.join(WORK, "app", "node_modules", "opencc-js"), { recursive: true });

log("[5/7] 重新打包 app.asar …");
const newAsar = path.join(WORK, "new", "app.asar");
runAsar([
  "pack",
  path.join(WORK, "app"),
  newAsar,
  "--unpack",
  "*.node",
  ...UNPACK_DIRS.flatMap((d) => ["--unpack-dir", d]),
]);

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
    else if (e.name.endsWith(".node"))
      onDisk.push(path.relative(path.join(WORK, "new", "app.asar.unpacked"), p).replace(/\\/g, "/"));
  }
})(path.join(WORK, "new", "app.asar.unpacked"));
const diskSet = new Set(onDisk);
const missing = listed.filter((x) => !diskSet.has(x));
if (missing.length) die("校验失败，以下原生模块未正确解包：\n  " + missing.join("\n  "));
log("    ✓ " + listed.length + " 个原生模块校验通过");

log("[6/7] 备份并替换安装文件 …");
fs.copyFileSync(asarPath, path.join(RES, "app.asar.bak-s2t"));
rmrf(path.join(RES, "app.asar.unpacked.bak-s2t"));
fs.cpSync(path.join(RES, "app.asar.unpacked"), path.join(RES, "app.asar.unpacked.bak-s2t"), {
  recursive: true,
});
fs.copyFileSync(newAsar, asarPath);
rmrf(path.join(RES, "app.asar.unpacked"));
fs.cpSync(path.join(WORK, "new", "app.asar.unpacked"), path.join(RES, "app.asar.unpacked"), {
  recursive: true,
});

log(isRealInstall() ? "[7/7] 重新启动 AutoGLM …" : "[7/7] 跳过重启（非默认安装目录）");
relaunchApp();

rmrf(WORK);
log("");
log("✓ 完成！语音听写输出将为繁体中文（台湾正体：软件→軟體、头发→頭髮）。");
log("  回滚: node patch.cjs --rollback");
