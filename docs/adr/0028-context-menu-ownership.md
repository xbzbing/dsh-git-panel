# ADR-0028：右键菜单采用自有目标族、平台动作借用与面板实例归属

- 状态：Accepted（2026-11-05）
- 相关：ADR-0002、ADR-0010、ADR-0026、`src/client/menu-*.ts`、`src/client/use-panel-menu.ts`、dsh `@deepseek-ai/dsh-client-ui-context-menu`

## Context

dsh 0.2.2 起，client 侧有了共享的右键菜单系统（`ui-context-menu`，0.2.2-alpha.3 进入发布线）：行组件通过注入的 `getTriggerProps` 绑定目标，贡献方按目标类别注册动作。Git 面板的文件浏览需要它：文件与目录行右键应提供「在浮窗打开」「在 Finder 中显示」「用默认应用打开」「复制路径」「下载 / 另存为」（图片另有「复制图片」），但不要「在侧栏打开」——文件浏览本身就是侧栏形态的替代入口。同一套机制后来覆盖了面板里每一个可右键的对象：`gitPanel.branch`、`gitPanel.commit`、`gitPanel.change`、`gitPanel.changeDir`、`gitPanel.stash`、`gitPanel.repos`、`gitPanel.pill`，以及仍在白名单内的平台 `file` / `directory` / `image`。

平台的 `file` 目标族由 `ui-open-in-app` 提供，其中就包含「在侧栏打开」；插件无法从别人的贡献里删除一项。平台的 `image` 族则带出「在 Finder 中显示」，而 diff 弹窗两侧的图片是 data URL，不是工作区文件。同时，Git 面板在同一会话可以挂载两份（会话视图 + 右侧栏），右键动作必须回到发起手势的那一份面板，而不是另一份的状态。

平台动作的可见效果（应用图标、Finder 文案、桌面可用性、失败提示）依赖平台自己的探测与 remote 接口。在插件里重新实现一遍，等于复制 `ui-open-in-app` 与 `ui-file-actions` 的内部行为。

备选方案都被否掉：**直接绑定平台 `file` / `directory` / `image` 目标**——带出必须去掉的「在侧栏打开」与指向错误文件的「在 Finder 中显示」，且无法删项；**用 `ctx.remote.session.openWorkspacePath` 等接口自行重写平台动作**——要耦合更多平台内部类型并复制应用探测逻辑；**只做 Git 组、不借平台动作**——右键菜单里没有下载与另存为，与侧边栏官方行为不齐。

## Decision

三条规则：

**1. 自有目标族。** 插件注册自己的目标类别 `gitPanel.file` / `gitPanel.directory` / `gitPanel.image`（声明合并进平台的 `ContextMenuTargetMap`），不直接绑定平台的同名族。目标值只放可 JSON 序列化的身份：`sessionId`、面板实例 id（React `useId`）、仓库标签、相对路径 / 捕获时的 browse root / 忽略标记（树目标），或 data URL 与建议文件名（图片目标）。变更文件目标 `gitPanel.change` 另捕获 `checkoutRoot`，只取共享 Git 快照的 root，不使用文件浏览根或 `cwd + repo` 猜路径；rename 取新 `path`，不取 `oldPath`。

**2. 平台动作按白名单借用。** 需要借用的族（file / directory / image / repos / change）除自有贡献外再注册一份异步贡献：resolve 时调用 `contextMenus.resolve(平台目标)` 取得一个嵌入式实例（不弹窗），从 `source` 读取平台已解析的动作，只保留白名单内的 view id（`open-in-app.file/float|reveal|open|copyPath`、`file-actions.file/copyImage|download|saveAs` 等）。两份贡献 `order` 相同，借用组按 id（`git-panel.borrow.<family>` < `git-panel.<family>`）排在前面，合并顺序与单份时一致。准备限时 800 ms，超出时返回已就绪的部分结果而非失败；**自有组是同步解析的**，平台慢或超时不会把它一起带走。`run` **重新 resolve** 一次并 `select(viewId)`：平台在运行选中的动作前会先 dispose 该贡献的实例（同步中止 `resolve` 拿到的 signal），所以菜单打开时那个实例在点击时已经失效；重新解析也保证点击落在当前的动作清单上——被平台撤回的 id 会报失败，而不是执行别的。白名单按动作 id 而非文件类型区分：文件浏览的普通文件与图片都保留下载 / 另存为，对齐 dsh 侧边栏的官方行为；文件浏览的「在侧栏打开」由白名单逐项排除（不是整族丢弃）。平台包缺失、或 `resolve` 失败时，借用组这一族整体为空，自有组不受影响。

**3. 动作回到发起面板。** 目标携带的面板实例 id 经模块级 owner 登记表（`menu-owners.ts`）解析回面板实例；resolve 时由该实例按最新快照生成动作。**`observe` 挂在自有组上，文件浏览等借用组不挂。** 自有组是同步解析的，重解只是一次纯函数调用，所以它可以让整张菜单跟着快照更新（busy、勾选集、根是否成为仓库、仓库是否采样到 remote）；文件浏览等借用组的动作不依赖快照，给它挂 `observe` 只会在每次平台往返期间把那一组清空一次。运行前复核：目标的 `sessionId` 与仓库标签必须等于面板当前值，树目标的 browse root 必须等于面板当前 root，否则该贡献解析为空（不做任何动作，也不报错）——菜单可以活得比它的表面更久，切仓库 / 换根后旧目标上的「在 Finder 中显示」绝不能指到新根下的同名路径。仓库行（`gitPanel.repos`）是例外：它自带 `repo`/`root`，指向自己的检出而不是面板当前选中项，所以只要求 `root` 非空，不再比对面板的仓库标签。「引用到输入框」只在会话有 composer 时出现（注册时探测 `sessions.scope(id).get('conversation').input`）；composer 在菜单打开后消失时回落到剪贴板并提示，不静默丢弃文本。右键不改变选中、active 行与 row slider。菜单打开期间也不绘制提交行的 hover 卡片：平台弹层会把它盖住，所以右键先收起卡片，之后由平台的 `contextMenus.active`（弹层的捕获目标，关闭后为 `null`）驱动，整段打开期间都不再升起。

提交行的预览不借用平台 `HoverCard`，改为本插件自己的只读卡片（`overview-rows.tsx`，几何在 `preview-fit.ts`）。公开卡片的指针宽限期是为了让用户把光标移进卡片阅读、选中文本、滚动长正文；预览只是预览，完整内容由点击行打开的详情提供，所以这三种能力被有意放弃：卡片 `pointer-events:none`，扫列表时光标永远不会停在卡片里。代价是卡片矩形下的行会重新暴露给指针——键盘聚焦抬起的卡片正好盖住下一行，一次落在卡片上的点击会选中用户没瞄准的提交。因此卡片在 `document` 捕获阶段只吞掉“命中被它盖住的行”的 `mousedown` / `click`（`mousedown` 只阻止焦点转移、不提前收起，`click` 才收起），锚点行、工具栏、列表空白与叠在卡片上方的浮层一律放行。放置按锚点元素的实测矩形与面板边界选边并封顶，卡片不盖住自己那一行、不画到面板外，空间连最小卡片高度都不够时干脆不画；正文按行与字符截断并提示去详情看完整内容，读取失败与空正文分开报告；驻留 260 ms；锚点行的滚动祖先一滚（驻留期也取消）就收起。卡片锚定的是行元素本身、每次渲染重读矩形，列表重排时跟着行走，行离开文档就收起，不会按旧坐标悬在别的行旁。

变更记录的文件行只新增「查看文件」与「侧边栏审查」，平铺与树形共用，不扩展目录、表头、贮藏或历史提交。「查看文件」由独立的 `git-panel.borrow.change` 贡献借用 `open-in-app.file/sidebar`，变更专属白名单只含这一项，文件浏览的 `FILE_VIEWS` 仍排除 sidebar。目标以捕获的 `checkoutRoot + path` 组成绝对路径，显示名用本插件文案，图标、disabled 与打开流程保留官方行为；读的是磁盘当前版本，不读 index / HEAD，删除文件、目录或末级软链不伪造可读内容。平台文件后端仍可拒绝路径，不新增本插件 Host RPC 或文件系统信任出口，也不直调私有 `openResourceIn`。「侧边栏审查」沿用 `forgeChanges.open`，同根门控与范围限制见 ADR-0039；两个动作只针对右键文件，不扩大到勾选集合。

变更目标在解析前、异步借用返回后和点击前都复核 owner、sessionId、repo 与捕获的 checkoutRoot；未知根、切换在途或 owner 已卸载时不提供新打开项，`changeRowOf` 再确认 path / staged 仍是当前快照里的文件行（新打开项专用，既有条目不需要）。既有条目只要求快照仍是同一检出：传输中断时控制器保留最后一份好样本并标记 `stale`（见 `controller.ts`），「打开差异 / 暂存 / 丢弃」照常可用，不会因为整族菜单被收走而回归；「查看文件」读磁盘当前版本，不受新鲜度影响；「侧边栏审查」要求快照新鲜且点击前重读实时工作目录（ADR-0039）。借用动作点击时重新 resolve，能力撤回或动作 id 缺失沿用失败通知；`select()` 返回不等于官方文件页签已经显示，不补成功提示或自动重试。新打开项与既有动作一样不改选中、active 行、row slider 或 Git 面板页签。

兼容门控沿用既有模式：`useContextMenu` 缺失（dsh < 0.2.2-alpha.3）时行绑定退化为 `NO_MENU`（保留浏览器原生菜单），`contextMenus` 服务缺失时不注册贡献，两者都经延迟注入等待，不阻塞插件其余部分。目标以 thunk 形式传给 `getTriggerProps`，身份在手势发生时构建，行渲染后的状态变化不会被读旧。

## Consequences

- 平台动作的行为、图标与禁用状态由平台负责，插件只映射变更行「查看文件」的显示名与借用失败提示；代价是依赖平台 view id 的拼写（`<contribution>/<action>`，两端均 percent-encode）。单测与 e2e 桩双侧钉住这份清单；平台改名只会少显示几项，不会误执行。
- 同一会话的两份面板互不串台；面板卸载后其目标解析为空。
- 借用引入嵌入式 resolve（每次菜单打开 + 每次点击），在 800 ms 预算内；平台超时与失败提示不会误伤 Git 组。点击那一次无法复用菜单打开的实例（平台运行动作前就把它 dispose 了）。
- 菜单不再绑定平台 `file` / `image` 族，平台未来对这些族的新动作不会自动出现在 Git 面板里；需要时扩充白名单即可。
- 后续 Git 组（与修订版本比较、显示 Git 历史）以快照中的 `capabilities` 声明门控（见 ADR-0026 的能力标记模式），旧 host 上不显示对应菜单项。
