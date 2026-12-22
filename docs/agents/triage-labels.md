# Triage 标签

各 skill 以五个标准 triage 角色表达状态。本表把这些角色映射到本仓库 issue tracker 实际使用的标签字符串。

| mattpocock/skills 中的角色 | 本仓库 tracker 中的标签 | 含义 |
| --- | --- | --- |
| `needs-triage` | `needs-triage` | 维护者需要评估该 issue |
| `needs-info` | `needs-info` | 等待报告人补充信息 |
| `ready-for-agent` | `ready-for-agent` | 已完整定义，可交给 AFK agent 执行 |
| `ready-for-human` | `ready-for-human` | 需要人来实现 |
| `wontfix` | `wontfix` | 不会处理 |

当 skill 提到某个角色（如“打上 AFK-ready 的 triage 标签”）时，使用本表中对应的标签字符串。

> 分拣标签只回答“这张票能不能做/由谁做”；票据的施工与完成状态（`in-progress`、`in-review`、`needs-rework`、`ready-to-merge`、`done`、`split`）及阶段门禁见 `ticket-lifecycle.md`。不要把 `ready-for-agent` 当作完成态。
