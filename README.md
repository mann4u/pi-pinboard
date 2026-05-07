# pi-pinboard

在 Pi 的长会话里收藏一条决定，几天后在同一仓库的另一个会话中找回它，插入已写了一半的问题。即使原会话已经删除，仍能完成这一流程。

- 收藏独立于原 Pi 会话保存，只有用户主动删除才移除。
- 同一本地 Git 仓库的子目录和关联工作树共享收藏；独立克隆和子模块相互隔离。
- 支持搜索、标签筛选、预览、复制、插入草稿与导出 Markdown。

## 环境

已在以下环境验证（详见 [docs/versions.md](docs/versions.md)）：

- Pi `1.10.0`
- Node.js `v26.15.1`
- Git `2.54.0`
- macOS `27.4`，终端 `xterm-256color`

## 安装

作为本地 Pi 包加载：

```bash
pi install ./             # 在本仓库根目录执行，写入 ~/.pi/agent/settings.json
```

或只在一次运行中试用：

```bash
pi -e ./src/index.ts
```

扩展入口声明在 `package.json` 的 `pi.extensions`，宿主包（`@earendil-works/pi-coding-agent`、`@earendil-works/pi-tui`）只列入 `peerDependencies`，不会重复打包。

## 使用

### 收藏：`/pin`

1. 运行 `/pin`，按最近优先列出当前分支已完成且有正文的助手回复（显示首句、时间和条目编号）。
2. 选择一条回复，再选择「保存完整回复」或「编辑摘录」。编辑摘录会用 `ctx.ui.editor()` 预填正文，改完由你确认；只有去除空白后仍为空才拒绝保存。
3. 可选一个标签：`Decision`、`TODO`、`Question`、`Snippet`，或「无标签」。
4. 确认后落盘为一条独立记录，标题取最终正文的首个非空行。

### 查找与复用：`/pins` 或快捷键

`/pins` 打开当前项目的收藏面板。已经有草稿时，用快捷键打开同一面板（默认 `ctrl+shift+b`，可在 `PI_PINBOARD_SHORTCUT` 指定；与 Pi 内置键位冲突时会自动退到下一个候选并在会话开始时提示）。

面板键位：

| 键 | 作用 |
| --- | --- |
| `↑` `↓` | 移动选择 |
| `/` | 进入关键词输入，`Enter` 完成，`Esc` 返回列表 |
| `Tab` / `Shift+Tab` | 切换标签筛选（全部 → Decision → TODO → Question → Snippet → 无标签） |
| `Enter` | 打开或关闭预览（完整正文、类型、标签、保存时间与可选来源） |
| `c` | 复制选中收藏的正文 |
| `i` | 关闭面板，把正文插入当前光标处（不发送、不切换会话） |
| `d` | 确认后只删除这一条收藏 |
| `e` | 按当前筛选结果导出 Markdown |
| `Ctrl+U` | 在关键词输入中清空关键词 |
| `Esc` / `Ctrl+C` | 在输入中返回列表，在列表中关闭面板 |

筛选规则：关键词对标题和正文做 Unicode NFC 规范化、英文大小写折叠并去除首尾空白，按整段子串匹配；标签与关键词取交集；清空条件后显示包含无标签项在内的全部记录，按收藏时间倒序、编号次序稳定排列。

### 导出 Markdown

导出接收当前项目、关键词和标签，取完整匹配列表而不是屏幕上可见的行。确认前会展示项目名、过滤条件、条数和目标文件；默认目录是 `~/pi-pinboard-exports`（可用 `PI_PINBOARD_EXPORT_DIR` 覆盖），也可以另选目录。确认后会重新读取并比较按序排列的匹配编号，编号变化时重新确认。文件采用不覆盖写入，失败不留下半成品；零匹配时不创建文件。

## 数据位置

默认在 `~/.pi-pinboard/v1/projects/<projectKey>/`，不写入工作树：

```text
~/.pi-pinboard/v1/projects/<projectKey>/
  project.json          项目类型、路径与目录身份信息
  pins/<uuid>.json      一条收藏一个文件
  tmp/                  写入过程中的临时文件
```

详情见 [docs/data-format.md](docs/data-format.md)。

## 卸载

1. `pi remove ./`（或删除 `~/.pi/agent/settings.json` 中的对应条目），扩展即不再加载。
2. 收藏数据仍保留在 `~/.pi-pinboard/`，重新安装后仍可使用。
3. 确认不再需要时，手动删除整个目录即可：`rm -rf ~/.pi-pinboard`。

## 开发

```bash
npm install
npm run typecheck
npm test
node scripts/measure.ts 1000   # 可选：测量千条规模的读写与筛选耗时
```

## 许可证

MIT，见 [LICENSE](LICENSE) 与 [docs/versions.md](docs/versions.md)。
