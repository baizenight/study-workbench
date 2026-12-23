# 20: 探索模式骨架与预留接口

**What to build:** 探索模式：与备考相同布局的工作界面骨架 + 「探索模式 · 即将上线」空状态；v1 不提供可用对话、预设或策略；探索模式的工作区列表与备考完全分开；后端预留模式、预设与对话执行接口，后续启用探索模式时无需重做界面；侧边栏模式切换可正常切换两套工作区与界面。

**Blocked by:** 01：应用骨架与工作区；03a：对话线程与 AgentRuntime 最小闭环；03b：工作界面渲染与布局骨架；03c：真实运行时与模型切换

**Status:** ready-to-merge

- [x] 切到探索模式显示对应的探索工作区列表与空状态界面，布局与备考一致（含右栏壳）
- [x] 探索模式不能发起可用对话、预设或策略
- [x] 可在探索模式新建、切换、重命名、删除工作区，不影响备考数据
- [x] 运行时/模式接口有清晰扩展点与单测（如注册新模式的预设与执行器），不把备考逻辑写死

## Comments

### 2026-12-23 PM 验收记录（通过）

**结论：Spec 轴与 Standards 轴均通过，无阻塞返工项，允许合并。**

#### Spec 轴

1. 探索工作区列表与空状态、布局含右栏壳：`src/renderer/pages/WorkspacePage.tsx` 统一复用工作台顶栏/中栏/右栏结构，探索态显示「探索模式 · 即将上线」/「探索模式暂无工作区」，右栏占位壳可折叠展开；`tests/renderer/chat-workspace.test.tsx` 与真机截图 `exploration-empty-dark-1512x982.png`、`exploration-workspace-light-1512x982.png` 可复核。
2. 探索模式不可发起可用对话/预设/策略：`src/main/backend/chat-service.ts` 的 `resolveScope` 通过 `modeRuntime.requireChat` 在任何线程/运行操作前拒绝探索模式；`tests/backend/mode-runtime.test.ts` 覆盖 9 类对话操作全部拒绝且不读写仓库、不调用执行器；真机 preload/IPC 9 项请求全部被拒且未写入线程数据；探索界面无输入框、发送、预设、模型、附件或策略控件。
3. 探索工作区 CRUD 与数据隔离：`tests/renderer/workspace-and-theme.test.tsx` 覆盖新建/切换/重命名/删除探索工作区并保持备考工作区与线程不变；`scripts/verify-exploration-ui.mjs` 真机验收 5/5 检查通过（含删空探索工作区后切回备考恢复原工作区与线程）。
4. 模式扩展点：新增 `src/main/backend/mode-runtime.ts`（`ModeRuntimeRegistry`、`ModeDefinition`、`ModeChatRuntime`、`createDefaultModeRegistry`）；`ChatRunManager` 改为按单次运行传入执行器，`ChatService` 按模式解析执行器与基础提示词/预设/技能扩展点；单测覆盖注册全新 `research` 模式、探索模式注入执行器后请求路由与系统提示词拼装、重试仍走所属模式执行器，未把备考逻辑写死。

#### Standards 轴

- 模式能力抽象为独立注册表模块（152 行），接口小且职责单一；`ChatRunManager` 去掉对单例 runtime 的字段依赖，改为运行输入携带执行器，消除多模式串用风险。
- 无新增 IPC 契约变更、无票文件改动、无范围外功能；测试通过公共接口与真机证据验证行为，非自证式测试。
- 独立复核：`pnpm verify` 通过（typecheck + 102 个测试文件 / 1156 条测试 + build）；独立重跑 `node scripts/verify-exploration-ui.mjs --skip-build` 通过（5/5 检查，4 张截图，0 runtime exception / 0 diagnostic error / 0 外部网络请求）。

#### 非阻塞建议（后续票择机处理）

- P3：`ChatService.assembleSystemPrompt` 每次发送/重试都会新建 assembler；当前开销极小，等预设/技巧扩展点变重时可改为按模式缓存。
- P3：探索工作区展开后侧边栏仍显示「新建对话」按钮（点击仅导航、不创建线程）；后续可在探索模式隐藏该入口以减少误导。
- P3：`scripts/verify-exploration-ui.mjs` 约 800 行，沿用现有验收脚本形态；后续增加模式验收用例时可抽到 `scripts/lib/exploration-verify/`。
