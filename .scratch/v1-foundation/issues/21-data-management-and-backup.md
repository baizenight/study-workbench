# 21: 数据管理与备份

**What to build:** 个人页数据管理区：显示数据与工作区的存储位置、打开文件夹、导出备份（包含工作区、预设、技巧、设置；不含明文 Key）、重置（二次确认）。备份为本地归档文件；重置清空应用数据回到初始状态。仅操作应用数据目录与工作区目录。

**Blocked by:** 04：预设系统与管理页；05：技巧系统与管理页；06：待办；07：计时器与科目；12：资料库基础与源文件操控

**Status:** ready-for-agent

## Testing Decisions

- 先写会失败的后端单测（临时 dataRoot + 临时归档目录，配合 `tests/helpers/temp-dir.ts`、`workbench-harness.ts`）：备份归档包含现有应用数据（`workspaces/` 含 `workspace.json`、`学习档案.md`、`library/`、`artifacts/`、`threads/threads.json`；`presets.json`、`skills.json`、`settings.json`、`todos.json`、`timer.json`、`inspiration.json`、`white-noise.json`、`profile.json`、`profile/`、`models.json` 等），且读回归档可校验结构/清单；准备假的模型 API Key（`InMemoryCredentialStore` 注入哨兵值），断言归档文件字节与归档成员中不出现该明文、不含凭据文件或密钥字段，模型配置本身可保留但不含 Key。覆盖空数据目录导出、导出失败（如目标路径不可写/取消保存）不留下半成品归档。
- 重置测试：确认后清空 dataRoot 下的应用数据与工作区目录并回到初始状态（重新打开 store / `getSnapshot` 得到默认设置、无工作区/无待办/无模型配置等）；验证只删除数据根与工作区根内内容，拒绝符号链接/路径穿越/外部路径；验证重置进行中/已完成后的内存 store 与磁盘一致（重开不读到旧数据、无残留线程/资料库/头像文件）。备份与重置均不得删除系统凭据管理器条目（只操作应用数据目录与工作区目录）。
- 数据管理 IPC/服务测试：沿用 `isTrustedSender` 守卫，校验输入；「打开文件夹」只能打开后端计算出的数据根/工作区路径，不接受渲染进程传入任意路径；保存备份对话框与导出流程可注入 fake（参考 `artifact-ipc` 现有模式）；新增通道同步更新 `tests/backend/ipc-contract.test.ts`、`tests/main/preload-exposure.test.ts` 与 `scripts/smoke.mjs` API 键预期（契约只增不改）。新服务保持小而深，reset 需要处理当前已打开 store/service 的关闭/重开或重载协调，不得留下陈旧内存状态。
- Renderer 测试（`tests/renderer/profile.test.tsx` 或新测试，真实 Providers + fake workbench API）：个人页显示数据/工作区存储位置；点击打开文件夹调用对应 API；导出备份操作的进行中/成功/失败可观察反馈；重置必须经二次确认，取消不调用后端、确认后调用并刷新页面为初始状态；对话框可访问性（role/焦点/键盘 Esc 等按现有 dialog 模式）；不回归其它个人页卡片。
- 交付前运行 `pnpm verify`；在真实 Electron 中验证（至少 temp 数据目录下打开个人页、导出备份并检查归档无明文 Key、重置后回到初始状态），保留亮/暗截图与命令/结果证据；如修改 smoke 预期，附完整 smoke 输出摘要。交付前做 Spec + Standards 两轴 self-review。

## Out of Scope

- 不实现从备份导入/恢复、不实现云端/同步备份；不改变既有数据文件路径、文件名与 schema（保持旧数据兼容）；不修改无关个人页卡片的业务与视觉基线，不重做外观/模型设置/学习统计卡片。
- 不清理或轮换 Windows 凭据管理器中的密钥（`WF-USER-01`/用户自行处理）；不提供任意路径浏览/删除/执行能力，备份与重置仅限计算出的数据根与工作区根；不实现票外的资料库/对话/预设功能改动。
- 不修改票文件；共享契约（`src/shared/contract.ts`、`src/preload/api.ts`、`src/main/main.ts`）只做本票必需的最小增量，不得改/删已有通道与方法签名；若需新增第三方依赖（如归档库）先报告 PM 说明理由，优先使用 Node 内置能力或现有依赖。

- [ ] 显示存储位置并可打开文件夹
- [ ] 导出备份包含工作区、预设、技巧、设置等数据；备份中不含明文 API Key
- [ ] 重置需二次确认；确认后数据清空并回到初始状态
- [ ] 备份/重置只操作应用数据目录与工作区
- [ ] 单测验证备份内容结构与无明文 Key
