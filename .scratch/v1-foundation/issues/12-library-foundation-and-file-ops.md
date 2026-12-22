# 12: 资料库基础与源文件操控

**What to build:** 当前工作区的资料库页（未选择/创建工作区时先引导选择或创建）：顶部工具条（导入、搜索、索引文件入口）；资料列表（源文件 + 消化状态）；详情区（消化产物 / 源文件预览）。导入支持多选文件选择、拖拽文件/文件夹、粘贴截图；支持 PDF、TXT、MD、图片、PPTX、音频、视频。源文件操控：预览、用系统默认应用打开、在资源管理器中定位、重命名、删除（需确认，同时清理对应消化产物与索引条目）、重新消化。搜索与按名称/类型筛选。资料库根目录自动生成并维护可读索引文件 `INDEX.md`，界面可查看；条目含标题、类型、导入日期、简短说明/关键词、源文件与消化产物位置链接；随导入/消化/重命名/删除自动更新。建立消化管线接口与状态机（消化中 / 已完成 / 失败可重试），实际解析由 13、14 接入。不同工作区、不同模式的资料库完全隔离。

**Blocked by:** 01：应用骨架与工作区

**Status:** ready-for-agent

- [ ] 每个工作区有独立资料库；切换工作区或模式互不可见；无工作区时引导选择/创建
- [ ] 可多选导入、拖拽文件/文件夹、粘贴截图；所有支持类型都能被接收并出现在列表
- [ ] 源文件原样保留；可预览、用系统默认应用打开、在资源管理器定位
- [ ] 可重命名、删除（需确认并清理消化产物与索引条目）、重新消化
- [ ] 搜索与按名称/类型筛选可用
- [ ] `INDEX.md` 自动创建与更新，界面可查看，条目字段齐全、链接有效
- [ ] 所有文件操作限制在当前工作区资料库目录内，拒绝越界路径

## Comments

### 2026-12-22 施工记录

- 完成资料库页面与源文件操控：当前工作区资料库、无工作区引导、导入文件/文件夹/拖拽（含文件夹递归）/粘贴截图、七类格式校验与跳过原因提示、列表与详情（消化产物 / 源文件预览）、系统默认应用打开、资源管理器定位、重命名校验、删除确认与清理、重新消化、按名称搜索与类型筛选、索引文件查看。
- 新增 `src/shared/library.ts`、`src/main/backend/digest.ts`、`src/main/backend/fs-utils.ts`、`src/main/backend/library-store.ts`；扩展 `workbench-store.ts` / `contract.ts`（新增 10 个资料库 IPC 通道）/ `ipc.ts` / `preload/api.ts` / `main.ts`（Electron `shell`）；新增资料库渲染组件与 `LibraryPage.tsx`，CSP 增加 `media-src`/`frame-src` 的 `blob:`。
- 落盘布局：`library/library.json`（元数据）、`library/INDEX.md`（自动生成）、`library/sources/<资料 id>/<原文件名>`（原始字节）、`library/digested/<资料 id>.md`（消化产物）。`FileLibrary` 串行队列 + 代次校验保证消化完成不覆盖删除/重试；`resolveLibraryPath` 拒绝任何越出资料库目录的路径。
- 消化管线：`DigestProcessorRegistry` 按类型注册处理器；状态机 `digesting → done | failed`（失败可重试，重启时未完成的 `digesting` 恢复为可重试失败）。本票运行时未注册解析器，未接入类型会以「尚未接入 <类型>（<扩展名>）类型的消化器」失败并可重试；ticket 13/14 在 `main.ts` 的 `openWorkbenchStore({ digestProcessors })` 注入实际处理器即可。
- 验证：`pnpm typecheck` 通过；`pnpm test` 通过（9 个测试文件 / 56 个测试，新增 `tests/backend/library-store.test.ts` 8 个与 `tests/renderer/library-page.test.tsx` 6 个）；`pnpm build` 通过。

### 2026-12-22 复审返工记录

- **P0-1 写盘失败与一致性**：资料库元数据提交改为 copy-on-write —— `library.json` 与 `INDEX.md` 只在两处都写成功后替换内存条目；`INDEX.md` 写失败会回滚 `library.json` 并报错，回滚失败合并报错。导入、重命名、删除、重新消化均先落盘成功再提交内存；导入失败清理已创建的源文件目录；重命名失败回滚源文件；同名重命名会重写清单与 INDEX 以修复部分持久化；删除与重新消化通过 `.trash` 暂存以支持失败回滚（删除先移入回收站再提交，提交失败恢复，成功后清理失败可重试）；消化成功但持久化失败会清理产物并记为可重试失败，所有异步消化结果异常都被捕获，不产生未处理 rejection。
- **P0-2 损坏清单与读错误**：`fs-utils` 区分 `ENOENT`、JSON 解析失败与其它 IO 错误（`EACCES`/`EBUSY`/`EISDIR` 等一律抛出，不再当空文件重写）；`library.json` 校验 `version === 1`；损坏、未知版本、非法/重复条目会先备份原文件为 `library.json.bak-<时间戳>[-N]` 并给出可读警告，备份失败不覆盖原文件；未知版本直接报错且不覆盖；`settings.json`、`workspace.json` 的 IO 错误不再被静默回退覆盖。
- **P0-3 链接越界防护**：库根、源文件、消化产物、清单、INDEX、`.trash` 的读取/写入/重命名/删除全部经过 `resolveSafePath`：`realpath` 包含校验 + 逐级 `lstat` 拒绝符号链接/重解析点；Windows junction 越界读、改、删测试均拒绝且库外文件不受影响。
- **P1-4 消化管线**：`DigestProcessor.digest(input, options?)` 新增可选 `{ signal, timeoutMs }`；新增 `DigestPipelineOptions { maxConcurrent?, timeoutMs? }`（默认并发 2，可配 1-32；默认超时 120000ms，可配 1-1800000ms）。并发队列限制同时运行数；删除条目、重新消化、删除工作区、`dispose()` 均通过 `AbortSignal` 中止在途任务并等待其收尾（忽略信号的处理器最多等待 500ms 宽限），`dispose()` 等待任务收尾并清理回收站。重新消化开始前移除旧消化产物，失败后不留幽灵文件。
- **P1-5 导入/预览限制**：新增 `src/shared/library-limits.ts`：单文件 50MB、单批总大小 200MB、单批 500 个、单文件夹 500 个、拖拽条目 2000 个、目录深度 32、源文件内嵌预览 10MB。渲染层读取字节前预检数量与大小；超限/读取失败的文件逐项跳过并汇总提示，不中断整批；拖拽目录超限、过深、读取失败均给出原因；预览超过 10MB 提示改用系统默认应用打开。
- **P1-6 索引弹窗样式**：`LibraryIndexDialog` 的 `<pre>` 类名改为 `modal-index-markdown`，并补样式作用域回归测试。
- **P1-7 Electron 实机冒烟（Electron 44.10.2，生产构建）**：通过 CDP 驱动真实应用完成导入与预览：TXT/MD 原文、PNG（naturalWidth 4）、PDF（内置 PDF 查看器在 iframe 中渲染出文字）、PPTX 提示、WAV（readyState 4、时长 0.8s）、WebM VP8（readyState 4、videoWidth 160）；索引弹窗 `.modal-index-markdown` 计算样式（max-height 470.4px、overflow-y auto、white-space pre-wrap、padding 12px）与截图正常；复制 Markdown 按钮返回 `已复制` 且系统剪贴板内容与原文一致（32 字节）；重启后消化产物显示正常。已知限制已写入 README（PPTX 无内嵌预览；`canPlayType` 为空的不支持 AVI/MOV；MKV/FLAC/OGG/MP4 仅探测到可能支持，未逐一验证实际文件；超过 10MB 不内嵌预览；消化产物仅显示 Markdown 原文，渲染视图属 ticket 13）。
- **新增测试**：`tests/backend/library-rework.test.ts`（写盘失败注入、manifest 损坏/未知版本/备份失败/IO 错误、Windows junction 越界、并发上限、取消、超时、dispose 等待、重新消化失败清理）；`tests/renderer/library-index-dialog.test.tsx`；扩展 `tests/renderer/library-page.test.tsx`（大小/数量/目录上限、读取失败跳过、预览过大提示）及后端/辅助测试。
- **最终验证**：`pnpm typecheck` 通过；`pnpm test` 通过（11 个测试文件 / 90 个测试）；`pnpm build` 通过；`git diff --check` 通过。
