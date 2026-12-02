# ADR-0035：工作区文件的可发现性与 cwd 外 worktree 的可选性

- 状态：Accepted（2026-11-13）；认证判据、缓存语义与 `uncertified` 行由同日修订补齐（身份校验取代「记录即证据」）；2026-12-02 修订：认证集合按 **anchor**（会话可及的每个仓库根）展开，列表与门共用同一套 family（issue #162）
- 相关：issue #125、PR #122、ADR-0030、`src/host/core.ts`（`listSessionRepos`、`admittedCheckouts`、`buildCheckouts`）、`src/host/repos.ts`（`repoDirCertified`）、`src/host/code-workspace.ts`（`listWorkspaceFiles`）、`src/host/worktrees.ts`、`src/client/PillConfig.tsx`、`src/client/ReposSection.tsx`、`src/client/Panel.tsx`

## Context

issue #125 报告：`.code-workspace` 功能本身按设计工作，但**没有任何可发现的方式开启它**——面板的「存储库」区没有对应控件，client bundle 里连 `codeWorkspace` 这个字符串都没有，README 只说「开启后」却不说在哪开、可选什么值。默认值 `off` 是 ADR-0030 的有意设计（工作区文件是仓库内容，可被提交或被 agent 改写，不能让它单独扩大文件访问面），因此「全新安装看不到外部仓库」不是 bug，缺陷在于**沉默**：cwd 里明明有一个工作区文件，面板一个字都不说。

同期暴露出第二处不一致：`git worktree list` 报出的 checkout 中，位于 cwd 之外的那些被标记 `disabled: 'outside'`（列出但不可选），而同一个目录只要被工作区文件点名就可以选。两类路径都跨出 cwd，却有两套判据；而且被点名的那个目录会出现「行说不可选、门其实放行」的自相矛盾。

约束：

- 默认值不能改成 `auto`：那等于让克隆仓库里提交的工作区文件在会话打开时自动生效，把 ADR-0030 明确拒绝的被动授权重新打开。issue 作者本人在报告里也认同默认 `off`。
- 用户的目标是「读取自己配置的目录」，便利性应该体现在**开启的成本**，不是**默认替所有仓库打开**。
- `AGENTS.md` 的安全不变量：cwd 之外的门必须按 realpath 精确判定，新增出口要另加一道门并写 ADR。

## Decision

### 1. `off` 不再沉默：发现即提示，提示不等于生效

`repo-list` 在设置 `off` 时仍会读一次 cwd 顶层，把按 VS Code 同一规则识别到的工作区文件报为新状态 `codeWorkspace.state = 'available'`（`file` 为单个候选的绝对路径，`count` 为候选数）。该状态**不产出任何仓库行**，只让客户端渲染一行提示，用户点一下才把 `codeWorkspace` 写成 `auto`。

- 提示出现在两个位置，取决于会话有没有 Git 页：仓库切换器顶部（有 checkout 时），以及文件浏览通知条（cwd 不是仓库、面板只剩文件浏览时——这正是本功能的主场景）。
- 提示文案说明作用域：这是**插件级**设置，开启后对所有会话生效。
- 配置控件是「存储库」区的三态分段控件：`关闭` / `自动发现` / `指定文件`；第三态露出文件名输入框，形状校验（单段、`.code-workspace` 结尾）在提交前完成，host 仍做最终判定。
- 识别状态全部渲染：`applied` 通常不出声（行本身就是证据），但**一个根都没有解析出来**时说明一句——「文件已启用，但列出的目录都不是仓库」，否则「功能开了却没反应」还是同一种沉默；`missing` / `invalid` / `ambiguous` 以警告提示说明原因，文件名打错不再表现为「什么都没有发生」。
- `invalid` 带上**是哪一项检查拒绝了文件**（`codeWorkspace.reason`：`name` / `link` / `not-file` / `size` / `read` / `parse`），而不是六个成因共用一句话。这六种失败的修法各不相同（改设置、把文件移进 cwd、把同名目录换回文件、缩小文件、修权限、修 JSON），一条「名称不合法，或链接指向目录外」的旧文案只说明「有问题」，还把最常见的内容解析失败引向设置名和软链。旧 host 不发该字段，客户端此时回落通用文案而不是替它猜一项检查；旧 client 忽略未知字段。
- 写配置后客户端显式重取 `repo-list`（写的是插件级 setting，host 会重建服务，一次读取可能仍拿到旧值，因此安排两次读取）。
- `applied` 带 `partial: true` 时显示「部分目录暂未确认」及「重试」，即使已有根或零个根也不改用空仓库提示。`partial` 来自未应答的探测，不比较 folder 数与根数（去重、cwd 内条目和非仓库目录本来就会被过滤）。重试只调用共享检出控制器的 `repo-list`，不写配置、不要求设置服务；在途时禁用，失败后可再试。不新增轮询或绕过取消的自动重试。
- `worktrees: 'failed'` 时同一提示区显示「部分检出暂未确认」及「重试」，不依赖工作区文件存在，也不因存储库只有零 / 一行或默认折叠而隐藏。它优先于工作区文件提示，恢复后原来的文件识别状态重新显示；两种失败共用上述只读重取入口。

### 2. `repoDirCertified` 接受会话可及的**每个 anchor** 的每一个 checkout，但按身份判定

第三道门原先只认主工作树（一个目录），现在认每个 anchor 的全部 checkout。**「记录存在」不等于「这个仓库拥有它」**：`git worktree list` 只是回放 `.git/worktrees/<id>/gitdir` 里写的路径，那是一份普通可写文件，不回链校验。两条实测过的路都证明不能直接信记录：手写一条 `gitdir` 指向另一个仓库的 `.git`，那个目录会被报成「本仓库的 worktree」；把一个带 worktree 的仓库整目录 `cp -R`（tar 解包、备份恢复同理），副本的记录仍写着原机绝对路径，副本就会声称别人的 checkout 是自己的。克隆确实带不出记录，但「只有 `git worktree add` 会产生记录」不成立。

**anchor** 是已经被另一道门认可的仓库根：cwd 自己（或包住 cwd）的仓库、cwd 内扫描出的仓库、`.code-workspace` 认证的外部根（ADR-0030）。认证集合是这些 anchor 各自 family 的并集，因此信任链是 `cwd →（既有的包含 / allow-list 精确匹配）anchor →（`isOwnCheckout` 归属证明）checkout`：新增的只有第二跳，一个路径要先被用户已经打开的方式点名，才谈得上拥有它的检出。nest 在 cwd 里的 checkout 不经过这道门——`repoDirFor` 的 realpath 包含就够了。

因此认证改由身份决定（`isOwnCheckout` / `checkoutGitDir`，不额外起进程）：

- 主工作树的 `.git` 解析出的 git dir 必须等于 `git rev-parse --git-common-dir` 的 realpath；
- 链接工作树的 `.git` 必须是文件，其 `gitdir:` 指向 `<common-dir>/worktrees/` 下的一条记录；
- 不合格的记录不进入认证集合，选择器因此被拒；`repo-list` 里对应的行标 `disabled: 'uncertified'`（行与门同源，见下）。
- 判定其余部分不变：向外选择器、`../` 形态、realpath 与集合成员精确相等、非 `.git`、拒绝绝对路径；另外拒绝带 `:` 的选择器——`C:..\..\x` 是盘符相对路径，`isAbsolute` 抓不到而 `resolve` 会把它重定基到进程当前盘，真实路径与选择器指的不是同一个目录。
- **缓存存身份而非路径**：条目是 `{root, gitdir, primary, commonDir}`，身份**逐条**携带（一个集合可以横跨多个仓库），每次命中重新校验一遍（一次 `stat` + 一次 `readFile`，不起进程），所以「同一路径在 15 秒窗口内被换成另一个仓库」会被当场丢弃并重扫，而不是因为字符串相同就放行。TTL 15 秒（`WORKTREE_CERT_CACHE_MS`），条目上限 32 个（`WORKTREE_CERT_CACHE_MAX`，超出整表清空，与 `.code-workspace` 扫描缓存一致）；同一个 (cwd, `codeWorkspace`) 组合会占两条（并集一条、外部半边自己一条，键里带 `ext` 标记），所以上限按条目而不是按组合计。设置变了就换了 key；**编辑工作区文件则换掉外部那一半的可信性**：缓存条目记下它当时认下的根列表（`anchors`），命中时重读文件的根（扫描缓存按 file+mtime+size 换 key，不额外起进程）并要求两份根列表一致，否则按新文件重建——否则从 `folders` 里删掉一个根之后，列表已经空了，第三道门却还会放行该仓库整个家族直到窗口结束。
- **失败不缓存**：`git worktree list` 被取消/超时与「仓库没有 worktree」必须区分——前者返回 `null`、不写缓存、也不写负缓存。一次被打断的请求（切仓库、关面板）不该让这一类行在整个窗口内都点不动。
- **未命中重读一次**：集合拒绝某选择器时，先跳过缓存按新记录再算一次（`fresh` 同时跳过并集与**外部半边**自己的 keyed 条目，否则「行已经出现、门还拿着旧集合」会从外部家族这条路径回来），仍拒绝才报 `invalid-repo`。15 秒负缓存只用于非向外选择器：向外选择器的认证来源可随工作区文件与记录改变，既不读也不写负缓存。Git Flow 创建 / 删除检出后同时清空 family 缓存与选择器负缓存，已被拒过的 inward selector 也能立即选中。
- 认证集合**按仓库**计上限 64 条（`WORKTREE_CERT_MAX`，在 `buildCheckouts` 内逐仓库截断，anchor 并集可以远超 64），bare 记录、目录已不存在的记录不进入集合；**列表的行也按同一集合决定可选性**（`worktreeCheckouts` 接收该集合），所以某个仓库第 65 条及之后、且落在 cwd 之外的行显示为 `uncertified` 而不是「可选但点了报错」。整份列表另有总行数上限 128（下一节）。
- `worktrees.ts` 只对**没有相对选择器**的 checkout 保留 `disabled: 'outside'`：Windows 上跨盘符的 worktree 在 `relative` 之后仍是绝对路径，三道门都会拒绝，行留下并说明原因。

### 3. 每个 anchor 展开自己的 family，展开只由池触发

由工作区文件引入的仓库各占一行，**并且**展开它自己的 worktree family。2026-11-13 的修订曾明确不展开，理由是成本：`repo-list` 是 cwd 作用域的，展开全部外部根的家族要为每个根各起一次 `git worktree list`。issue #162 把这条取舍推翻了——Git Flow 的 `worktree` 落点是**该仓库**的 `.agents/worktrees/<分支名>`，不展开就没有任何一行通向它，用户看到的是「勾了 worktree、提示成功、列表没变化、再点一次报 branch exists」。

成本用两道闸收住，而不是回到不展开：

- **池探针**：cwd 自己的仓库仍然无条件读记录（手工 `git worktree add` 到任何位置的 checkout 都是可操作的行，这是本节前半段的既有契约）；其它 anchor 先确定仓库主检出，再 `stat` 主检出的 `.agents/worktrees`，不检查 linked anchor 自己的目录；主检出的 `.git` 是目录时只用文件系统判据，linked anchor 需要一次 common-dir 探测。没有池就不读 worktree 记录。本功能的第一个 worktree 会创建池，所以行出现在创建之后的那次重取里。
- **总行数上限**：一次列表最多 `REPO_WORKTREE_ROWS_MAX`（128）条 worktree 行，按 anchor 顺序分配；被截断时列表带 `worktreesTruncated: true`——「还有，但没读完」。它与 `worktrees: 'failed'`（探测没应答）分开，是因为两者只共享「不要修剪记忆的选择」这一条结论：截断时 git 已经答完，跟随与首次自动选库照常工作；任一 anchor 的家族未应答仍保守标记整份列表为 `failed`，不跟随覆盖父行、不首次自动选库，但精确匹配已认证的本仓库 checkout 根仍能跟随（ADR-0041）。失败显示可见的说明与「重试」，不把未知当作缺失；若要隔离无关家族失败的影响，需要另行设计按家族携带的完整性证据，不能直接把 `failed` 改为 `ok`。截断也在存储库区给一条可见提示，避免缺失的行被读成「删掉了」（ADR-0038）。worktree 行不占 `repoLimit`（存储库数量上限）的名额：那个上限只约束**仓库行**（cwd 自己的仓库与扫描出的嵌套仓库），检出不是仓库。

行的可选性仍由**门实际会放行的集合**决定，这是本节的硬约束（列表承诺可选、点了却报 `invalid-repo` 正是 issue #162 的形态）：nest 在 cwd 内的 checkout 走 `repoDirFor`；cwd 之外的只有第三道门的成员可选。第三道门的集合只并**它覆盖的 anchor**——cwd 自己的仓库与工作区文件认证的外部根。扫描出的嵌套仓库由包含关系认可，但「包含一个目录」不是「对它的 worktree 可能指向的另一棵目录树的授权」，所以嵌套 anchor 家族里逃出 cwd 的 checkout 一律标 `disabled: 'uncertified'`，列出行与原因而不是许诺一次会被拒的切换；它们在 cwd 内的 checkout 照旧可选。工作区文件关掉，外部 anchor 及其整个 family 一起消失——展开不新增授权，只让已授权的根可操作。

配套的写入侧约束：`flow-start` 的 `worktree` 落点在**主检出**的池里，而主检出不一定是本会话能列出的目录（嵌套 anchor 自己就是别处仓库的 linked worktree 时如此）。因此在创建之前先用 `canAddressCheckout` 判定「这个池是否落在本会话可达的范围内」——cwd 之内、第三道门集合里的一个 checkout，或**工作区文件认证的根自己及其已证明归属的主检出**（用该根的 common dir 与主检出的 `.git` 精确匹配，首次创建不依赖已有池）——不可达就报 `flow-worktree-unreachable` 且什么都不写，而不是创建出一个列表永远指不回去的检出。判定在创建 `develop` **之前**完成：拒绝必须真的是「什么都没写」，而事后用 `git branch -d` 回滚在「当前检出的 HEAD 不含基线」时会被 git 自己拒绝。

## Consequences

- 正面：issue #125 的两条诉求（可发现、有控件）都在默认 `off` 下满足；用户从「知道配置键」变成「点一下」。cwd 外的工作树不再出现在列表里却不可选，行与门的判据只剩一条：`realpath ∈ cwd ∪ 已验证归属的 checkout 集合（每个 anchor 的 family） ∪ 工作区文件的 allow-list`，且这个集合同时决定行的可选性。
- 正面（2026-12-02）：多仓库会话里 Git Flow 的 `worktree` 真正闭环——分支建在目标仓库的主检出池里，行出现在该仓库下面（带 `anchorPath` / `primaryRoot`），点击即可进入，完成后还能在同一面板里 finish（issue #162）。
- 代价（2026-12-02）：有池的 anchor 每个多一次 `git worktree list`（并发执行）；列表行数上界从「仓库数」变成「仓库数 + 每个仓库的 worktree」，因此有了 `REPO_WORKTREE_ROWS_MAX`，截断时列表自报不完整。嵌套仓库的 worktree 若被手工建到 cwd 之外，它只能是一行 `uncertified` 而不可选——换取的是「列表说可选」与「门放行」永远同一答案。
- 代价：`off` 时只要 cwd 里有工作区文件就会显示一行提示，用户即使是有意关闭也会看到它——提示不可关闭，这是有意的（它就是本 ADR 要修的那个沉默）。若要更强的「别再提示我」，需要一个新的显式状态，本期不做。
- 行为变更：已有用户（`detectCheckouts` 默认开）会突然多出若干**可选**的 cwd 外 worktree 行。这是 ADR 之内的放宽，但对外是可见变化，发布说明必须写明。
- 写入面随之扩大：选中 cwd 外 worktree 后，文件编辑落在那里。编辑边界（白名单后缀、2 MiB、UTF-8 往返、`baseSha256` 比对、原子替换）不变，只有「选中的根」变了。
- 一次拒绝会触发重读，因此刚 `git worktree add` 出来的 checkout 在第一次点击时就能用；代价是一次被拒的向外选择器可能多跑一次 `git worktree list`，不以负缓存延迟恢复。非向外选择器保留 15 秒负缓存，但本插件创建 / 删除检出会立即清空它。
- 身份校验让「换掉同一路径」立即失效，但也意味着指向上层的合法记录（例如移动过目录的 worktree）在 `git worktree prune` 之前会被判为 `stale` 而不是可进入——这是 `git` 自己的判定，插件不替它猜。
- `disabled` 因此有三种：`outside`（跨盘符，没有相对选择器）、`uncertified`（本仓库不拥有，或超出认证上限）、`stale`（目录已不在）。
- 提示行在「存储库」块之外（折叠区外）渲染：块默认是收起的，把提示放进折叠体等于把可发现性又藏回去。
- `codeWorkspace` 仍是插件级设置；会话级差异只来自各自的 cwd。以后若要按会话记忆「已拒绝的提示」，必须另立状态并写 ADR。
