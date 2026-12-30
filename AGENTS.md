# AGENTS.md

`dsh-git-panel` 的操作指南。动手前阅读本文件。

- 功能与用户行为以 `README.md` / `README.en.md`、源码和测试为准。
- 决策背景以 [`docs/adr/README.md`](docs/adr/README.md) 及对应 ADR 为准；本文件只保留操作规则和容易踩错的约束。
- host/client 的职责见 [`README.md`](README.md)「架构」和 [`docs/adr/0001-two-halves-and-rpc-boundary.md`](docs/adr/0001-two-halves-and-rpc-boundary.md)。

## 工作约定

- 先检查分支和工作树；只在用户明确要求时创建 commit、tag 或发布。
- 不使用 `git add .`；暂存具体文件。禁止 force push、手工发版和手工打 tag。
- `lib/` 是本地构建产物，`node_modules/` 与 `docs/local/` 不提交。
- host 改动通过卸载重装插件生效；也可重启 dsh。client 改动更新 bundle 后直接刷新即可，无需重装或重启。

## 架构边界

- `src/host/types.ts` 是 wire 类型和范围常量的唯一来源，client 直接复用；不要维护第二份模型。
- `src/host/index.ts` 只负责服务接线和端点委托；文件系统依赖统一来自 `src/host/fs-deps.ts`。
- Git 会话的默认根是会话创建时的 `header.cwd`；`followSessionCheckout`（默认开启）只按平台的 `workingDirectory` 投影跟随本仓库自己的检出（主工作树 / 已认证的 linked worktree，进入和退出都跟），自动选择只改内存、不写标签页记录，手动选择优先（挂载、重取窗口和探测失败时都不抢走）；列表不完整（worktree 探测失败）时不修剪记录，也不跟随父行。无关的子仓库、`.code-workspace` 认证的外部根、DSH 工作区环境里的仓库和任意的 `working_directory` 改动仍通过仓库选择器手动切换；外部根只在选中后生效，不改变「一个请求一个根」的模型。见 ADR-0041。
- host 的 Git 命令经 `git.ts` 调宿主 subprocess；client 的 RPC 统一经 `rpc.ts`，页面数据统一由每 session 一个 `GitController` 提供。
- 新增纯逻辑放 `src/client/` 的纯函数模块并配单测，不塞进 React 组件；样式规则放对应 `css/` 模块。
- 版本比较的纯逻辑统一在 `src/shared/semver.ts`（无 Node / host 依赖，host 与 client 各自引入）：host 更新检查在严格 SemVer 与历史宽松 tag 之间回退，client 会话布局判定只用严格 SemVer 并对非法版本回退 legacy；不要复制第二份比较器。
- `CSS_PARTS` 的顺序是层叠契约，不重排。跨布局覆盖放 `layout.ts`，stacked 覆盖放 `stacked.ts`。
- 服务键、typert wire 命名空间统一为 `dbGitPanel`（host 的 `SERVICE_KEY`）；client 只有 `namespace.ts` 一个 `NS`，locale 与 RPC 都从它取，契约测试钉住两半一致。不再使用领域通用名；host 默认导出是对象插件，`apply` 对已注册的同名服务保持惰性，守卫必须随 fiber 失效，否则配置变更后服务不会重建。见 ADR-0029。

## 安全不变量

- Git 命令必须使用 argv 数组，禁止 shell 字符串；cwd 锁定在已解析仓库根，带超时、输出上限和 `GIT_TERMINAL_PROMPT=0`。
- RPC 传入的 path、ref、分支、标签、remote 名称先过 `src/host/validate.ts`；可用时追加 `--end-of-options`。`checkout` / `reset` 不支持该参数，只依赖校验。
- `dir-list`、`file-content`、`writeFile` 和未跟踪删除是直接触碰工作区的入口：必须做安全路径校验、realpath 包含检查，拒绝越界软链和 `.git`。
- cwd 之外只有四道门，且都按 realpath 精确判定：`repoDirFor`（cwd 内嵌套）、`repoDirExternal`（`.code-workspace` 认证的 allow-list 成员，ADR-0030）、`repoDirEnvironment`（DSH 工作区环境里由 host 读注册表并认证的 work-tree 顶层，ADR-0049）、`repoDirCertified`（会话可及的每个 **anchor** 里**验证过归属**的 checkout，ADR-0035）。anchor = 已被另一道门认可的仓库根（cwd 自己的、cwd 内扫描出的、工作区文件认证的外部根、工作区环境认证的根）；认证集合是各 anchor 自己 family 的并集，信任链因此是 `cwd → anchor →（isOwnCheckout）checkout`，新增的只有第二跳。第三道门不认「记录存在」：`git worktree list` 只是回放 `.git/worktrees/*/gitdir` 里写的路径，必须逐条验证 `.git` 回指**该 checkout 自己 common dir** 的 `worktrees/`（主工作树回指 common dir 本身；身份逐条携带，一个集合可以横跨多个仓库），缓存命中也要重验；列表行按同一集合决定可选性，未认证的行标 `disabled: 'uncertified'`。放宽 `isSafePath` 会同时放宽 diff 路径与写入目标，禁止；新增出口必须另加一道门并写 ADR。
- `blame` 与 `file-content` 走同一道路径门，答复必须对应屏幕上那段文本：`expectedSha256` 对不上、Git 打印的行与读到的文件不逐行一致，就返回 `blame-stale` / `blame-unavailable`，不得返回部分结果。命令固定带 `--no-textconv`，禁止懒拉取，作者邮箱不下发。见 ADR-0048。
- 编辑规则单源在 `types.ts`：白名单、`.env` / `.env.*`、2 MiB、UTF-8 往返、只读检查、`baseSha256` 比对写；草稿的 `expectedRoot` 只能和已授权的实际根核对，不作选择器，避免同选择器改指向后把草稿写到另一检出。写入使用同目录 `wx` 临时文件再 rename，失败清理临时文件。详见 ADR-0024、ADR-0045。
- push 不得 force；严格领先时提供普通 push，分叉时只提供一次确认的合并式同步（host 的 `pull-merge` 做 fetch + merge 上游，客户端成功后再普通 push，见 ADR-0036）；`pull-ff` 仍只允许 `--ff-only`，rebase 不默认；不直接检出远程引用；远程链接必须去除内嵌凭据。删远端分支只经配置的 remote 解析（远端名可含 `/`），目标固定为 `refs/heads/<branch>`，不得按短名或同名标签猜测。
- 普通 `push` / `publish` 使用 `--follow-tags`，不加 `--tags`，不改变分支门槛或 Git Flow 的显式推送（[ADR-0007](docs/adr/0007-write-operations-stay-in-bounds.md)）。单标签推送不走分支门槛，只在用户显式操作后执行：host 复核已配置的 remote，按 `refs/tags/<标签>` 锁定本地标签对象，只推到同名的远端标签引用；必须保留 `--no-follow-tags`，不因 `push.followTags` 推送其他标签，远端冲突不覆盖（[ADR-0047](docs/adr/0047-explicit-single-tag-push.md)）。
- discard、reset、stash-drop、删标签、删本地分支（未合并时的强制 `-D` 需在确认框里再次勾选）、删远端分支（必须勾选确认；Git Flow 完成在点击「完成」后总要先确认步骤，删除远端还必须在同一确认里勾选）、合并分支、拣选提交和带贮藏的切换必须二次确认。合并 / 拣选冲突由 host 自动 `git merge --abort` / `git cherry-pick --abort` 恢复操作前状态，中止失败分别报 `merge-stuck` / `pick-stuck`（空拣选取消为 `pick-empty`）。未跟踪条目若本身是嵌套仓库或子模块必须拒绝，并报告批量删除中的部分失败。
- Git Flow 的 action（`flow-start` / `flow-finish` / `flow-integrate`）复用 `run` 端点，由 `flow-ops.ts` 在 `planAction` 之前执行；`planAction` 必须显式拒绝它们。finish 要求工作区干净，flow 与分支前缀由 host 复核，release / hotfix 的标签是 annotated；第一次集成冲突回滚到发起 checkout（`merge-conflict` / `merge-stuck`），之后的步骤失败报 `flow-partial`。squash 的 `-D` 需对话框额外勾选；merge / rebase 下若 `-d` 因上游落后拒绝，host 先证明 branch tip 已在 HEAD 祖先链上再 `-D`，证明不了保留拒绝。push 不 force，删远端只认该分支解析出的上游，且远端必须是本地 flow 分支的祖先（本地领先可删，远端领先或分叉拒绝）。快照 `capabilities.flow` 缺失时 client 不显示入口。`flow-start` 可带 `worktree`（由 `capabilities.flowWorktree` 门控、默认不勾选）：分支建在**选中仓库主检出**的 `.agents/worktrees/<分支名原样>`（段名不得为空 / `.` / `..`；池是新出口，写入前按最深已存在祖先 realpath 判定，创建后再复核一次，越界即 `invalid-path`；池只在本次创建时写自忽略 `.gitignore` = `*`，已有池绝不补写；失败要删掉本次创建的分支——`worktree add` 会先建分支再校验落点——目录仅在本次前不存在且为空时才删，创建 / 删除后同时清空 family 认证缓存和 `rootNegCache`），当前检出不动。**多仓库会话**（cwd 不是仓库：多仓库目录或 `.code-workspace` 枢纽）里池锚定的是 `repo` 选择器解析出的那个仓库，动作结果回传 `createdCheckout {selector, root, branch}`（`selector` 是 realpath 后相对 cwd 的路径，与列表行的拼写同源，池是符号链接时也不会对不上）；client 先 `refetchRepos()`（列表读取在途时修复不会把新 selector 当旧选择丢掉）再切到该 selector 并写标签页记录，弹窗首行用主检出的目录名与当前「根基」写出「将基于 `仓库` 的 `根基分支` 进行 Feature/Hotfix 开发」（字典里用反引号标两个标识，`client/inline-code.ts` 拆成行内代码块；会话停在 linked worktree 里时 anchor 的目录名是分支压平后的样子，不能当仓库名），勾选 worktree 时再用主检出 selector 写出 `X/.agents/worktrees/<分支>`（`client/flow-repo.ts`）。池在选中仓库的主检出下，而主检出不一定是本会话能列的目录（嵌套 anchor 自己就是别处仓库的 linked worktree 时如此）：创建前（且在建 `develop` 之前）用 `canAddressCheckout` 证明可达（cwd 之内、第三道门集合里的 checkout，或工作区文件/工作区环境认证的根自己及其已证明归属的主检出；后者的 `.git` 必须精确指回已认证根的 common dir，首次创建不依赖已有池），不可达报 `flow-worktree-unreachable` 且不写任何东西；嵌套 anchor 的 worktree 建到 cwd 之外时列表只给 `uncertified` 行——列表的可选性必须等于门的放行集合。finish 在第一次 checkout 之前证明 flow 分支、落点分支与（release / hotfix 的）`develop` 没有被别的检出占用（**prunable 记录同样算占用**，message 提示 `git worktree prune`），否则 `flow-checkout-conflict`。详见 ADR-0037。
- HTML 预览遵守 ADR-0015、ADR-0020：交互预览使用 `blob:` iframe，不用 `srcdoc`，不授予 `allow-same-origin`；静态模式才使用受限 `srcdoc`。大内联脚本先确认，等待可停止。

## 数据流约束

- pill、总览、变更记录和统计条共用同一个 controller 快照；组件不得各自发起 snapshot。
- 每 session 只有一个共享检出生命周期，统一持有 `repo-list`、跟随状态、选择修复与 controller 对齐；pill 与多个 Panel 只提供投影 / 可见性输入并订阅，不各自扫描或执行跟随。pill 单独挂载时也能跟随，无需先打开 Panel；同一轮扫描单飞，切换会话 / 配置后的旧答复不得修复或跟随新状态。
- 工作区文件的识别状态（`repo-list` 的 `codeWorkspace`）只提示、不生效：`off` 时 cwd 里有候选才下发 `available`，切换器与（cwd 不是仓库时的）文件浏览通知条各渲染一处，用户点一次才写 `codeWorkspace`。写的是插件级设置，写后必须重取 `repo-list`（ADR-0035）。
- 业务摘要和刷新信号分离：`stateFingerprint` 相同也不能阻止 query tick；查询 key 使用结构化 tuple，只在请求入口序列化，不以 snapshot 对象引用或 `checkedAt` 触发 effect。
- 查询按需、可见性门控且防竞态；旧数据保留到新数据成功，隐藏页签不启动自动查询或后续分页。
- AI 生成与默认 / 生效提示词预览共用 host 的 `buildSuggestPrompt`；输入、固定指令与预览预算只从 `types.ts` 的具名常量取，client 不以倍数猜测。自定义输出不猜测剥除围栏或分隔符，固定格式保真及其代价见 ADR-0014。
- RPC 有传输层 `{ ok, value }` 和业务层 `{ ok, value|error }` 两层信封，必须分别判断。
- 写操作经 `onAction` 回灌快照；标签操作用本地失效信号。切换仓库时旧视图可回放，请求必须带新仓库标签，`.gp-body` 在途时 inert。
- 新快照到达后修剪已消失的选择项；选择键只能经 `selection-keys.ts` 构造和解析。
- 仓库选择与文件浏览根的标签页记录（`sessionStorage`）只经 `repo-select.ts`（其存储层是 `pick-store.ts`）读写，组件不得直接访问；只有用户的显式选择新增或覆盖记录（修复只会删掉其中一部分），面板自动挑的第一个子仓库只写内存；面板的仓库列表按会话归属，切换会话后要等新会话自己的列表才修复或自动选库。修复按 `listVerdict` / `sampleVerdict` 分级：只有确定的否决（不带 `unverified` 的 `invalid-repo`、`stale` 行）才删记录，`worktrees: 'failed'`、`worktreesTruncated: true`、`codeWorkspace.partial: true` 或 `workspaceEnvironment.partial: true` 的列表不修剪（`worktreesTruncated` 只挡修剪；`failed` 与 `codeWorkspace.partial` 还会停下覆盖父行跟随与首次自动选库，精确匹配已认证的本仓库 checkout 根仍可跟随；`workspaceEnvironment.partial` 只挡修剪，环境是附加来源，不关跟随/自动挑库，也不显示专门的提示——DSH 工作区编辑器自己会标出不可用目录，见 ADR-0049）；`invalid-repo` 带 `unverified` 时保留当前选择和记录。工作区 folder 未应答不写扫描缓存，取消请求不重试；部分扫描与 worktree 探测失败都显示可见提示，手动重试只经共享检出生命周期重取，不写配置。见 ADR-0038。
- DSH 工作区环境是第四类外部仓库来源（ADR-0049）：host 每请求经 `ctx.get('workspaceRegistry')` 读取（不在 `static inject`；旧 host 没有），先读 live Session 的 `readonlyView().getState('environment')` 记录（fork 继承；删除/损坏/未知不猜测），只有尚未记录时才回退 `resolveBySession` 的默认环境或仍 live 且已有记录的创建者 Agent。每个 `kind: 'dir'` 资源经 realpath 等于自身、是目录、有 `.git` 标记、`git rev-parse --show-toplevel` 等于自身才成为 `kind: 'environment'` 的 anchor，并像 `.code-workspace` 根一样认证 family；同一根同时来自嵌套扫描和显式来源时合并 `certifiesFamily`，列表与门共用结果。完整认证按环境 id + `updatedAt` + 有序资源列表缓存 60 秒，`partial` 结果保留标记并短缓存 15 秒，命中复验 realpath/目录/`.git` 标记，标记变化重新认证；扫描有 200 次尝试、50 根、并发 8 和 10 秒预算，取消返回 `cancelled` 不写缓存。client 只经 `ctx.inject(['workspaces'], …)` 订阅 `list` / `environments`，成功绑定失效一次，之后只对资源/归属相关变化调 `refreshCheckoutLists()`（不授权、不提交目录）；跟随仍只由 `workingDirectory` 与 `followSessionCheckout` 驱动，环境根 `role: 'repo'` 和非空 `anchorPath` 的显式 family 行不参与 `checkoutForDirectory`。`.code-workspace` 保留并存，按 realpath 去重。
- blame 按需请求，键是「检出状态（根与 HEAD）、路径、`contentSha256`」；HEAD 未知时不跨文件复用，`blame-stale` 只静默重读一次。普通文本文件的 `renderMarkdown` 默认也是 `true`，判断是否为源码面不能只看它。见 ADR-0048。
- merge 提交的文件列表、统计和 diff 统一使用 first-parent。截断、降级和未跟踪折叠必须保留标记并显示提示；大仓库遵守 `STATS_FANOUT_LIMIT`、`UNTRACKED_NUMSTAT_LIMIT` 和有界 diff 上下文。
- 文件浏览的 Git 状态装饰只读 `Panel` 传给 `FilesTab` 的共享快照，不为目录另发状态查询、也不新增定时器（`files-git-status.ts`）。每份 `dir-list` 必须用响应的实际根对齐快照，不能用界面地址盖章；旧 host 缺根则不着色。目录缓存保留读取时已知的同根 HEAD，根、提交变化（包括恢复后晚到的新提交）会失效；不把卸载时的提交盖到旧目录上。快照 `truncated` / `untrackedCollapsed` 或有目录级条目时保留部分标记提示；目录只给圆点，折叠包从第一段汇总，忽略行不做装饰。见 ADR-0045。

## UI 约束

- 仓库行以检出自身命名（linked worktree 用分支名，`folders[].name` 优先）；灰行是 host 选择器的完整相对路径（工作区自身 checkout 为空，禁用行换成原因）；当前行的分支取快照，并在行名、折叠头、搜索三处同源，不能等下一次扫描。
- 输入栏标记按检出类型命名，依据快照的 `checkoutRole`：主检出 `<仓库名> (<分支>)`（游离 HEAD 用 `pill.detached`），linked worktree `<分支> (worktree)`（分支缺失回落到目录名，游离时提示里补 `pill.detached`）；旧 host 缺该字段按主检出显示。长名两半都可省略，括号内不得为空：分支组的下限是「括号 + 分支文本」，按文本长度算且封顶 6ch，不得给分支单独加更大下限（短分支会在括号里多出留白）。
- 标记的位置与内容（ADR-0044 补充）：`markerPosition` / `markerContent` 是客户端表现偏好，与 `placement` / `hideComposer` 一样从设置镜像读取，不进快照；host schema 声明 volatile 字段，旧 host 缺字段时回退 `inline` / `full`、设置页隐藏。两个插槽都注册，但共享 store 只挂载与位置匹配的一个 `GitPill`（切换位置是一次卸载+挂载，不常驻双份订阅，可能多一次 `repo-list` 重扫）；`above` 渲染在 `conversation.input.dock`（order 30，排在平台 QueueDock order 20 之后、输入卡片之前；QueueDock 的 3px 压入会贴在本标记顶部），在输入卡片上方延伸一条与输入卡片等宽、对齐的轻薄半透明圆角灰色背景（外层 `--dsh-composer-side-clearance` 内距；内层宽与最大宽同输入卡片；顶部圆角与底部压入都用 `--dsw-radius-panel`，底部负 margin 把方形下角压到卡片圆角后面，可见高 32px；hero 的 `.composerHero` gap 为 8px 而不改 `--dsh-composer-stack-gap`，由 `[data-content-phase="hero"] .gp-marker-line` 单独抵消；`--dsw-alias-bg-module-platform` 80% 混合透明 + `--dsw-menu-backdrop-filter` 的 DSH 半透明材质，内距 4px 8px `calc(4px + radius-panel)` 12px——左内距 12px，按钮与灰条左缘留出间隙），dsh-git-panel 按钮是背景内的紧凑按钮（高 24px、内距 0 8px、`--dsw-radius-sm`，默认透明、无可见边框，仅 hover 时显示更深的灰色 `--dsw-alias-interactive-bg-hover`；普通 13px 图标，分支名用 `--dsw-alias-label-primary` 500 的 13px，后缀用 `--dsw-alias-label-tertiary`；状态只有 6px 圆点，没有文案），与输入栏标记共用同一 620px 区域宽度阈值，窄于阈值时收缩为图标 + 状态圆点（隐藏文字与后缀，保留跟随面板当前页的 13px 图标与 6px 状态圆点；高 24px、内距 0 6px、gap 4px），变宽恢复；胶囊 / 彩色文本 / 纯文本只作用于 `inline`，`off` 在两个位置都隐藏标记；`full` 显示目录 + 分支（linked worktree 为分支 + `(worktree)`），`branch` 对主检出去掉目录名和括号、保留括号内分支，linked worktree 保留不可压缩的 `(worktree)`，`repo` 只显示检出目录名（root 的 basename），不带分支与 `(worktree)`；`above` 主检出的括号在截断文本之外并沿用分支组下限（括号 + 分支文本，封顶 6ch），括号内不得为空；可访问名保留完整标签且必须包含可见文本（`repo` 下 linked worktree 的目录名并入可访问名），悬停提示保留完整仓库路径与状态，右键菜单提供复制根路径/分支名。
- 使用 dsh 主题变量，不硬编码颜色；布局判定、断点和三档规则以 ADR-0023 与 `panel-fit.ts` 为准。手机判定必须同时满足 `(pointer: coarse)`；只有 `isCramped` 才隐藏内容。
- `repoSwitching` 时不要自动夹取页签或回落到 files-only；选中页签同时加入 `visited`。带 `aria-controls` 的控件必须渲染对应 `role="tabpanel"`。
- 弹窗统一复用 `ops-modals.tsx` 和 `dialog-focus.ts`；每个浮层声明 `data-gp-overlay`，在途操作禁用 Escape / backdrop。
- 全屏阅读器（`.gp-files__preview--full`）原地换样式，不 portal、不重挂；尺寸只在 `layout.ts` 的一条声明里算，改地板会同时改小窗表现（e2e 钉住两档具体数字，改公式要一起改）。
- Markdown 悬浮目录：条目读渲染后的 DOM（平台若不再输出 `h1…h6` 会静默空掉，`files-markdown-toc` 就是那个报警器）；`markdown-toc.ts` 只放无 DOM 的纯逻辑。默认状态是右上角一个「目录」按钮（`gp-files__toc-open`），点开才是卡片（`gp-files__toc`，宽度 `min(142px,35%)`，约旧卡片的六成；两者右缩进 13px，比上/左多 5px 以避开文档滚动条；改宽度同时要改 e2e 断言的 142 与 13）；卡片的折起回到按钮、× 关闭则整块移除，关闭状态由 `FilesTab` 按 `openSeq` 记（`tocClosedAt`），所以只有「再打开一次文件」能恢复，refresh、重渲染、源码/渲染切换都不行——**不要把 `hidden` 挪回 `MarkdownPane` 的局部 state**，切视图会重挂组件、把关闭撤销掉；也不要用文本变化做重置信号，编辑草稿每敲一个字都会换文本。展开/折起由组件本地 state 管（切视图重挂后回到默认的收起状态，这是期望行为）；两个控件互相替换时焦点要显式交到对方身上，否则键盘用户会掉回 `<body>`。z-index 必须高于平台吸顶条（6）而低于面板浮层（40+）。
- 源码视图的 blame 卡片不是模态：不声明 `data-gp-overlay`、不 portal（全屏阅读器里要留在置顶元素内），渲染在 `.gp-files__codewrap` 里；悬停只认 `pointerType === 'mouse'`，触摸经标注列点击打开。卡片固定三行（标题、日期时间与作者和哈希、图标动作），放在被指向行的行头：横向从该行文字的起始处开始，也就是代码格左内边距之后（与行号列之间留着这段内边距，不紧贴行号），不盖行号列与标注列，空间不足时收窄；纵向在行的上方，上方放不下才在下方。只有指针落在行的可见字符上才触发（`text-hit.ts`），缩进、行尾空白、空行、行号列都不触发。滚动位置没变的滚动事件不关闭卡片。Esc 在 document 冒泡阶段判定、不依赖焦点：先取消固定，再关悬停卡片，不管常驻列；判定规则在 `blame-escape.ts`，不要改回挂在代码区的 `onKeyDown`（焦点在工具栏按钮上时收不到）。卡片打开期间框架带 `data-gp-keys-owner`，全屏阅读器因此让出第一次 Esc。常驻列默认只显示日期（`YYYY-MM-DD`），窄于 180px 也只显示日期，更宽时加上哈希和作者。**每段的起始格（带日期文本的 `button.gp-files__blame--open`）只由段自己的第一行决定（`run.start === 行号`），不能拿窗口里的上一行比较**：虚拟窗口的首行常落在段中间，按“与上一个条目不是同一个对象”判断会把窗口首行误画成起始格。默认宽度是日期本身的宽度，写在样式表的 `--gp-blame-min` 里：代码字体的 10 个 `ch` 乘以格子字号占代码字号的 11/12（`--gp-blame-text`，格子的 `font-size` 也用它），再加上格子的内边距和右边线；行网格与拖动把手都取它与拖动宽度（内联的 `min(px, 60%)`）中较大的一个，所以列不会比日期窄。改格子的字号、内边距或边线时必须一起改这个算式（e2e 钉住默认宽度等于日期所占的宽度）。把手必须沿用代码区的字体，否则 `ch` 在两处解析出的像素不同；拖动中直接写元素、松手才落状态，双击恢复默认（`resizable.ts` 的 `useBlameColumnWidth`，规则在 `blame-column.ts`）。**按下把手（拖动开始或双击复位）时固定卡片收起**，列宽变化也重新量测卡片位置，否则卡片停在旧坐标、压住标注列和行号。
- 长列表使用 `virtual-list.ts` + `use-viewport.ts`；查找只有在定位具体命中时可临时吸附，滚动事件同步视口后即释放；关闭查找或切换投影时旧请求不得生效（ADR-0016）。memo props 不在 render 中新建对象；高亮使用 `highlight-cache.ts`。
- 提交框的「提交」是分体按钮：右侧 24px caret 打开「提交 / 提交并推送」，选择写进本标签页的 `sessionStorage`（`commit-mode.ts`，不写插件配置；刷新与热重载保持，新标签页回默认）。主按钮文字必须跟选择变（不能写着提交却推送）；`Ctrl`/`⌘`+`Alt`+`K` 恒等于提交并推送且不改选择；声明了 `data-gp-overlay` 的浮层打开、按住不放的自动重复（`repeat`）、AltGr（Windows 的 Ctrl+Alt，`getModifierState('AltGraph')`）、或焦点在提交框以外的文本输入（textarea / 文本类 input / contenteditable，如行内评论框与查找框）时不触发——复选框、按钮这类不接收字符的控件不算，否则点过 Amend 后快捷键会静默失效。caret 菜单不是这类浮层：它那一行正是本快捷键，菜单打开时照常执行提交并推送，菜单随 `busy` 关闭。提交成功而推送失败不回滚；只提交不推送的原因由 `commit-push.ts` 的 `CommitPushSkip` 枚举给出（`detached` / `unborn` / `no-upstream` / `behind` / `amend`，以及仓库切换导致的 `switched`），除 amend 外一律取自提交回填的新快照，跳过走中性通知、推送被拒才走错误条。组合动作只做提交 + 普通 push，publish / set-upstream / 分叉同步的确认不折进这一次点击（ADR-0040）。
- 提交差异弹窗的只读「文件」视图复用 `CodePreview` 的两档渲染（≤ 2000 行且 ≤ 1 MiB 才 wrap 全量挂载，超过转 nowrap 虚拟窗口）；不得为了 Ctrl/⌘+A 全量挂载或放大 diff 上下文。`CodePreview` 的 Ctrl/⌘+A 只作用于聚焦的代码区域；虚拟档只选已挂载行，必须显示 `files.selectAllPartial` 提示。源码里的空行渲染为代码格内的 `<br>`，不要换回 `user-select:none` 的 NBSP 占位：选区会因此丢掉整行，而可选占位会把 U+00A0 带进复制文本。
- 提交差异弹窗（commit 与 compare 两个入口共用 `renderFileDiffModal`）的文件视图与「复制变更后的文件内容」共用 `file-version`（按 diff 的 base 读**该 base 下的新侧**版本，严格小于 10 MiB）；禁止从 DOM、`diffData.text` 或 `file-content`（工作区版本）拼全文。`tooLarge`/`binary`/`absent` 是终态，可禁用复制并把原因写进 label；读错误不是终态，必须留一次重试。
- 差异块顺序与着色（[ADR-0042](docs/adr/0042-unified-change-blocks.md)）：统一视图按连续变更块先输出全部删除、再输出全部新增；context / hunk / gap / meta 终止块，EOF 输出待处理新增。增删底色覆盖统一视图的两列行号（含空白格）、符号和代码；split 只着色对应侧，before / after 保持中性。边缘色条只由代码格承担（split 每侧一条、unified 一条，都在代码列左缘），行号和符号列只继承底色，不得复制色条。行号悬停与评论选中用背景图层叠加 business 色，保留增删底色，选中层优先于悬停层，键盘焦点轮廓仍可见；增删规则用 `background-color`，不得用 `background` 简写清掉这些叠层。
- 词级强调（[ADR-0043](docs/adr/0043-word-emphasis-heuristic.md)）：在共享部分仅有空白、或两侧变化区间占去首尾空白内容的比例都严格大于 60% 时关闭；比例按 Unicode 码点计算，区间仍为 UTF-16，不切代理对。
- 差异行内评论（ADR-0039）：引用文本的标题与字段必须与平台「本地变更」页签的 `formatReviewComment` 一致（local 来源只多一行 `Repository:`；commit / rev 来源另补 `Commit:` / `Base:`），但 hunk 只引选中行前后各 3 行并按窗口重算 `@@` 头（`REVIEW_CONTEXT_LINES`），不得照抄整段 hunk，编号只经 `nextReviewIndex` 读草稿，读不到时用本面板在该会话已加入的条数续号；评论框放在 `.gp-diff__scroll` 之下，不得插进虚拟窗口的行之间；传给 `DiffView` 的 `review` 必须 memo（按 source 字段）。「本地变更」入口（差异工具栏与变更文件右键共用）只在 retained session 的 live `workingDirectory` 与当前 Git 快照根精确一致、且快照不是传输中断后保留的 `stale` 样本时显示；不以 `repo === ''` 或包含关系猜检出，缺投影时不回退 header.cwd。菜单取数与渲染共用 Panel 里 `useMemo` 的同一个 `workingDirectorySource`，不要在 `reviewViewAvailable` 或 hook 里另解析。`forgeChanges` 只做结构探测，不进 `dsh.client.inject`；官方 `open` 不支持 scope/head，保留原页签范围，不保证与右键行同侧。组合态（`isComposing`）的 Escape 归输入法：评论框不关，但必须 `stopPropagation`，否则放大卡片与提交差异 / 版本比较弹窗会跟着关。三个入口只在工具栏切换同一文件的上下文时（`showDiff` / `openFileDiff` 的 `contextOnly`、比较弹窗的 `expanded`）保留旧 diff 数据，这条路径上不得清空，否则 `DiffView` 卸载、评论丢失；传给 `DiffView` 的 `expanded` 是当前文本的展开状态，不是工具栏的待生效状态。
- row slider 是唯一选中底色：宿主滚动容器必须 `position: relative`，行的 active 状态只改文字色；虚拟窗口和字号 zoom 必须纳入量测。详见 `test/e2e/row-slider.mjs`。
- 右键菜单的目标值在手势时捕获（thunk），owner 解析前必须复核 sessionId / repo / browse root（仓库行自带检出，只要求 root 非空）；菜单项不改选中与 row slider；破坏性项只打开既有确认框；菜单打开期间不绘制提交 hover 卡片（右键先收起，再由 `contextMenus.active` 门控）。详见 ADR-0028。
- 折叠滚动区用 `grid 1fr/0fr` 时，折叠层为 flex 列，列表 `flex: 1 1 auto; min-height: 0`。
- 加载指示使用平台 `StateDot(state="ongoing")`；图片放大图必须 `flex: none`，拖拽监听 window 且不 `setPointerCapture`。
- hover 提示只对 hover / 键盘焦点显示，触摸不显示；文件工具栏尾部按钮放入一个 `.gp-files__bar-end`，整组换行。
- 输入框标记的四档外观（`markerStyle`：关闭 / 胶囊 / 彩色文本 / 纯文本）只分在 CSS 类上，DOM 恒为一个 `<button>`——点击、悬停提示、右键菜单不得因档位分叉；`pill`、`off` 两档的类名与形态保持现状，文本档才有前导图标。图标读 `jump.ts` 的 shown sub-tab：`Panel` 按挂载面（`conversation` / `sidebar`）发布，最后改页者生效，重挂同页不抢、隐藏页不发布，不要在组件里另开一份状态。`markerStyle` 在 schema 里刻意没有默认值、旧布尔 `showInputPill` 保留为非 volatile：这两个约束共同决定旧配置还能不能迁移，改任何一个之前先读 [ADR-0044](docs/adr/0044-marker-appearances.md)。
- 总览状态栏的状态位只渲染符号：`✓` / `↑n` / `↓n` / `↓n ↑n` / `HEAD`，无上游是一个不带计数的 `↑`（不是文案——`无上游` 33px 能塞进 130px 的列，但 `Unpushed` 54 / `No upstream` 67 / `Нет upstream` 72 塞不进，八份字典里五份会把省略号带回来）；整句只进 `aria-label`（`role="img"`）与提示，不回到文案。宽度降级由状态栏自身实测宽度决定（`STATUSBAR_REPO_BP` / `STATUSBAR_ACTION_BP`，`data-narrow` 丢仓库链接、`data-dense` 让动作只留图标），不要改回按布局档近似。断言口径按对象分：**整句读 `aria-label`，字形读 `textContent`**（两者都要，别只验其中一个）；并保证 `state.scrollWidth <= state.clientWidth`（见 `test/e2e/statusbar-compact.mjs`）。窄栏丢掉仓库链接是**有意的取舍**，不是缺陷：它是 client 里 `remote.webUrl` 的唯一出口，但只是一个便利跳转，状态字形才是这一行存在的理由；阈值按「三位数计数也不裁」的最坏情况定，不要为了找回链接把它调小，那会让 151–175px 区间在计数变大时重新出现省略号。
- 提交行的 hover 预览是只读浮层：行锚定、`pointer-events:none`、逐行 260ms 驻留；行的滚动祖先一滚（驻留期也取消）就收起；卡片锚定行元素并在每次渲染重读矩形，列表重排时跟着行走，行离开文档就收起。放置与宽度由 `preview-fit.ts` 用锚点元素的实测矩形与面板边界算：优先选放得下的一侧，否则选空间更大的一侧并把高度封顶在该侧空间内，卡片不盖住自己那一行、不画到面板外；空间连 `PREVIEW_MIN_HEIGHT` 都不够时不画预览。正文按 `PREVIEW_MAX_LINES`/`PREVIEW_MAX_CHARS` 截断并显示「点击行查看完整信息」，不要做成指针够不到的滚动条；读取失败显示 `overview.detailFailed`，不得写成「无提交正文」。卡片矩形内、命中的是被它盖住的行时，`mousedown` 必须在捕获阶段阻止默认行为（焦点留在原行，不提前收起），`click`/`auxclick`/`contextmenu` 再吞掉手势并收起卡片，否则键盘聚焦抬起的卡片会把点击放给被它盖住的行；工具栏、列表空白与叠在卡片之上的浮层必须放行。外观沿用公开预览的媒体材质（`--dsw-specific-menu`、`--dsw-menu-backdrop-filter`、`--dsw-radius-lg`、`--dsw-elevation-panel`，内距 18/20px 对应旧卡片 8px + 10/12px 的组合），不要换成不透明底色。不要换回公开 `HoverCard`——它可被指针进入，扫列表时会把光标留在卡片里；完整提交信息由点击行打开的详情提供。
- 输入框隐藏（`hideComposer`，默认关闭）：平台输入区不能由视图卸载，这个开关只驱动客户端表现——`composer-hide.ts` 从设置镜像读出后给 `<html data-gp-hide-composer>` 打标记，`layout.ts` 的规则在 `[data-conversation-scroll]:has([data-gp-host="conversation"]) > [data-composer-seat]` 上隐藏输入区（`>` 限定直接子节点，避免误伤卡片内部的 composer）。审批 / 提问 / 计划确认三种阻断输入区必须用 `:not(:has([data-approval-key],[data-plan-review-key],[data-question-key]))` 保留——它们是应答等待中 agent 的唯一入口。空间靠平台把 `--dsh-composer-height` 写成 0、`base.ts` 的底部预留与新版会话根的负 margin 随之塌掉。会话根按宿主版本切换布局：旧宿主仍用 `data-conversation-composer-overlay`，`0.4.0-alpha.2+` 用 `data-gp-conversation-layout="sticky-composer"` 的 `flex:1 1 0`、负 margin 与 `overflow:hidden` 根约束；根上的负 margin 与 `.gp-body` 的底部预留都要除以 `--gp-zoom`（字号步进会缩放它们，否则外层会话多出滚动）。不要给会话根加 `z-index`：那会形成 stacking context，把不 portal 的全屏阅读器与差异卡（z-index 1000）压到宿主 composer（z-index 9）之下；宽度手柄改由 `[data-conversation-content]:has(.gp-panel[data-gp-conversation-layout="sticky-composer"]) [data-width-handle]` 隐藏。删除根高度约束或把新布局挂到侧栏都会重新把列表撑到内容高度。侧边栏挂载不隐藏；旧 host 的 composer-overlay 契约隐藏宽度手柄，新 host 由上述作用域规则隐藏，本规则不许去恢复或改变手柄。不要改成删平台 DOM 节点，也不要让面板自己决定隐藏：切页会重挂面板，而这是插件级偏好，标记必须挂在 `<html>` 上，「只在 Git 页签生效」由选择器里的 `:has([data-gp-host="conversation"])` 限定。输入区整块隐藏会一并带走执行状态与停止按钮，需要中止或输入时切回「对话」（面板内连按两次 Esc 仍可中止）。旧 host 没有该字段时配置页不渲染开关。

## 依赖与构建

- React、React DOM 和 `@deepseek-ai/*` 由宿主提供并 external；优先复用 `dsh-client-ui-primitives`，不要重复引入同类库。
- 新平台组件同步加入 `test/e2e/harness.html`。新增依赖前先确认宿主没有，必须 pin 精确版本。
- 非平台运行时依赖只能进入懒加载 chunk：mermaid 只能由 `MermaidFigure.tsx` 引入 `lib/client.mermaid.js`；CodeMirror / yaml 只能由编辑器链引入 `lib/client.editor.js`，不得进入主 bundle。
- host 与 `src/shared/` 纯模块逐文件输出到 `lib/host`、`lib/shared`，绝不压缩（typert 依赖参数名）；client 输出主 bundle；testkit / hookkit 必须来自同一构建。
- 构建只显式执行，不添加 `prepare` 等安装期脚本；产物契约见 ADR-0003、ADR-0004、ADR-0018。

```bash
node build.mjs        # 全量构建
npm run typecheck     # 类型检查
npm run test:unit     # 构建 + 单测
npm run test:e2e      # 构建 + 隔离 file:// e2e
npm run check         # lint + typecheck + 单测 + e2e
npm run test:compat:dsh # 0.3.0-rc.1 + 0.4.0-alpha.1 + 0.4.0-alpha.2 + 0.4.0-rc.1 发布包
```

## 验证与测试

- host 改动至少跑 typecheck 和相关端点单测；client 改动构建后用隔离浏览器或隔离 DSH 验证，不直接把运行中的 GUI 当 e2e。
- React 18/19 兼容门禁使用独立 `test/compat/react19` 依赖，与根 React 18 并行；`npm run check` 已包含双版本类型、hook、e2e 与开发模式关键场景。不要用跳断言、加 sleep 或放宽阈值换绿；load/effect 顺序只作诊断，不作为业务契约。
- DSH 版本门禁的隔离安装与运行命令见 [`test/compat/README.md`](test/compat/README.md)。浏览器服务/RPC 业务数据是夹具，不代表完整 Profile 或 tarball 已验收；未实际验收的版本不新增兼容声明。
- `test:e2e` 必须经 `test/e2e/all.mjs` 汇总所有 runner，禁止改回 `&&` 串联；runner 由并发池执行（`E2E_CONCURRENCY`，默认 3，按 CPU 上限收口；`E2E_TIMEOUT_MS` 默认 240 秒），日志按 runner 成块输出，新 runner 必须自带隔离（file:// 夹具、不共享固定端口或输出路径）。合并进其他 runner 的场景模块命名为 `*-scenario.mjs`：不是 runner，不进 `RUNNERS`，直跑会显式失败。零断言截图 / 度量脚本不加入门禁。
- `test:unit` 不加 `--test-force-exit`；该参数会静默丢失并行测试。
- 建 git 临时夹具时导入 `test/unit/_tmp-ceiling.mjs`；符号链接用 `linkOrSkip`；跨平台路径比较使用 `realpathSync.native`。
- `package-lock.json` 必须与 `package.json` 同步；版本只用 `npm version <v> --no-git-tag-version`，由 lock-sync 测试守住。

## 契约与文案

- TypeScript 严格模式；相对导入带 `.js`；wire 新字段保持旧 client 可忽略、旧 host 缺字段时 client 降级。
- 注释写当前行为和不可见约束，不写演进过程；理由写 ADR，功能变化同步 README。
- `src/client/locales/zh.ts` 是键集源，其余七份字典必须同步；`locales.ts` 只保留 `GitKey` 与 zh / en 的再导出，locale 测试校验键和占位符。
- 八份 `locale/*.json` 必须同时出现在 `package.json.exports`；八份详情页必须出现在 `package.json.files`。详情页只放简介、功能和仓库地址。
- 安装身份必须一致：`package.json.name`、`cordis.patch.yml` 的 row name、构建产物 ModuleLoader id 都是 `@xbzbing/dsh-git-panel`。

## 发布

- 发布只由 `.github/workflows/release.yml` 完成；正文格式看 `.github/RELEASE_TEMPLATE.md`，预发布看 `.github/PRERELEASE_BODY.md`。
- workflow 负责完整门禁、`npm pack`、tag、npm 和 GitHub Release；不要本地手工 publish/tag。正式版正文入 `docs/releases/`，rc/alpha 不归档；验证数字必须取当次门禁结果。
- 服务键 / wire 命名空间变更属于不兼容升级：发布说明必须写清 host 与 client 同版本、升级后硬刷新，并链接对应 ADR。
- 相关背景：ADR-0018、ADR-0019、ADR-0021、ADR-0029。
