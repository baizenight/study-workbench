# 02: 个人设置与模型配置（BYOK）

**What to build:** 个人页：本地昵称与可选头像（本机保存）；外观亮/暗切换（即时生效、重启保持）；多套模型配置的增删改查（服务商模板：常见厂商 + 自定义 OpenAI 兼容端点；Base URL、API Key、模型名）；测试连接（给出成功/失败与原因）；选择默认模型；API Key 经 `@napi-rs/keyring` 存入 Windows 凭据管理器，不落明文配置、界面不回显完整 Key；关于区（产品名「香香软软小南梁专属可爱学习大集吧」、版本、开源/许可信息）。提供服务商调用适配层与测试用的 mock 提供者。

**Blocked by:** 01：应用骨架与工作区

**Status:** ready-for-agent

- [ ] 模型配置可增删改查：服务商模板、Base URL、API Key、模型名、默认模型
- [ ] 「测试连接」对可用配置返回成功，对错误 Key / 不可达端点返回可读失败原因
- [ ] API Key 保存在 Windows 凭据管理器（`@napi-rs/keyring`）；配置文件、数据目录、日志中无明文 Key；界面不回显完整 Key
- [ ] 可设置默认模型，且默认模型持久化；未配置模型时应用其余部分正常并给出配置引导
- [ ] 昵称/头像本机保存并重启保留
- [ ] 外观切换亮/暗即时生效并重启保持；走设计令牌，无硬编码颜色
- [ ] 关于区显示产品名、版本、许可信息
- [ ] 单测覆盖配置 CRUD、凭据不落明文（使用 mock 凭据存储）

## Comments

- 已完成个人页：本地昵称/头像（`profile.json` + `profile/avatar.*`，≤1 MiB，PNG/JPEG/WebP/GIF 魔数校验）、亮/暗外观（即时生效并持久化）、模型设置（11 个服务商模板 + 自定义 OpenAI 兼容端点、多配置 CRUD、密码框不回显、默认模型、连接测试、删除确认）、关于区（产品名/版本/许可清单）。
- BYOK：API Key 经 `@napi-rs/keyring` 惰性加载写入 Windows 凭据管理器（service `study-workbench`，account `model-api-key:<id>`），`models.json`/数据目录/日志无明文 Key；新增 `src/main/backend/credentials.ts`、`provider-adapter.ts`（OpenAI 兼容 / Anthropic Messages，含超时、状态码映射、不跟随重定向防跨域泄漏 Key）与测试用 `mock-provider.ts`。
- 契约扩展：新增 8 个 IPC 通道（共 15 个，全部走主帧 + 导航白名单发送方校验），`Snapshot` 顶层新增 `profile`/`modelConfigs`/`defaultModelConfigId`，未改动既有 `settings` 结构；`@napi-rs/keyring@2.1.3` 为唯一新增依赖并保持 esbuild external。
- 验证：`pnpm typecheck`、`pnpm test`（10 个测试文件 / 128 个用例，全部通过）、`pnpm build` 通过；真实 Electron 44 主进程 + Windows 凭据管理器实测 set/get/delete 与生产构建界面配置全流程通过（隔离数据目录，探针凭据/临时文件已清理）。独立评审提出的重定向 Key 泄漏、测试连接阻塞队列、头像读取前置校验、持久化失败回滚与过期异步结果等问题均已修复并补回归测试。
- 范围说明：个人页学习统计入口留待 ticket 09、数据管理留待 ticket 21；现有 `provider-adapter.ts` 目前仅实现连接测试，后续对话调用可在同层扩展。
