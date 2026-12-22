# 09: 学习统计

**What to build:** 学习统计页与个人页学习统计入口：数据源仅为计时器记录；折线图展示最近 7 天 / 30 天（可切换）每天累计学习时长；饼图展示所选日期各科目时长占比（默认今天，可切换日期）；无数据时展示引导空状态；个人页显示累计时长概览与进入学习统计页的入口。图表标签、图例、时长格式清晰可读。

**Blocked by:** 07：计时器与科目

**Status:** ready-to-merge

- [x] 折线图按 7 天 / 30 天展示每日累计时长，切换生效，数据与计时记录一致
- [x] 饼图展示所选日期各科目时长占比，默认今天、可切换日期，数据与计时记录一致
- [x] 无数据时显示空状态引导
- [x] 个人页显示累计时长概览与统计页入口
- [x] 聚合逻辑有单测覆盖（无记录、跨天、科目删除等边界）

## Comments

- 2026-12-22 PM 审核（基于 `ticket/09-study-statistics` @ `7f04553`，两轴并行子审查 + PM 复跑，按 `docs/agents/review-standards.md`）：**需返工**。
  - **Spec 轴：通过**。原票 5 条验收项均真实实现：折线图 7/30 天（按 `record.date` 本地归档日、含今天、闭区间）、饼图所选日期默认今天可切换（未来日期钳制、已删除科目复用 `summarizeBySubject`/`resolveSubjectDisplayName` 标「（已删除）」）、空态引导、个人页累计概览与 `#/stats` 入口、纯聚合单测（无记录/跨天/跨月跨年闰日/零秒/科目删除/重命名）齐全；数据源仅计时器记录，无 scope creep，设计令牌与亮暗截图可读；定向新增测试 29/29、设计令牌 12/12、build 通过；PM 单独复跑 `pnpm verify`：50 文件 594 用例全过、build 通过。审查期间多任务并发曾引起既有测试超时，非本票逻辑失败。
  - **Standards 轴阻塞项**：
    1. **P1 CSS 全局命名冲突污染主页**：`src/renderer/styles/stats.css:36-49` 定义全局 `.stats-card`、`stats.css:224-259` 定义 `.stats-summary`、`stats.css:592-595` 窄屏改 `.stats-card`；与主页 `app.css:1829-1838`（`HomePage.tsx` 的 `.card.stats-card` / `.stats-summary`）双向污染（主页统计卡被加 `gap`/改圆角，统计页 `dl.stats-summary` 被注入 `align-items: baseline; margin-top`）。`App.tsx` 静态导入 `StatsPage` 使 `stats.css` 全局常驻。要求将 `stats.css` 规则限定在 `.stats-page` 下或统一唯一前缀（如 `study-stats-*`），补主页/统计页样式回归验证。
    2. **P2 README 未同步**：分支未改 README，仍写「学习统计…尚未实现，对应页面目前是占位」「个人页的学习统计入口归 ticket 09」，目录树/样式清单/测试覆盖/截图资产均未包含统计页与 `StudyStatsCard`、`stats.css`、`src/shared/stats.ts`、`stats-*.png`、`profile-stats-*.png`。返工需同步本票相关 README 段落，不缓存易过期计数、不改其它票状态。
    3. **P2 验证证据**：合并前在稳定环境再跑 `pnpm verify` 并记录通过结果（当前新增测试/设计令牌/build 已通过，PM 单独复跑 verify 已全绿；返工后需再确认）。
  - **非阻塞建议（记录 backlog，可随返工顺手处理，不作为本轮阻塞）**：日期工具是仓库第三份实现（`stats.ts` 的 `parseDateKey/isDateKey/shiftDateKey` 与 `todo.ts`/`timer.ts` 重复），建议抽共享 `date-key` 模块与 `DateKey` 类型；`StatsPage`/`StudyStatsCard` 无跨午夜自动刷新（复用 `TodoProvider` 的午夜定时模式抽 `useTodayKey`），渲染期调用 `new Date()` 不纯；`stats.css` 有重复色阶/卡片/药丸/指标样式可收敛；图表固定渐变 id 改用 `useId()`、折线图补可访问数据摘要、>8 科目颜色循环需归并或区分；`StatsPage` 与 `SubjectShareChart` 重复计算总秒数；`StudyStatsCard` 可加 `useMemo`；零秒记录时页眉「共 1 条」与空态「还没有计时记录」文案矛盾；跨年日期标签缺年份；renderer 测试依赖 `circle[data-date]`/`data-seconds` 测试钩子与真实时钟，建议改为可访问行为断言并固定时钟。
  - 返工范围以 P1 + README 同步 + 稳定 verify 证据为准；完成后 commit 带 `(ticket 09)`，不改票文件，不合并 master。
- 2026-12-22 返工复审通过（PM + 两轴并行子审查）：基于 `ticket/09-study-statistics` @ `3cd12d3`（含同步 master 的合并提交 `d889b23`）。Standards 轴：P1 `stats.css` 已全量改为 `study-stats-*` 唯一前缀（含媒体查询与 reduce-motion），DOM 类名与渐变 id/CSS 引用同步，构建 CSS 中 `.stats-card`/`.stats-summary` 仅剩 app.css 一处/两处；新增 `tests/renderer/stats-styles.test.ts`（4 用例）静态扫描 + jsdom 加载双 CSS 断言计算样式互不污染，能真实拦截旧冲突；样式等价去重（卡片/载入表面、日期控件基类、饼图 8 色变量）无回归；README 已同步页面/目录/样式/测试/截图/验收要点且未缓存易过期计数。Spec 轴：原票 5 条验收项返工后仍全部满足，无范围蔓延，数据源仅计时记录、7/30 天与日期切换、已删除科目口径、空态、个人页入口均正确；截图与等价改名后的 UI 一致（未重拍非阻塞）。独立复跑 `pnpm verify`：typecheck 通过，51 个测试文件 / 598 用例全过，build 通过。结论：验收通过，进入 `ready-to-merge`，由 `finish` 门禁合并。非阻塞 backlog：共享日期工具/useDateKey、跨午夜刷新、固定渐变 id 改 `useId()`、>8 科目配色、零秒记录空态文案、跨年标签、测试时钟固定、`stats-styles.test.ts` 对 app.css 精确声明值略脆、下次 UI 变更时重拍截图。
