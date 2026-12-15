# ADR-0033：提交历史的列宽按 locale 与列表宽度实测决定

- 状态：Accepted（2026-11-12；2026-12-15 修订图轨上限与标题下限）
- 相关：`src/client/time-column.ts`、`src/client/use-time-column.ts`、`src/client/commit-columns.ts`、`src/client/use-element-width.ts`、`src/client/git-graph.ts`、`src/client/CommitGraph.tsx`、`src/client/OverviewTab.tsx`、`src/client/overview-rows.tsx`、`src/client/css/overview.ts`、ADR-0023

## Context

wide 档的提交行是五列网格：`graph | 标题 | 哈希 72px | 作者 120px | 相对时间`。最后两处宽度是常量，各自出了问题：

- **相对时间列固定 96px**。这一列的文案由 locale 决定，长度差异极大：中文「刚刚 / 9999 天前」实测 53px，俄文「9999 дн. назад」83px。96px 对中文留下约 40px 空带（用户最初问的「最右侧那段空白」就是它），对俄文又刚好贴边。按语言写一张宽度表也不行：`ctx.locale` 只暴露 `register` / `bind`，不暴露当前 locale id，未来还会加语言，且字号档会缩放。
- **五列的最小宽度大于历史列的最小宽度**。`.gp-col--mid` 的 `min-width:150px`，左右栏与分隔条再吃掉固定宽度，于是面板 621–900px 时历史列只有 150–350px，而五列最小需要 ~436px。网格因此溢出自己的行：最右的日期列探出行右缘（在选中底色和 hover 底色之外），同时列表获得横向滚动能力——`overflow-y:auto` 让 `overflow-x` 的计算值变成 `auto`。选中底色是滚动口 padding box 的绝对定位子元素，不随内容滚动，任何 `scrollLeft ≠ 0` 都会把它和行错位，用户看到的正是「底色到日期中间就断了」。
- **图轨宽度跟着已加载历史的 lane 数无限增长**。历史图默认包含所有分支（`--branches --remotes --tags`）；一个 205 个分支的仓库，第一页只开到 15 条 lane（210px），滚到底加载第二页后最高开到 44 条 lane（616px）。历史列实宽只有约 560px 时，图轨被分到 467px，把三列档的标题轨压成 0px：图上只剩顶部 4 条线、日期还在，中间整片提交说明消失；滚回顶部后仍按全量 lane 渲染，文字不会回来（2026-12-15 实测）。

备选被否掉：**按 locale id 查表**（拿不到 id、新增语言要改代码）；**继续用固定 96px 只调小**（俄文会被裁）；**把五列改成两行**（wide 档的信息密度是有意的，stacked/compact 已经把两行式用掉了）；**允许横向滚动兜底**（正是错位的原因）。

## Decision

### 日期列：量当前 locale 的实际输出

`time-column.ts` 是纯策略：四个样本按键取各单位的最大形态（`time.justNow`、59 分钟、23 小时、9999 天——四位数覆盖任何真实提交），取最宽者 `ceil(px) + 4`，夹在 `[56, 96]`。`use-time-column.ts` 用 canvas 按 `11px + 继承字体族` 量：canvas 返回未缩放的 CSS px，与 grid 轨道同单位；DOM 探针返回的是面板 zoom 后的像素，需要再除回去。语言切换靠「渲染出来的标签串」触发重算（`t()` 的引用是稳定的，看不出语言变化）。

无法测量（无 canvas、字体字符串被 canvas 拒绝、标签为空）时回落到 96px：宁可宽一点，也不要一个塌掉的轨道。

### 列集：按列表实测宽度决定丢哪一列

`commit-columns.ts` 是纯策略，`use-element-width.ts` 只用 ResizeObserver 量列表自身宽度。三档：

| 档位 | 模板 | 何时使用 |
| --- | --- | --- |
| 五列 | `graph 标题 哈希 作者 日期` | 列表宽 ≥ graph + 100 + 72 + 120 + 日期 + 52 |
| 四列 | 丢作者 | ≥ graph + 100 + 72 + 日期 + 44 |
| 三列 | 丢哈希 | 其余 |

- 先丢作者、再丢哈希：两者在提交详情页和 hover 卡片里都还有，标题与日期没有替代入口。
- 阈值是**舒适线**（标题至少 100px），不是 fit 判定：真正保证不溢出的是下面两条轨道约束。
- 图轨与标题轨都可收缩：图轨 `minmax(0, graphW)`，标题轨 `minmax(0,1fr)`；`.gp-graph-cell` 加 `overflow:hidden` 把 SVG 裁到实际宽度。固定图轨是最初修好「日期探出行外」后仍然溢出的原因。
- **图轨 lane 预算封顶**：`git-graph.ts` 的 `GRAPH_MAX_LANES = 15`（首页常见 5–15 条并发 lane 的上界）与 `graphColumnLanes(rows)` 只把前 15 条 lane 计入列宽；`CommitGraph` 收到封顶后的 lane 数，超出的 lane 由 `.gp-graph-cell` / SVG 视口裁掉。这样后续分页即使打开 40+ lane，图轨也有确定性上界，不会把标题挤没。
- **标题保底**：三列档已经没有哈希 / 作者可丢，`commitColumns` 先算标题下限 `min(100, 可用宽 − 日期 − 轨道间隙/内边距)`，再把图轨上限压到 `可用宽 − 日期 − 标题下限 − 间隙/内边距`。图轨因此先收缩、SVG 裁切，标题至少保住舒适宽度；在 150px 的列下界，图轨让到 0，标题拿走日期和间隙之外的全部空间（中文日期轨下约 56px），日期不被裁。
- 首帧 `available = 0` 保留五列：所有宽度都从它降级，避免窄栏先闪一帧降级布局。
- `.gp-history__list` 的 `overflow-x:hidden` 是**兜底**，不承担拟合：轨道约束保证行不出框，禁止横向滚动保证底色不会与行错位。

## Consequences

- 中文的日期列从 96px 收到 58px，那 38px 还给标题；俄文 88px 仍不裁切。没有 locale 触顶 96。
- 窄历史列（面板 621–900）会丢掉作者列，更窄时再丢哈希列——这是可见的信息损失，但比日期被裁或底色错位好；hover 卡片与详情页仍有这两项。
- 图轨在窄档会被裁（多 lane 仓库只看得到左侧部分 lane）；超过 15 条 lane 的历史页，第 16 条之后的节点与连线也会被裁。这是有意取舍：提交说明是行的主内容，图是辅助；不能再用标题消失换完整图宽。
- 三列档的图轨最多占到「标题保底 100px」为止；150px 列下界时图轨为 0，标题拿到剩余宽度（约 56px，随日期轨宽度变化）。五列 / 四列档在阈值内仍按原样给图轨 `graphW`，因为阈值已经保证标题 ≥ 100px。
- 极端窄（低于 `.gp-col--mid` 的 150px 下界）无处可让，日期会被 `overflow:hidden` 裁掉；这个宽度布局自身已不可用，未再为它设兜底档。
- 新增的常量与 CSS 是双源：`test/unit/commit-columns.test.mjs` 钉 `gap` / 横向 padding，`test/unit/time-column.test.mjs` 钉 `.gp-commit-date` 的 `font-size`。改 CSS 必须同步常量，否则所有阈值一起偏。
- `test/e2e/history-time-column.mjs` 是这条契约的浏览器侧钉子：语言切换（zh↔de）、字号放大档、七个面板宽度（含 621 这个 150px 下界）下的「不溢出 / 日期在行内 / 底色与列表同宽 / 无横向滚动」。窄档用俄文（88px 日期轨）跑，保证回归能真的红。
- `test/e2e/history-graph-width.mjs` 钉住这次回归：第一页 1 条 lane、第二页放一个 44 父合并提交；加载第二页再滚回顶部，标题仍 ≥ 100px、哈希仍在、图轨 ≤ 15 lane，且列表不横向溢出。`test/unit/git-graph.test.mjs` 钉 `graphColumnLanes` 的封顶，`test/unit/commit-columns.test.mjs` 钉超宽图在三列档下不给标题留 0px。
- 字号档（`data-font-delta` 的 `zoom`）不参与测量：canvas 与 grid 轨道都在未缩放坐标系，缩放同时作用于文字和轨道。
- 未来若日期单位增加（例如「刚刚」之外的秒级、或带年份的绝对日期），必须同步 `time-column.ts` 的样本表，否则列会被量窄。
