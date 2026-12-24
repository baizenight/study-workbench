# 10: 每日灵感

**What to build:** 每日灵感页：调用用户配置的模型生成 3–5 条「专有名词 + 一句话解释」；取材来源为最近 7 天计时记录中出现过的科目，若没有记录则取最近使用过的备考预设；每天首次打开每日灵感页（或主页灵感卡需要展示当日内容）时生成一次并本地缓存；提供「换一批」手动重新生成；未配置可用模型时显示配置引导；生成失败可重试并显示可读原因；不在后台主动生成，不弹通知。

**Blocked by:** 02：个人设置与模型配置（BYOK）；04：预设系统与管理页；07：计时器与科目

**Status:** needs-rework

- [ ] 每天首次打开（或主页需要展示）时生成 3–5 条并缓存；同日再次打开不重复调用模型
- [ ] 「换一批」重新生成并更新缓存
- [ ] 取材规则正确：先取近 7 天计时科目，无记录取最近使用过的备考预设（mock 请求可验证）
- [ ] 未配置模型显示配置引导；生成失败显示原因并可重试
- [ ] 不在后台生成、不通知
- [ ] mock 模型下验证解析、条数边界（3–5）与异常处理

## Comments

### PM 2026-12-23 审核结论：退回返工（needs-rework）

审核对象：分支 `ticket/10-daily-inspiration`，提交 `ce5c5ab`（`ec82eca` + merge `901f7d6`，基于旧 master `7088329`，未同步当前 `master` `ca9a7e6`）。按 `docs/agents/review-standards.md` 完成 Spec 轴与 Standards 轴审查。结论：**Spec 轴通过（无 P1），Standards 轴需要返工（2 项 P1）**，总体退回返工，暂不合并；6 项验收保持未勾选。

**独立验证**

- 在 ticket 10 工作树、Node 22 下运行 `pnpm verify`：**通过（EXITCODE=0）**；`tsc --noEmit` 通过；vitest **113 个测试文件 / 1259 个用例全部通过**；build 通过（记录日志 `t10-verify.log`）。
- 定向复核：Spec 轴子代理运行 `inspiration`/`inspiration.test.tsx`/`ipc-contract` 32 项、`model-digest`/`model-digest-rework`/`provider-adapter` 74 项、preload/model 相关 20 项均通过；Standards 轴子代理运行 inspiration/IPC/design-tokens 44 项与 `pnpm typecheck` 均通过。
- 证据核对：`docs/ui/inspiration-evidence.json` 合法，`ok:true`、11 项 checks 全部通过，mock 请求 6 次、`externalRequests: []`；9 张 PNG 均 1440×900，字节数与 SHA-256 与 README/JSON 一致；目检 `inspiration-home-dark`、`inspiration-error-dark` 与描述相符。真机未独立重放（只读审查）；证据文档已标注未覆盖真实 API Key/真实模型。
- 分支与 master：工作树干净；分支相对自身基点未改 `issues/10-daily-inspiration.md`、其他票文件、`docs/agents/*`、`package.json`/锁文件；commit 带 `(ticket 10)`。注意分支未同步当前 master（含 ticket 16 合并/关闭提交），相对 master 缺少 ticket 16 全部实现文件（属未合并所致，不是本票删除）。

**Spec 轴：通过（6 项验收全部满足，无 P1）**

1. 每日首次打开（主页灵感卡或每日灵感页需要展示）时生成 3–5 条并缓存、同日再次打开不重复调模型：通过。`inspiration-service.ts:173-188,190-191,227-251,274-281`（启动读盘、本地日期命中缓存直接返回、成功后原子写 `inspiration.json`）；`InspirationProvider.tsx:45,59,99-104`（仅卡片/页面挂载调 `ensureLoaded`，按日期去重）；`InspirationCard.tsx:14-16`、`InspirationPage.tsx:15-17`；后端 `tests/backend/inspiration.test.ts:435-469`、渲染 `tests/renderer/inspiration.test.tsx:94-154`；真机 `inspiration-evidence.json:37-83,189-216`（首次生成写盘、重载请求 1、重启总请求仍 6）。
2. 「换一批」重新生成并更新缓存：通过。`inspiration-service.ts:284-290,193-251`（refresh 跳过缓存、成功写盘并更新内存）；`InspirationCard.tsx:88-96`、`InspirationPage.tsx:41-49`；`tests/backend/inspiration.test.ts:471-502`、`tests/renderer/inspiration.test.tsx:124-133`；真机请求 2 且缓存更新 `inspiration-evidence.json:84-105`。
3. 取材规则（近 7 天计时科目优先，无记录取最近使用过的备考预设，mock 请求可验证）：通过（边界见 P2-2）。`inspiration-source.ts:21-52`（7 个本地日历日、按最近记录排序去重、当前科目名/已删除后缀）、`:60-107`（扫描 `workspaces/exam/*/threads/threads.json`，按 `updatedAt` 取最新线程，缺失 `presetId` 视为 `builtin-general`）、`:114-141`（优先级与默认回退）；`inspiration-prompt.ts:24-33`（真实带入取材标签与预设说明）；`tests/backend/inspiration.test.ts:93-105,143-240`；真机 mock 提示词 `inspiration-evidence.json:383-462`（默认通用→数学→高等数学计时科目）与 `:499-505`。
4. 未配置模型显示配置引导；生成失败显示可读原因并可重试：通过。`inspiration-runtime.ts:11-36`（`resolveChatModel(null)`，无默认/失效/缺 Key → `needs-model`）；`inspiration-service.ts:198-208`（无模型不请求不写盘）；`InspirationCard.tsx:59-76`、`InspirationPage.tsx:60-87`（配置引导与 `role="alert"` 错误+重试）；`inspiration-model-client.ts:63-118,136-217`（状态码/超时/取消/重定向/非 JSON/空文本映射可读中文原因，不回显响应体与 Key）；`tests/backend/inspiration.test.ts:319-385,504-518,591-657`；`tests/renderer/inspiration.test.tsx:156-186,203-275`；真机无模型引导与 503 保留旧条目再重试成功 `inspiration-evidence.json:14-22,163-188`。
5. 不在后台生成、不通知：通过。`InspirationProvider.tsx:38-126`（Provider 挂载不请求，仅卡片/页面挂载调 `ensureLoaded`）；`src/main/main.ts:191-210`（后端初始化只打开服务/读缓存/注册 dispose，不预热）；`inspiration-service.ts` 无定时器/轮询/Notification；`tests/renderer/inspiration.test.tsx:188-201`（停留个人页 0 调用、无缓存文件）；真机 `inspiration-evidence.json:32-36,486-488`（配置模型后停留在个人页 0 请求无缓存）+ 诊断空数组 `:464-469`。
6. mock 模型下验证解析、条数边界（3–5）与异常处理：通过（文档/测试缺口见且已在 P1-2 要求修正）。`inspiration-parser.ts:27-101`（BOM/代码块/前后说明、数组或 `{items}`、清洗、去重、截断 40/200、>5 截断、<3/空/非法 JSON 可读错误）；`inspiration-model-client.ts:136-245`（OpenAI 兼容/Anthropic、`stream:false`、`redirect:'manual'`、60s 超时、2MB 上限、取消、mock client）；共享 `model-http.ts:237-291` 与 `model-text-extract.ts`；`tests/backend/inspiration.test.ts:49-91,243-391`；真机 mock 6 次请求、外部 0 `inspiration-evidence.json:374-462`。

**范围检查**：分支 `ec82eca` 改动均在票 10 范围内；删除 `SimplePlaceholderPage.tsx`、移除 `home-preview-data.ts` 占位数据为真实页面替换，无残留引用；`digest/model-client.ts` 抽出 `model-text-extract.ts` 属等价共享抽取，相关 digest/provider 测试通过。

**Spec 轴 P2（非阻塞，一并记录）**

1. 合并流程：分支落后当前 master（含 ticket 16），2 个追加式测试文件冲突；需 `git merge master` 保留双方块并重跑验证/证据。
2. 取材边界：`inspiration-source.ts:101-106,124-134` 只检查全局 `updatedAt` 最新一条线程的 `presetId`；若该自定义预设已删除、而更早线程使用有效预设（如数学），返回 `default-preset` 而非更早有效预设，与验证文档 `:8`“取 updatedAt 最新且预设可解析的备考线程”不符。建议按 `updatedAt` 倒序取首个可解析预设，或明确文档并补测试（新线程无效预设+旧线程有效预设）。
3. 解析器说明文字括号脆弱：`inspiration-parser.ts:39-54` 用首个 `[`/最后 `]`、首个 `{`/最后 `}` 切片，说明文字先出现 `[`（如“以下 3 条 [供参考]”）会失败报 `invalid-response`；`tests/backend/inspiration.test.ts:49-91` 未测 BOM 与 40/200 超长截断。建议按候选起点尝试/平衡匹配并补测试。
4. 证据文档/README 夸大单测覆盖：`daily-inspiration-verification.md:29` 与 `README.md:291,622` 声称覆盖超长截断、损坏线程文件、400/403/408、响应过大、取消迟到结果不落盘、dispose 中止、未知版本缓存等，实际测试只覆盖部分；`README.md:284` 称 `InspirationResponse` 始终携带可用空/旧快照，与首次失败 `snapshot:null`（`inspiration-service.ts:155,259`）不符。**（其中“测试覆盖声明与实际不符”已升级为下方 Standards P1-2 阻塞返工，需按 P1-2 处理）**
5. 主页卡片首次生成期间无「取消生成」：`InspirationCard.tsx:83-87` 仅在 `busy && items.length > 0` 显示取消，首次生成（无旧条目）只有状态文案；`InspirationPage.tsx:36-40` 任意 busy 都有取消，与验证文档 `:13` 泛称不完全一致。建议卡片 busy 时均显示取消或澄清文档。

**Standards 轴：需要返工**

总体：`inspiration-*` 后端分层、`model-http`/`model-text-extract` 共享、无硬编码色（`inspiration.css` 引用 23 个令牌均在 `tokens.css` 定义）、无依赖/锁文件变更、测试以行为为主、真机证据与窗口渲染脚本较完整；但存在以下 2 项阻塞。

**P1（阻塞，必须返工）**

- **P1-1｜分支未同步当前 master，合并冲突与集成验证缺失**
  - 分支基于 `901f7d6`，与 master `ca9a7e6` merge-base 为 `901f7d6`，分支缺 ticket 16 全部实现（如 `src/main/backend/artifact-service.ts`、`scripts/lib/drawing-verify/` 不存在）。`git merge-tree --write-tree --messages master HEAD` 报 2 内容冲突：`tests/backend/ipc-contract.test.ts`（`createTestArtifactService` 与 `createTestInspirationService` 相邻）、`tests/helpers/workbench-harness.ts`（`artifactExportPath` 与 `inspirationModelClient/Now/Hooks` 相邻及 restart/dispose 清理）；按一侧覆盖会丢失 ticket 16 或 ticket 10 的测试/服务装配。生产文件 `src/main/main.ts`、`src/preload/api.ts`、`src/shared/contract.ts` 可自动合并（自动合并结果同时保留 Artifact 与 Inspiration 通道/服务块），但当前证据未在包含 ticket 16 的 master 上跑过。`docs/evidence/ticket-10/daily-inspiration-verification.md:18` 写“合并 master（至 7088329）后执行”，实际合并父提交是 `901f7d6`，基线记录也不准确。
  - 影响：不能直接 finish；当前 `pnpm verify` 与 Electron 证据为 ticket 16 合并前快照，未证明合并后通道注册/preload/harness 生命周期/退出清理同时正确。
  - **返工要求**：合并最新 master（至少 `ca9a7e6`）到 `ticket/10-daily-inspiration`；`tests/helpers/workbench-harness.ts` 同时保留 `ArtifactService`/`registerArtifactIpc`/`artifactExportPath`/`artifactExportCalls` 与 `InspirationService`/`registerInspirationIpc`/`inspirationModelClient`/`inspirationNow`/`inspirationHooks` 及 `restart()`/`dispose()` 两者清理；`tests/backend/ipc-contract.test.ts` 同时保留 `createTestArtifactService`、`createTestInspirationService` 与两者注册/清理；合并后重跑 `pnpm typecheck`、完整 `pnpm test`、`pnpm build`/`pnpm verify`、Electron 验收脚本并更新证据文档基线/时间/结果。
- **P1-2｜证据文档与 README 声称的测试覆盖与实际不一致，关键生命周期/竞态未验证**
  - `docs/evidence/ticket-10/daily-inspiration-verification.md:29` 与 `README.md:622` 声称 `tests/backend/inspiration.test.ts` 覆盖：`400/401/403/404/408/429/5xx/3xx`、响应过大；“取消保留旧缓存且迟到结果不落盘”；“dispose 中止在途生成”。实际 `tests/backend/inspiration.test.ts:319-355` 只测 `401/429/500/404/302` 及非法 JSON、错误形状、空内容、缺 Key，没有 `400/403/408/413` 或响应过大测试；`:546-589` 取消测试中 mock 在 `abort` 时立即 reject，没有“忽略 signal、取消后才迟到 resolve，且不得写缓存/覆盖旧缓存”的测试；全文 `dispose()` 调用（`:461,468,501,517,543,588,620,639,656`）都在生成完成后清理阶段，没有挂起中生成被 `dispose()` 中止并等待收尾的测试。`daily-inspiration-verification.md:13` 与 `README.md:622` 声称渲染测试覆盖“刷新失败保留旧内容”，实际 `tests/renderer/inspiration.test.tsx:203-224` 是首次加载失败（无旧内容），`:226-275` 是取消保留旧内容，无“已有内容刷新失败仍显示旧条目+错误+重试”的渲染测试；后端 `:609-620` 只验证服务层条数非法时缓存文件不变。与 `daily-inspiration-verification.md:3`“未实际运行的验证不会标记为通过”直接冲突。
  - 影响：证据可信度下降；取消竞态、dispose 中止、刷新失败保留旧内容缺少回归保护。
  - **返工要求**：优先补真实测试：① 取消时模型客户端忽略 `AbortSignal` 并延迟 resolve，断言取消立即返回取消错误、迟到结果不写盘/不覆盖旧缓存；② 挂起中 `generate` 被 `dispose()` 中止，断言 dispose 等待收尾且无缓存写入；③ 若文档保留 `400/403/408/413` 等声称则补齐断言（或从 README/证据文档删除对应声称）；④ 渲染层补“已有内容时刷新失败仍显示旧条目、错误提示与重试入口”测试；同步修正证据文档第 18 行合并基线及所有与实际不符的描述。

**Standards P2（非阻塞 backlog，本轮不要求完成，可作为返工顺带优化）**

- 架构拆分：`scripts/lib/inspiration-verify/pipeline.mjs:1-841`（842 行）混合上下文/setup/guidance/generation/theme-failure/restart/cleanup/evidence 汇总/编排（主要函数 `:197,221,403,533,639,672,773,815`），超仓库 >500 行混合职责规则，可复用 `preset-verify/context.mjs:178` `waitForJsonFile`、`preset-verify/ui.mjs:247` `waitForFile`，建议拆 `scripts/lib/inspiration-verify/stages/*.mjs`；`tests/backend/inspiration.test.ts:1-668`（668 行）4 个 describe 混合提示词/解析/取材/模型客户端/服务缓存（`:48,:108,:243,:394`），建议按模块拆分。
- 重复实现：`inspiration-model-client.ts:48-130,147-178` 与 `digest/model-client.ts:113-184,275-332` 大量重复（`resolveTimeoutMs`、`validateConfig`、`statusFailure`、`mapHttpFailure`、`parseResponseJson`、Anthropic/OpenAI URL/请求头/请求体构造），`provider-adapter.ts:30,65-95` 也有协议头/超时；安全核心 `model-http.ts`、文本提取已共享，但状态码映射/请求装配仍分叉，建议抽公共请求与错误分类。`inspiration-source.ts:60-107` 直接读取解析 `workspaces/exam/*/threads/threads.json` 重复 `thread-repository.ts:107-120` 存储布局/语义，且每次读全部线程完整状态（含消息），绕过仓库恢复/备份逻辑，建议 repository/ChatService 暴露轻量“最近使用预设”查询或共享路径 helper。`inspiration-source.ts:24-31` 手写本地日历日期窗口，`src/shared/stats.ts:79-95` 有 `shiftDateKey`，可统一日期工具。`inspiration.css:166-185` `.inspiration-cancel` pill 按钮样式与 `app.css:2110-2148` `.inspiration-refresh` 重复。
- 服务并发/状态/缓存：`inspiration-service.ts:260-264` `inFlight` 在异步 IIFE 启动后才赋值，而 `finally` 用 `inFlight?.controller === controller` 清理；若注入的 `resolveModel()`/`resolveSource()` 同步抛出，`finally` 在赋值前执行，随后 `inFlight` 被永久设为已结算 Promise（永久复用旧结果）；生产 resolver 目前 async 暂未触发，但结构脆弱。`:198-222,223-251` `resolveModel`/`resolveSource` 未参与 `raceWithCancellation`；abort 检查只在模型返回后、`writeJsonAtomic` 之前，若取消/dispose 发生在写盘 await 期间，写盘仍成功并 `cache=snapshot` 返回 ready，存在窄窗口；建议写盘提交前后补 abort/disposed 判定或把提交纳入可取消/串行边界并用 `beforeWrite` hook 测试。`:274-290` 跨午夜时前一天生成仍在途会直接返回 `inFlight.promise`，可能把昨天 `dateKey` 快照返回给今天；建议 `inFlight` 记录 `dateKey`，日期变化取消旧生成或启动新日期生成。`:81-108` `parseCachedSnapshot` 只校验字段非空/条数 3–5，未限制 `term`/`explanation` 长度、`source.labels` 数量与长度、`dateKey` 真实日历日（仅正则 `YYYY-MM-DD`），手工修改/损坏缓存可绕过 UI 限制，建议复用 `DAILY_INSPIRATION_*` 上限做读取校验。
- 渲染/可访问性：`InspirationProvider.tsx:46,56` `snapshotRef` 只写不读，死状态应删除或接入逻辑；`InspirationPage.tsx:5` 仅它导入 `inspiration.css`，主页 `InspirationCard.tsx` 未导入，目前依赖 `App.tsx` 静态导入 `InspirationPage` 且 Vite 合并 CSS 才生效，若路由懒加载主页 `.inspiration-guidance`/`.inspiration-status` 会丢样式，建议由 `InspirationCard.tsx` 或公共样式入口显式导入；`InspirationCard.tsx:60-76` 把带链接引导放 `role="status"` 内、重试按钮放 `role="alert"` 内，`InspirationPage.tsx:61-87` 同样把链接/按钮放 live region，建议 live region 只用于文本状态，交互控件放普通区块并补 `aria-busy`；`inspiration-source.ts:80,85,97` 警告拼本地绝对路径，`docs/ui/inspiration-evidence.json` 的 `dataRoot`/`network.requests` 也含本机绝对路径（无 Key），建议相对路径/脱敏；`tests/renderer/inspiration.test.tsx:85` 无意义 `...(options.withModel ? {} : {})` 可清理。

**结论：Spec 轴通过，6 项验收均满足；但 Standards 轴存在 2 项 P1（未同步 master 冲突/缺合并后验证、证据文档夸大与关键生命周期/竞态测试缺失），总体退回返工（needs-rework），暂不合并。请施工会话按 P1-1、P1-2 修复并在分支提交（带 `(ticket 10)`，勿改票据文件），返回后 PM 按两轴复审。**
