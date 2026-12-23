# 24: 修复陈旧构建产物导致测试误用 digest worker 的假红线

**What to build:** 消除测试 / `pnpm verify` 对 gitignored `dist-electron/main/digest-worker.mjs` 的隐式依赖。当前 `resolveDigestWorkerPath()`（`src/main/backend/digest/worker/client.ts`）在 vitest 进程中会先命中工作区遗留的 `dist-electron/main/digest-worker.mjs`，而 `tests/global-setup.ts` 刚构建的新测试 worker 位于 `node_modules/.cache/study-workbench/digest-worker.mjs` 且排在后面；因此旧构建产物会让 `model-digest` / OCR worker 等无关测试误报失败，且 `pnpm verify` 先 test 后 build 无法自愈。修复为：测试运行显式、确定地使用 globalSetup 新构建的缓存 worker（显式 `workerPath` 注入仍最高优先），真实 Electron 开发/生产运行仍只从 `dist-electron/main/digest-worker.mjs` 加载 worker；补齐可重复回归测试与验证说明。目标：无论工作区是否残留陈旧或损坏的 `dist-electron/main/digest-worker.mjs`，`pnpm test` 与 `pnpm verify` 都能使用新 worker 通过；不依赖人工先删 `dist-electron` 或调整验证顺序。

**Blocked by:** none

**Status:** ready-for-agent

## Testing Decisions

- 先补会失败的回归测试：覆盖“工作区存在陈旧/不可用 `dist-electron` worker，同时 globalSetup 已生成新缓存 worker”的场景，断言 vitest 默认解析/运行时选用新缓存 worker；修复后通过。测试必须可重复、不能依赖本机恰好存在 `dist-electron`，不得写入或污染真实 `dist-electron` 目录（可用临时隔离目录或可注入解析依赖）。
- 覆盖解析优先级与运行边界：显式 `workerPath` > 测试缓存 worker；普通/生产 Node 解析在无测试覆盖时仍优先 `dist-electron/main/digest-worker.mjs`，确认测试缓存与环境变量不会泄漏/误用于真实应用。
- 修复后运行针对性测试与完整 `pnpm verify`；另做一次故障复现验证：临时放入陈旧或损坏的 `dist-electron/main/digest-worker.mjs` 后跑 `pnpm test`（及 `pnpm verify`）应通过，验证后清理/恢复并记录证据。

## Out of Scope

- 不修改 digest 解析器/worker 的解析行为、不修改 OCR/PDF/图片模型测试的业务断言或放宽失败条件；不改 `scripts/build-main.mjs` 的产物路径与依赖打包策略。
- 不改变 `pnpm verify` 的 typecheck → test → build 门禁顺序（优先让测试不依赖 dist 构建产物；若确需调整须在 Comments 说明理由）。
- 不实现 03c 真实模型适配，不改 UI、视觉、资料库或任何票外功能。

## 验收标准

- [ ] vitest 中默认 digest worker 路径确定指向 `tests/global-setup.ts` 刚构建的缓存 worker，不再受 `dist-electron/main/digest-worker.mjs` 是否存在或是否陈旧影响；显式 `workerPath` 仍最高优先
- [ ] 真实应用（生产/`pnpm dev`）仍从 `dist-electron/main/digest-worker.mjs` 加载 worker，不会被测试缓存或测试环境变量污染
- [ ] 新增可重复回归测试覆盖上述场景（旧实现应失败、修复后通过），不依赖本机已有 `dist-electron`，不污染真实构建产物
- [ ] 在放置陈旧/损坏 `dist-electron/main/digest-worker.mjs` 后，`pnpm test` 与 `pnpm verify` 均通过；记录命令结果与清理证据
- [ ] 未修改票文件；工作树干净；commit 带 `(ticket 24)`
