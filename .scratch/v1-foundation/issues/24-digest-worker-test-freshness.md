# 24: 修复陈旧构建产物导致测试误用 digest worker 的假红线

**What to build:** 消除测试 / `pnpm verify` 对 gitignored `dist-electron/main/digest-worker.mjs` 的隐式依赖。当前 `resolveDigestWorkerPath()`（`src/main/backend/digest/worker/client.ts`）在 vitest 进程中会先命中工作区遗留的 `dist-electron/main/digest-worker.mjs`，而 `tests/global-setup.ts` 刚构建的新测试 worker 位于 `node_modules/.cache/study-workbench/digest-worker.mjs` 且排在后面；因此旧构建产物会让 `model-digest` / OCR worker 等无关测试误报失败，且 `pnpm verify` 先 test 后 build 无法自愈。修复为：测试运行显式、确定地使用 globalSetup 新构建的缓存 worker（显式 `workerPath` 注入仍最高优先），真实 Electron 开发/生产运行仍只从 `dist-electron/main/digest-worker.mjs` 加载 worker；补齐可重复回归测试与验证说明。目标：无论工作区是否残留陈旧或损坏的 `dist-electron/main/digest-worker.mjs`，`pnpm test` 与 `pnpm verify` 都能使用新 worker 通过；不依赖人工先删 `dist-electron` 或调整验证顺序。

**Blocked by:** none

**Status:** ready-to-merge

## Testing Decisions

- 先补会失败的回归测试：覆盖“工作区存在陈旧/不可用 `dist-electron` worker，同时 globalSetup 已生成新缓存 worker”的场景，断言 vitest 默认解析/运行时选用新缓存 worker；修复后通过。测试必须可重复、不能依赖本机恰好存在 `dist-electron`，不得写入或污染真实 `dist-electron` 目录（可用临时隔离目录或可注入解析依赖）。
- 覆盖解析优先级与运行边界：显式 `workerPath` > 测试缓存 worker；普通/生产 Node 解析在无测试覆盖时仍优先 `dist-electron/main/digest-worker.mjs`，确认测试缓存与环境变量不会泄漏/误用于真实应用。
- 修复后运行针对性测试与完整 `pnpm verify`；另做一次故障复现验证：临时放入陈旧或损坏的 `dist-electron/main/digest-worker.mjs` 后跑 `pnpm test`（及 `pnpm verify`）应通过，验证后清理/恢复并记录证据。

## Out of Scope

- 不修改 digest 解析器/worker 的解析行为、不修改 OCR/PDF/图片模型测试的业务断言或放宽失败条件；不改 `scripts/build-main.mjs` 的产物路径与依赖打包策略。
- 不改变 `pnpm verify` 的 typecheck → test → build 门禁顺序（优先让测试不依赖 dist 构建产物；若确需调整须在 Comments 说明理由）。
- 不实现 03c 真实模型适配，不改 UI、视觉、资料库或任何票外功能。

## 验收标准

- [x] vitest 中默认 digest worker 路径确定指向 `tests/global-setup.ts` 刚构建的缓存 worker，不再受 `dist-electron/main/digest-worker.mjs` 是否存在或是否陈旧影响；显式 `workerPath` 仍最高优先
- [x] 真实应用（生产/`pnpm dev`）仍从 `dist-electron/main/digest-worker.mjs` 加载 worker，不会被测试缓存或测试环境变量污染
- [x] 新增可重复回归测试覆盖上述场景（旧实现应失败、修复后通过），不依赖本机已有 `dist-electron`，不污染真实构建产物
- [x] 在放置陈旧/损坏 `dist-electron/main/digest-worker.mjs` 后，`pnpm test` 与 `pnpm verify` 均通过；记录命令结果与清理证据
- [x] 未修改票文件；工作树干净；commit 带 `(ticket 24)`

## Comments

- 2026-12-23 审核（PM，固定基点 `master...ticket/24-digest-worker-test-freshness`，commit `4a0f6ed`）：
  - **Spec 轴：通过（PM 独立复现验证证据后）**。分支已实现 `resolveDigestWorkerPathWithContext` 测试上下文优先使用 globalSetup 构建的缓存 worker、显式 `workerPath` 最高优先、生产/开发上下文仍仅解析 `dist-electron/main/digest-worker.mjs`；新增回归测试覆盖解析优先级、隔离临时目录与真实运行 worker。施工提交本身未附验证记录，PM 已独立复现并记录如下：
    - 完整验证：`pnpm verify`（Node 22）通过 — typecheck 通过；94 files / 1096 tests 通过；build 通过。
    - 陈旧产物复现：将 gitignored `dist-electron/main/digest-worker.mjs` 替换为 51 字节 `throw new Error('STALE DIST WORKER SENTINEL');` 后执行 `pnpm test`，94 files / 1096 tests 通过（不再误报 `model-digest`/OCR 失败）。
    - 损坏产物 + 完整门禁复现：再次写入同一 51 字节陈旧 worker 后执行 `pnpm verify`，退出码 0，94 files / 1096 tests 通过，build 重建并将 `dist-electron/main/digest-worker.mjs` 恢复为 108226 字节；工作树无 tracked 改动，无真实 `dist-electron` 污染。
  - **Standards 轴：通过**。无硬性规范违规，无安全/生命周期 P1；实现收敛于统一的路径上下文解析。非阻塞记录（P2 backlog，不进入本轮返工）：
    1. `DigestWorkerPathContext.fileExists` 未在测试中以 fake 注入，仅使用真实 `existsSync`。
    2. worker 相对路径常量在 `client.ts`、`tests/helpers/digest-worker-build.ts` 与 `scripts/build-main.mjs` 各维护一份，后续可集中。
    3. 测试中的 `process.chdir` 依赖 forks pool；若未来切 threads 需改注入 cwd。
    4. vitest 编译常量直接注入生产模块（已有 `typeof` 守卫与注释），可选补一个构建产物级回归测试。
    5. 已移除 `STUDY_DIGEST_WORKER_PATH` 环境变量覆盖；仓库内无脚本/文档依赖，行为符合本票“生产/开发仅从 dist-electron 加载”的边界，在此备案。
  - **结论：通过，待合并。**
