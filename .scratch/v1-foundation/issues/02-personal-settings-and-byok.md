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

- 2026-12-22：ticket 02 实现完成（工作树 `02-personal-settings-and-byok`，提交 `bf65678`）。
- 2026-12-22 PM 复审：**需返工**。实测 `pnpm typecheck`、`pnpm test`（10 文件 128 用例）、`pnpm build` 通过；功能与测试覆盖度整体较高，但存在下述阻塞缺陷，详见「返工要求（2026-12-22 复审）」。
- 2026-12-22 复审通过（复审报告 + PM 确认）：基于 `a2f2217`，A1–A9 全部落实；`pnpm typecheck`、`pnpm test`（17 文件 235 用例）、`pnpm build` 通过；`scripts/smoke-keyring.mjs` 真机冒烟 `ok: true`（Electron 44.10.2、20 个方法、keyring set/read/delete、连接测试、数据目录与临时树无明文、正常退出 code 0）。PM 决定**不要求架构返工**，功能与安全验收通过；仅保留 A8 第二段：等 01 视觉返工合并后同步 master，复验新壳层个人页样式并补暗/亮截图，之后合入。非阻塞建议（清除 Key 口径、SSRF DNS/尾点、幂等 deleteSecret、临时文件命名冲突、README 旧壳层描述）记录在案。
- 架构债（PM 记录，不阻塞本次验收，留待整合阶段统一处理，届时不得再新增重复补丁）：`workbench-store.ts` 已 1571 行混合多个领域与 IO；创建/更新/删除配置三处重复 keyring+JSON 补偿策略；URL/IP 校验为手写字符串规则且未做 DNS 解析；与 07/12 各自重复实现原子写/备份工具且临时文件名策略不一致；契约扁平且测试写死通道数导致合并冲突；`personal-settings.test.ts` 2063 行。整合阶段方向：拆 facade + 领域服务与凭据绑定事务、统一 URL 策略与 DNS 校验、迁移到 12 的共享 fs-store 内核、统一退出协调器、契约按领域拆分并动态派生计数。
- 2026-12-22 第二轮收尾复审通过并合并：基于 `4641ad6`（已同步 master `eec7297`，含 01 新壳与 07 计时器），A8 第二段完成——`ProfilePage` 进入 01 新壳与设计令牌并重拍 `docs/ui/profile-dark-1512x982.png` / `profile-light-1512x982.png`，960×640 实测无横向溢出；契约并集为 28 个 `IPC_CHANNELS` invoke + `onAppCloseRequest`（`WorkbenchApi` 29 方法）且测试/smoke 动态校验；Node 22 下 `pnpm typecheck` 通过、`pnpm test` 39 文件 474 用例全过、`pnpm build` 通过；真机 `smoke-keyring.mjs` `ok:true`（29 方法、keyring 保存/读取/清除/删除、数据目录与临时树无明文、正常退出 code 0），`smoke.mjs` 39 checks 全绿（冷启动首帧注入通过）；未越权修改票文件；PM 复审通过并合并入 master。

## 返工要求（2026-12-22 复审）

### A. 阻塞缺陷（必须修复后再验收）

- **A1（P1 安全）修改服务商/Base URL 且留空 API Key 时，旧 Key 被静默绑定到新端点并可发往新端点**：`src/main/backend/workbench-store.ts:729-796` 的 `updateModelConfig` 在 `apiKey === null` 时只继承 `config.hasApiKey`，不校验 `providerTemplateId`/`baseUrl` 是否变化；而 `testModelConnection`（`:901-930`）的「已保存 Key 只允许发往绑定服务商与端点」校验只对比**已保存的新配置**，于是旧 Key 通过校验并被发往新端点（OpenAI 兼容走 `Authorization: Bearer`、Anthropic 走 `x-api-key`）。用户编辑表单也提示「留空将保留原 Key」，正常操作即可触发。修法（二选一或组合）：端点/模板变更且未重填 Key 时拒绝并提示「修改服务商或 Base URL 后，请重新填写 API Key」；或自动删除旧凭据并令 `hasApiKey:false`（新模板不需要 Key 时直接成功）。表单须同步提示/要求重填，并补「改模板/端点留空 Key」的回归测试（含切到 Ollama/custom 后旧 Key 不再保留、不再携带 Authorization 的预期）。
- **A2（P2）「测试连接」把任意 2xx 都判成功**：`provider-adapter.ts:316-321` 对 200–299 直接返回成功且丢弃响应体，Base URL 填成任意返回 200 HTML/纯文本的站点也会显示「连接成功」。请读取受限大小的响应体并校验为有效模型 API 响应（至少为 JSON 对象；Anthropic/OpenAI 兼容各自校验最小结构，如 `type`/`content`/`choices`/`id` 等），否则映射为可读失败原因「端点返回了非预期响应，可能不是模型 API」；绝不回显响应体/Key，仍保留超时、`redirect:'manual'`、响应体大小上限与取消释放；补「2xx HTML/纯文本」用例。
- **A3（P2）模型名长度校验口径不一致**：存储侧按码点（`workbench-store.ts:168-183` 用 `[...model].length`），适配器侧按 UTF-16 码元（`provider-adapter.ts:84-96` 用 `model.length`）。61 个 emoji 的模型名能保存成功但测试连接被拒「不能超过 120 个字符」。请把模型名/配置名/昵称校验统一到 `src/shared/` 同一函数，适配器复用码点规则；补 emoji 模型名「可保存且可测试连接」用例。
- **A4（P2）头像 `File.type` 为空时的回退是坏的**：`IdentityCard.tsx:36-43` 允许空 MIME 并注释「交给后端按魔数校验」，但 `FileReader.readAsDataURL` 会生成 `data:application/octet-stream;base64,...`（或 `data:;base64,...`），被 `workbench-store.ts:96,250-257` 直接拒绝，走不到魔数校验。请在渲染层读取字节后嗅探魔数并拼正确的 `data:image/...;base64,...`，或后端允许缺失/`application/octet-stream` MIME 但强制按魔数校验并落盘；补空 `type` 的 1×1 PNG 用例。
- **A5（P2 数据丢失风险）`loadProfile`/`loadModelConfigs` 吞掉所有读取错误**：`workbench-store.ts:987-993,1017-1023` 任何异常（`EACCES`/`EBUSY`/`EIO` 等临时 I/O 错误）都被当成「无文件/损坏」回退为空，之后任一写操作会用空数据覆盖真实 `profile.json`/`models.json`。只在 `ENOENT`/`SyntaxError` 时回退默认，其余 I/O 错误应让初始化失败/重试或只读降级，禁止后续静默覆盖；与 `settings.json` 的失败策略对齐并补测试。
- **A6（P2 安全）非回环 `http://` 明文发送 Key 与 SSRF 面**：`providers.ts:160-197` 只校验协议，不限制主机；远程 `http://` 会把 API Key 明文发到公网，渲染层也可借测试连接让主进程 POST 任意内网/链路本地地址。最小修法：非回环主机默认要求 `https:`，或对 `http://` 端点给出明确的「Key 将明文发送」二次确认/显式风险提示（本机/局域网 Ollama 场景可保留）；阻断 link-local/元数据地址；表单与 README 写明约束；补校验用例。
- **A7（P2 凭据生命周期）无法单独清除已保存 Key；丢弃配置时遗留孤儿凭据**：`workbench-store.ts:1029-1035,805-820` 对损坏/丢弃条目与解析失败不清理旧凭据；`ModelConfigForm` 只有保留/替换，无「清除已保存 Key」。请提供显式清除 Key 的操作（IPC/UI）；对确定丢弃的合法配置 id 尝试 `deleteSecret`；`hasApiKey` 与 keyring 实际状态不符时给出准确状态/错误提示；补测试（使用 mock 凭据存储）。
- **A8 合并 `master`（含 ticket 06，并在 01 返工合并后再同步一次）**：分类基线早于 06，`README.md`、`ipc.ts`、`workbench-store.ts`、`preload/api.ts`、`App.tsx`、`SimplePlaceholderPage.tsx`、`contract.ts`、`ipc-contract.test.ts` 均冲突。合并时保留 06 的 todo 通道/存储/`TodoProvider`/`TodoPage` 与 02 的 8 个 profile/model 通道及方法（合并后 `WorkbenchApi` 共 20 个方法，注意注册顺序与 `IPC_CHANNELS` 键顺序一致，`ipc-contract.test.ts` 的硬编码键列表取并集）；`ProfilePage` 放入 01 返工后的新窗口壳/新令牌，合并后至少补一张个人页暗/亮实机截图并检查 960px 最小宽度响应式；更新 README 的通道/测试计数。票文件冲突以主仓库版本为准（施工不得改验收 checkbox/Status）。
- **A9 真机凭据管理器验证证据**：现有测试全部为 mock 凭据存储。请提供可复验的证据（真机冒烟脚本或明确步骤+输出），证明 Electron 44 主进程经 `@napi-rs/keyring` 实际完成保存/读取/删除，且数据目录与日志无明文 Key；同时补 IPC 发送方校验遍历全部新增通道的测试（目前只抽测 4 个）。

### B. 非阻塞建议（可顺手改，不作为合并阻塞）

- 版本/产品名单一来源：`about.ts` 硬编码 `0.1.0` 与 01 标题栏 `v1.0 · 本地优先` 不一致，待甲方统一口径；建议从 `package.json` 注入版本。
- 关于区许可清单可补全开发依赖与许可链接。
- `ModelConfigForm` 补 Esc 关闭/关闭后焦点归还；`IdentityCard` 的「选择头像」label 改为可聚焦按钮；配置项操作按钮加带名称的 `aria-label`；`ConfirmDeleteDialog` 不在 render 阶段读 `document.activeElement`；表单 hint/错误用 `aria-describedby` 关联。
- 测试连接做 latest-wins/取消（编辑字段时重置 pending 但旧请求仍会跑满 8 秒）；头像首屏异步读取可缓存减少闪烁。
- OpenAI 兼容：`max_tokens:1` 对新模型可能被拒（可回退 `max_completion_tokens`）；`normalizeBaseUrl` 不支持 Azure 风格 query；`MAX_API_KEY_LENGTH=4096` 超过 Windows 凭据 Blob 上限时错误提示会误导（可下调或专门提示）；`writeFileAtomic` 临时文件可加启动清理/唯一后缀。
- README 说明个人页的统计入口/数据管理已拆到 ticket 09/21；票内 Comments 的「11 个模板 + 自定义」计数措辞不准确（实际 11 个含自定义）。
