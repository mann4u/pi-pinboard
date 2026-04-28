# 变更记录

## 1.0.0

首个可用版本，对应验收矩阵 P01–P16。

- `/pin`：按最近优先列出当前分支已完成且有正文的助手回复，支持完整保存或编辑摘录，可选标签 `Decision`、`TODO`、`Question`、`Snippet`。
- `/pins` 与快捷键 `ctrl+shift+b`（可用 `PI_PINBOARD_SHORTCUT` 覆盖，冲突时自动退让）：单一面板支持关键词搜索、标签交集筛选、预览、复制、插入当前光标、单条删除与 Markdown 导出。
- 项目分区以 Git 公共目录为准，子目录与关联工作树共享，独立克隆和子模块隔离；非 Git 目录按真实路径单独成库。
- 每条收藏一个 JSON 文件，临时文件 + 原子发布，支持多进程并发新增、按 UUID 删除、损坏与未来版本隔离、只读目录提示。
- 导出复用当前筛选条件并核对匹配编号，不覆盖已有文件，失败不留半成品。
- 文档：安装使用（README）、数据格式与备份（docs/data-format.md）、版本与许可证（docs/versions.md）、维护与回归范围（docs/maintenance.md）、验收记录（docs/acceptance.md）、两会话演示（docs/demo.md）。
