# 验证过的版本与来源

## 环境

| 项目 | 版本 |
| --- | --- |
| Pi | 1.10.0（`pi --version`） |
| Node.js | v26.15.1 |
| npm | 11.21.3 |
| Git | 2.54.0 (Apple Git-157) |
| 操作系统 | macOS 27.4 |
| 终端 | `TERM=xterm-256color`（Python `pty` 驱动的真实 Pi 终端） |

以上为编写 1.0.0 验收记录时实际使用的版本。换用更高 Pi 版本前，先按 `docs/maintenance.md` 的回归范围复测。

## 使用的宿主接口

| 接口 | 用途 |
| --- | --- |
| `pi.registerCommand("pin")` / `pi.registerCommand("pins")` | 两个命令入口 |
| `pi.registerShortcut(key, …)` | 打开同一面板（默认 `ctrl+shift+b`） |
| `pi.on("session_start")` / `pi.on("session_shutdown")` | 记录会话、失效旧回调 |
| `ctx.sessionManager.getBranch()` / `getSessionId()` | 读取当前分支助手消息、识别活动会话 |
| `ctx.ui.select` / `confirm` / `editor` / `input` / `notify` | 选择回复、确认、编辑摘录、选目录、提示 |
| `ctx.ui.custom()`（overlay 模式） | 收藏面板；覆盖层不重写编辑器，保留草稿与光标 |
| `ctx.ui.pasteToEditor()` | 在光标处插入正文 |
| `ctx.mode === "tui"` | 仅在交互式终端启用入口 |
| `copyToClipboard`（`@earendil-works/pi-coding-agent` 导出） | 复制正文；远端终端只发出 OSC 52 请求时会提示确认 |
| `matchesKey` / `decodePrintableKey` / `truncateToWidth` / `visibleWidth`（`@earendil-works/pi-tui`） | 按键匹配与宽度截断 |

## 键位冲突检查

Pi 1.10.0 的内置默认键位中不含 `ctrl+shift+b`。扩展在注册前读取 `~/.pi/agent/keybindings.json`，跳过 Pi 内置键位与用户已绑定键位，冲突时按候选项（`ctrl+shift+b`、`alt+shift+b`、`ctrl+alt+b`、`ctrl+shift+y`）依次退让，并在 `session_start` 提示原因。可用 `PI_PINBOARD_SHORTCUT` 指定首选键。

## 许可证

| 组件 | 版本 | 许可证 |
| --- | --- | --- |
| pi-pinboard | 1.0.0 | MIT（见 `LICENSE`） |
| `@earendil-works/pi-coding-agent`（peer） | 1.10.0 | MIT |
| `@earendil-works/pi-tui`（peer） | 1.10.0 | MIT |
| `typescript`（开发） | 7.1.2 | Apache-2.0 |
| `@types/node`（开发） | 26.6.12 | MIT |

实现中未复制任何上游源码，仅通过公开导出的接口调用宿主能力；没有需要随附的上游片段或第三方代码。
