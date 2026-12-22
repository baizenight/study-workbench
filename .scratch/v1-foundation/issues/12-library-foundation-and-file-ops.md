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
