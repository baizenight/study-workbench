# 23: 架构 prefactor：共享 fs-store 内核与统一退出协调

**What to build:** 按 `docs/agents/workflow-review-2026-12-22.md` P1-3 / §5.4 的建议，在 03b/03c 与后续并行票继续叠加之前收敛主进程基础设施：抽取可复用的本地 JSON 文件存储内核（统一原子写临时文件命名策略、同目录 rename、损坏备份轮转、读取容错、串行写队列与并发保护），并迁移 `workbench-store.ts`、`timer-store.ts` 与资料库存储中的重复实现到该内核；收敛主进程退出/关窗协调职责（统一 `ShutdownCoordinator` 接线，清理各领域独立补充的监听/兜底逻辑重复，保持计时关窗握手与 `before-quit` 清理顺序及超时语义不回归）；把共享边界与扩展规则写入 ADR（`docs/adr/`）。目标是减少后续票对同一批共享文件的重复补丁与语义漂移，不改变现有用户可见功能、IPC 契约与数据文件路径/兼容性。

**Blocked by:** 03a：对话线程与 AgentRuntime 最小闭环（用户确认在 03a 后插入本票，再开 03b/03c）

**Status:** ready-to-merge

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

- [x] 新增共享 fs-store 内核（命名清晰、接口小而深），统一原子写、临时文件命名/清理、损坏备份、读取错误处理与串行写队列，并有独立单元测试
- [x] `workbench-store.ts`、`timer-store.ts` 与资料库存储重复的原子写/备份/恢复实现迁移到共享内核；不再新增重复副本，既有数据文件路径与格式保持兼容
- [x] 主进程退出与关窗协调收敛为单一清晰接线（复用的 shutdown coordinator），删除/合并重复监听补丁；计时关窗握手、`before-quit` 清理、超时与兜底语义及既有测试不回归
- [x] 新增 ADR 记录共享 fs-store 边界、退出协调协议与后续票扩展规则
- [x] 既有 01/02/06/07/12 功能回归全部通过；`pnpm verify` 通过、真机 smoke 通过（附证据到 Comments/交付报告）
- [x] 未修改票文件；工作树干净；commit 带 `(ticket 23)`

## Comments

- 2026-12-23 PM 复审（基于 `ticket/23-prefactor-fs-store-and-shutdown` @ `f47136d`，基线 master `1e0ff35`；Spec 轴与 Standards 轴只读子审查 + PM 复跑）：**通过**。两轴均无阻塞项：
  - **Spec 轴（初判仅缺真机 smoke 证据，PM 已补跑）**：6 条验收项均满足。`fs-store.ts` 抽取原子写/临时文件命名与清理/读取容错（仅 ENOENT 缺失、SyntaxError 损坏，EACCES/EBUSY 向上抛）/唯一备份轮转/`SerialQueue` 串行队列；`workbench-store.ts`、`timer-store.ts`、`library-store.ts`、`library-recovery.ts`、`safe-fs.ts`、`thread-repository.ts`、`white-noise-*` 重复实现已迁移，原有备份命名与轮转次数（100/1000）保持兼容，`fs-utils.ts` 保留为薄重导出兼容层；`shutdown-coordinator.ts` 只保留一个 `before-quit` 与一个 `window-all-closed` 监听，统一登记 library/chat/white-noise 清理任务，`main.ts` 删除重复监听与守卫，保留计时关窗握手、单次执行、超时隔离与兜底且覆盖旧/新窗口句柄；ADR `docs/adr/0003-fs-store-and-shutdown-coordinator.md` 记录 fs-store 边界、不 fsync 取舍、兼容层、退出协议与扩展规则。`contract.ts`、IPC 通道与数据文件格式未改动，未实现 03b/03c 或改视觉布局。
  - **验证证据**：PM 在工作树运行 `pnpm verify` 通过（typecheck + 全量测试 1047 项 + build 全部成功）；PM 运行真实 Electron 冒烟 `node scripts/smoke.mjs --skip-build --json` 通过：`ok: true`，42 项检查全部通过（生产 CSP、`window.workbench` 52 个 API 键精确匹配、主题切换与重载无闪回、亮色重启首帧时间线仅 `['light']`、工作区 CRUD/模式隔离/安全拒绝、对话线程创建/流式回答/`threads.json` 持久化、无未处理异常/console 错误/网络错误；四张 1512×982 截图生成且与分支内已有截图一致、工作树保持干净；`durationMs: 7965`，临时数据目录已清理）。分支未改票文件，工作树干净，commit `f47136d` 带 `(ticket 23)`。
  - **Standards 轴：通过**。内核小而深（247 行）无业务语义；迁移真实去重，未保留两套原子写/备份/队列；兼容层无逻辑；`safe-fs` 安全边界与 `beforeOperation`/逐级 `lstat`/`realpath` 未降低；退出协调仅一个监听并复用既有单次执行/超时隔离；新增测试 `fs-store.test.ts`（13 项）与 `app-shutdown-coordinator.test.ts`（9 项）覆盖原子写回滚、备份轮转、EACCES/EBUSY、队列失败隔离、临时文件清理、单监听、超时、关窗防重入/迟到确认/旧句柄释放及计时/资料库回归，无白盒强绑定。
  - **非阻塞 backlog（P2）**：`shutdown-coordinator.ts:92-94` 的 `handleBeforeQuit` 可改为仅测试走 `fake.emitBeforeQuit()`，避免公共入口误用；协调器缺少 `dispose()` 且应注明每 `app` 单实例；`handleWindowClose` 无活动握手时仍无条件 `preventDefault()` 属防御性改进；`library-recovery` 临时文件清理改为大小写不敏感（ADR 已记录，风险低）；`shutdown.ts:1-16` 旧注释与无关 `registerShutdownTask` 可后续清理；`safe-fs.ts:9` 的 `SerialQueue` 导出与 `fs-utils.ts` 兼容桶待 ticket 14 合并并迁移旧导入后再删除；`safe-fs.ts:271-282` 的 `basePath` 在提供 `resolveAttemptPath` 时可改为可选。
