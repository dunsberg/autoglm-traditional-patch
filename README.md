# AutoGLM Traditional Chinese Patch

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

> 给**国内版 AutoGLM（智谱AI输入法）**的语音听写加上词组级「简体 → 繁体（台湾正体）」转换。
> Patch the domestic build of AutoGLM (Zhipu AI Input Method) so voice-dictation output is Traditional Chinese (Taiwan standard).

```
你说: "这个软件很好用，头发洗干净了"
输出: "這個軟體很好用，頭髮洗乾淨了"     ← 软件→軟體（台湾用词）、头发→頭髮（词组级正確轉換）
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

## 快速开始

前置：Windows + [Node.js](https://nodejs.org/) ≥ 18，AutoGLM 安装在默认位置（`%LOCALAPPDATA%\Programs\AutoGLM`）。

```bat
git clone https://github.com/dunsberg/autoglm-traditional-patch.git
cd autoglm-traditional-patch
repatch.bat        :: 双击即可；会弹 UAC 请求管理员权限
```

或手动执行：

```bash
npm install
node patch.cjs          # 打补丁（自动退出应用 → 打补丁 → 自动重启）
node patch.cjs --check  # 检查当前是否已打补丁
node patch.cjs --rollback  # 回滚到原版
```

AutoGLM **每次自动更新后补丁会被覆盖**，听写变回简体时重跑一次 `repatch.bat` 即可（约 20 秒）。

## 工作原理

```
你说语音 ──► AutoGLM 语音识别（云端，固定返回简体）
                        │
                        ▼  record.js: finalText = data.data.final || transcriptText
              ★ 补丁插入: finalText = OpenCC('s2twp')(finalText)
                        │
                        ▼
              写入剪贴板 → 粘贴到光标处（繁体输出 ✨）
```

1. 解包 `resources/app.asar`（Electron asar 归档）
2. 在识别结果处理代码中插入一行 [opencc-js](https://github.com/nk2028/opencc-js) 的 `s2twp`（简体→台湾正体，**词组级**转换，不是逐字替换，所以 头发→頭髮 而不是 頭發、干净→乾淨 而不是 干淨）转换
3. 注入 opencc-js 库到应用 `node_modules`
4. 重新打包（原生模块 `.node` 全部落盘到包外并逐一校验）→ 备份原版 → 替换 → 重启应用

## 安全性

- **自动备份**：打补丁前把原版存为 `app.asar.bak-s2t` / `app.asar.unpacked.bak-s2t`
- **一键回滚**：`node patch.cjs --rollback`
- **安全失败**：AutoGLM 更新后若代码结构变化、锚点失配，脚本会在替换任何文件**之前**退出并提示，不会弄坏安装
- **幂等**：已打补丁时重复运行直接跳过
- 不上传任何数据；所有转换在本机完成

## 已验证环境

- Windows 11 (x64)，AutoGLM（智谱AI输入法）v1.11.6
- 其他版本未测试；锚点失配时脚本会安全退出，欢迎提 issue 附上版本号

## 已知限制

- 说话过程中的**实时预览**仍显示简体（那是识别中间态，来自服务端），松开后最终粘贴输出为繁体
- 转换目标是台湾正体（`s2twp`：软件→軟體）；如需香港繁体，把 `patch.cjs` 里的 `"twp"` 改为 `"hk"`
- 依赖固定的代码锚点，AutoGLM 大版本更新后可能需要重新适配

## 常见问题

**Q: 打完补丁 AutoGLM 启动失败？**
先 `node patch.cjs --rollback` 回滚，再提 issue。理论上完整性校验会拦截异常包，此情况不应出现。

**Q: 更新后又变简体了？**
正常现象，更新覆盖了补丁。重跑 `repatch.bat`。

**Q: 这是破解/盗版吗？**
不是。补丁只修改你本机已安装的客户端行为（输出字形转换），不触碰账号、计费、云端服务的任何部分。请遵守 AutoGLM 的用户协议，自担风险。

## License

[MITNC-1.0](LICENSE)


**License notice:** Project-owned material is offered under [MITNC-1.0](LICENSE), which excludes Anthropic as specified in the license. Third-party material retains its own license. Earlier releases under MIT retain their existing license terms.
