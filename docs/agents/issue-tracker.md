# Issue tracker：本地 Markdown

本仓库的 issues 与 specs 以 Markdown 文件形式存放在 `.scratch/` 下。

## 约定

- 每个功能一个目录：`.scratch/<feature-slug>/`
- spec 文件：`.scratch/<feature-slug>/spec.md`
- 实现 tickets 一票一文件：`.scratch/<feature-slug>/issues/<NN>-<slug>.md`，从 `01` 开始编号；绝不使用单个合并的 tickets 汇总文件
- triage 状态记录在每个 issue 文件靠顶部的 `Status:` 行（角色字符串见 `triage-labels.md`）
- 评论与对话历史追加到文件底部 `## Comments` 标题下

## 当 skill 说“发布到 issue tracker”时

在 `.scratch/<feature-slug>/` 下新建对应文件（需要时创建目录）。

## 当 skill 说“获取相关 ticket”时

读取引用路径对应的文件。用户通常会直接给出路径或 issue 编号。

## Wayfinding 操作

供 `/wayfinder` 使用。**地图**是一个文件，每张**子票**对应一个文件。

- **地图**：`.scratch/<effort>/map.md`（包含 Notes / Decisions-so-far / Fog 正文）。
- **子票**：`.scratch/<effort>/issues/NN-<slug>.md`，从 `01` 编号，正文写问题。`Type:` 行记录票据类型（`research`/`prototype`/`grilling`/`task`）；`Status:` 行记录 `claimed`/`resolved`。
- **阻塞关系**：靠顶部的 `Blocked by: NN, NN` 行。当它列出的每个文件都是 `resolved` 时，该票解除阻塞。
- **前沿（Frontier）**：扫描 `.scratch/<effort>/issues/` 中处于 open、未阻塞且未认领状态的文件，编号最小者优先。
- **认领（Claim）**：在开始任何工作前，把 `Status:` 设为 `claimed` 并保存。
- **解决（Resolve）**：在 `## Answer` 标题下追加答案，把 `Status:` 设为 `resolved`，然后在 `map.md` 的 `## Decisions so far` 标题下添加一条上下文指针（要点 + 链接）。
