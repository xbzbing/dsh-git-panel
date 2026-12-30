# ADR-0044：输入框标记的四档外观与旧配置迁移

- 状态：Accepted（2026-12-02）
- 相关：issue #165、ADR-0029（wire 命名空间）、`src/host/types.ts`、`src/client/GitPill.tsx`、`src/client/css/config.ts`、`src/client/jump.ts`、`src/client/PillConfig.tsx`

## Context

输入框左侧的 Git 标记原来只有「显示 / 隐藏」一个布尔（`showInputPill`），外观写死成 999px 圆角的描边胶囊。issue #165 的诉求来自定制皮肤：胶囊在这一排（附件、模型选择都是无边框图标或文字）里视觉重量偏重，圆角语汇也和克制圆角的皮肤冲突。用户只能靠 CSS 覆盖内部类名，插件改版换类名或换皮肤就失效。

讨论后确定的目标是「可选的克制外观，默认不变」，并且两个文本档要保留状态语义与可点击性，而不是退回一段不可点的纯文字。这里有三处跨半边的决策需要记住理由，否则后人很容易把它们「简化」回去：

1. 四档只分在 CSS 类上，还是拆成几种 DOM？
2. 旧配置怎么迁移？配置 schema 有没有默认值会直接影响能不能迁移。
3. 文本档的前导图标从哪里取当前页？

## Decision

### 1. 四档 = 一个按钮 + 一组 CSS 类

`markerStyle: 'off' | 'pill' | 'color' | 'plain'`，默认 `pill`：

- `off` 不渲染标记，改在 Git 标签旁显示状态圆点（沿用旧行为）；`pill` 是原来的胶囊，类和形态都不变。唯一例外是 `invalid-repo` / `timeout` / `cancelled` 的降级标签，见 Consequences。
- `color` 去掉描边、底色、999px 圆角与固定 28px 高度，保留仓库名的 business 色与分支的绿 / 橙；`plain` 再把这些配色换成中性色。
- 四个档位共用同一个 `<button>`，外观只体现为修饰类（`.gp-pill--text`、`.gp-pill--{color,plain}`）。点击跳转、悬停提示与右键菜单都挂在这个按钮上，不能按档位分叉——否则「文本档是纯文字」会被读成「不可交互」。
- 文本档的 hover 底色是 `--dsw-alias-interactive-bg-hover`，盒模型对齐输入栏的平台 chip（28px 高、左右各 8px、`--dsw-radius-sm`），只有 `(hover: hover)` 才响应，hover 不产生位移；窄档沿用同一高度与内距，不缩成图标大小的方块。
- 窄栏（`compact`）沿宽度折叠：`color` = 图标 + 状态圆点，`plain` = 仅图标。

### 2. `markerStyle` 在 schema 里没有默认值

cordis 在 `apply` 之前用 `Config` schema 解析 entry config（`resolveConfig`），schemastery 的 object resolver 会为**声明了 default 的字段** materialize 默认值。若 `markerStyle` 带 `.default('pill')`，`normalizeConfig` 永远看不到「未设置」，旧 profile 的 `showInputPill: false` 就迁移不过去——升级后关掉的标记会以胶囊形式回来，而且设置表单也会显示「胶囊」，用户无从察觉。

因此：

- `markerStyle` 声明为 `.volatile()` 且**无默认值**；`Schema.resolve(undefined, union)` 产出 `{get}` 引用，`get()` 为 `undefined`，「缺省」是可观测信号。
- `normalizeConfig` 先 `unwrapVolatile(markerStyle)`：为 `undefined` 才回落到旧的 `showInputPill`（`false → off`，否则 `pill`），显式值优先。
- 旧布尔 `showInputPill` 仍声明在 schema 里，但**不 volatile**（不进设置表单），`default(true)`：设置服务写回时 `strip()` 只删 volatile 字段、保留非 volatile 原值，再交 cordis 的 `simplify()` 落盘；`false` 作为非默认值被保留，用户改其它设置不会把迁移依据清掉。而在表单的 volatile 投影里它不会出现，不会多出一行旧控件。
- 快照继续派生 `showInputPill: markerStyle !== 'off'` 供旧 client 使用；失败信封也带 `markerStyle`，降级标签才能跟着外观走。

### 3. 图标读面板自己发布的「当前页」，且按挂载面记

`jump.ts` 新增 shown sub-tab 存储：`Panel` 把当前子页按 **owner = 挂载面**（`conversation` / `sidebar`）发布，`GitPill` 订阅后决定用分支图标还是仓库图标。

- owner 是挂载面而不是组件实例：切视图标签会卸载再挂载 Panel，按实例记会让每次重挂都把标记抢到它打开的那一页；按挂载面记，重挂在同一页不产生变化。
- 一个 session 可同时有标签页面板和侧边栏面板，各自一份记录，`shownLast` 记住最后改页的那一面；卸载时把标记移交给还活着的另一面，最后一面退出时连 session 条目一起删。
- 隐藏的面板不发布：侧边栏折叠后页面仍挂载，这种页可能自己切到文件浏览（cwd 不是检出时直接落 files-only），不该改可见面板的图标。
- 面板没打开过时没有记录，标记默认分支图标。

## Consequences

- 默认观感不变，issue 的「不要改默认」得到满足；`pill` 与 `off` 的既有 e2e 断言可以原样作为回归闸门。
- 设置镜像（`volatileForm` 投影）看不到非 volatile 的 `showInputPill`，也看不到未设置的 `markerStyle`，所以**迁移过来的旧 profile 在第一次选择外观之前，设置页会显示「胶囊」而实际生效 `off`**。表单允许同值点击照常写入（镜像里没有 `markerStyle` 时不做「同值即空操作」的早退），用户点一次「胶囊」即可恢复，不会卡死；`markerStyle` 尚未写入时表单另显示一行提示（`cfg.markerMigratedHint`），说明此刻沿用旧开关、选一次即固定。这条偏差是 `markerStyle` 无默认值的直接代价，不打算用一次额外 RPC 去读真实生效值来消除。
- 旧 client + 新 host：显隐仍正确（派生布尔），但旧 client 的表单写 `showInputPill` 会被设置服务拒绝（`write()` 只接受 volatile 字段，抛 `Config field "showInputPill" is not volatile`），表单进入保存失败态，而不是「写了但没效果」。host 与 client 需要同版本、升级后硬刷新。
- 新 client + 新 host 之后又回退到旧 host：旧 host 只看 `showInputPill`，所以降级结果由迁移前的布尔决定。旧版关过标记（`showInputPill: false`，非默认值）的档案，即使后来在新版本选了 `color` / `plain`，写回时该布尔仍被保留（`strip()` 保留非 volatile 原值，`normalizeConfig` 只读不写），旧 host 继续隐藏标记；旧版没关过（字段缺失或为 `true`）的档案，`simplify()` 会按默认值丢掉它，旧 host 显示胶囊。旧 host 不存在彩色 / 纯文本两档，降级只能得到「胶囊 / 关闭」两态。
- 新 client + 旧 host（只刷新页面、未重装 host）：设置页按镜像 schema 降级为旧的两态开关（写 `showInputPill`），并提示彩色文本 / 纯文本需要同版本 host；不会出现「点了没反应」的选择器。
- `off` 档在正常状态下不渲染标记，但 `invalid-repo` / `timeout` / `cancelled` 的降级标签是 #165 之前就有的例外：失败信封已经带 `markerStyle`，技术上可以在 `off` 时一并隐藏，但那会改变 `off` / `pill` 两档升级前的表现。本次按「两档保持不变」保留这个不可点的提示，并把它记在这里而不是只写在代码注释里。
- 新增第五档要改 `host/types.ts` 的 `MARKER_STYLES`（`MarkerStyle` 联合类型与 `isMarkerStyle` 的判定集合都从它派生），并在 `Record<MarkerStyle, …>` 的文案表与 `TEXT_MARKERS` 分类里各补一项；漏一处即类型报错，schema 描述表则按 `MARKER_STYLES` 自动生成。
- 回归覆盖：迁移走真实三步管线（`validate → normalizeConfig → simplify → normalizeConfig`），四档的类名 / 几何 / 精确配色 / 可访问名 / 窄栏形态，以及 shown sub-tab 的多面归属、移交、重挂不抢与隐藏页不发布。

## 补充（issue #222，2026-12-29）：位置与内容

issue #222 的触发点不在四档外观：标记和模型选择器同在输入栏的一行，标记最长占 280px，平台按整行需求把模型名整段折叠成图标（`data-model-compact`）；固定的会话区宽度阈值无法表达同一行里其他控件占了多少宽度。因此这里把「在哪显示」与「显示什么」也做成独立的客户端表现偏好，默认值保持原样。

### 决定

- 新增 `markerPosition: 'inline' | 'above'`（默认 `inline`）与 `markerContent: 'full' | 'branch' | 'repo'`（默认 `full`）。两者只影响客户端表现，和 `placement`、`hideComposer` 一样在 host schema 里声明为 volatile 字段、由设置镜像下发并在客户端监听；不进入快照，host 只保留默认值与校验。旧 host 没有这两个字段时客户端回退默认值，设置页按 volatile schema 投影隐藏这两行。
- `above` 渲染在平台的 `conversation.input.dock`（输入卡片上方的条目行；0.3.0-rc.1 到 0.4.0-rc.1 均有）。它在输入卡片上方延伸出一条与输入卡片等宽、对齐的轻薄半透明圆角灰色背景，与下方输入卡片融为一体：外层取与 InputBar 根相同的 `--dsh-composer-side-clearance` 水平内距，内层与输入卡片等宽（`--dsh-composer-card-max-width`，普通与 embedded 布局下都与卡片对齐）；顶部圆角取 `--dsw-radius-panel`，底部用 `calc(0 - --dsh-composer-stack-gap - --dsw-radius-panel)` 的负 margin 压入输入卡片一个圆角半径，使方形下角被卡片遮住；hero 布局的 `.composerHero` 把 gap 覆盖为 8px 而不改 `--dsh-composer-stack-gap`，由 `[data-content-phase="hero"] .gp-marker-line` 改用 8px 负 margin，保持可见高 32px；背景用 `--dsw-alias-bg-module-platform` 80% 混合透明并叠加 `--dsw-menu-backdrop-filter`（`blur(40px) saturate(150%)`）的 DSH 半透明材质（浅色下仍是真实灰色，`bg-layer-*` 在浅色下为白色），内距 4px 8px `calc(4px + --dsw-radius-panel)` 12px（左内距 12px，按钮与灰条左缘留出间隙），可见高 32px。dsh-git-panel 的按钮是背景里的紧凑按钮：默认透明、无可见边框，融入背景，仅 hover（hover-capable 指针）时显示更深的灰色 `--dsw-alias-interactive-bg-hover`；高 24px、内距 0 8px、`--dsw-radius-sm`；普通 13px 图标，分支名（head）用 `--dsw-alias-label-primary` 500 的 13px，后缀用 `--dsw-alias-label-tertiary`；状态只有 6px 颜色圆点，没有文案。与输入栏标记共用同一 620px 区域宽度阈值：工作区窄于 620px 时按钮收缩为图标 + 状态圆点（隐藏文字与后缀，保留 13px 图标与 6px 状态圆点；高 24px、内距 0 6px、gap 4px，`aria-label` 保留完整标签），变宽后恢复。按钮仍是点击、悬停提示、右键菜单的载体，不随位置分叉。该 dock 条目 order 为 30，排在平台 QueueDock（order 20）之后、输入卡片之前；QueueDock 的 `margin-bottom: calc(0 - --dsh-composer-stack-gap - 3px)` 会把它 3px 压入本标记顶部，本标记的顶部圆角与 QueueDock 的 `--dsh-composer-dock-inset` 内缩使 QueueDock 的方形底角被遮住（有排队消息时 QueueDock 贴在本标记上，而不是直接贴输入卡片）。
- 两个挂载面都注册，但共用一个偏好 store：`MarkerSlot` 只让与当前位置匹配的一面挂载 `GitPill`。切换位置是一次卸载+挂载，不会常驻双份快照/跟随订阅、菜单 owner 或标签页状态圆点 owner；若 pill 是该会话唯一观察者，新实例挂载会让共享检出生命周期多做一次 `repo-list` 重扫（一次性成本，可接受）。
- `markerStyle` 的胶囊 / 彩色文本 / 纯文本只区分输入栏内的显示；`above` 恒用上述圆角灰色延伸背景 + 透明按钮；`off` 在两个位置都隐藏标记（失败降级标签的既有例外保留）。`above` 与 `inline` 共用 620px 折叠阈值；窄时 `above` 收缩为图标 + 状态圆点，`inline` 按各自外观收缩（`pill` 为状态圆点，文本档沿用既有规则）。
- `markerContent: 'full' | 'branch' | 'repo'`（默认 `full`）：`full` 主检出显示目录名 + 分支，linked worktree 显示分支 + `(worktree)`；`branch` 对主检出只显示分支（游离 HEAD 显示本地化的 detached 文案，去掉括号），linked worktree 有分支时 `head` 是分支名、游离 HEAD 时是目录名，`(worktree)` 说明检出类型，所以保留它，`above` 下同样不可压缩（`flex:none`）；`repo` 只显示检出目录名（`pillLabel.dir`，即 root 的 basename，linked worktree 也一样），不带分支与 `(worktree)`。`above` 的主检出 full 与 inline 一样把括号放在截断文本之外，并用「括号 + 分支文本，封顶 6ch」的分支组下限，括号内不得为空。可访问名保留完整标签，且必须包含可见文本（`repo` 模式下 linked worktree 的目录名会并入可访问名，如 `fix-pill (分支 · worktree)`）；悬停提示保留完整仓库路径与状态；右键菜单保留完整根路径与分支名的复制动作（不显示状态文本）。
- 不提供「下一行」选项：输入卡片内没有可放工具栏第二行的官方插槽，靠强制换行或绝对定位会破坏平台的行布局和后续版本的 composer 改造；需要独立一行就用 `above` 的整行 dock。

### 代价与回归

- `above` 多占一行高度，模型名不再被它挤掉；`inline + branch` 减少占用但极端窄宽度仍受平台整行策略影响，原有 620px 折叠阈值不变（`above` 也参与）。
- 旧 client + 新 host：旧 client 不读这两个字段，按原样在输入栏内显示；新 client + 旧 host：镜像里没有字段，回退 `inline` / `full`，设置表单不渲染无法写入的行。
- 回归由 `test/unit/marker-display.test.mjs`（解码、标签三档、store 去重、linked 游离 HEAD）、`test/unit/host-integration.test.mjs` 与 `test/unit/plugin-contract.test.mjs`（volatile schema 声明、不进快照）、`test/e2e/marker-position.mjs`（双挂载面互斥、普通/embedded 下的整宽轻薄圆角灰色背景与默认透明/悬停深灰按钮、按钮不占满整条、背景几何与按钮悬停、状态只有圆点、窄工作区折叠为图标与状态圆点并恢复、仅目录内容档、三档内容设置、四档外观在 `above` 下的行为、linked worktree 在宽工作区窄宿主下后缀不可压缩、主检出长分支窄栏括号保留与文本截断、设置写入到实时标记）、`test/e2e/marker-style.mjs`（四档外观不变）、`test/e2e/config-sections.mjs`（设置行与旧 host 隐藏）和 `test/compat/dsh-release-ui.mjs`（真实发布模块下挂载 `conversation.input.dock` 并切换位置）覆盖；AGENTS/README 与八份详情页同步。
