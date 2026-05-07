# 低频维护与兼容性回归

## 维护节奏

**日常使用决定维护节奏。** 满足日常收藏和复用需求后，以修复实际遇到的兼容性问题为主。只有出现明确的个人使用需求时，才考虑新增功能。

## 宿主适配集中在 `src/pi.ts`

读取分支消息、提取可见文本、剪贴板、粘贴与显示转义都只在该文件（以及 `src/index.ts` 的注册处）接触 Pi 接口。Pi 升级导致命令、编辑器或剪贴板失效时，先看这里。

## 建议的回归范围

| 触发条件 | 复测范围 |
| --- | --- |
| Pi 升级 | 命令、面板、复制粘贴、快捷键与安装加载（`tests/commands.test.ts`、`tests/board.test.ts`、`tests/shortcut.test.ts`） |
| 编辑器或终端行为变化 | 草稿保留、中间光标插入、长文本折叠、Kitty 键盘协议（`tests/commands.test.ts`、`tests/board.test.ts`） |
| 剪贴板实现变化 | 本地复制、远端 OSC 52 未确认、模拟失败（`tests/pi.test.ts`） |
| 会话事件或 `getBranch()` 变化 | 消息筛选、旧面板回调失效、项目定位（`tests/pi.test.ts`、`tests/commands.test.ts`、`tests/project.test.ts`） |
| 文件格式变更 | 先备份 `~/.pi-pinboard/`，在副本上跑 `tests/store.test.ts`、`tests/pins.test.ts` 与 `tests/export.test.ts`，再复核 |

## 回归命令

```bash
npm run typecheck
npm test
```

测试覆盖：仓库边界与身份（`tests/project.test.ts`）、消息筛选与摘录（`tests/pi.test.ts`）、记录校验与查询（`tests/pins.test.ts`）、并发/删除/异常（`tests/store.test.ts`）、面板与草稿（`tests/board.test.ts`）、复制（`tests/pi.test.ts`）、导出（`tests/export.test.ts`）、会话切换（`tests/commands.test.ts`）、快捷键冲突（`tests/shortcut.test.ts`）、1,000 条规模（`tests/performance.test.ts`）、文档一致性（`tests/acceptance-record.test.ts`）。

## 已知限制

- 仅 `ctx.mode === "tui"` 时启用交互入口；非交互模式只提示错误。
- 远程终端（SSH / mosh / `PI_CLIPBOARD_OSC52=1`）复制只发出 OSC 52 请求，无法确认对方是否收到，界面会明确提示到目标位置确认。
- 路径变化会让旧分区暂时不可见，旧数据保留在原处；路径被新目录复用时按目录身份判定冲突并拒绝展示旧库。
- 收藏按项目分区隔离：独立克隆与子模块互不可见，跨项目同名收藏不会互相展示。
- 首版不做数据库，按项目扫描文件并内存筛选（1,000 条读取约 0.1 秒、筛选约 6 毫秒）。
