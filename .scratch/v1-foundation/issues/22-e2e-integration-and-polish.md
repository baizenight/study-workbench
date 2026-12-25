# 22: 端到端整合验收与打磨

**What to build:** 全量走查 spec 所有页面与能力：空状态、错误态、加载态、文案、无模型引导与边界情况；跨票集成回归（主页跳转、待办/计时/白噪音/统计/每日灵感、资料导入→消化→显式引用、附件、绘图与产物、右侧边栏实时刷新、Markdown 编辑、预设/技巧切换、探索骨架、备份与重置）；补充演示数据与运行说明（README：Node 22、安装、启动、测试）；逐条对照 spec 验收并记录结果；修复走查发现的缺陷。

**Blocked by:** 08：白噪音；10：每日灵感；11：主页（控制台）；14：模型驱动的消化（扫描 PDF OCR、图片、音视频）；15：显式引用检索与出处；16：绘图与产物文件；17：右侧边栏与实时文件查看；18：Markdown 编辑与渲染；19：附件、@ 引用与学习档案；20：探索模式骨架与预留接口；21：数据管理与备份

**Status:** done

- [x] 按 spec §1–§5 逐条核对并记录通过/未通过与证据
- [x] 关键用户路径端到端走通，结果记录在案
- [x] 所有单测与类型检查通过；mock 模式下自动化验收可重复执行
- [x] 无阻断级缺陷；主要空状态与错误态齐全
- [x] README 能让新会话/用户按步骤启动与测试
- [x] 验收记录产出（如 `.scratch/v1-foundation/acceptance.md` 或各票 Comments）

## Comments

### 2026-12-25 送审（施工交付，round 1）

- 施工分支：`ticket/22-e2e-integration-and-polish`；提交 `8a3fd1f`（实现 `7ab3c28` + 评审后纯文档微调 `5ae9a17`、`8a3fd1f`）。
- 最终门禁：`pnpm verify` exit 0（172 个测试文件 / 2564 个用例通过、build 成功；提交后再次运行仍 exit 0）；16/16 个 `verify-*.mjs` exit 0；完整 `smoke.mjs` 43/43 exit 0；`smoke-keyring.mjs` ok=true（真实 Windows 凭据管理器）。
- 验收记录：`docs/evidence/ticket-22/README.md`（spec §1–§5 逐条矩阵、跨票关键路径、修复记录、已知限制）与同目录 `verification-summary.json`。README 已按当前实现重写，含全量验收入口、演示数据隔离路径与已知限制；`docs/ui/` 证据与截图已在最终构建刷新。
- 修复：`verify-digest-ui` 旧 LaTeX `textContent` 断言改为同时读取 `aria-label`；`verify-presets-ui` 旧「置顶禁用」断言改为可点击，并增加 mock 轮次编号/聊天请求过滤（不改变 chat-model 既有契约）；`smoke.mjs` 完整模式用本机 mock 模型经真实 AI SDK 对话并在重启前清理；`smoke-keyring.mjs` 用共享 `buildElectronEnv` 剔除 `ELECTRON_RUN_AS_NODE`、补 `onChatStream`/`onWorkspaceFilesChanged` API 键；UI 修复无工作区「占位页面」徽标、整窗 `AppErrorBoundary` 与产物局部渲染兜底、数据位置读取失败假加载态、白噪音加载失败空态；已补回归测试。
- 独立双轴评审：**Spec PASS / Standards PASS**。非阻塞 P2 建议已记录在验收记录 §4 作为 backlog（smoke 清理结果断言、ArtifactPanel 局部 boundary 直接用例、兜底页标题栏窗口控制、presets/skills 夹具 mock 灵感噪音等）。请 PM 复核并 approve。

<!-- workflow-approval: {"Version":1,"Round":1,"Decision":"approved","Ticket":"22","ReviewedHead":"8a3fd1fb3f957f55a60a200e7ac384286efaeecc","ReviewedBase":"30edeeeed5511990368000e50ae1a4ef9b69d8f8","Reviewer":"DeepSeek Harness lead (PM self-review and independent subagent review)","Evidence":"D:\\A资源\\AI智能开发\\review-records\\ticket22-round1-review.md","EvidenceHash":"fcd287dbb20294b30ee00703c1d86a7ec836535048c152c7cfa463ccb523e4c0","SpecDecision":"PASS","StandardsDecision":"PASS","SkipReason":null,"SkipApprovedBy":null,"SkipFollowUp":null,"SkipExpiresUtc":null,"SpecHash":"872602794c1ef4ec2a6479725a1a72a1f4dc574fa91b1b9501172c2ac6ec8e54","ApprovedAtUtc":"2026-12-25T04:22:08.5253469Z"} -->
<!-- workflow-result: {"Version":1,"Ticket":"22","Base":"e46ea0426a83e1fc4f2220c65579ea7eae4158d4","Head":"8a3fd1fb3f957f55a60a200e7ac384286efaeecc","Tree":"0b30526a11837668ff50463dced037b36fd42a27","Extra":[],"Audit":"D:\\A资源\\AI智能开发\\超级备考学习系统\\.git\\workflow-verification\\0b30526a11837668ff50463dced037b36fd42a27-843f01e9-50ed-4af4-8e7a-19aa552f3860.json","MergeCommit":"999f8871a326454bc4db58a07ed11395ad8bba9a","Closed":false,"Status":"PASS","Skip":false,"Reason":"","ApprovedBy":"","FollowUp":"","StartedUtc":"2026-12-25T04:22:19.3078329Z","ReviewedBase":"30edeeeed5511990368000e50ae1a4ef9b69d8f8"} -->
