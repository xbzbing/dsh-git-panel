# ADR-0039：差异行内评论以引用写入输入框，格式对齐平台「本地变更」页签

- 状态：Accepted（2026-11-23）
- 相关：issue #123、issue #175、ADR-0016、ADR-0028、`src/client/review-quote.ts`、`src/client/DiffReviewBar.tsx`、`src/client/review-view.ts`、`src/client/quote.ts`、`src/client/menu-proxy.ts`

## Context

issue #123 希望在差异里对选中的行写评论，再连同文件、修改前 / 后、行号、对比对象和代码片段交给当前会话的 Agent，支持单条与批量。讨论里维护者的意见是交互不必做重：飞书式的草稿箱要单独打磨，而「引用到输入框」只要小心别按到回车，且面板本来就不遮挡输入框。

dsh 0.2.3 带来了两件相关的平台能力：

- 可选 bundle「变更请求与工作树」（`@deepseek-ai/dsh-experimental-forge-bundle`）的右侧栏「本地变更」页签：选中差异行写评论，点「添加到输入框」后以原子引用写入草稿，正文是 `## User Comment N` + `File` / `Side` / `Lines` / `Source` / `Diff hunk` / `Comment`，编号按草稿里已有的同名标题顺延。它的客户端半提供 `ctx.forgeChanges.open(target, { path })`。
- 平台文件菜单的「添加到对话」（`reference.file/addToChat`）：往草稿插入一个 `@文件` 引用，不发送。

「本地变更」页签按会话的**实时 `workingDirectory`** 找 Git top-level（dsh 0.2.3-alpha.3 的 `checkoutOf`），不是固定读取创建时的 cwd；本地范围有 branch / uncommitted / unstaged / staged。本插件还可手动选择与当前会话不同的嵌套仓库、worktree 或 `.code-workspace` 外部根，并查看提交差异与「与修订版本比较」。官方 `open` 不接受 repository / scope / head，不能把这些目标硬跳成当前会话的审查对象；bundle 默认也不启用。

## Decision

三件事一起做，各管一段：

1. **借用平台的「添加到对话」。** `FILE_VIEWS` 白名单加入 `reference.file/addToChat`，沿用 ADR-0028 的借用机制：标签、图标、可用性都是平台的，目标仍传绝对路径。平台写的是可解析的 `@文件` 引用，Agent 当文件读；插件自己的「引用到输入框」写的是纯文本路径，两者并列只是同一件事的两个答案，所以文件行上平台给出「添加到对话」时不再显示插件的那一项。这一判断放在借用组里做（`fileBorrowedActions`）：只有它看得到平台实际返回了什么；旧宿主或平台答复超出预算时，借用组末尾补回「引用到输入框」。目录行没有平台对应项，保持不变。

2. **只在能证明同检出时引到平台页签。** 变更页差异工具栏的「在「本地变更」中审阅」与变更文件右键的「侧边栏审查」共用门控：`forgeChanges` 服务存在，快照新鲜（`stale` 表示传输中断后保留的旧样本，不开放审查），且 retained session 的 live `workingDirectory` 投影与当前 Git 快照 root 按跨平台路径规则精确一致。投影经 `sessions.binding(sessionId)?.session.projections.faceOf('workingDirectory')` 读取，不主动 retain / 激活另一会话；菜单订阅投影，点击前再读快照。菜单解析在 React 之外（`observe` 与点击回调），所以读的是 `faceOf` 的 `ObservableSnapshot`（`subscribe` / `getSnapshot`），与 `useProjection` 同源——`useProjection` 是 slot 组件的 React hook，不能在菜单回调里调用。该链路已对照 dsh 0.2.3-alpha.3 客户端源码核对（`sessions/service.ts` 提供 `sessions`、`sessions/session.ts` 持有 `projections`、`sessions/projection-store.ts` 实现 `faceOf`），单测与 e2e 桩按同一形状钉住。不能用 `repo === ''`、主 / linked 类型、路径前缀或 header.cwd 回退代替同根证据；投影缺失、软链拼写无法对齐或目录仅位于 Git 根之下时不开放。证据一致的 worktree 可用，任意选库或工作区文件认证不自动开放。两个入口共用同一字形：菜单键 `git-panel.review` 与差异工具栏按钮都取平台 `IconFilesDiffOutlineRegular`；导出缺失时统一回退本地双页 +/− 的 `ReviewFallbackIcon`，不复用「引用到输入框」的 `QuoteIcon` 或「打开差异」的 `git-panel.changes`。字形导出与可选 `forgeChanges` 服务的可用性独立处理：当前官方 0.2.3-alpha.3 组合有该字形，但不以此推断跨版本或混装组合，也不改变入口门控。按钮沿用 `forgeChanges.open({ sessionId, source: { kind: 'local' } }, { path })`；服务按结构声明、用时探测，不 import 该包，也不写进 `dsh.client.inject`（ADR-0032：可选包缺席时不能挡住本插件加载）。

   `open` 的导航参数只有 path / lens，不传 scope / head，也不写官方 store。官方页签保留已有 scope、head、base，首次 scope 默认 branch；文件已在范围里但被过滤时由官方解除过滤，文件不在当前范围时不会为它切 scope。因此调用只是打开页签并请求导航，不创建评审、发送评论或修改文件，不保证精确对应右键行的 staged / unstaged 一侧或成功落到该文件。不能证明同根时隐藏入口，不静默改走插件差异；原有「打开差异」与行内评论仍可用。

3. **本插件的所有文本差异都能评论，引用格式与平台逐项一致。**
   - **只在有输入框时开放。** Panel 用 `quoteAvailable` 判断；没有输入框时行号仍是普通数字，不会出现一个写完无处可去的评论框。
   - **选择规则**：鼠标停在一行上时行号旁显示「+」（与平台「本地变更」页签相同的提示，只对指针 hover 显示），点它或行号选一行；Shift+点击在同一侧、同一个 hunk 内扩展。键盘同样可用：行号是 `role="button"`、名字是 `L2` / `R2`（`aria-current` 标出选中），整个差异只有一个 Tab 停靠点——它跟着焦点走，没被聚焦过时取选区锚点，再没有就取视口内第一行（不是挂载窗口的 overscan 首行，否则第一次 Tab 会把差异往回滚一屏）；上下方向键在同一侧移动，Enter / 空格选行，Shift+Enter 扩展；跨 hunk、换侧或落在 hunk 之外都从被点的那一行重新开始。hunk 外（展开出来的上下文）只能单选，引用里写 `Code:` 块而不是 `Diff hunk:`。
   - **格式**：标题、字段名、字段顺序、范围标签（`R12` / `L3–5`）、`QuoteSummary`（`a.ts R4–6`）与平台一致；`Source:` 用平台的 `Local (scope)` 写法，commit 与 rev 分别补 `Commit:` / `Base:` 行。本插件额外写一行 `Repository: <绝对根>`，因为差异可能来自 cwd 以外的检出。编号读草稿里的 `## User Comment N`（含 `> ` 前缀），两边写进同一份草稿的评论连续编号。读不到草稿（输入框没有暴露 `state.getSnapshot().draft`）时，改用本面板在该会话里已加入的条数续号，不会每条都从 1 开始；这时与平台页签的评论不保证连续。
   - **评论框放在滚动区之下，不插在行之间。** 差异主体是按索引测量行高的虚拟窗口（ADR-0016），行间插一个高度不定的表单会破坏窗口计算；放在下方还能在滚走选区后继续写，并且和输入框同在视野内。
   - **引用只带选中行和上下文。** 平台页签引用它显示的那段 hunk（固定 3 行上下文）；本面板能展开更多上下文，一次重写往往就是一大段 hunk，照抄会把几十行塞进草稿。所以引用取选中行前后各 3 行（`REVIEW_CONTEXT_LINES`），并按窗口实际覆盖的旧 / 新行号重算 `@@` 头（空侧按 git 写成前一行；新建 / 删除文件那一侧整个 hunk 都空，起点就是 git 写的 `0`，不再减一）；窗口正好是整个 hunk 时沿用 git 自己的头。字段名与顺序仍与平台一致。
   - **代码变化不重新指向。** 选中时冻结窗口（或代码行）。差异刷新后分三种情况：当前覆盖选区的 hunk 里，以第一条选中行对齐，冻结窗口落在该 hunk 内的每一行都相同、另一侧行号也没移动，就仍算当前（同一 hunk 里别处改动、展开或收起上下文让 hunk 变大变小都不影响）；对不上则取消高亮并提示「代码已经变化」；选中行不再落在同一个 hunk 里时（不在任何 hunk 里，或被重新分段到两个 hunk）按渲染出来的文字比较选中行，没渲染出来（例如收起上下文后落进折叠区）则提示「选中的行不在当前显示的差异里」，不说代码变了。三种情况下引用都是选中时看到的代码，由用户决定是否添加。换文件则丢弃选区。三个入口只在工具栏切换同一文件的上下文时保留旧差异直到新文本到达，`DiffView` 不卸载，正在写的评论连同选区一起留下；从列表重新打开文件（无论之前是否展开）都从加载态开始。保留旧文本期间，「已展开到上限」提示按当前文本的展开状态判断，不按工具栏的待生效状态。
   - **失败不丢文字。** 输入框拒收时评论框保留原文并报错；Escape 只关闭评论框（焦点在输入区或按钮上都一样，输入法组合态中的 Escape 归输入法：不关框，也不再冒泡，放大卡片与提交差异 / 版本比较弹窗都收不到），不连带关闭外层弹窗；取消或 Escape 后焦点回到选区锚点的行号，添加成功时焦点留给输入框；Ctrl/⌘+Enter 等同于「添加到输入框」。

## Consequences

- 批量发送靠输入框：多条评论攒在草稿里，一次发出就是一条消息。插件不保存草稿箱，也不区分「待发送 / 已发送」；平台页签里的评论记录与代码托管动作（GitHub / GitLab 评审）仍只在那边。
- 不支持编辑已经加入的评论：要改，就在输入框里删掉那条引用，重新写。
- 引用格式是一份跨仓库的约定。平台若改标题或字段，编号会各自从 1 开始、字段会不一致；`test/unit/review-quote.test.mjs` 与 `test/e2e/diff-review.mjs` 钉住的是本插件这一侧的文本，升级 dsh 时要对照平台的 `formatReviewComment` 复核。
- 官方审查入口只在实时目录与 Git 快照能证明同根时出现，包含当前会话的 worktree；选到别的检出或缺少投影证据时消失，行内评论照常可用。同根只证明检出，不证明官方页签当前 scope / head，不能把打开调用未抛异常当成文件定位成功。
