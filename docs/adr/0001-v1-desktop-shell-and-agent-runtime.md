# v1 的桌面形态与 agent 运行时

v1 要做一个 Windows 优先的本地桌面应用（Codex 式独立窗口），支持多厂商 BYOK、自定义工具与流式对话，两天内可用，许可证须商业友好。决定：桌面壳用 Electron（本机无 Rust/Tauri 工具链，且已有 Electron 运行时缓存）；前端用 React + AI SDK 7 + assistant-ui，本地后端随应用运行；agent 循环用 AI SDK 7 的 ToolLoopAgent 自建，并套一层 `AgentRuntime` 接口与具体运行时隔离。Pi SDK 与 OpenCode SDK 作为后续可替换的运行时保留，不锁死。

## Considered Options

- **Pi SDK**：MIT、可嵌入、能力全（skills/extensions/MCP/会话树），但默认无权限沙箱、内置读写与 bash 需自行收紧，API 迭代快。
- **OpenCode SDK**：MIT、可在进程内组装，但整套 coding-agent 平台对两天 v1 偏重。
- **现成平台（LibreChat / Open WebUI 等）**：嵌入成本高，部分带品牌或商业许可限制。
