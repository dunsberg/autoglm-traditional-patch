# AutoGLM Traditional Chinese Patch

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

> 给**国内版 AutoGLM（智谱AI输入法）**的语音听写加上词组级「简体 → 繁体（台湾正体）」转换，并能在繁体 / 简体输出之间一键切换（附 Stream Deck 插件）。
> Patch the domestic build of AutoGLM (Zhipu AI Input Method) so voice-dictation output is Traditional Chinese (Taiwan standard), with a Traditional / Simplified switch and a Stream Deck plugin.

```
你说: "这个软件很好用，头发洗干净了"
输出: "這個軟體很好用，頭髮洗乾淨了"       ← 软件→軟體（台湾用词）、头发→頭髮（词组级正確轉換）

你说: "刷新页面，调用接口"
输出: "刷新頁面，調用介面"                ← 「刷新」「调用」在保留词清单里：只转字形，不换成台湾用语
```

非官方工具，与智谱（Zhipu AI）无关。仅修改本机安装文件，不分发任何原软件内容。

---

## 为什么需要这个补丁

国内版 AutoGLM 的繁体语音输出被**客户端 + 服务端双重锁死**，实测（v1.11.6）：

| 尝试 | 结果 |
|---|---|
| 设置菜单里找语言选项 | ❌ 国内版代码里直接 `if (!isOversea()) return`，菜单不开放 |
| 改配置 `primaryLang: traditionalChineseTaiwan` | ❌ 客户端确实会发送 `Biz-Language: zh-TW` 请求头，但国内服务端无视，仍返回简体 |
| 用「人设」指令让 AI 润色成繁体 | ❌ `persona_instruction` 随请求发出，但服务端不执行 |
| **本补丁：客户端拿到识别结果后、写入剪贴板前，本地 OpenCC 词组级转换** | ✅ 无缝生效 |

多语言识别是海外版（autoglm.ai）独有的能力；本补丁不依赖服务端，在本地完成转换。

## 功能

- **词组级简 → 繁**：opencc-js `s2twp`，台湾正体
- **保留词清单** `S2T_KEEP`：清单里的词只转字形、不替换成台湾用语，默认包含 `刷新 调用 数据 视频 缓存 代码 绑定 运行 图标 端口`
- **繁简切换**：语音输出繁体或简体，用 Stream Deck 按键或两个 `.vbs` 启动器切换
- **短按不再弹框**：按住不到 1 秒就松开时安静收尾，不再弹「转录错误／录音时长低于阈值」对话框

## 快速开始

前置：Windows + [Node.js](https://nodejs.org/) ≥ 18，AutoGLM 安装在默认位置（`%LOCALAPPDATA%\Programs\AutoGLM`）。首次运行需要联网安装依赖。

```bat
git clone https://github.com/dunsberg/autoglm-traditional-patch.git
cd autoglm-traditional-patch
repatch.bat        :: 双击即可；自动 npm install，并弹 UAC 请求管理员权限
```

或手动执行：

```bash
npm install
node patch.cjs          # 打补丁（自动退出应用 → 打补丁 → 自动重启）
node patch.cjs --check  # 检查当前是否已打补丁
```

AutoGLM **每次自动更新后补丁会被覆盖**，听写变回简体时重跑一次 `repatch.bat` 即可（约 20 秒）。

## 定制

两个开关都在 `patch.cjs` 开头：

```js
const S2T_KEEP = ["刷新", "调用", "数据", "视频", "缓存", "代码", "绑定", "运行", "图标", "端口"]; // 只转字形、不换成台湾用语的词
const S2T_TOO_SHORT_DIALOG = false;                                                              // 录音太短时弹不弹「转录错误」对话框
```

**改完之后不会自动生效**：脚本发现安装已是补丁版会直接跳过，所以要先还原成原版再重打——

1. 在托盘图标上右键退出 AutoGLM
2. 进入 `%LOCALAPPDATA%\Programs\AutoGLM\resources\`：把 `app.asar.bak-s2t` 复制为 `app.asar`；删除 `app.asar.unpacked` 文件夹，再把 `app.asar.unpacked.bak-s2t` 复制为 `app.asar.unpacked`
3. 重新运行 `repatch.bat`

## 繁简切换

补丁在每次输出前读取 `%LOCALAPPDATA%\AutoGLM-s2t\mode.txt`：`t` = 转成繁体，`s` = 不转换。打补丁时会在工具目录生成两个启动器 `set-traditional.vbs` / `set-simplified.vbs`，双击即可切换，也可以把它们交给任何启动器软件。切换时输入法会弹一次提示（「語音輸出：繁體 / 簡體」）。

`mode.txt` 是每台电脑各自的状态，不随工具文件夹走。想要带亮 / 暗指示的按键，见下面的 Stream Deck 插件。

## Stream Deck 插件（`StreamDeck/`）

| 按键 | 作用 |
|---|---|
| 繁體 / 簡體 | 切换语音输出；当前模式对应的按键亮，另一个暗 |
| 清除 DNS | 执行 `ipconfig /flushdns`，成功时按键上显示绿色勾 |

构建（用 Windows 10 / 11 自带的 .NET Framework C# 编译器，不需要另装东西）：

```powershell
powershell -ExecutionPolicy Bypass -File StreamDeck\build.ps1   # 编译插件，并由根目录的 4 张 StreamDeck_*.png 生成按键图标
powershell -ExecutionPolicy Bypass -File StreamDeck\pack.ps1    # 生成 AutoGLM-S2T.streamDeckPlugin
```

双击生成的 `AutoGLM-S2T.streamDeckPlugin` 安装，然后在 Stream Deck 软件的「AutoGLM」分类里把按键拖到面板上。

「清除 DNS」需要管理员权限，所以**每台电脑第一次按时会弹一次 UAC**：插件会登记一个计划任务 `AutoGLM-S2T-FlushDNS`，它只在被调用时运行 `C:\Program Files\AutoGLM-S2T\AutoGLM-S2T.exe --flush-dns`（放在 Program Files 下，普通权限的进程就改不了它）。不想保留时：

```powershell
Unregister-ScheduledTask -TaskName AutoGLM-S2T-FlushDNS -Confirm:$false
Remove-Item -Recurse -Force "C:\Program Files\AutoGLM-S2T"
```

`StreamDeck\mock_sd.js` 是一个不接设备测试插件的假 Stream Deck 主机：

```bat
node StreamDeck\mock_sd.js 48123 StreamDeck\com.dunsberg.autoglm.s2t.sdPlugin\AutoGLM-S2T.exe basic result.json
```

（`basic` 会短暂切换本机的繁简模式再切回；`flush` 会真的清除 DNS 缓存。）

## 工作原理

```
你说语音 ──► AutoGLM 语音识别（云端，固定返回简体）
                        │
                        ▼  record.js: finalText = data.data.final || transcriptText
              ★ 补丁插入: finalText = __s2t(finalText)
                        │    mode.txt 为 s → 不转换；否则 S2T_KEEP 里的词只转字形，其余做 s2twp 词组级转换
                        ▼
              写入剪贴板 → 粘贴到光标处（繁体输出 ✨）
```

1. 解包 `resources/app.asar`（Electron asar 归档）
2. 在识别结果处理代码中插入转换：[opencc-js](https://github.com/nk2028/opencc-js) 的 `s2twp`（简体→台湾正体，**词组级**转换，不是逐字替换，所以 头发→頭髮 而不是 頭發、干净→乾淨 而不是 干淨）；`S2T_KEEP` 里的词改走 `tw`（只转字形）
3. 注入 opencc-js 库到应用 `node_modules`
4. 重新打包（原生模块 `.node` 全部落盘到包外并逐一校验）→ 备份原版 → 替换 → 重启应用

## 安全性

- **自动备份**：打补丁前把原版存为 `app.asar.bak-s2t` / `app.asar.unpacked.bak-s2t`
- **安全失败**：AutoGLM 更新后若代码结构变化、锚点失配，或改好的 `record.js` 语法有误，脚本会在替换任何文件**之前**退出并提示，不会弄坏安装
- **幂等**：已打补丁时重复运行直接跳过
- 不上传任何数据；所有转换在本机完成

## 回滚

1. 在托盘图标上右键退出 AutoGLM
2. 进入 `%LOCALAPPDATA%\Programs\AutoGLM\resources\`：把 `app.asar.bak-s2t` 复制为 `app.asar`；删除 `app.asar.unpacked` 文件夹，再把 `app.asar.unpacked.bak-s2t` 复制为 `app.asar.unpacked`
3. 重新启动 AutoGLM

（v1.0.0 的 `node patch.cjs --rollback` 在本版本中已移除。）

## 已验证环境

- Windows 11 (x64)，AutoGLM（智谱AI输入法）v1.11.6
- 其他版本未测试；锚点失配时脚本会安全退出，欢迎提 issue 附上版本号

## 已知限制

- 说话过程中的**实时预览**仍显示简体（那是识别中间态，来自服务端），松开后最终粘贴输出为繁体
- 转换目标是台湾正体（`s2twp`：软件→軟體）；如需香港繁体，把 `patch.cjs` 里的 `"twp"` 和 `"tw"` 改为 `"hk"`
- 依赖固定的代码锚点，AutoGLM 大版本更新后可能需要重新适配
- 按住不到 1 秒就松开不会转写，默认也没有任何提示

## 常见问题

**Q: 打完补丁 AutoGLM 启动失败？**
按上面「回滚」的步骤还原，再提 issue。理论上语法检查和完整性校验会拦住异常包，此情况不应出现。

**Q: 更新后又变简体了？**
正常现象，更新覆盖了补丁。重跑 `repatch.bat`。

**Q: 某个词被换成了台湾用语，我不想换？**
把它加进 `S2T_KEEP`，然后按「定制」里的步骤重打。

**Q: 短按一下没反应？**
按住满 1 秒才会转写；不到 1 秒就松开默认静默取消（原版会弹一个「转录错误」对话框，可用 `S2T_TOO_SHORT_DIALOG` 改回去）。

**Q: 这是破解/盗版吗？**
不是。补丁只修改你本机已安装的客户端行为（输出字形转换），不触碰账号、计费、云端服务的任何部分。请遵守 AutoGLM 的用户协议，自担风险。

## License

[MITNC-1.0](LICENSE)


**License notice:** Project-owned material is offered under [MITNC-1.0](LICENSE), which excludes Anthropic as specified in the license. Third-party material retains its own license. Earlier releases under MIT retain their existing license terms.
