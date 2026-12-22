# 23: 架构 prefactor：共享 fs-store 内核与统一退出协调

**What to build:** 按 `docs/agents/workflow-review-2026-12-22.md` P1-3 / §5.4 的建议，在 03b/03c 与后续并行票继续叠加之前收敛主进程基础设施：抽取可复用的本地 JSON 文件存储内核（统一原子写临时文件命名策略、同目录 rename、损坏备份轮转、读取容错、串行写队列与并发保护），并迁移 `workbench-store.ts`、`timer-store.ts` 与资料库存储中的重复实现到该内核；收敛主进程退出/关窗协调职责（统一 `ShutdownCoordinator` 接线，清理各领域独立补充的监听/兜底逻辑重复，保持计时关窗握手与 `before-quit` 清理顺序及超时语义不回归）；把共享边界与扩展规则写入 ADR（`docs/adr/`）。目标是减少后续票对同一批共享文件的重复补丁与语义漂移，不改变现有用户可见功能、IPC 契约与数据文件路径/兼容性。

**Blocked by:** 03a：对话线程与 AgentRuntime 最小闭环（用户确认在 03a 后插入本票，再开 03b/03c）

**Status:** ready-for-agent

## Testing Decisions

- 先补/保留现有 01/02/06/07/12 的存储一致性、损坏备份、写入失败回滚与退出协调回归测试，再迁移实现；每个迁移切片保持既有测试全绿并补充内核自身的单元测试（原子写失败、备份唯一性、读取 EACCES/EBUSY 不当成空文件、串行队列、崩溃残留临时文件清理等）。
- 用故障注入测试验证统一退出/关窗路径：清理任务超时隔离、单次执行/防重入、关窗确认与超时兜底顺序、计时暂停落盘与资料库 dispose 均不回归。
- 契约只增不改；不新增重复监听器、不改变已有 IPC 通道/字段与 `threads/threads.json` 等数据格式；`pnpm verify` 与真机 smoke 通过。
- 交付前做两轴 self-review（Spec：逐条对照本票与既有回归；Standards：删除重复实现、检查是否形成深模块而非新上帝类）。

## Out of Scope

- 不拆 `contract.ts` 为多文件、不拆 `workbench-store`/`timer-store`/`TimerContext` 为多 facade（作为后续独立 prefactor 票，按同一报告方向另立）；本票只做共享 fs-store 内核 + 统一退出协调 + ADR。
- 不修改任何页面视觉/布局、不实现 03b/03c 对话功能、不改动用户可见行为或数据 schema。
- 不处理全局 OpenCode 配置/凭据轮换（用户自行处理，见 `docs/agents/workflow-improvements.md` WF-USER-01）。

## 验收标准

- [ ] 新增共享 fs-store 内核（命名清晰、接口小而深），统一原子写、临时文件命名/清理、损坏备份、读取错误处理与串行写队列，并有独立单元测试
- [ ] `workbench-store.ts`、`timer-store.ts` 与资料库存储重复的原子写/备份/恢复实现迁移到共享内核；不再新增重复副本，既有数据文件路径与格式保持兼容
- [ ] 主进程退出与关窗协调收敛为单一清晰接线（复用的 shutdown coordinator），删除/合并重复监听补丁；计时关窗握手、`before-quit` 清理、超时与兜底语义及既有测试不回归
- [ ] 新增 ADR 记录共享 fs-store 边界、退出协调协议与后续票扩展规则
- [ ] 既有 01/02/06/07/12 功能回归全部通过；`pnpm verify` 通过、真机 smoke 通过（附证据到 Comments/交付报告）
- [ ] 未修改票文件；工作树干净；commit 带 `(ticket 23)`

## Comments
