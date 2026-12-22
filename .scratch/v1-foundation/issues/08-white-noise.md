# 08: 白噪音

**What to build:** 计时器内置白噪音：至少 4 种本地离线白噪音（如雨声、海浪、森林、篝火、咖啡馆、白噪音等），支持播放/暂停与音量调节；计时进行中可持续播放；切换页面或最小化窗口不中断；完全离线可用，素材来源合法（自制或程序化生成均可）。

**Blocked by:** 07：计时器与科目

**Status:** needs-rework

- [ ] 至少 4 种白噪音可选，离线可播放
- [ ] 播放/暂停、音量调节可用，音量为 0 静音
- [ ] 白噪音可与计时器同时运行；切换页面与最小化窗口时播放不中断
- [ ] 计时页（及主页计时卡如提供入口）可操作白噪音
- [ ] 不依赖网络资源；素材许可清晰或为程序化生成

## Comments

- 2026-12-22 PM 审核（基于 `ticket/08-white-noise` @ `fa2ccb7`，按 `docs/agents/review-standards.md` 的 Spec + Standards 两轴）：**需返工（结构性返工，不是推倒重来）**。Spec 轴：票面 5 条验收项在代码层均已实现（6 种本地程序化白噪音、播放/暂停与音量 0 严格静音、Provider 跨路由存活 + `backgroundThrottling:false`、离线无网络、许可/程序化生成说明齐全），无范围蔓延；`pnpm verify` 复跑 49 文件 591 用例全过、build 通过。Standards 轴阻塞项：
  1. **模块职责拆分与共享音频基建**：`src/renderer/white-noise/engine.ts` 556 行，同时承担噪声样本合成算法（PRNG/粉棕噪声/6 种音色 `fillNoiseChannel`）与 Web Audio 图/生命周期/缓存；按新审核标准“不新建 >500 行混合职责模块”，应重构为职责单一的模块（如 `synth.ts` 放纯合成算法与配置、按场景独立生成器映射替代 137 行 switch，`engine.ts` 保留音频图与生命周期），保持公共接口不变；顺手消除 forest/cafe 脉冲生成的重复形状、`NoiseKind` 与 `WhiteNoiseId` 重复定义以及重复兜底（不要过度抽象）。另：`engine.ts:28,110-144` 与既有 `src/renderer/timer/chime.ts:24-39,71-78` 逐行重复了 `resolveAudioContextCtor` / `swallow` / suspended-resume 逻辑，应抽取共享模块（如 `src/renderer/audio/web-audio.ts`）供二者共用，避免出现第三份 Web Audio 适配副本。
  2. **失败状态假播放**：`WhiteNoiseContext.tsx:90-101` 在调用引擎前就置 `isPlaying=true`，而 `engine.ts:420-501` 对 AudioContext 构造失败、节点创建失败、`source.start` 失败全部静默吞错并返回 void，导致无音频设备/启动失败时界面显示“暂停中/正在播放”却无声且无反馈。要求引擎 `play` 返回可判定的成功/失败（或等价契约），Context 仅在真正开始播放后进入 playing，失败保持非播放态并可重试；补失败路径测试。
  3. **运行中挂起恢复与空转资源**：`resumeIfSuspended` 只在 `play()` 调用；若运行中 AudioContext 因系统睡眠/设备切换进入 suspended，UI 仍显示 playing，且用户再点播放会被 `isPlayingRef` 早退，需先暂停再播放才能恢复。要求监听 `statechange` 或提供等价恢复机制；同时暂停/停止后避免空 AudioContext 长期运行（suspend/等效），注意切场景不要引入 suspend/resume 竞态。
  4. **测试重构**：`tests/renderer/white-noise.test.tsx` 1199 行 + `white-noise-engine.test.ts` 653 行，存在未使用 Fake 节点（如 FakeOscillatorNode、panner/compressor/convolver/waveshaper/delay/analyser/splitter/merger/constantSource、copyTo/FromChannel、suspend）、过度绑定节点数量/checksum/源码正则的断言、以及名为“真实 Web Audio 引擎”实为 FakeAudioContext 的误导性命名；且 FakeAudioContext 已在 `chime.test.ts`、`white-noise-engine.test.ts`、`white-noise.test.tsx` 三处复制。要求抽 `tests/helpers/fake-web-audio.ts` 共享替身并删除未用 API，按行为拆分为聚焦测试（引擎/合成、Provider 与控制器生命周期、计时页集成），去除重复的源码正则扫描与重复覆盖，保留并强化验收级行为断言（播放/暂停、音量 0/中间值/100、切场景、切页与隐藏保持、计时并发、离线无网络、失败态与清理/恢复），不要仅以源码正则自证。
  5. **删减投机性 API/接缝**：`WhiteNoiseProviderProps.engine` 注入 seam 在生产与测试都无调用方；`WhiteNoiseControllerValue` 的 `selectedPreset`、`play`、`pause` 只有测试探针使用，生产 UI 不用。按“接口深而小、拒绝投机性抽象”，删除未使用的注入 seam 与仅测试使用的多余 API（或改为生产确实需要的最小接口），测试改为经公共行为/UI 验证；同时消除 Context 中 state 与三个 ref 手工双写及冗余 `try/catch`/`stop()+dispose()` 重复（可合并到本轮重构）。
  6. **README 同步**：分支未更新 README，`README.md` 仍写“白噪音尚未实现”，目录树与测试覆盖清单也未包含 `renderer/white-noise/*`、`WhiteNoisePanel.tsx` 及白噪音测试。返工时同步更新本票相关的 README 段落（占位声明、架构目录树、测试覆盖说明），不要改其它票状态或缓存易过期计数；若团队决定由 PM 合并前统一回写，也必须列为合并前必须完成项，不得遗留文档漂移。
  7. **真机证据缺口**：现有验收全部基于手写 FakeAudioContext，缺少真实 Electron 出声与最小化持续播放证据。返工后需跑 `pnpm verify`（全绿）并补充真实 Electron 冒烟/人工听测证据：6 种场景可辨、音量 0 静音、切页/最小化不中断、与计时器同时运行、循环接缝无明显爆音；结果写入交付报告。非阻塞建议：若真机听测发现海浪/篝火循环接缝有跳变，可做首尾交叉淡化；播放/停止/音量切换可加短 ramp 防 click/zipper 噪声并实测 48kHz 首次合成延迟；`timer-noise-volume` id 若未来主页复用需避免重复。
