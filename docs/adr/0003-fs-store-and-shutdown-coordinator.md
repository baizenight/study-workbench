# 本地文件存储内核与主进程退出协调

工作台、计时、资料库、对话线程与白噪音此前各自实现原子写、备份轮转、读取容错和串行队列，临时文件命名/独占写入/错误处理存在漂移；主进程退出与关窗由 `main.ts` 直接拼接多个协调器、模块级守卫和活动窗口握手。决定：把文件存储一致性收敛到共享深模块 `src/main/backend/fs-store.ts`，把退出/关窗接线收敛到 `src/main/shutdown-coordinator.ts`，两者只负责协议与故障边界，不改变任何既有数据文件路径、JSON 格式或 IPC 契约。

## Considered Options

- **继续在存储模块内修补（未选）**：改动局部但重复逻辑继续增加；例如计时临时文件未用 `wx`、线程与待办各有一套备份命名循环，后续每个新存储都要重复审查原子写/权限错误/并发语义。
- **共享 fs-store 内核 + 保留兼容出口（选中）**：一个职责集中的纯 Node 模块提供原子写、临时文件清理、唯一备份、严格读取与串行队列；`fs-utils.ts` 与 `safe-fs.ts` 的旧导出保留为薄兼容层/根目录安全包装，调用方按切片迁移，避免一次性大规模重写。
- **统一退出监听合并进 Electron 主入口（选中）**：由 `createAppShutdownCoordinator` 独占注册 `before-quit` 与 `window-all-closed`，组合现有可单测的 `shutdown.ts`、`quit-coordinator.ts`、`timer-close.ts` 叶子模块；`main.ts` 只做依赖注入和业务任务登记，不再维护重复监听和兜底补丁。

## 共享 fs-store 边界

`src/main/backend/fs-store.ts` 只处理“文件与 JSON 持久化的一致性原语”，不理解业务领域：

- **原子写**：`writeTextAtomic` / `writeJsonAtomic` 在目标同目录以 `wx` 独占创建 `<target>.<pid>.<timestamp>.<random>.tmp`，完成后同目录 `rename`；失败时清理临时文件并抛出，保留旧文件。支持 `beforeWrite` 钩子（在创建目录前调用，兼容计时测试注入）。当前沿用既有策略：不调用 `fsync`，正确性依赖“临时文件独占完整写入 + 同目录 `rename` 原子替换”，不承诺掉电后的目录项持久化顺序；若未来需要强持久化，应作为显式选项评估而非修改所有调用方默认行为。
- **读取容错**：`readJsonFile` 仅将 `ENOENT` 判为 missing、`SyntaxError` 判为 invalid；`EACCES`、`EBUSY`、`EISDIR` 等 I/O 错误必须向上抛出，调用方不得当成空文件覆盖。`readTextFileIfExists` / `readBytesFileIfExists` 同样只把 `ENOENT` 视为不存在。
- **备份轮转**：`writeUniqueBackup` 以 `wx` / `COPYFILE_EXCL` 独占创建备份，冲突时按调用方指定的两种既有命名策略重试：`startIndex: 0` 先基名后 `-1`（计时、待办、线程），`startIndex: 1` 直接 `-1` 起步（资料库、白噪音）。保留各存储原有时间戳清洗规则与错误文案；耗尽后抛出可读冲突错误且不覆盖既有文件。
- **崩溃残留清理**：`isTempFileName` 识别大小写 `.tmp` 后缀；`cleanupTempFiles` 按目录清理并允许调用方提供安全校验、删除回调与警告回调（资料库启动恢复复用其安全路径钩子）。
- **串行写队列**：`SerialQueue` 把同实例的写操作串行化，单个任务失败不阻断后续任务，`drain()` 等待已入队操作完成；资料库、白噪音、计时与工作台不再各自实现队列（对话状态按作用域 key 的队列不属本内核迁移范围，后续可单独评估）。
- **兼容层**：`fs-utils.ts` 仅重导出内核原语；`safe-fs.ts` 保留资料库根目录/symlink 约束与操作钩子，内部委托内核写入、备份与临时文件识别。业务模块仍保留各自的业务校验、文件格式和警告文案。

已迁移调用方：`timer-store.ts`、`workbench-store.ts`、`thread-repository.ts`、`library-store.ts`、`library-recovery.ts`、`library-manifest.ts`、`white-noise-store.ts`、`white-noise-recovery.ts`、`safe-fs.ts`。既有文件路径、字段、备份名称与错误文案保持兼容，相关 01/02/06/07/12/03a 回归继续通过。

## 退出与关窗协调协议

`createAppShutdownCoordinator` 是主进程唯一接线点：

1. **单一监听**：内部只向 `app` 注册一个 `before-quit` 和一个 `window-all-closed` 监听；`main.ts` 不再直接注册这两个监听或自行拼接退出兜底。
2. **清理顺序与隔离**：`before-quit` 首次触发 `preventDefault()`，把 `ShutdownCoordinator.run()` 交给 `QuitCoordinator`；所有已注册任务在开始时并发启动（登记顺序启动），每个任务拥有独立超时与错误捕获，慢/挂起任务只记录超时并从等待中移除，不阻塞其他任务或保底 `quit()`。重复/并发触发复用同一次运行，完成后第二次 `quit()` 放行，永不重入。业务清理任务（`library-store-dispose`、`chat-service-dispose`、`white-noise-store-dispose`）在对应存储/服务创建后立即通过协调器登记。
3. **关窗握手**：`attachWindow` 创建并持有当前活动窗口的握手状态；窗口 `close` 事件统一经 `handleWindowClose` 阻止默认关闭并只启动一次握手。渲染层确认经 `confirmActiveWindowClose` 取消兜底并销毁窗口；超时兜底先尽力执行 `pauseStore`（计时会话在退出时刻暂停落盘，不补记录），其自身再有独立短超时，最终只销毁一次；迟到的确认被忽略。窗口 `closed` 调用 `attachWindow` 返回句柄的 `release()` 释放引用（仅释放对应握手）。
4. **平台语义**：`window-all-closed` 在非 macOS 始终触发 `app.quit()`；macOS 普通关窗不退出，只有退出协调器已放行（`isQuitAllowed()`）时才继续退出。
5. **叶子模块**：`shutdown.ts`、`quit-coordinator.ts`、`timer-close.ts` 保留纯逻辑实现与既有导出/测试，供应用协调器组合；故障注入测试 `tests/main/app-shutdown-coordinator.test.ts` 覆盖超时隔离、单次执行/防重入、缩窗确认与超时顺序、计时暂停落盘与资料库 dispose。

## 后续票扩展规则

- 新存储或新写盘逻辑必须使用 `fs-store.ts` 的原子写、读取、备份、临时文件与队列原语；禁止在业务模块里新增私有原子写/备份循环/队列副本，也不得把 `EACCES`/`EBUSY` 等读取 I/O 错误吞成空数据。
- 新备份需求优先扩展/复用 `writeUniqueBackup` 的显式命名策略并保留已有文件命名兼容；需要目录/symlink 安全约束时经 `SafeStoreFs` 包装并保持操作钩子。登录凭据等敏感数据仍走系统凭据存储，不进入该内核。
- 新启动恢复的临时文件清理应委托 `cleanupTempFiles`，不要自行枚举删除；不得修改既有数据文件路径、格式或 IPC 通道/字段来适配内核。
- 新的退出清理任务必须在退出流程开始前通过 `createAppShutdownCoordinator.register` 登记并给出合理 `timeoutMs`；禁止在业务模块直接调用 `app.on('before-quit')` / `app.on('window-all-closed')` 或另建关窗握手。涉及窗口关闭或渲染层确认的新路径必须经应用协调器的活动窗口接口。
- 故障注入测试优先注入 `fs-store` 钩子或协调器依赖，断言可观察行为（磁盘保留旧文件/唯一备份/退出顺序与调用次数），不要绑定私有实现细节；修改存储/退出语义后须运行 `pnpm verify` 与真机 smoke。
