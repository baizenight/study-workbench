# 香香软软小南梁专属可爱学习大集吧

面向个人长期学习的独立桌面学习工作台（Electron 桌面应用，Windows 优先）。

- **主仓库 `master` 已合并**：v1 第 01 张 ticket「应用骨架与工作区」（含 2026-12-22 美术风格返工与第二轮复审返工）与第 06 张 ticket「待办」——可启动的桌面应用外壳、自定义标题栏与无边框全幅窗口、固定左侧边栏、全部页面路由与占位、亮/暗设计令牌与首帧主题同步、本地 JSON 持久化后端与 typed IPC、两种模式隔离的工作区 CRUD，以及全局共享的每日待办清单（手动增删改、勾选/取消、按天查看、跨日顺延），主页待办卡片与待办页共用同一份数据。
- **当前分支 `ticket/07-timer-and-subjects`**：在合并上述 01/06 的基础上加入第 07 张 ticket「计时器与科目」——正计时/倒计时/番茄钟计时引擎与计时页、全局科目表、计时记录与统计口径、`timer.json` 持久化/备份规范化/异常恢复/关窗握手，以及计时页在 01 外壳下的视觉与令牌对齐。本分支目前处于最终验证与清理阶段，尚未合回 `master`，将由 PM 统一集成；合并后的正式完成状态以 `master` 为准。

美术返工后的外壳与界面范围：

- **不透明无边框窗口 + 全幅背景**：主窗口 `frame: false, transparent: false`，页面背景直接铺满整个窗口，没有最外层的圆角外壳、外边距、边框或外部光晕；顶部为自定义标题栏（品牌渐变双星图标、产品名与 `v1.0 · 本地优先`；右侧圆形最小化/最大化/还原/关闭按钮；标题栏空白区可拖动、双击可最大化/还原）。
- **亮/暗两套设计令牌**：默认暗色，可切换亮色并持久化；首帧与重载/重启时由 preload 通过主进程同步 IPC（`BOOT_THEME_CHANNEL`，通道 `workbench:get-boot-theme`）读取当前持久化主题，在页面脚本前写入 `data-theme`，异常/非法时回退到窗口 `additionalArguments` 注入并出现在 `process.argv` 中的 `--workbench-theme=<theme>` 参数；加载态不覆盖 boot 主题，运行期切换主题同时同步原生窗口底色，避免启动闪错底色。
- **侧边栏**：独立圆角面板与品牌头（`学习工作台` / `v1.0 · 本地优先`），分组标签、当前页药丸高亮、真实待办未完成计数徽标（仅加载成功且今日未完成数 > 0 时显示）、「更多」子项（学习统计 / 每日灵感 / 预设与技巧管理）默认展开且可收起/展开、子项缩进与语义图标、计时项不显示假状态点、模式切换药丸、可展开的工作区对话线程占位、底部资料库/个人与主题快捷切换。
- **主页视觉骨架**：顶部英雄卡（眉题、渐变标题、副标题、三枚置顶预设按钮、渐变「快速开始」CTA）与下方三列卡片：待办卡（已接入第 06 张 ticket 的真实待办数据，支持快速添加、勾选、编辑、删除与跨午夜刷新）、计时器卡（含渐变计时圆环与分段切换，仍为占位示意数据）、右列统计卡（数值 + 趋势折线图）与灵感卡（编号条目）。计时器、统计与灵感卡片仍为**占位示意数据**，真实计时交互已在 ticket 07 的计时页实现（待 PM 集成），其余真实交互归后续票 09/10/11。
- **其它页面占位**：学习统计、每日灵感、预设与技巧管理、资料库、个人、工作区与 404 沿用同一套卡片、标题、按钮与空状态样式，不再纯文本占位；真实待办页 `TodoPage` 复用 06 的待办组件与 `todo.css`，真实计时页 `TimerPage` 由 ticket 07 实现（见「计时规则与可复用接口」与「界面与设计令牌」）。

> ticket 07（计时器与科目）已在 `ticket/07-timer-and-subjects` 分支实现，待 PM 集成到 `master`；其余后续 ticket（AI 对话、预设、技巧、白噪音、学习统计、每日灵感、资料库、消化与检索、绘图、Markdown 编辑、附件、探索模式、数据管理、端到端验证等）尚未实现，对应页面目前是占位。

## 环境要求（先看这里）

**必须使用 Node 22。** 本机默认 PATH 上的 Node 16.20.2 不可用（pnpm 11 与 Vite 7 均要求更高版本）。施工与验收统一使用 Node 22.24.0：

```powershell
$env:PATH = 'D:\devtools\node-v22.24.0-win-x64;' + $env:PATH
node -v   # v22.24.0
pnpm -v   # 11.22.0
```

`C:\Program Files\nodejs` 下的 Node 24 也可作为替代，但不要使用默认 PATH 的 Node 16。真机冒烟脚本 `scripts/smoke.mjs` 同样需要 Node 22（依赖全局 `fetch` / `WebSocket`，脚本本身零额外依赖）。

## 安装依赖

```powershell
pnpm install
```

- 依赖版本已精确锁定：`package.json` 中直接依赖均为精确版本（无 `^`/`~`），传递依赖由 `pnpm-lock.yaml` 锁定。请勿手工升级 Electron 或其他核心依赖。
- Electron 锁定为 `44.10.2`，命中本机缓存。Electron 44 没有 postinstall 脚本，首次 `import 'electron'` / `require('electron')` 时会运行其安装脚本，从本机缓存解压 `electron.exe` 到 `node_modules/.pnpm/electron@44.10.2_*/node_modules/electron/dist/`。
- `pnpm-workspace.yaml` 仅放行 `electron` 与 `esbuild` 的安装/构建脚本（`onlyBuiltDependencies` / `allowBuilds`），以免其他包执行任意脚本。
- 本机 npm registry 配置为 `https://registry.npmmirror.com/`（环境说明，不是仓库内 `.npmrc` 的强制项；换环境时请自行配置可用的 npm registry）。

## 常用脚本

以下命令在仓库根目录、已切换到 Node 22 的终端中运行：

| 命令 | 作用 |
| --- | --- |
| `pnpm dev` | 构建主进程与 preload，启动 Vite 开发服务器（`http://localhost:5173`），再启动 Electron 加载该地址；退出 Electron 会一并关闭 Vite |
| `pnpm build` | 构建主进程/preload（esbuild → `dist-electron/`）与渲染进程（Vite → `dist/renderer/`） |
| `pnpm start` | 先执行 `npm run build`，再以生产模式启动 Electron |
| `pnpm typecheck` | TypeScript 严格模式类型检查（`tsc --noEmit`） |
| `pnpm test` | 运行全部 Vitest 测试（后端持久化、待办与计时存储及领域规则、计时引擎与控制器、IPC 契约与通道并集、preload 与首帧主题、窗口安全/窗口控制/关窗握手、设计令牌与对比度、标题栏、侧边栏视觉、主页骨架、可访问性、待办页、计时页与跨页集成等） |
| `pnpm test:watch` | 以监听模式运行 Vitest |
| `node scripts/smoke.mjs --help` | 查看真机冒烟/截图脚本用法（`package.json` 暂无 smoke 别名，直接用 `node` 运行；详见「测试与验收基础」） |

`scripts/dev.mjs` 与 `scripts/build-main.mjs` 是普通 Node ESM 脚本；`pnpm build` 内部通过 `npm run` 串联主进程与渲染进程构建。`scripts/smoke.mjs` 同样以 Node 直接运行，不新增 npm 依赖。

## 数据存储

所有数据保存在应用数据根目录内，不读写任意用户路径。

- 默认：`app.getPath('userData')/workbench-data`（Windows 下即 `%APPDATA%\<应用名>\workbench-data`）。
- 覆盖：启动前设置环境变量 `STUDY_WORKBENCH_DATA_DIR`（绝对路径或相对当前目录的路径），主要用于测试与隔离验收。

目录布局：

```text
<数据根>/
  settings.json                      # 主题、当前模式、各模式选中的工作区
  todos.json                         # 全局共享的待办清单（按日顺延由展示层计算）
  timer.json                         # 全局科目表、计时记录、计时设置与进行中的计时会话
  timer.json.bak-<时间戳>            # 仅在 timer.json 损坏/结构非法/版本不符/丢弃非法条目时自动生成的原始备份
  workspaces/
    exam/<工作区 id>/                 # 备考模式工作区
      workspace.json                 # id / name / mode / createdAt / updatedAt
      学习档案.md
      library/
        INDEX.md                     # 索引文件（资料库后续 ticket 使用）
      artifacts/                     # 产物文件（后续 ticket 使用）
      threads/
        threads.json                 # 对话线程数据占位
    exploration/<工作区 id>/          # 探索模式工作区，布局与备考一致
      ...
```

### 工作区与待办存储

- 工作区由 `workspaces/<mode>/<id>/` 组织；`id` 由后端生成并校验为安全片段，工作区名称只作为显示文本保存、不参与路径拼接，因此不存在路径穿越。
- 首次启动且备考模式没有工作区时，后端自动创建并选中「默认工作区」。
- 资料库归属具体工作区（`workspaces/<mode>/<id>/library/`，含索引文件 `INDEX.md`），不是脱离工作区的全局数据；`artifacts/` 存放该工作区的产物文件，`学习档案.md` 为该工作区的学习档案。
- 备考 / 探索两模式的工作区、对话线程、资料库、消化产物与产物文件、学习档案互相隔离；主页、待办、计时、学习统计、每日灵感、个人与主题等全局数据共享，资料库入口打开当前工作区的资料库。
- 后端按模式作用域提供工作区 CRUD：创建 `{ mode, name }`，重命名 `{ mode, id, name }`，删除 `{ mode, id }`，选中 `{ mode, id }`，切换模式 `{ mode }`，切换主题 `{ theme }`。重命名、删除、选中请求必须携带模式，后端校验工作区属于该模式，跨模式访问会被拒绝（错误含「工作区不存在」）。
- 写入采用临时文件 + 重命名的原子替换（`settings.json`、工作区元数据、`todos.json` 与 `timer.json`）；损坏的 `settings.json` 会回退为默认设置并重写。`todos.json` 若损坏、版本不符或包含非法条目，会先把原始内容另存为同目录唯一的 `todos.json.bak-<时间>` 备份，再写回规范化数据；备份失败时不会覆盖原文件。
- 待办按创建日 `createdOn` 与完成日 `completedOn` 记录（均为本地日历 `YYYY-MM-DD`），是否完成、是否顺延由展示层按所查看日期计算；渲染层在本地午夜自动刷新“今天”，不发送任何通知或提醒。

### 计时存储（`timer.json`）

`timer.json` 结构（`version: 1`）：

```json
{
  "version": 1,
  "subjects": [{ "id": "sub_…", "name": "高等数学", "createdAt": "ISO 时间", "updatedAt": "ISO 时间" }],
  "records": [
    {
      "id": "rec_…",
      "subjectId": "sub_…",
      "subjectName": "高等数学",
      "mode": "stopwatch | countdown | pomodoro",
      "startedAt": "ISO 时间",
      "endedAt": "ISO 时间",
      "effectiveSeconds": 1500,
      "date": "YYYY-MM-DD"
    }
  ],
  "settings": {
    "mode": "stopwatch | countdown | pomodoro",
    "countdownMinutes": 25,
    "pomodoroFocusMinutes": 25,
    "pomodoroRestMinutes": 5,
    "selectedSubjectId": "sub_… | null"
  },
  "activeSession": null
}
```

- `activeSession` 非空时为当前计时会话（模式、科目快照、`startedAt`、`accumulatedMs`、`runAnchorMs`、倒计时/番茄钟时长、阶段 `phase`/`phaseStartedAt`/`round`、最后活跃时间 `lastActiveAtMs` 等）；暂停时 `status: "paused"` 且 `runAnchorMs: null`。
- 计时记录按 `startedAt` 所在**本地日历日**归档到 `date`（`YYYY-MM-DD`），也用于学习统计按天聚合；`records` 始终按 `endedAt` 倒序保存。暂停期间不计入 `effectiveSeconds`；正计时/倒计时手动结束按实际有效秒数（向下取整）写入，倒计时自然到点写入配置时长；番茄钟每个专注阶段一条记录，休息阶段不产生记录。
- 计时页展示当前表盘、模式/状态/阶段与最近记录（最多显示最近 30 条，数据文件不截断历史）；模式切换为带 `aria-controls` 的分段药丸 tablist，支持左右方向键切换（计时进行中/暂停时禁用）；暂停时页面 meta 显示「已暂停」且当前科目不可重命名或更换；跨阶段大跳跃推进时应用内提示与响铃合并为一次（记录仍按引擎上限保留）。
- 全局科目表由计时页维护：新增、重命名、删除；重命名同步更新历史记录与会话中的 `subjectName` 快照。删除科目不会删除历史计时记录，历史统计仍按 `subjectId` 计入并在展示时标注 `（已删除）`（共享口径见 `src/shared/timer.ts` 的 `summarizeBySubject` / `resolveSubjectDisplayName`）；正在计时或暂停中的科目不可删除，有 `activeSession` 时不可修改模式/时长/科目。
- **正常关闭窗口/退出**：主进程通过固定事件通道 `timer:app-close-request` 请求渲染层把进行中的计时在退出时刻暂停并落盘；渲染层落盘成功后调用 `timer:confirm-close` 确认，主进程随即销毁窗口。若渲染层落盘失败则**不得确认关闭**，由主进程 1.5 秒超时兜底 `pauseRunningTimerForClose` 暂停存储后再销毁窗口（兜底暂停本身另有 500ms 独立超时，失败仍销毁窗口，交由异常恢复兜底）。重开显示已暂停，累计时长只到退出时刻；关闭期间不会计入，到期的倒计时/番茄钟也不自动结算或补写记录。
- **异常退出**（崩溃/强杀）：运行中的会话会周期性落盘心跳 `lastActiveAtMs`；重开载入时残留 `running` 会话安全折算为 `paused`（暂停到 `lastActiveAtMs`，缺失则回退到最后一次落盘的运行锚点 `runAnchorMs`），不按重开时间补算、不自动推进阶段、不补写记录；应用仍打开时的切页/最小化继续计时与番茄钟自动轮转不受影响。
- **载入备份与规范化**：`timer.json` 不存在时使用默认空状态且不创建文件/备份；首次写入才创建。载入时先校验 `version === 1`；文件不可解析、结构非法、版本不符，或有非法科目/记录/设置/会话被丢弃/规范化时，先把原文件完整复制为同目录唯一备份 `timer.json.bak-<时间戳>`（不覆盖已有备份），再以临时文件 + 重命名原子写入规范化后的 `timer.json`；若备份失败则拒绝覆盖原文件并中止载入。
- **后端校验**：写通道不接受渲染进程绕过规则——提交记录时校验科目存在、日期等于 `startedAt` 本地日、有效秒数不超过起止时间（+1 秒容差）且倒计时/番茄钟不超过当前设置对应配置时长；活动会话按模式校验字段一致性（正计时/倒计时/番茄钟各自时长字段、`phase`、`round`、`phaseStartedAt >= startedAt`），模式时长必须处于 1–600 分钟合法区间且与当前设置对应配置一致，并校验时间戳边界（运行锚点 `runAnchorMs >= phaseStartedAt` 且不超过当前时间 +5 秒容差，`lastActiveAtMs` 位于 `[startedAt, 当前时间 + 5 秒]`，倒计时/番茄钟阶段 `accumulatedMs` 不超过阶段时长 +1 秒容差），防止超大时长或损坏时间戳绕过上限；任一非法载荷整体拒绝且不改内存/文件。载入时对历史记录豁免科目存在性与配置时长校验，保留已删除科目的历史记录与统计口径。

## 待办规则与可复用接口

### 规则

- 手动新增、编辑、删除、勾选完成与取消勾选；数据保存在 `<数据根>/todos.json`，重启后保留。
- 按天查看，默认展示今天，可切换到其他日期；每条待办按创建日 `createdOn` 归属。
- 未完成项自动顺延到次日及更晚的每一天，在后续日期的列表中可见并保留「顺延」标识（注明来源日期）；在某个查看日勾选完成时，完成日记录为该查看日，完成当天仍显示为已完成且「顺延」标识消失，更晚的日期不再出现；取消勾选后恢复为未完成并按规则重新顺延。回看早于完成日的日期时，该待办显示为未勾选但禁用的只读记录并标注「已于 M月D日 完成」。完成日不能早于创建日，也不能把已完成待办回填到更早的完成日。
- 全局共享：不按工作区或模式隔离，切换工作区、模式后数据一致。
- 不发送任何通知、弹窗或提醒；主进程不运行后台轮询或定时任务，顺延完全由展示层按所查看日期计算，跨过本地午夜时自动刷新今天日期（手动选择的查看日期保持不变，回到今天可跳转到新的今天）。
- 写盘失败时待办的新增、修改、完成、删除均不会改动内存状态，磁盘与内存保持一致。

### 数据与组件接口（供后续票复用）

- 纯领域 `src/shared/todo.ts`：`TodoItem`、`TodoSnapshot`、`TodoDayEntry`（含 `completedOnDay`、`completedLater`、`rolledOver`）、`TodoDaySummary` 类型，以及 `todosForDate(todos, date)`、`summarizeTodoDay(todos, date)`、`normalizeTodoTitle`、`isDateKey`、`addDays`、`todayKey`、`formatDateLabel`、`formatShortDate`。不依赖 Node 或 DOM，主进程与渲染层共用同一套顺延口径。
- 渲染层状态 `src/renderer/todo/TodoProvider.tsx`：`TodoProvider` 与 `useTodos()`，提供 `todos`、`today`、`loading`、`error`、`reload`、`createTodo`、`updateTodo`、`setTodoCompleted`、`deleteTodo`；`today` 跨本地午夜自动更新；勾选/取消操作会带上当前查看日期，作为完成日记录。
- 组件 `src/renderer/components/todo/TodoList.tsx`（`page` / `card` 两种变体，支持勾选、编辑、删除、顺延徽标与早于完成日的只读完成标注）与 `TodoCard.tsx`（主页卡片，快速添加、勾选、打开待办页）；`src/renderer/pages/TodoPage.tsx` 与主页共用同一份 `useTodos()` 数据。

## 计时规则与可复用接口

- 纯领域 `src/shared/timer.ts`：`TimerMode`（`stopwatch` / `countdown` / `pomodoro`）、`PomodoroPhase`、`TimerStatus`、`Subject`、`TimerSettings`、`ActiveTimerSession`、`TimerRecord`、`TimerSnapshot` 等类型与默认值/边界（时长 `1–600` 分钟、科目名长度上限 30、倒计时/番茄钟默认 25/5 分钟）；提供本地日期键、时钟格式化与有效时长格式化、`findSubject`、`resolveSubjectDisplayName`、`recordSubjectDisplayName`、`summarizeBySubject`（按科目聚合，已删除科目归入 `（已删除）`）、`totalEffectiveSeconds`、`recoverInterruptedSession`（异常退出 `running → paused` 安全折算）等纯函数。
- 纯状态机 `src/shared/timer-engine.ts`：`createTimerSession`、`pauseTimerSession`、`resumeTimerSession`、`advanceTimerSession`（阶段轮转、到期提示与响铃事件、`MAX_ADVANCE_PHASES = 128` 与 `MAX_ADVANCE_SPAN_MS = 24h` 上限防护，大跳跃合并为单次提示）、`endTimerSession`（按有效秒数向下取整落记录）；不依赖 Electron/DOM，主进程与渲染层共用同一口径。
- 渲染层状态 `src/renderer/timer/TimerContext.tsx`：`TimerProvider` 与 `useTimerController()` 暴露 `ready`、`notice`、`dismissNotice` 及计时控制/科目/设置操作与错误态，`TimerControllerValue` 既有字段保持不变，供后续主页计时器卡复用；内置 15 秒周期心跳/落盘与跨页持续运行，`src/renderer/timer/chime.ts` 提供到期响铃。`App.tsx` 在 `TimerProvider` 内全局挂载 `TimerNoticeBanner`，提示跨页面可见（`role="status"`，可点「知道了」关闭）。

## 界面与设计令牌

### 视觉基线与外观

- 视觉基线为仓库内示意图 `docs/ui/home.jpg`（暗色，默认）与 `docs/ui/home-light.jpg`（亮色）；按 1512×982 视口对照。美术返工只升级外壳与页面视觉风格，不改变原有功能、数据布局与安全边界。
- 主窗口为**不透明无边框窗口**：`src/main/window-options.ts` 中 `frame: false`、`transparent: false`、`roundedCorners: true`、`thickFrame: true`、`backgroundColor = WINDOW_BACKGROUND_BY_THEME[theme]`（暗色 `#17151f` / 亮色 `#f3f0e8`），默认 1280×820、最小 960×640。页面用 `--gradient-window-bg` 无缝铺满整个窗口，**没有最外层圆角外壳、外边距、边框、阴影或外部极光光晕**；标题栏贴顶，侧边栏与主区域以圆角面板排列在窗口内，最大化时 `html[data-window-maximized='true']` 去掉面板间距与圆角。桌面可用的紧凑布局保证 1280×820 首屏不裁切主页主卡片。
- **自定义标题栏**（`src/renderer/components/TitleBar.tsx`）：左侧为渐变双星品牌图标（`BrandMarkGlyph`）+ 产品名「香香软软小南梁专属可爱学习大集吧」+ `v1.0 · 本地优先`；右侧为圆形最小化、最大化/还原、关闭按钮（`aria-label` 分别为 `最小化窗口` / `最大化窗口` / `还原窗口` / `关闭窗口`）。标题栏空白区域 `-webkit-app-region: drag` 可拖动、原生双击可最大化/还原，按钮区域 `no-drag`。
- **侧边栏**：独立圆角玻璃面板，顶部品牌头「学习工作台 / `v1.0 · 本地优先`」；分组标签「快速工具」「工作区」；主页、待办（真实未完成计数徽标，仅加载成功且今日未完成数 > 0 时显示，`aria-hidden` 不污染可访问名）、计时（不显示假状态点）、更多（学习统计/每日灵感/预设与技巧管理，分别使用统计条形图/星光/滑杆图标；**默认展开**，可点击收起/展开，与 `docs/ui/home.jpg` / `docs/ui/home-light.jpg` 视觉基线一致）；工作区区块含标题行、模式切换药丸（原生 `select` 经样式改造）、新建工作区、工作区行与可展开的对话线程占位及「新建对话」；底部资料库、个人与主题快捷切换按钮。侧边栏不再显示假待办数字 6 或常亮计时状态点。
- **主页视觉骨架**（`src/renderer/pages/HomePage.tsx`）：唯一 `h1` 为页面标题「主页」；英雄卡含眉题、单一文本节点的渐变标题「你好，今天想学什么？」、副标题、三枚置顶预设按钮（微积分 / 线性代数 / 英语）与「快速开始」CTA；下方三列布局为待办卡（`TodoCard`，第 06 张 ticket 真实数据，动态进度、快速添加、勾选/编辑/删除、卡内滚动）、计时器卡（含 `TimerRing` 渐变圆环与正计时/倒计时/番茄钟分段，仍为占位示意数据）以及右列的统计卡（`TrendChart` 趋势折线图）与灵感卡（编号条目与「换一批」）。计时器/统计/灵感的占位数据集中在 `src/renderer/pages/home-preview-data.ts`（不含待办），这些占位按钮为 `disabled` 且不触发后端写操作；真实计时交互已在 ticket 07 的计时页实现（待 PM 集成），统计/灵感真实交互归后续票 09/10/11。卡片右上角的「打开待办 / 计时页 / 学习统计 / 每日灵感」只是普通路由链接。
- **其它页面**：学习统计、每日灵感、预设与技巧管理、资料库、个人、工作区与 404 沿用升级后的 `PageShell` / `ComingSoonPanel` 卡片、标题、按钮与空状态样式；真实待办页 `TodoPage` 复用 06 的待办组件与 `todo.css`；真实计时页 `TimerPage` 由 ticket 07 实现。
- **计时页视觉与交互（ticket 07，基于 01 外壳与令牌）**：分段药丸模式切换（带 `aria-controls` 的 tablist/tabpanel，左右方向键切换，计时进行中/暂停时禁用）、渐变进度环表盘（外圈点状/光晕装饰，`TimerDial`）、绿点状态胶囊、大号时间、番茄钟阶段副标题、当前科目药丸、渐变主按钮（开始/暂停/继续）与描边结束按钮、科目管理面板（`SubjectPanel` / `DeleteSubjectDialog`）、最近计时记录（`TimerRecords`）与计时设置；全局应用内提示横幅跨页面可见（`TimerNoticeBanner`，`role="status"`，可「知道了」关闭）。`TimerProvider` / `useTimerController` 暴露状态接口供后续主页计时器卡复用，`TimerControllerValue` 既有字段保持不变。
- **设计令牌**：暗/亮两套配色均经 `src/renderer/styles/tokens.css` 的 CSS 变量定义；计时页样式 `src/renderer/styles/timer.css` 与计时组件只消费令牌，不硬编码颜色（允许在 `tokens.css` 以加法方式增补 `--timer-*` 语义令牌，现有令牌不删不改）。
- **截图资产**：主页截图 `docs/ui/screenshots/home-dark-1512x982.png` / `home-light-1512x982.png`（01/06 合并后外观，1512×982）；ticket 07 计时页截图 `docs/ui/timer-page-dark.png` / `docs/ui/timer-page-light.png`（已按合并后的 01 新外壳在 1512×982 视口重拍，含暗/亮两套主题与最近记录卡）。

### 设计令牌与主题

- 所有颜色、渐变、阴影/光晕、圆角、间距、字体排印、过渡与焦点环集中定义在 `src/renderer/styles/tokens.css`：`:root` 放字体、字号、间距、圆角等尺度令牌，`[data-theme='dark']` 与 `[data-theme='light']` 各定义同一组语义令牌（`--color-bg`、`--color-surface`、`--color-text*`、`--color-accent*`、`--gradient-brand`、`--gradient-aurora`、`--gradient-hero`、`--shadow-card`、`--radius-card`、`--titlebar-height` 及 `--timer-*` 计时页语义令牌等）。暗色表面使用提亮后的玻璃层次与描边光晕。
- 默认暗色：`index.html` 的 `<html lang="zh-CN">` 不预设静态 `data-theme`；preload 在页面脚本执行前通过同步 IPC 读取并写入持久化主题（异常/非法时回退到 `additionalArguments`/`process.argv` 中的 `--workbench-theme` 参数），`App.tsx` 只在拿到真实快照后才同步 `data-theme`（加载/失败态不覆盖 boot 主题），切换主题通过 `window.workbench.setTheme({ theme })` 写入 `settings.json`、同步原生窗口底色并在下次启动/重载恢复。
- `src/renderer/styles/app.css`、`todo.css`、`timer.css` 与各组件只消费 `var(--...)` 令牌，不硬编码颜色、渐变或阴影字面量；间距、圆角、字号、过渡分别来自 `--space-*`、`--radius-*`、`--text-*`/`--font-*`、`--transition-*` 与 `--focus-ring`。`tests/renderer/design-tokens.test.ts` 会扫描 `src/renderer` 下**全部 CSS**（含 `tokens.css` 以外的 `app.css`、`todo.css`、`timer.css` 及后续页面样式）与 TSX，检查两套主题令牌、`--color-bg` 一致性、所有 `var(--*)` 均有定义、无硬编码颜色/渐变，并按 WCAG 2.1 断言正文/辅助文字、状态色（success/warning/danger）与渐变按钮文字的对比度阈值均不低于 4.5:1。
- **首帧主题无闪烁**：主进程维护当前持久化主题，通过独立的同步 IPC 通道 `BOOT_THEME_CHANNEL`（`workbench:get-boot-theme`，`src/shared/contract.ts`；`src/main/backend/ipc.ts` 的 `registerBootThemeIpc`，复用发送方主帧/导航白名单校验，独立于 `IPC_CHANNELS` 的 20 个通道、不进入 `window.workbench`）向 preload 返回当前主题；preload 用 `ipcRenderer.sendSync` 读取并校验，异常/非法时回退到主进程经 `webPreferences.additionalArguments` 注入、出现在 `process.argv` 中的 `--workbench-theme=<theme>` 参数（`src/shared/theme-bootstrap.ts` 的 `formatThemeArgument` / `parseThemeArgument`）。`applyBootThemeToDocument` 在 `<html>` 一出现时即写入 `data-theme`（MutationObserver + `readystatechange`/`DOMContentLoaded` 兜底），因此亮色重载/冷启动首帧只出现 light，不依赖内联脚本，生产 CSP 仍保持 `script-src 'self'`、`connect-src 'self'`。
- 运行期切换主题后，后端快照变化经 `onSnapshot` 回调同步原生 `BrowserWindow.setBackgroundColor(WINDOW_BACKGROUND_BY_THEME[theme])`，原生窗口底色与页面主题保持一致。
- `--color-bg` 必须与主进程 `src/main/window-options.ts` 的 `WINDOW_BACKGROUND_BY_THEME` 严格一致：暗色 `#17151f`、亮色 `#f3f0e8`（首帧窗口底色与页面底色一致）。

### 如何按基线调整令牌

1. 对照 `docs/ui/home.jpg`（暗色）与 `docs/ui/home-light.jpg`（亮色），确定需要调整的是暗色块还是亮色块。
2. 只改 `src/renderer/styles/tokens.css` 中 `[data-theme='dark']` / `[data-theme='light']` 内对应语义令牌；新增语义令牌时两套主题都要补齐同名变量，避免组件里写回退颜色，并删除不再引用的令牌。
3. 若调整了 `--color-bg`，同步修改 `src/main/window-options.ts` 的 `WINDOW_BACKGROUND_BY_THEME`，保持首帧窗口底色与页面一致。
4. 尽量在 `app.css` / `todo.css` / `timer.css` 中复用现有类与令牌；确需新样式时只引用 `var(--...)`，不写十六进制、`rgb()`/`rgba()`、`hsl()` 或渐变字面量；若改变正文/状态色或渐变按钮文字，请重新跑对比度断言确保 ≥ 4.5:1。
5. 运行 `pnpm test`（含设计令牌与对比度回归测试）、`pnpm typecheck` 与 `pnpm build`，再用 `node scripts/smoke.mjs` 生成暗/亮两张截图与基线对照。

## 安全边界与架构

- **本地后端运行在 Electron 主进程**：`src/main/main.ts` 启动时打开 `openWorkbenchStore`（`src/main/backend/workbench-store.ts`）与 `openTimerStore`（`src/main/backend/timer-store.ts`，均为纯 Node、无 Electron 依赖，便于单测），并分别通过 `registerWorkbenchIpc`（`src/main/backend/ipc.ts`）与 `registerTimerIpc`（`src/main/backend/timer-ipc.ts`）注册固定 IPC 通道；首帧主题由 `registerBootThemeIpc` 单独注册同步读取通道；窗口控制由 `registerWindowControlIpc`（`src/main/window-controls.ts`）单独注册；正常关窗流程由 `src/main/timer-close.ts` 的关窗握手状态机驱动；冒烟启动门闩由 `src/main/startup-gate.ts` 提供（仅在设置 `STUDY_WORKBENCH_SMOKE_START_GATE` 时生效）。
- **渲染进程没有 Node 权限**：主窗口 `webPreferences` 设置 `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`、`nodeIntegrationInSubFrames: false`、`nodeIntegrationInWorker: false`、`webSecurity: true`、`webviewTag: false`、`allowRunningInsecureContent: false`、`backgroundThrottling: false`（最小化窗口时计时不被节流），且仅在开发模式开启 `devTools`（见 `src/main/window-options.ts`）。
- **Typed preload API（仅主帧）**：`src/preload/preload.ts` 只在 `process.isMainFrame === true` 时通过 `contextBridge.exposeInMainWorld` 暴露两个对象：
  - `window.workbench`（`WorkbenchApi`，共 **21 个方法** = 与 `IPC_CHANNELS` 一一对应的 **20 个白名单 invoke 通道方法** + 固定关窗事件订阅 `onAppCloseRequest`）：
    - 工作区/主题（7 个）：`getSnapshot`、`createWorkspace`、`renameWorkspace`、`deleteWorkspace`、`selectWorkspace`、`setActiveMode`、`setTheme`（对应 `workbench:*` 通道）。
    - 待办（5 个）：`getTodos`、`createTodo`、`updateTodo`、`setTodoCompleted`、`deleteTodo`。
    - 计时/科目（8 个）：`getTimerSnapshot`、`addSubject`、`renameSubject`、`deleteSubject`、`updateTimerSettings`、`saveTimerSession`、`commitTimerRecords`、`confirmAppClose`（对应 `timer:get-snapshot`、`timer:add-subject`、`timer:rename-subject`、`timer:delete-subject`、`timer:update-settings`、`timer:save-session`、`timer:commit-records`、`timer:confirm-close`）。
    - `onAppCloseRequest(listener)` 仅监听固定主进程 → 渲染进程事件 `APP_CLOSE_REQUEST_EVENT`（`timer:app-close-request`），返回取消订阅函数，不接受任意通道名。
    - 所有输入由主进程后端运行时校验；重命名/删除/选中必须携带模式并校验工作区归属；待办输入由主进程校验并采用临时文件 + 重命名的原子替换；计时相关通道校验科目存在、记录时间/有效秒数与配置上限、活动会话字段一致性与时间戳边界，非法载荷整体拒绝且不改内存/文件。
  - `window.windowControls`（`WindowControlsApi`）：`minimize()`、`toggleMaximize()`、`close()`、`getState()`、`onStateChanged(listener)`，状态形状为 `{ maximized: boolean, fullscreen: boolean }`；`onStateChanged` 返回取消订阅函数，preload 会把收到的状态事件归一化为布尔值。
  - 不暴露 `require`、`process`、`Buffer`、`module`、`ipcRenderer`、`electron`、文件系统或任意 IPC；子帧不暴露任何 API、也不注册监听。
- **首帧主题同步通道**：`BOOT_THEME_CHANNEL`（`workbench:get-boot-theme`）经 `registerBootThemeIpc` 注册，使用 `createIpcSenderGuard` 校验调用帧必须是主帧且 URL 通过导航白名单；不可信来源不返回主题。preload 只使用校验后的 `Theme` 值，非法/缺失/异常时回退到 `webPreferences.additionalArguments` 注入到 `process.argv` 的 `--workbench-theme` 参数或 `dark`。
- **窗口控制 IPC**：`WINDOW_CONTROL_CHANNELS` 固定为 4 个 `invoke` 通道 `window:minimize`、`window:toggle-maximize`、`window:close`、`window:get-state` 与 1 个主进程 → 渲染进程状态事件 `window:state-changed`。所有 `invoke` 通道复用 `createIpcSenderGuard` 做发送方校验（必须是主帧且 URL 通过导航白名单），处理器额外校验目标窗口归属（`event.sender === win.webContents`）、窗口未销毁，且**不接受任何参数**；`toggleMaximize` 在全屏、最大化和普通状态间切换并返回最新状态；`close` 通过 `setImmediate` 调度关闭以避免在 IPC 回调中同步销毁窗口；主进程监听 `maximize`/`unmaximize`/`enter-full-screen`/`leave-full-screen` 推送状态变化，`TitleBar` 据此更新最大化/还原按钮与 `html[data-window-maximized]`。
- **计时 IPC 与关窗握手**：全部计时/科目通道（含关窗确认 `timer:confirm-close`）都经 `createIpcSenderGuard` 校验调用帧必须是主帧且地址通过导航白名单，并逐项校验领域规则。主进程只向主窗口 `webContents` 发送固定事件 `APP_CLOSE_REQUEST_EVENT`（`timer:app-close-request`）；`src/main/timer-close.ts` 的 `createCloseHandshake` 保证关窗请求只发起一次，确认后销毁窗口，超时（默认 1.5 秒）先兜底暂停存储（独立短超时 500ms）再销毁窗口，迟到的确认不重复销毁。
- **IPC 发送方校验与单实例**：工作台、计时、首帧主题与窗口控制的通道都经 `createIpcSenderGuard` 检查调用帧必须是主帧且地址通过导航白名单，隔绝后续隔离 HTML 预览等子帧；主进程使用 `app.requestSingleInstanceLock()` 防止双开覆盖同一数据根。
- **导航与加载限制**：主进程拒绝 `window.open`（`setWindowOpenHandler` 返回 `deny`）；`will-navigate` 只允许当前本地页面（生产为 `dist/renderer/index.html`，开发为 Vite 地址同源）；移除应用菜单。自定义标题栏与无边框窗口不降低上述任何设置。
- **CSP**：`index.html` 中生产 CSP 为 `default-src 'self'`、`script-src 'self'`、`style-src 'self' 'unsafe-inline'`、`img-src 'self' data: blob:`、`font-src 'self' data:`、`connect-src 'self'`；开发模式下 Vite 插件仅在 serve 阶段放行内联脚本与本地开发地址（`http://localhost:5173`、`ws://localhost:5173`）以支持热更新与 React Refresh，生产构建保持严格策略。首帧主题走同步 IPC + preload 引导，不需要内联脚本。
- **路由**：hash 路由（`#/home`、`#/todo`、`#/timer`、`#/stats`、`#/inspiration`、`#/management`、`#/library`、`#/profile`、`#/workspace`），未知地址显示「页面不存在」。

## 目录结构

```text
src/
  main/
    main.ts                  # Electron 主进程入口、窗口生命周期、关窗握手、IPC 注册、主题底色同步与状态推送
    startup-gate.ts          # 冒烟冷启动门闩（仅 STUDY_WORKBENCH_SMOKE_START_GATE 生效）
    timer-close.ts           # 正常关闭暂停计时与确认/超时兜底状态机（纯逻辑）
    window-options.ts        # 窗口安全/外观选项、主题底色映射与导航白名单策略（纯函数，可单测）
    window-controls.ts       # 窗口控制 IPC 注册、窗口归属校验与状态事件绑定（无 Electron 依赖，可单测）
    backend/
      workbench-store.ts     # 工作区 JSON 文件持久化、目录布局与 CRUD
      timer-store.ts         # timer.json 持久化、版本校验、备份规范化、计时/科目领域校验
      ipc.ts                 # 工作台 IPC 通道、首帧主题同步通道、发送方守卫与原生窗口底色同步
      timer-ipc.ts           # 计时/科目 IPC 通道注册与关窗确认
  preload/
    preload.ts               # contextBridge 入口（仅主帧暴露 workbench 与 windowControls，同步首帧主题，固定关窗事件转发）
    api.ts                   # typed WorkbenchApi / WindowControlsApi 工厂与状态归一化
  shared/
    domain.ts                # 工作区领域类型、常量与快照辅助函数
    todo.ts                  # 待办领域类型与按日顺延纯函数
    timer.ts                 # 计时/科目类型、格式化与统计口径、异常会话恢复辅助
    timer-engine.ts          # 纯函数计时状态机（三模式、暂停/继续、阶段轮转、上限防护）
    contract.ts              # IPC 通道、固定事件名与请求/响应类型契约（含待办、计时、BOOT_THEME_CHANNEL 与 WindowState / WindowControlsApi）
    theme-bootstrap.ts       # 启动主题参数格式化/解析与首帧 data-theme 写入（MutationObserver + 兜底事件）
    global.d.ts              # window.workbench / window.windowControls 类型声明
  renderer/
    main.tsx / App.tsx       # React 挂载、TodoProvider/TimerProvider/快照加载、主题同步、路由与全幅窗口布局
    router.ts / useHashRoute.ts / actions.ts / error-message.ts
    todo/
      TodoProvider.tsx       # 待办状态 Provider 与 useTodos()
    timer/
      TimerContext.tsx       # TimerProvider、useTimerController()、心跳与关窗握手暂停落盘
      types.ts / chime.ts    # 计时控制器类型与到期响铃
    components/
      TitleBar.tsx           # 自定义标题栏（品牌区 + 最小化/最大化还原/关闭）
      BrandMark.tsx          # 渐变圆角双星品牌图标（尺寸 sm/md/lg，与标题栏共享 Glyph）
      Sidebar.tsx            # 侧边栏面板、导航、真实待办徽标、工作区与线程占位、主题切换
      TimerRing.tsx          # 主页计时器卡装饰圆环（CSS 令牌着色）
      TrendChart.tsx         # 主页统计卡趋势面积/折线图（CSS 令牌着色）
      Icon.tsx               # 统一线性图标集
      InlineNameForm.tsx / DeleteWorkspaceDialog.tsx
      PageShell.tsx / ComingSoonPanel.tsx
      todo/
        TodoList.tsx         # 待办列表（page / card 变体）
        TodoCard.tsx         # 主页待办卡片（第 06 张 ticket 真实待办）
      timer/
        TimerDial.tsx        # 计时表盘、模式 tablist、状态胶囊、科目药丸与操作按钮
        SubjectPanel.tsx     # 科目新增/重命名/删除
        DeleteSubjectDialog.tsx # 删除科目确认对话框
        TimerRecords.tsx     # 最近计时记录（最多展示 30 条）
        TimerNoticeBanner.tsx # 全局计时提示横幅（role="status"）
    pages/
      HomePage.tsx           # 主页视觉骨架（待办卡为真实数据，其余卡片占位）
      home-preview-data.ts   # 主页占位示意数据（不含待办）
      TodoPage.tsx           # 待办页（第 06 张 ticket）
      TimerPage.tsx          # 计时页（第 07 张 ticket）
      LibraryPage.tsx / WorkspacePage.tsx / SimplePlaceholderPage.tsx / NotFoundPage.tsx
    styles/
      tokens.css             # 尺度令牌 + [data-theme='dark'] / [data-theme='light'] 语义令牌（含 --timer-*）
      app.css                # 全幅窗口背景、标题栏、侧边栏、主页卡片与占位样式（只消费令牌）
      todo.css               # 待办页与主页待办卡片样式（只消费令牌）
      timer.css              # 计时页/表盘/科目/记录/提示横幅样式（只消费令牌）
scripts/
  build-main.mjs             # esbuild 打包主进程与 preload
  dev.mjs                    # 开发启动（Vite + Electron）
  smoke.mjs                  # 零依赖真机冒烟 + 截图脚本（CDP 驱动）
  lib/electron-harness.mjs   # 冒烟辅助库（参数解析、CDP 客户端、截图、CSP 分析、主题时间线等）
  ticket-worktree.ps1        # 并行施工 worktree 脚本（见 docs/agents/parallel-workflow.md）
tests/
  backend/                   # 工作区/待办/计时存储与备份/写失败注入、IPC 契约并集与计时 IPC、信任边界测试
  main/                      # 窗口安全、preload 暴露、首帧主题、关窗握手、窗口控制、窗口底色同步、启动门闩测试
  renderer/                  # 壳层/主页/待办/计时页与控制器、跨页集成、设计令牌、标题栏、侧边栏视觉、可访问性等测试
  shared/                    # 待办与计时领域规则、计时引擎、统计口径纯函数测试
  smoke/                     # 冒烟辅助库（electron-harness）单测
  helpers/                   # 临时目录、假 IPC/window、窗口控制 stub、工作台与计时 harness
docs/
  agents/                    # agent 协作约定（并行施工、术语、tracker 等）
  adr/                       # 架构决策记录
  ui/                        # 视觉基线图 home.jpg / home-light.jpg；主页与计时页截图
.scratch/v1-foundation/      # v1 规格、路线图与 22 张施工 tickets
```

## 测试与验收基础

- 测试框架：Vitest（Node 环境测主进程/preload/后端/设计令牌源文件；jsdom 环境测渲染层）。`pnpm test` 运行全部用例（分 backend / main / renderer / shared / smoke 套件）；本分支合并 01/06 后当前为 **36 个测试文件、371 项用例全部通过**（`pnpm typecheck` 与 `pnpm build` 同步通过；后续集成如再增删测试以实际运行结果为准）。
- 渲染层测试不启动 Electron，而是用 `tests/helpers/workbench-harness.ts` 把真实 `openWorkbenchStore` + `openTimerStore` + 真实 `registerWorkbenchIpc` / `registerTimerIpc` + 真实 `createWorkbenchApi` 串起来，经 `window.workbench` 驱动整个界面，覆盖重启后持久化；`tests/helpers/window-controls-stub.ts` 提供可控的 `window.windowControls` 替身。
- 覆盖范围：
  - 工作区存储：默认工作区、目录布局、模式隔离、重命名/删除/选中、重启恢复、非法输入、路径安全、损坏设置回退；
  - 待办：存储持久化与输入校验、领域单测（跨日顺延、连续多天未完成、完成当天顺延标识消失、早于完成日的只读历史视角等）、写盘失败一致性与损坏文件备份/备份失败保护、跨午夜自动刷新与历史完成态界面、待办页与主页待办卡片集成（增删改、勾选/取消、按天查看、重启恢复、跨工作区/跨模式数据一致、无通知弹窗）；
  - `timer.json` 存储：缺失/首次写入、重启恢复、损坏 JSON/未知版本/部分非法条目先备份再规范化、备份失败不覆盖原文件、unique 备份、写盘失败注入不改内存/文件且队列继续、科目增删改与删除科目统计口径、计时中拒绝修改设置、活动会话模式一致性与模式时长/设置一致性校验、未来时间戳 paused 会话拒绝、stopwatch/全模式累计时长墙钟上限（含 1e15 与超墙钟时长拒绝）、记录校验与原子拒绝、历史记录豁免、异常退出 running→paused 恢复；
  - 计时引擎与控制器：三模式、暂停不计时、边界竞态暂停按自然完成处理、大时间跳跃补完上限与单次提示/响铃合并、周期心跳、重载不补写、关窗握手暂停落盘及落盘失败不确认交由超时兜底、提示与响铃、加速时钟测试、异常退出恢复为 paused 且不自动补写、跨页持续计时；
  - IPC 契约与安全边界：`IPC_CHANNELS` 20 个 invoke 通道（7 工作区/主题 + 5 待办 + 8 计时）注册与 preload 21 个方法（20 个通道方法 + `onAppCloseRequest`）对应；`BOOT_THEME_CHANNEL` 独立同步通道；`WINDOW_CONTROL_CHANNELS` 4 个 invoke + 1 个 `window:state-changed` 事件；`APP_CLOSE_REQUEST_EVENT` 固定事件；preload 固定事件订阅不暴露 Node 能力；工作台/计时/主题/窗口控制通道的发送方信任边界；窗口安全选项（含 `backgroundThrottling: false`）与导航白名单；关窗握手状态机（含兜底 `pauseStore()` 永不 resolve 时独立短超时仍销毁窗口）；窗口控制（发送方、窗口归属、拒绝多余参数、最大化切换与关闭调度）；首帧主题（启动参数解析、MutationObserver/兜底写入、加载态保持 boot 主题不闪回、preload 经同步 IPC 读取与回退、boot theme IPC 来源校验）；原生窗口底色同步；preload 暴露面（仅主帧、API 键与子帧隔离）；启动门闩与冒烟辅助库单测；
  - 计时页 UI 与跨页集成：计时页视觉结构/分段模式药丸 tablist/表盘/状态胶囊/科目管理/记录/设置/提示横幅、页面路由与占位壳、跨页面计时连续性集成（切页不中断、倒计时结束在其它页面弹出提示、暂停跨页不丢且不计时）；
  - 界面与可访问性：标题栏交互（标签、状态同步、点击调用）、删除确认框与 `InlineNameForm` 可访问性（焦点陷阱/恢复、Escape、IME composing）、设计令牌（亮/暗两套变量、`--color-bg` 与 `WINDOW_BACKGROUND_BY_THEME` 一致、全部渲染 CSS 无硬编码颜色/渐变且 `var(--*)` 均有定义、WCAG 对比度 ≥ 4.5:1）、主页视觉骨架（唯一 `h1`、英雄卡与三列卡片、真实待办卡与占位按钮无副作用）、侧边栏视觉（品牌头、分组、真实待办徽标与无假状态点、模式切换与主题切换）、启动直达主页与全部侧边栏入口、工作区新建/重命名/删除确认/模式隔离/主题切换/线程占位。
- 静态检查：`pnpm typecheck`（严格模式）与 `pnpm build` 均须通过。

### 真机冒烟与截图（`scripts/smoke.mjs`）

`scripts/smoke.mjs` 是零额外依赖的 Node 22 ESM 脚本，通过远程调试端口（CDP）驱动**生产构建**的 Electron 应用，验证真实渲染、主题持久化与亮色重载/冷启动首帧时间线、CSP、preload 暴露面、工作区 CRUD 与 06 待办 API 初始状态，并输出暗/亮两张主页截图。`window.workbench` 的通道键集合由脚本从 `src/shared/contract.ts` 的 `IPC_CHANNELS` 动态派生（合并后当前 20 个：7 工作区/主题 + 5 待办 + 8 计时），并追加 07 的固定事件订阅方法 `onAppCloseRequest`（合计 21 个方法），不再硬编码旧通道数。`package.json` 暂无 smoke 别名，直接运行：

```powershell
$env:PATH = 'D:\devtools\node-v22.24.0-win-x64;' + $env:PATH
node scripts/smoke.mjs --help          # 查看全部选项
node scripts/smoke.mjs                 # 先构建，再运行完整冒烟（含写操作 CRUD、主题时间线与冷启动首帧验证、截图）
node scripts/smoke.mjs --width 1512 --height 982   # 标准基线视口完整冒烟
node scripts/smoke.mjs --width 1280 --height 820   # 默认桌面窗口紧凑视口完整冒烟
node scripts/smoke.mjs --skip-build --screenshots-only --out docs/ui/screenshots
```

常用选项（与 `node scripts/smoke.mjs --help` 一致）：

| 选项 | 说明 |
| --- | --- |
| `--out <dir>` | 截图输出目录，默认 `<工作树>/docs/ui/screenshots` |
| `--width <n>` / `--height <n>` | 视口尺寸，默认 `1512` × `982`（与 `docs/ui/home*.jpg` 基线一致） |
| `--skip-build` | 跳过构建，直接使用现有 `dist/` 与 `dist-electron/`（缺失会报错提示） |
| `--screenshots-only` | 仅启动检查、主题切换、亮色重载时间线验证与两张截图，跳过写操作 CRUD 与亮色冷启动重启校验 |
| `--keep-data` | 保留本次临时数据目录、Chromium profile 与重启 profile 便于排查 |
| `--timeout <ms>` | 等待与步骤超时，默认 `30000` |
| `--json` | 仅向 stdout 输出最终 JSON 结果（日志与构建输出走 stderr） |
| `-h`, `--help` | 显示帮助 |

- 每次运行都会在系统临时目录创建独立的数据目录（`STUDY_WORKBENCH_DATA_DIR` 指向临时 `data/`）与 Chromium profile，不读写正式用户数据；退出时只按本次启动的 PID 结束 Electron（Windows 用 `taskkill /PID <pid> /T /F` 兜底），不按镜像名误杀其它 Electron 进程。
- 单实例锁：脚本依赖 `app.requestSingleInstanceLock()`，运行前请先关闭其它已打开的 Electron 开发实例或残留冒烟进程，否则 Electron 会在调试连接就绪前提前退出（脚本会给出提示）。
- 亮色无闪回验证：切换到浅色主题后，脚本通过 `Page.addScriptToEvaluateOnNewDocument` 注入 `MutationObserver` 时间线采集脚本并 `Page.reload`，断言 `data-theme` 时间线只出现 `['light']`；完整模式还会关闭首实例并以同一数据目录重启。重启实例启动时设置测试用启动门闩环境变量 `STUDY_WORKBENCH_SMOKE_START_GATE`（主进程在 `whenReady` 后创建 `BrowserWindow` 并 `await loadURL('about:blank')`，随后在业务 `loadFile`/`loadURL` 之前等待门闩文件出现；仅设置该环境变量时生效，生产默认不设置、无影响）。脚本轮询 `/json/list` 找到已就绪的 `about:blank` page target，直连其独立的 `webSocketDebuggerUrl`，依次执行 `Page.enable`、`Page.addScriptToEvaluateOnNewDocument` 注入主题时间线脚本，再写入门闩文件放行业务导航；业务首文档在自身脚本执行前即获得时间线观察器，随后断言重启首帧时间线只出现 `['light']`、无暗色闪回。正常路径不进入 `Page.reload` 回退、不产生「首帧需人工确认」等首帧 warning；降级回退仅作为异常保护保留（触发时写入 `warnings`，不能视为自动验证通过，真实失败会明确报告）。
- 数据检查：脚本初始即核对 `settings.json` 与 `todos.json` 存在且有效、`todos.json` 为空清单、`getTodos()` 返回空 `items`，完整模式布局检查包含 `todos.json`；初始空数据下主页待办卡为空态是因为真实数据为空，不造示例数据。
- 输出截图：默认保存到 `docs/ui/screenshots/home-dark-1512x982.png` 与 `home-light-1512x982.png`（文件名随 `--width`/`--height` 变化，例如 `--width 1280 --height 820` 生成 `home-dark-1280x820.png` 与 `home-light-1280x820.png`），脚本日志与最终摘要会列出路径、尺寸与字节数。

### 真机验收要点

- **暗/亮基线与视口**：默认暗色启动直达 `#/home`，`document.title` 含产品名；视口与请求一致（`1512×982 @1x`），对照 `docs/ui/home.jpg`（暗）与 `docs/ui/home-light.jpg`（亮）检查无边框全幅窗口（没有最外层圆角外壳/极光留边）、标题栏、侧边栏面板（「更多」默认展开）与主页三列卡片；标准 `1512×982` 下计时环约 `232px`、描边 `10.5px` 并带柔光；`1280×820` 紧凑断点下计时环缩到 `200px`，首屏不裁切主卡片。两种视口均可运行完整 smoke（`--width 1512 --height 982` 与 `--width 1280 --height 820`）。
- **主题切换与持久化**：真实点击带 `aria-label="切换到浅色主题"` 的按钮后 `html[data-theme]` 变为 `light`、按钮标签变为 `切换到深色主题`、`getSnapshot().settings.theme === 'light'`，磁盘 `settings.json` 写入 `theme: "light"`，主进程同步原生窗口底色；重载/重启应直接以 `light` 渲染，不出现 `dark` 首帧；完整 smoke 会在亮色 `Page.reload` 与冷启动重启两条路径自动断言 `data-theme` 时间线只出现 `['light']`（正常无 warning、无 fallback）。
- **窗口控制与手势**：脚本自动验证 `window.windowControls` 暴露的键精确匹配（`close`、`getState`、`minimize`、`onStateChanged`、`toggleMaximize`）且 `getState()` 返回 `{ maximized: boolean, fullscreen: boolean }`；真机验收使用真实鼠标输入验证最小化按钮、拖动标题栏空白区、双击标题栏最大化/还原与关闭（本轮实测结果见「手工验收记录」）。
- **CSP 与安全**：页面生产 CSP 满足 `script-src 'self'`（无 `unsafe-inline`/`unsafe-eval`）且 `connect-src 'self'`（不含 localhost）；`window.workbench`（20 个通道方法 + `onAppCloseRequest`，共 21 个方法）与 `window.windowControls` 键集合精确匹配；`require`、`process`、`Buffer`、`module`、`ipcRenderer`、`electron` 均为 `undefined`；`window.open('https://example.com')` 被拦截返回 `null`；首帧主题同步通道仅信任主帧白名单来源。
- **无报错**：运行期间无未处理异常、`console.error`、日志错误、网络加载失败或 HTTP ≥ 400；启动后无意外 `dialog`/`alert`。
- **CRUD 与数据布局（完整模式，非 `--screenshots-only`）**：备考/探索两模式创建工作区、重命名并落盘 `workspace.json`，核对 `settings.json`、`todos.json`、`workspaces/<mode>/<id>/workspace.json`、`学习档案.md`、`library/INDEX.md`、`artifacts/`、`threads/threads.json` 布局完整；跨模式重命名与空名称被拒绝；删除后目录清理且列表恢复仅剩「默认工作区」。
- **待办与侧栏**：主页待办卡与待办页共用 `TodoProvider` 数据；初始真实数据为空时主页待办卡与待办页显示空态，不造示例数据；真实新增/勾选/取消/编辑/删除后侧栏真实未完成徽标同步变化（仅加载成功且今日未完成数 > 0 时显示，无待办或加载失败时不显示假数字）；计时项不再显示常亮状态点；「更多」子项默认展开，可点击收起/展开。
- **计时页（ticket 07，已按 01 新外壳对齐）**：路由 `#/timer` 可完成科目新增/重命名/删除、三模式切换与计时开始/暂停/继续/结束、记录展示与设置修改；暗/亮实机截图资产为 `docs/ui/timer-page-dark.png` / `docs/ui/timer-page-light.png`（合并后的 01 新外壳、1512×982 视口，含暗/亮主题与最近记录卡）。
- **环境**：Node 22 在 PATH 中（`node -v` 为 v22.24.0）、`pnpm -v` 为 11.22.0、Electron 锁定 `44.10.2`。

### 手工验收记录（2026-12-22，Windows 11 Build 26300，150% 缩放）

> 以下为主仓库已合并的 01/06 基线验收记录；ticket 07 分支合入 `master` 后的最终联调、冒烟、用例数量与计时页截图由集成验收统一补充。

- **亮色重载与冷启动首帧无闪回（自动）**：`node scripts/smoke.mjs --skip-build --out docs/ui/screenshots` 完整模式全部检查通过、0 失败、无 warnings（检查项数量以脚本实际输出为准）；切换浅色主题后 `Page.reload` 采集的 `data-theme` 时间线仅为 `['light']`，`settings.json` 持久化为 `light`；完整模式重启实例时设置 `STUDY_WORKBENCH_SMOKE_START_GATE` 门闩，待主进程创建窗口并加载 `about:blank` 后轮询 `/json/list` 找到该 page target，直连其 `webSocketDebuggerUrl` 执行 `Page.enable` 与 `Page.addScriptToEvaluateOnNewDocument` 注入时间线脚本，再写入门闩放行业务导航；业务首文档在自身脚本执行前即被时间线观察，重启后 `dataset.theme`、快照与磁盘主题均为 `light`，首帧时间线只出现 `['light']`、无暗色闪回。正常路径不进入 `Page.reload` 回退、无「首帧需人工确认」warning；降级回退仅作为异常保护保留，出现 warning 不能视为自动通过。曾记录的真机手势验收方式（真实鼠标最小化、拖动标题栏、双击最大化/还原等）保留在下一条。
- **窗口手势（真实鼠标输入 + User32 窗口状态校验）**：
  - 最小化按钮点击：窗口进入最小化（`IsIconic=true`），还原后恢复原位置与前台状态。
  - 拖动标题栏空白区：物理鼠标轨迹 `(1318,206) → (1438,276)`，窗口物理位置由 `(309,149)` 移动到 `(423,215)`（dx=114、dy=66），拖动生效。
  - 双击标题栏空白区：窗口最大化（`IsZoomed=true`），`document.documentElement.dataset.windowMaximized === 'true'`，窗口物理区域为 `(-11,-11,2582,1550)`；还原后 `IsZoomed=false`、`dataset.windowMaximized === 'false'` 并恢复原窗口位置与尺寸。
  - `windowControls.minimize()` API 调用后窗口进入最小化，验证 preload 窗口控制链路正常。
- **视觉验收**：重新生成并目视核对 `docs/ui/screenshots/home-dark-1512x982.png` 与 `home-light-1512x982.png`（暗色提亮玻璃表面、标准 1512×982 下计时环约 232px / 10.5px 描边带柔光、双星品牌图标与窗口按钮描边；亮色奶油主题与对比度加深；侧边栏「更多」默认展开与基线一致；已去除最外层圆角外壳/极光留边）；另以 `--width 1280 --height 820` 运行完整 smoke 并核对 `home-dark-1280x820.png` / `home-light-1280x820.png`，紧凑断点计时环 200px、首屏不裁切主卡片，待办卡空态为真实数据为空、不造示例数据。
