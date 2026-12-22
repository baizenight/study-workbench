# 07: 计时器与科目

**What to build:** 计时页、计时引擎与全局科目表：科目表可新增、重命名、删除（全局共享，仅服务计时与学习统计；无科目时引导新增）；开始计时前必须选定本次学习的科目；三种模式——正计时（开始、暂停/继续、结束）；倒计时（用户设定时长，到 0 时应用内提示并响铃，记录有效时长）；番茄钟（默认 25 分钟专注 / 5 分钟休息，可配置，自动轮转，记录各段专注时长，阶段结束应用内提示并响铃）。计时进行时切换页面或最小化窗口不中断、不丢失；暂停期间不计入有效学习时长。结束时写入一条计时记录（科目、模式、开始时间、结束时间、有效时长、日期）；计时页展示当前与最近记录；为主页计时器卡提供可复用的状态接口。

**Blocked by:** 01：应用骨架与工作区

**Status:** ready-for-agent

## 原功能验收标准

- [ ] 无科目时可新增；未选科目不能开始计时
- [ ] 正计时、倒计时、番茄钟按上述规则运行；倒计时与番茄钟阶段结束时应用内提示并响铃
- [ ] 切换页面或最小化窗口期间计时连续且状态一致，不丢失；暂停期间不计入有效时长
- [ ] 每次结束写入完整记录并持久化；计时页显示当前/最近记录
- [ ] 科目增删改全局共享并持久化；删除有记录的科目后的统计口径行为确定且一致
- [ ] 计时逻辑可加速时钟测试，单测覆盖三种模式与暂停/切页场景

## 返工要求（2026-12-22 复审 + 甲方拍板 + 视觉对齐）

> 在 `ticket/07-timer-and-subjects` 分支继续修，按 TDD 先补红测；不要重写已通过的功能与安全边界；票文件本身不要改，由 PM 回写结果。你的工作树本地票文件是旧版，请以主仓库这份为准（或先 `git merge master`）。

### A. 必须修复的真实缺陷

- [ ] **A1 关闭应用期间不计时、重开不补写（甲方已拍板：按建议改）**
  - 正常关窗/退出时，进行中的计时视为在**退出时刻暂停**并落盘：重开后显示已暂停，累计时长为到退出时刻为止的有效时长，不含关闭期间；关闭期间到期的倒计时/番茄钟不自动结算、不生成补写记录。
  - 异常退出（崩溃/强杀）后重开：不得补写关闭期间记录或自动推进阶段；残留的 running 会话按已持久化状态安全恢复为 paused（可用"最后活跃/心跳时间"兜底），最多保留到最后保存时刻。
  - 应用仍打开时的切页/最小化继续计时不变；番茄钟自动轮转不变。
  - 删除/改写"启动时自动补写到点记录并逐条响铃"的旧行为与旧测试（如"重载时倒计时已过期自动补写""番茄钟多阶段过期一次补齐"）；`advanceTimerSession` 的补完循环加最大轮数/时长上限防护，绝不无限循环或刷海量记录。
  - 实现建议：主进程窗口 `close` 握手通知渲染层暂停并落盘后再关窗；同时给会话加周期性/关键点保存的最后活跃时间兜底异常退出。
- [ ] **A2 `timer.json` 损坏/非法/未知版本先备份再规范化**
  - 载入时校验 `version`（非当前版本按非法处理）；文件不可解析、顶层结构非法、版本不符、或有非法科目/记录/设置/会话被丢弃时：先把原文件内容另存为同目录唯一备份（如 `timer.json.bak-<时间戳>`，不覆盖已有备份），再写规范化后的 `timer.json`；备份失败不得覆盖原文件；文件不存在时不备份。
  - 测试覆盖：损坏 JSON、未知版本、部分非法条目、备份失败。
- [ ] **A3 后端校验补齐（渲染进程不可绕过领域规则）**
  - `commitTimerRecords`：每条记录的 `subjectId` 必须存在于当前科目表（进行中的科目不可删除，新记录不会属于已删除科目）；`date` 必须等于 `startedAt` 的本地日期；`effectiveSeconds * 1000 <= endedAt - startedAt + 1s 容差`，且倒计时/番茄钟记录不超过对应配置时长；非法载荷整体拒绝且不改状态/文件。注意：**载入时的历史记录仍保留已删除科目口径**（不要用同一套存在性校验破坏历史记录与统计）。
  - `validateActiveSession`：按模式校验字段一致性——正计时：countdownMs=pomodoroFocusMs=pomodoroRestMs=0、phase='focus'、round=0；倒计时：countdownMs>0、round=0、phase='focus'；番茄钟：pomodoroFocusMs>0、pomodoroRestMs>0、round≥1、countdownMs=0；`phaseStartedAt >= startedAt`。
  - `updateTimerSettings`：与渲染层规则一致——存在 activeSession 时拒绝修改模式/时长/科目（可读错误，不落盘）；改写原"允许计时中修改"的测试。
  - `sanitizeSubjects` 载入时跳过重名科目（保留先出现的）。
- [ ] **A4 暂停与到点边界竞态**
  - 倒计时/番茄钟到点后、下一次 tick 落盘前（≤250ms）点"暂停"当前会停在 00:00 且状态为已暂停。要求暂停前先 `advanceTimerSession`：若已自然完成则按完成处理（提交记录、提示、响铃、清空会话）；否则提交"已推进并暂停"的会话。用注入时钟构造该边界测试。
- [ ] **A5 测试与文档**
  - timer-store 增加写盘失败注入测试（persist 失败时内存/文件不变、队列可继续）。
  - 更新 README：`timer.json` 位置与结构、计时功能与记录日期口径（记录按 `startedAt` 本地日归档）、IPC 通道数与 preload 表面、测试覆盖说明。
  - 回归：`pnpm typecheck`、`pnpm test`、`pnpm build` 全绿。

### B. 与界面对齐（按 spec §3.3 与 `docs/ui/home.jpg` / `docs/ui/home-light.jpg`）

- [ ] 计时页按示意图视觉语言对齐（暗/亮两套）：
  - 卡片：大圆角、细描边、柔和阴影/玻璃质感；
  - 模式切换改为分段药丸控件（外框药丸 + 选中项渐变高亮）；
  - 表盘：渐变描边进度环（紫 → 粉/暖橙，`--color-accent` → `--color-accent-warm` 方向）、外圈点状/光晕装饰、状态胶囊（绿点 + 文案，如「番茄钟 · 专注中 / 已暂停 / 准备开始」）、大号时间、阶段副标题（「第 N 轮 · 25:00 专注」）、科目药丸（「本次科目 …」）；
  - 主按钮为渐变药丸（含开始/暂停/继续图标），「结束」为描边药丸；
  - 计时页的科目面板、最近记录卡沿用同一套卡片/字号/圆角/令牌语言，亮暗一致。
- [ ] 只做加法式令牌：可在 `tokens.css` 增补亮/暗两套语义令牌（渐变、表面、描边、阴影等），不删除/重命名现有令牌、不硬编码颜色；不重做侧边栏、主页等其它票范围（01 正在整体视觉返工，合并冲突由 PM 处理）。
- [ ] 保留并复用 `TimerControllerValue` / `TimerProvider` 供 11 的主页计时器卡使用，不改契约既有字段（只增不改）。
- [ ] 交付时附暗/亮两张计时页实机截图对照示意图，并说明变更摘要与验证结果。

## 返工要求（2026-12-22 二次复审）

> 在 `ticket/07-timer-and-subjects` 分支继续修（基于 `8a0a044`），按 TDD 先补红测；票文件本身不要改，由 PM 回写结果。**本轮只修下面 C/D 项，不要急着 `git merge master` 或重拍最终截图**；等 PM 通知 01 视觉返工合并后再做 E 项收尾。

### C. 必须修复的真实缺陷（二次复审新发现）

- [ ] **C1 未来时间戳的 paused 会话能通过校验并永久卡死**
  - `validateActiveSession` 目前只校验 `phaseStartedAt >= startedAt`，未校验 `startedAt`/`phaseStartedAt` 不超过当前时间。running 因 `runAnchorMs` 约束被间接限制，但 `status: 'paused'`、`runAnchorMs: null` 且可省略 `lastActiveAtMs` 时没有任何上界。
  - 后果：伪造 paused 会话 `startedAt = phaseStartedAt = 未来时间` 能成功 `saveTimerSession`；`resumeTimerSession` 设 `runAnchorMs = now` 后被「runAnchorMs < phaseStartedAtMs」拒绝，`endTimerSession` 生成 `endedAt(now) < startedAt(未来)` 又被 commit 校验拒绝，恢复不了也结束不了。
  - 要求：对所有 status 统一校验 `startedAtMs <= nowMs + 容差`、`phaseStartedAtMs <= nowMs + 容差`（paused 必须覆盖）；补未来时间戳 paused 会话被拒且内存/文件不变的测试。
- [ ] **C2 stopwatch 的 `accumulatedMs` 无上界**
  - `validateActiveSession` 对正计时 `accumulatedMs` 仅要求非负有限，伪造 paused stopwatch `accumulatedMs = 1e15` 能保存成功；结束时生成超长 `effectiveSeconds` 被 `isWithinElapsedRange` 拒绝 → 卡死。
  - 要求：增加通用约束 `accumulatedMs <= max(0, nowMs - startedAtMs) + 容差`（覆盖全部模式，含 stopwatch，与已有阶段上限校验并存）；补 1e15 与超墙钟时长被拒测试。
- [ ] **C3 关窗超时兜底在 `pauseStore()` 悬挂时永远关不掉窗口**
  - `timer-close.ts` 的 `fallback()` 当前为 `try { await deps.pauseStore(); } catch {} finish();`，只防 reject 不防 hang；若 `pauseStore()` 永不 resolve（例如 timer-store 串行队列被渲染层坏写盘阻塞），`finish()`/窗口销毁永不执行。
  - 要求：给 fallback 的 `pauseStore()` 加独立短超时（如 `Promise.race`），超时或失败也必须 `finish()` 销毁窗口；补「pauseStore 永不 resolve 仍关闭窗口」测试。

### D. 文档与口径清理

- [ ] README 第 3 行完成状态改为准确口径（不要宣称 01/07 已完成；注明 06 已合并、01 正在返工）；当前分支未 merge master，通道/API 计数在合入 06 后按并集更新（合并 06 后为 20 invoke + 1 事件 = 21 方法，最终以 `IPC_CHANNELS` 实际并集为准）；`timer-page-*.png` 标注为旧壳层临时截图、待 01 合入后重拍。
- [ ] `timer-engine.ts` 顶部注释删除「应用重启后追赶」等与 A1「重启不补写」冲突的描述。
- [ ] 回归 `pnpm typecheck`、`pnpm test`、`pnpm build` 全绿，新增测试计入 README。

### E. 暂缓到 01 合并后的第二轮（本轮不要做）

- 不要现在 `git merge master` 解决 6 文件冲突（README、preload/api.ts、App.tsx、SimplePlaceholderPage.tsx、contract.ts、ipc-contract.test.ts），也不要重拍最终计时页截图或对齐尚未稳定的品牌令牌。
- 等 PM 通知 01 合并后再统一处理：Todo+Timer 并集、`SimplePlaceholderPage`、`IPC_CHANNELS`/测试计数、`.timer-*` 重名类（`timer-card`、`timer-controls`、`timer-ring-progress`、`timer-ring-track`、`timer-status-dot` 及 `timer-control-primary`）、`TimerNoticeBanner` 遮挡 01 标题栏窗口按钮、`--timer-*` 映射到 01 品牌令牌与对比度、README 计数、重拍暗/亮计时页截图并检查 960px。
- 非阻塞参考（不挡验收）：SubjectPanel 删除按钮未对当前活动科目禁用；后端 `renameSubject` 仍允许改 activeSubject；心跳写盘失败后的重试频率可加退避；fallback 以超时时刻暂停比首次关闭请求晚最多约 1.5 秒。

## Comments

- 2026-12-22 复审（PM）：功能主干与测试底子好（139 测试全绿、typecheck 通过），但存在真实缺陷：关闭应用期间照算并自动补写记录（甲方拍板按"退出即暂停、不补写"改）、`timer.json` 损坏无备份且不校验版本、后端校验缺口/计时中允许改设置、暂停到点边界竞态、载入不查重名；另需按 §3.3 示意图对齐计时页视觉并更新 README。已写入上方返工要求。
- 2026-12-22 二次复审（PM）：基于 `8a0a044` 核查，上一轮 D1–D3 与 A1–A5/B、非阻塞项均已落地，typecheck 通过、16 文件 187 测试全过、build 通过，未越权改票文件。但发现 3 个残留缺陷：未来时间戳的 paused 会话可保存并导致 resume/end 永久卡死（C1）、stopwatch 的 `accumulatedMs` 无上界可导致结束被拒卡死（C2）、关窗 fallback 的 `pauseStore()` 若悬挂则永不销毁窗口（C3）；另 README 完成状态/计数与 `timer-engine.ts` 注释口径过时。已写入上方 C/D，E 项等 01 合入后第二轮处理。分支仍基于 `ebc52b8`，尚未合并 master。
- 2026-12-22 复审通过（复审报告 + PM 确认）：基于 `2961acd`，C1–C3/D 全部落实；`pnpm typecheck`、`pnpm test`（16 文件 190 用例）、`pnpm build` 通过；未越权改票文件。PM 决定**不要求架构返工**，功能与安全验收通过；E 项（同步 master 解决 6 文件冲突、Todo+Timer 并集与计数、`.timer-*` 类名冲突、TimerNoticeBanner 遮挡标题栏、品牌令牌映射、重拍暗/亮截图及 960px 检查）保留为 01 视觉返工合并后的第二轮收尾，完成后再合入。遗留非阻塞项（活动科目删除按钮 UI 禁用、后端 renameSubject 允许改活动科目、心跳写盘失败退避、fallback 暂停时刻偏晚约 1.5s）记录在案。
- 架构债（PM 记录，不阻塞本次验收，留待整合阶段统一处理，届时不得再新增重复补丁）：`timer-store.ts` 852 行混合 schema/校验/原子 IO/队列/CRUD；`TimerContext.tsx` 732 行混合生命周期/队列/持久化/tick/关窗握手/派生显示；测试文件 2091/1832 行；与 02/12 重复实现原子写/备份工具；退出/关窗生命周期目前由各票自行挂监听。整合阶段方向：拆 timer-schema/validation（不变量函数）、timer-io、facade，拆 TimerContext 为命令/持久化副作用/纯视图，迁移到 12 的共享 fs-store 与统一 shutdown 协调器（把关窗落盘握手注册为任务）。
- 2026-12-22 第二轮收尾复审通过并合并：基于 `5db6f50`（合入 master `a721a5f` 的 01 新壳与 06 待办），E 项落实——契约 `IPC_CHANNELS` 20 invoke + `onAppCloseRequest` = 21 方法并保留 windowControls；main/window-options 同时保留 01 窗口控制、boot theme、startup gate 与 07 关窗握手/`backgroundThrottling:false`；App 保留 01 新壳与 TodoProvider、TimerPage 真实页、`TimerNoticeBanner` 移至标题栏下方不遮挡窗口按钮；`.timer-*` 重名类限定在 `.timer-layout` 下；`--timer-*` 映射到 01 品牌令牌且 design-tokens 测试全绿；README 更新为 36 文件/371 测试与 21 方法口径；暗/亮计时页截图按新壳层重拍（1512×982）。实测 `pnpm typecheck`、`pnpm test`（36 文件 371 用例）、`pnpm build` 通过；真机 smoke 39 checks 全过、`ok=true`、无 warning/error，亮色冷启动首帧自动验证通过（timeline 仅 `light`）。工作树干净、未越权改票文件、与 master 无冲突。非阻塞遗留：960px 计时页缺专门截图/布局断言（媒体断点 900/560）、banner 容器用 inline style 可后续抽 CSS 回归测试；此前的 960px 检查项以现有窗口 minWidth 960 与响应式断点覆盖记录，不作为合并障碍。
