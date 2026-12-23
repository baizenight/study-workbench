# 08: 白噪音

**What to build:** 计时器内置白噪音：软件本身只做白噪音音频的播放与导入，**不内置、不合成任何白噪音音频**，音频文件由用户自行导入（常见本地音频格式，以 Electron/Chromium 实际可解码为准）。用户可通过文件选择（可支持拖拽）导入本地音频，导入后保存到本机应用数据目录（不写任意路径，校验格式/可解码性/大小上限，失败给出可读原因），重启后列表保留并可删除/管理；列表可包含多个导入音频并切换播放。支持播放/暂停、音量调节（音量为 0 严格静音）；计时进行中持续播放；切换页面或最小化窗口不中断；完全离线可用，不依赖任何网络资源。计时页可操作白噪音（导入、选择、播放/暂停、音量、删除/空态引导）；主页计时卡如提供入口可复用控制器。

**Blocked by:** 07：计时器与科目

**Status:** done

- [x] 软件不内置、不合成白噪音音频；白噪音来源仅为用户导入的本地音频文件；无导入时展示清晰空态与导入引导
- [x] 可导入本地音频文件并出现在列表、切换播放；非法格式/解码失败/读取失败显示可读原因且不影响已有列表；重启后导入列表仍保留
- [x] 播放/暂停、音量调节可用，音量为 0 严格静音
- [x] 白噪音可与计时器同时运行；切换页面与最小化窗口时播放不中断
- [x] 计时页可操作白噪音（导入、选择、播放/暂停、音量、删除或等价的清晰入口）
- [x] 不依赖网络资源；导入/删除文件仅限应用数据目录与合法边界，不越权读写任意路径
- [x] 满足 `docs/agents/review-standards.md` 的审核标准：模块小而深、无屎山/频繁补丁、共享音频基建、测试聚焦可维护、README 同步、真机证据齐全

## Comments

- 2026-12-22 **需求更正（甲方）**：软件本身只做白噪音的播放和导入，音频文件由用户自己导入；不内置/不合成任何音频。此前基于“程序化合成 6 种噪音”的实现方向作废。`spec.md` 的白噪音口径已同步更正。
- 2026-12-22 PM 审核结论（基于旧实现 `ticket/08-white-noise` @ `fa2ccb7`，按 `docs/agents/review-standards.md`）：**需返工**。Spec 轴旧验收项虽有实现，但产品口径已更正，必须按新需求重做；Standards 轴亦存在 § 块职责过重（556 行 engine 混合合成算法与音频图）、与 `chime.ts` 重复 Web Audio 辅助逻辑、UI 失败假播放、运行中 AudioContext 挂起无恢复、巨型测试（1199+653 行）与 fake 重复/死代码、投机性 API、README 未同步、缺真机证据等问题。返工要求：
  1. **整体改为用户导入型白噪音**：删除旧程序化合成实现（PRNG/粉棕噪声/`fillNoiseChannel`/6 个合成预设及相关文案与测试），实现本地音频导入 → 保存到应用数据目录 → 列表选择/切换 → 播放/暂停/音量/删除/失败提示；导入持久化跨重启保留，空态引导导入。若需要新增主进程 IPC/存储：按现有契约动态派生方式最小增量扩展，补齐 preload 方法、发送方与参数校验，不写死通道数，不重复实现已有原子写/备份内核，不越权读写任意路径。
  2. **结构与共享基建**：新模块保持小而深、职责单一，不新建 >500 行混合职责模块；把与 `src/renderer/timer/chime.ts` 逐行重复的 Web Audio 构造函数解析/safe resume/swallow 抽到共享模块（如 `src/renderer/audio/web-audio.ts`）供两处复用；删除未使用的注入 seam（如 `WhiteNoiseProviderProps.engine`）与仅测试探针使用的多余 API，收敛 state/ref 手工双写、冗余 try/catch 与 `stop()+dispose()` 重复。
  3. **失败与资源生命周期**：导入/解码/播放失败必须可读可重试，绝不出现界面显示“播放中”但实际无声的假播放（引擎需返回可判定结果或等价契约）；AudioContext 在系统睡眠/设备切换挂起后可恢复；暂停/停止/切换音频/删除当前音频/卸载时正确停止并释放 source/filter/gain/对象 URL/监听器，暂停后避免空 AudioContext 长期空转（suspend 或等效），注意切换时不要引入 suspend/resume 竞态。
  4. **测试重构**：删除合成相关测试；抽取共享 `tests/helpers/fake-web-audio.ts`（与 `chime.test.ts` 共用，删除未使用 fake API，如 FakeOscillatorNode/panner/compressor/convolver 等死代码）；测试按行为拆分、避免 1000+ 行巨型文件与源码正则自证，覆盖导入成功/失败/格式与大小校验、列表选择切换、播放/暂停、音量 0/中间值/100、删除、持久化跨重启、切页/隐藏保持、计时并发、离线无网络、失败态与清理/恢复。
  5. **README 同步**：更新白噪音相关描述（用户导入而非内置/合成）、目录树、测试覆盖说明与过时的“白噪音尚未实现”占位声明；不缓存易过期计数，不改其它票状态。
  6. **验证与证据**：返工后 `pnpm verify` 全绿，并补真实 Electron 冒烟/人工听测证据：导入用户自己的音频文件、播放/暂停、音量 0 静音、切页/最小化不中断、与计时器同时运行、删除、重启后列表仍在；结果写入交付报告；commit 带 `(ticket 08)`，不改票文件，不合并 master。

- 2026-12-22 PM 审核（第二轮，基于 `ticket/08-white-noise` @ `86f53e8`，对比 master @ `06ca9ad`，两轴并行子审查 + PM 复核）：**需返工（存在阻塞项）**。已按甲方口径彻底改为用户导入型白噪音，删除程序化合成预设；模块规模受控（store 343、controller 436、player 367、panel 249、shared 246 行），与 `chime.ts` 共享 `src/renderer/audio/web-audio.ts`；采用 `useSyncExternalStore`；IPC/参数校验与安全边界有基础；`fake-web-audio` 共享 fake 且测试无 1000+ 行巨型文件，覆盖导入/失败类型/大小校验/播放暂停/音量 0/删除/持久化/切页/计时并发/清理；`pnpm verify` 通过（53 文件 670 用例 + build）；有 Electron 冒烟截图 17 张。阻塞项：
  1. **P1 存储边界与原子性 `SafeStoreFs` 使用不足**：`white-noise-store.ts:53-59` 目录校验/创建未使用 `lstat` 防符号链接/junction、未用 `realpath` 校验；`white-noise/` 可能被 symlink/junction 绕过边界。应复用 `safe-fs.ts` 的 `SafeStoreFs`（ensureRootSafe / ensureSafeChildDir / resolveSafePath），`stat` 非普通文件/目录时拒绝，`readFile` 前安全校验；`isolateCorruptManifest`（:81-95）依赖 `fs.rename`，需处理 POSIX 覆盖/Windows EPERM（重试次数不足）；:105-126 写入/临时文件替换的原子性、`wx` 独占创建、目标已存在/目录替换、symlink/junction 防护需补齐并加测试。
  2. **P1 播放失败假播放/恢复**：`controller.ts:390-398` 的 `retry()` 只清 `loadFailed` 而不重新加载；`play()` 失败路径与状态更新（:303-312、:362-366）可能留下 `isPlaying:true`，界面显示播放中但实际无声；`WhiteNoisePanel.tsx:87-106` 错误态缺少可读原因/可重试入口。要求失败后可判定、`isPlaying` 为 false、`role=alert` 可读错误且可重试；AudioContext 关闭/挂起/设备切换后可恢复。
  3. **P2 结构与资源生命周期**：(a) `player.ts:104-111,136-152,210-213` 未妥善处理 AudioContext 已 closed 与每次播放重新创建/恢复，需 suspend/resume 竞态保护与重建；(b) `commit selectedId` 时提前设 `isPlaying:true` 导致失败假播放，应等真实播放成功或使用 loading/starting 状态并在界面反馈；(c) 主进程 IPC 与渲染层重复读取/解码（`controller.ts:204-220`、`player.ts:66`），`decodedByTrackId` 缓存 PCM 可能造成大文件内存与 IPC 拷贝压力；(d) 对象 URL/事件监听器/解码缓存的清理与 GC（与 ticket 23 协调）；(e) 错误/状态提示 `role="alert"/"status"` 与可访问性、`reload` 公开 API、`stop()` 逻辑、`timer.css` 样式。
  4. **P2 文档与测试精度**：`README.md:149-150` 对 `readWhiteNoiseAudio` 说明、`:423` JSON、`:429` 校验说明需与实现一致；`id/name/mimeType/bytes` 字段校验需精确；真机/听测证据中 `audibleListening: false` 须如实标注；补 closed context/失败恢复/alert/status 测试。
  - 返工范围以上述阻塞项为准；commit 带 `(ticket 08)`，不改票文件，不合并 master，完成后 `pnpm verify` 全绿并补 Electron 冒烟证据。
  - （原始记录于 2026-12-22 提交 `4bd8ffc` 时因编码损坏变成 `?`，本条由 PM 于 2026-12-23 按原审核要点与提交历史重构整理，审核结论不变。）

- 2026-12-23 PM 审核（第三轮，基于 `ticket/08-white-noise` @ `b6b5f45`，对比 master @ `f2595b8`，两轴并行子审查 + PM 复核）：**需返工（无架构性 P1，3 项最小定向修复）**。整体已明显收敛：`SafeStoreFs` 已接入并补齐 `lstat`/`realpath`/`stat` 校验、`wx` 独占创建与原子替换/失败清理，新增 `white-noise-recovery.ts` 隔离恢复；`load/play/import/delete` 与 `retry()` 失败态可读可重试，不再假播放；`isPlaying` 仅在真实播放成功后更新，closed AudioContext 可重建，`starting` 防重入，处理 suspend/resume 竞态，LRU 3 缓存与 URL/listener/dispose 清理；错误/状态使用 `role=alert/status`；补充 symlink/junction 拒绝、格式/200MB 上限、删除/失败恢复/closed context/重启持久化测试；截图 1512×1400，`audibleListening: false` 如实标注；`pnpm verify` 通过（57 文件 730 用例 + build）；Spec 验收项满足，无 scope creep。需做 3 项最小定向修复：
  1. **恢复隔离与目录协调**：`white-noise-store.ts:195-217` 与 `loadTracks` / `openWhiteNoiseStore:314-315`、`reconcileAudioDirectory:228-250` 对残留 `*.tmp`、`recovered-*` 目录、缺失/损坏 manifest、孤儿音频 files/非法条目/目录/symlink/junction 的协调与清理不够完整；需引入清晰恢复模块/目录隔离策略，确保异常目录不阻塞正常列表加载，且不误删用户文件、不越权清理。
  2. **真机证据严谨性**：`scripts/verify-white-noise.mjs:751-793` 与 evidence JSON 中最小化/恢复、计时器推进等断言需以真实时序数据呈现，不能仅凭截图推断；至少记录 `nativeMinimized`、`timerBefore`、`timerAfter`、`timerAdvanced`，并如实保留 `audibleListening: false`。
  3. **测试与文档精度**：拆分共享 `tests/shared/white-noise.test.ts`（控制在合理规模），去除源码正则/HTML 关键字自证式断言，补 50MB/200MB/50 首曲目、音量 0 等边界与恢复/失败清理测试；`README.md:451,459,519,549` 同步说明与旧占位清理。
  - 非阻塞 backlog（P2）：`white-noise-evidence.json` 字段/时间戳一致性、`fake-web-audio.ts:76-78` 未使用 fake API 精简、大文件 PCM/IPC 优化、panel `starting` 时 toggle 禁用、`player.stop/pause` 幂等、`safe-fs` 错误文案、`timer.css` 样式细节、verify 脚本辅助函数整理。
  - 返工范围仅上述 3 项定向修复；commit 带 `(ticket 08)`，不改票文件，不合并 master，完成后 `pnpm verify` 全绿并更新证据。
  - （原始记录于 2026-12-23 提交 `4bd8ffc` 时因编码损坏变成 `?`，本条由 PM 于 2026-12-23 按提交信息与审核要点重构整理，审核结论与范围不变。）

- 2026-12-23 PM 审核（最终轮，基于 `ticket/08-white-noise` @ `5c317e4`，对比 master @ `daa6bac`，Standards 轴 + Spec 轴并行子审查 + PM 复核）：**通过（无阻塞项，ready-to-merge）**。上轮 3 项定向修复已完成：新增独立 `white-noise-recovery.ts`（约 280 行）负责残留/损坏目录隔离、恢复与安全清理，`SafeStoreFs` `wx` 独占与原子替换保持，`recovered-<...>/` 隔离不阻塞正常加载，处理 `*.tmp`、`recovered-*`、目录/symlink/junction/非法条目并补测试；`scripts/verify-white-noise.mjs` 与 evidence 补齐真实时序 `nativeMinimized:true, timerBefore:00:03, timerAfter:00:06, timerAdvanced:true`，`audibleListening:false` 如实标注；新增共享 `tests/shared/white-noise.test.ts`（383 行），去除源码正则/HTML 自证断言，补 50MB/200MB/50 首、音量 0 与恢复/失败清理测试；README/旧占位同步。`pnpm verify` 通过（typecheck + 72 文件 884 用例 + build）。两轴均通过，未修改票文件、无 scope creep、无硬编码颜色、未改锁定依赖。遗留非阻塞 backlog：`console.warn` 与 UI 提示分级、verify `note` 辅助字段、`recovered-*` 目录生命周期/清理策略、`LibraryFileOperation` 复用的进一步收敛、极长列表/大文件性能优化等，均不阻塞合并。验收项全部勾选，状态置为 `ready-to-merge`，随后经 `finish` 门禁合并并关闭。
  - （原始记录于 2026-12-23 提交 `4e290c0` 时因编码损坏变成 `?`，本条由 PM 于 2026-12-23 按提交历史、验证记录与最终实现重构整理，结论不变。）
