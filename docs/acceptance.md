# P01–P16 验收记录

验证环境：Pi 1.10.0、Node.js v26.15.1、Git 2.54.0、macOS 27.4、`TERM=xterm-256color`。

自动化用例以 `npm test` 运行（79 项全部通过）；真实终端项通过驱动真实 `pi` 进程的伪终端完成。所有删除演练仅使用临时测试数据。

## 仓库边界与记录完整性

| 编号 | 场景 | 结果 | 证据 |
| --- | --- | --- | --- |
| P01 | 根目录、子目录、关联工作树、同远程独立克隆、子模块 | 通过 | `tests/project.test.ts`：前三者分区键相同，独立克隆与子模块各自不同 |
| P02 | 非 Git 同名目录、Git 命令失败、旧路径被重用 | 通过 | `tests/project.test.ts` 按真实路径区分同名目录；`git rev-parse` 失败/缺失/路径不可读只报错不建库；`tests/store.test.ts` 目录身份变化抛出 `identity-conflict` 且不展示旧记录 |
| P03 | 会话有分叉、工具输出、思考块、空回复 | 通过 | `tests/pi.test.ts`：仅列当前分支已完成且有正文的助手消息，拼接顺序保留 Markdown 与代码，跳过 thinking/toolCall；`tests/commands.test.ts` 校验 `/pin` 只给出两条可选回复（中止的回复被排除） |
| P04 | 同一回复完整保存、摘录、编辑取消、输入全空白 | 通过 | `tests/commands.test.ts`：完整+摘录生成两个独立编号；取消编辑与空白摘录都不落盘；摘录记录文件里不含被删段落，标题取自最终摘录；`tests/pins.test.ts` 校验截断只影响标题 |
| P05 | 删除原会话并重启，在关联工作树重新查找 | 通过 | `tests/commands.test.ts`：保存后新建关联工作树，不带任何原会话分支消息打开面板仍能看到该记录；记录只依赖 `~/.pi-pinboard` 下的独立文件 |
| P06 | 两个进程并发新增各 50 条，另模拟临时写入中断 | 通过 | `tests/store.test.ts`：两个独立 Node 进程各写 50 条后恰有 100 条唯一且完整记录；残留的 `tmp/pin-interrupted.json` 不被列出、不计损坏 |
| P07 | A 保持预览，B 删除全文，A 继续操作再新增另一条 | 通过 | `tests/store.test.ts`：删除只移除目标 UUID，重复删除返回 false，旧句柄 `getPin` 为 undefined 且无法重新创建；`tests/commands.test.ts` 面板删除只减少一条 |
| P08 | 损坏文件、未来版本、只读目录 | 通过 | `tests/store.test.ts`：损坏文件与 `schemaVersion: 9` 单独计数并原样保留（字节不变）；只读目录仍能读取已有记录，新增抛出 `not-writable`；`tests/board.test.ts` 校验面板显示异常数量 |

## 用户操作与导出

| 编号 | 场景 | 结果 | 证据 |
| --- | --- | --- | --- |
| P09 | 带多行草稿打开面板，预览后取消 | 通过 | `tests/commands.test.ts`：多行草稿与光标位置在预览并取消后完全不变，未触发任何粘贴；真实 `pi` 终端中打开面板后按 `Esc`，`AAA BBB` 与中间光标保持原样。面板以 overlay 打开，不会重写编辑器 |
| P10 | 光标位于草稿中间，插入含中文、制表符和 11 行代码的摘录 | 通过 | `tests/commands.test.ts`：插入一次后为「前半段 + 正文 + 后半段」，光标随插入位置平移，未发送；真实 `pi` 终端里 `前半段后半段` 中间插入含中文与 11 行代码的正文，两侧内容保留、未自动提交 |
| P11 | 本机复制长文、远程终端无法确认、模拟复制失败 | 通过 | `tests/pi.test.ts`：本地写入返回 `copied`；`SSH_CONNECTION`/`PI_CLIPBOARD_OSC52=1` 返回 `requested` 并提示到目标位置确认；写入抛错返回 `failed` 且提示仍可插入。本机 `copyToClipboard` 实测写入成功，`pbpaste` 读回正文 |
| P12 | 标题、正文、大小写、无标签、同名跨项目 | 通过 | `tests/pins.test.ts`、`tests/board.test.ts`：关键词按 NFC+大小写折叠匹配标题或正文，标签与关键词取交集，清空条件恢复全部（含无标签），`none` 只筛无标签；跨项目因分区键不同而互不可见（P01） |
| P13 | 28 条中筛出 6 条决策和 2 条快捷键决策，滚动列表后导出 | 通过 | `tests/export.test.ts`：同一查询导出 28、6、2 条且顺序与列表一致；0 条抛出 `empty` 且不建文件；导出用完整匹配列表而非当前可见行（`tests/board.test.ts`） |
| P14 | 导出取消、目标已存在、权限不足、另一窗口同时增删 | 通过 | `tests/export.test.ts`：重名写入 `-2.md` 且原文件字节不变，只读目录失败后目录为空；`recheckIds` 在编号变化（含总数相同）时报告 `changed`；`tests/commands.test.ts` 确认后另一窗口新增记录会重新确认而不是写入 |
| P15 | 打开旧面板后切换或恢复另一仓库的会话 | 通过 | `tests/commands.test.ts`：面板打开期间触发 `session_shutdown` 后按插入，草稿不变、未粘贴；面板每次打开都按当前 `ctx.cwd` 重新解析项目 |
| P16 | 干净安装、重启、卸载、重新安装并加载 1,000 条样本 | 通过 | 见下节 |

## P16 安装与规模实测

1. 干净 agent 目录执行 `pi install <仓库>`，`settings.json` 写入本地包路径；启动真实 `pi` 后 `/pins` 与快捷键 `ctrl+shift+b` 均可用。
2. 卸载 `pi remove` 后数据目录仍有 1,001 个 JSON 文件（1,000 条收藏 + `project.json`）；重新安装后 1,000 条样本仍全部可见。
3. 规模与耗时（本机实测）：
   - 写入 1,000 条：约 5.8–6.1 秒（每条独立临时文件 + fsync + link）。
   - 冷启动读取 1,000 条：约 103 毫秒。
   - 内存筛选 1,000 条：全量约 0.61 毫秒，关键词命中约 6 毫秒。
   - 真实终端：面板显示 `显示 1–12 / 1000`，输入关键词后正常收窄，无可见卡顿。
4. 记录的实际版本：Pi 1.10.0、Node.js v26.15.1、Git 2.54.0、macOS 27.4、`TERM=xterm-256color`（详见 `docs/versions.md`）。

## 结论

16 项验收全部通过，未发现阻止发布的核心场景问题。
