# ADR-0037：Git Flow 按分支名约定执行，写操作复用 run 端点

- 状态：Accepted（2026-11-17；2026-11-18 修订：release 与 hotfix 一样先合入主分支、打标签，再合并回 `develop`；2026-11-19 修订：start 默认推送新分支，finish feature 可链式开始 release、默认推送该 release，finish 一律先弹步骤确认，开始与完成在途时显示加载遮罩；2026-11-20 补充产品、交互、技术文档和当前实现差异；2026-11-24 修订：删远端由「相等」改为「远端 tip 是本地 flow 分支祖先」的包含关系判定，merge / rebase 下 `-d` 因上游落后拒绝时经祖先证明补 `-D`，预检错误码拆为 `upstream-ahead`，`upstream-changed` 只留 lease 复检；2026-12-01 修订：start 可选在主检出的 `.agents/worktrees` 建 linked worktree（`capabilities.flowWorktree` 门控），finish 在第一次 checkout 之前证明要切换的分支没有被别的检出占用（`flow-checkout-conflict`）；2026-12-02 修订：多仓库 / `.code-workspace` 会话按选中仓库锚定池，动作回传 `createdCheckout`，对话框与面板按该仓库命名并切换）
- 相关：`src/host/flow-ops.ts`、`src/host/types.ts`（`flow-*` action、`capabilities.flow`、`flow-partial`）、`src/host/index.ts`（run 端点分流）、`src/client/flow.ts`、`src/client/flow-dialogs.tsx`、`src/client/OverviewTab.tsx`、ADR-0005、ADR-0006、ADR-0007

## Context

Git Flow 是分支名约定，不是一段可移植的 git 配置：`develop` 与 `main` / `master` 是长期分支，`feature/*`、`hotfix/*`、`release/*` 是短分支。面板已经按约定渲染了菜单与对话框（`flow.ts` 的纯决策），但“完成”此前只在对话框里提示“尚未接入”。

实现时常面对的约束：

- **不做 `git flow` CLI 依赖**：它要求 extra config（`gitflow.*`）与已安装的脚本；面板只读仓库里已有的分支名，行为要对同一仓库的终端用户可解释。
- **一次 finish 是多步写操作**：切分支 → 合并 / squash / rebase → 打标签 → 合并回 `develop` → 删远端 / 删本地 → 推送。`GitAction` 的 `planAction` 只表达“一条 argv 序列”，无法表达“先探测再决定、失败后回滚”。
- **不能给共享工作区留下中间状态**：同一个 checkout 可能被 dsh AI 或终端同时使用；冲突必须立刻中止，而不是把仓库留在 merge / rebase 中间态。
- **安全不变量必须延续**：argv 数组、名字先校验、push 不 force、`-D` 需显式授权（squash 勾选，或 merge / rebase 下经祖先证明成立）、cwd 锁仓库根。
- **旧 host 兼容**：新 client 不能向没有这些 action 的 host 发送 `flow-*`。

## Decision

### 1. 复用 `run` 端点，在 endpoint 内分流到 flow runner

不新增 RPC 端点：`GitAction` 增加 `flow-start` / `flow-finish` / `flow-integrate` 三个成员，`GitPanelService.run` 在 `isFlowAction(request.action)` 时调用 `runFlowAction`，否则仍走 `runAction`。这样 client 继续用同一个 `onAction`（成功回灌快照、失败本地化错误、面板自动刷新），不需要第二套写操作外壳。

`planAction` 对这三个成员直接返回错误：它们是“必须由 flow runner 执行的 action”，不能被别的调用方规划成一条裸 argv。

快照新增 `capabilities.flow`；client 只在为 true 时渲染分支列表的 `Git Flow` 按钮与行菜单项，旧 host 保持原样（不发送它没有的 action）。

### 2. start：feature 的首次启动顺带创建 develop

`flow-start` 校验 `flow` 与 `branch` 前缀一致（host 不信任这两个字段中的任何一个）、base 是已有本地分支、目标分支尚不存在。feature 且仓库没有 `develop` 时，先 `git branch develop <base>`，再从 `develop` 切出 `feature/*`；checkout 失败则删掉刚创建的 `develop`，不让失败的请求在仓库里留下改动。其余 flow 直接从 base 切出。最后 `git checkout -b <branch> <base> --` 切换到新分支。

`flow-start` 还带一个可选的 `pushRemote`：对话框默认勾选（仓库没有配置远端时禁用），host 在写之前确认该 remote 存在，checkout 后用 `git push -u <remote> refs/heads/<branch>:refs/heads/<branch>` 发布新分支并设置上游。push 失败时尝试删除本地新分支（以及本次创建的 `develop`）并回到发起前的 HEAD，再报告原始 push 错误。网络响应不确定时远端可能已经创建 branch，不能把本地回滚描述成远端完整回滚，应返回 partial 或 unknown 状态。

### 3. finish：先要求干净工作区，冲突只回滚第一次集成

finish 的本地前置条件在第一次写之前判定：flow / 分支前缀一致、target 存在且符合约定（feature 落到 `develop`，release 与 hotfix 落到解析出的主分支 `main` / `master` / 远端 HEAD）、`develop` 存在（release / hotfix 要合并回来）、标签未占用、上游（如需删远端）已解析、push 目标 remote 在 `git remote` 里、工作区干净（`status --porcelain` 为空，含未跟踪）。远端 tracking ref 可能过期，检查后也可能发生并发变化，因此远端 push 和删除还需要真实 OID 与 lease/CAS 保护。删远端的预检判断的是**包含关系而不是相等**：远端 tip 必须是本地 flow 分支的祖先（相等或本地领先都算安全），只有远端包含本地没有的提交（领先或分叉）才拒绝；本地领先是 finish 清理前的正常状态，不应挡住完成。

- 当前不在该 flow 分支时先切过去；finish 的语义是“完成这个分支”，行菜单可以从别的 checkout 发起。
- 集成方式：`merge` = `git merge --no-ff -m <message>`；`squash` = `git merge --squash` + `git commit -m <message>`；`rebase` = 在 flow 分支 `git rebase <target>`，再切到 target `git merge --ff-only`。
- 第一次集成失败（冲突 / 空提交 / checkout 被拒）：`merge --abort` 或 `rebase --abort`，必要时把 target `reset --hard` 回捕获的 tip，再切回发起时的分支并核对 HEAD 仍是捕获的 SHA；核不上就报 `merge-stuck`。冲突报 `merge-conflict`。
- 第一次集成之后仍有步骤：release / hotfix 在主分支的合并提交上打标签，再把主分支 `--no-ff` 合并回 `develop`（release 因此 `develop` 也包含标签提交），结束时检出 `develop`；现在先创建链式 release（如有），再推长期 branch、tag 和链式 release，最后按 expected OID 与 lease 删除远端、删除本地 branch。这些步骤失败返回 `flow-partial`，因为此时 target 分支可能已经前进，“什么都没发生”是假话。客户端把失败步骤（git 原文）放进本地化提示里。
- 标签为 annotated tag（`git tag -a -m "<flow> <tag>"`），指向主分支上的合并提交；打标签在 tag 未占用时才会进入序列（前置检查）。完成对话框同时显示 `目标分支`（主分支）与 `合并回`（`develop`），推送选项覆盖两者且默认勾选；远端缺少某个长期分支并不禁用该选项，推送会创建它，预览把该远端分支标为新增。取消勾选则只做本地完成。
- 完成 feature 时可以链式开始 release：对话框新增一个默认不勾选的选项，勾选后显示 release 名称，默认值由 `nextFlowVersion('release', tags)` 从标签推出（与单独开始 release 同一规则），并同样做前缀 / 安全名 / 本地占用校验。host 在第一次写之前确认该 `release/…` 分支不存在；feature 合入 `develop`、清理旧分支后，用 `git checkout -b <release> develop --` 从更新后的 `develop` 切出新 release 并检出。链式 release 分支有自己独立的推送选项，默认勾选（与单独开始 release 一致；没有配置远端时禁用），勾选后用 `git push -u <releasePushRemote> refs/heads/<release>:refs/heads/<release>` 发布并设置上游；finish 的 `pushRemote` 仍只推送本次移动的长期分支，不包含新 release，`releasePushRemote` 也只允许与 `startRelease` 同时出现。失败与其余 finish 后置步骤一样报 `flow-partial`。该选项只对 feature 生效，release / hotfix 携带时在写之前以 `invalid-name` 拒绝。
- 完成是多步且不可整体撤销的序列（移动长期分支、打标签、删除、推送），因此点击「完成」只打开一次步骤确认：确认正文重述本次将执行的集成方式、标签、合并回、删除本地 / 远端分支、推送与链式 release，确认按钮才真正提交。确认层同时承担原「远端删除二次确认」的职责：勾选删除远端时，确认框额外显示服务器删除警告与必须勾选的确认项。确认框在写入期间显示加载遮罩并锁定 Escape / backdrop，失败时错误留在确认框里；关闭确认只回到完成表单并保留填写内容。开始对话框没有破坏性步骤，不额外确认，但写入期间同样显示加载遮罩。

### 4. 清理动作沿用既有安全策略

- 删远端分支：解析该分支的**上游**（`%(upstream)` + 配置的 remote 名，最长前缀匹配，与 `branch-delete-remote` 同一规则），删除目标固定为 `refs/heads/<upstream-branch>`，并以预检的真实远端 OID 使用 `--force-with-lease`；没有上游、远端分支已不存在（`flow-upstream-missing`）或远端分支包含本地没有的提交（领先 / 分叉，`upstream-ahead`）时 host 拒绝，但允许删除落后于本地的远端分支——这些提交都已经在本地 flow 分支里；删除前的 lease 复检发现远端已变动时报 `upstream-changed` 并返回 `flow-partial`。完成对话框在有上游时默认勾选（预览同时画出远端删除，取消勾选即保留），没有上游时该项禁用并说明原因。勾选时点击「完成」不会直接提交，而是在步骤确认里增加「删除远端分支」一行、服务器删除不可撤销的警告与必须勾选的确认项；确认项的勾选是按钮唯一解锁方式，关闭确认（Escape / 取消）只回到完成表单并保留已填内容。这与行菜单 `RemoteBranchDeleteConfirm` 的「ack 是唯一解锁方式」是同一契约，因此「删除远端分支必须勾选确认」的不变量在 Git Flow 路径上仍然成立；默认值可以保持勾选，因为它只是意图，不是授权。
- 删本地分支：默认 `git branch -d`。squash 集成后分支不在 target 的祖先链上，`-d` 必然失败，因此 `-D` 只在该策略被选中**且**对话框里额外勾选强制删除后才会发送。merge / rebase 集成后 `-d` 仍可能因为**上游落后**而拒绝（`not yet merged to <upstream>, even though it is merged to HEAD`），这不是未合并；host 在 `-d` 失败后先证明 branch tip 已在 HEAD 的祖先链上，再补一次 `-D`，证明不了就保留 `-d` 的拒绝。host 也拒绝 merge / rebase 携带 `forceDelete: true`，以及没有 `deleteBranch` 的 `forceDelete`。
- 推送：一次推送本次移动的长期分支和 release / hotfix 的本次 tag（feature 只有 `develop`，release / hotfix 是主分支、`develop` 与 tag），从不 force；远端缺少的分支由这次推送创建，预览将其标为新增。remote 名必须出现在 `git remote` 里。链式 release 的推送是另一条命令（`git push -u`），默认勾选，取消勾选即只在本地创建。
- `flow-integrate`（整合开发）只允许在 `feature/*` 上，`git merge develop` 冲突时 `merge --abort`，与 `branch-merge` 同一契约。

### 5. 主分支解析

目标设计要求 hotfix 与 release 的主线由 host 统一解析，并将结果提供给 client：`main` → `master` → remote default branch → 配置化主线。当前 host 与 client 对主线的回退规则保持一致，仍只读取 `refs/remotes/origin/HEAD`，自定义 remote 或自定义主线暂不在支持范围。

### 6. start 可以把分支建在 `.agents/worktrees` 的 linked worktree（可选）

start 此前只有 `git checkout -b` 一种落点，会把面板与会话所在的检出整个换掉。`flow-start` 现在可带 `worktree`：由 `capabilities.flowWorktree` 门控、client 默认不勾选——老 host 会把这个字段当不存在、反而切走当前检出，恰好是选项承诺的反面，所以不能只加字段。

- **路径**：**主检出**下的 `.agents/worktrees/<分支名原样>`，与 dsh worktree 服务同一目录规则（`feature/foo` → `.agents/worktrees/feature/foo`，`enter_worktree` 按同名即可进入）。池的位置由 host 解析：正常仓库取 common git dir 的父目录并用 `.git` 探针确认；子模块的 common dir 在父仓库里（`<super>/.git/modules/<name>`），父目录没有 `.git`，改为在该 git dir 里问 `rev-parse --show-toplevel`（它解析 `core.worktree`，因此子模块自己的 linked worktree 也指向子模块主检出）；裸仓库没有工作树，直接拒绝。与 dsh 唯一的分歧是池锚定主检出而非当前 `--show-toplevel`：面板的仓库列表是仓库级的，从 linked worktree 发起时新兄弟检出也要平铺在同一池里。目录名假定 dsh worktree 服务用的是默认 `directory`；若用户改过那个设置，面板仍写 `.agents/worktrees`，`enter_worktree` 按名字就找不到这个检出——这一前提在使用指南里写明。
- **路径安全**：分支名按 `/` 切段拼接，段名为空 / `.` / `..` 即 `invalid-name`（其余非法字符已由 `isSafeBranchName` 拒绝）；池本身是一条新出口，因此在下笔之前先对**已存在的最深祖先**做 realpath 包含检查（`.agents` 或 `.agents/worktrees` 是符号链接时会指到仓库外），创建后再对落点复核一次仍在主检出内，越界即 `worktree remove` 后报 `invalid-path`。路径已存在不另造错误码，由 `git worktree add` 报带路径的原话。
- **状态**：当前检出的 HEAD、index 与未提交改动完全不动；push 与首次创建 `develop` 的语义、失败回滚的触发时机都不变。
- **可达性前置**：池在选中仓库的主检出下，而主检出不一定是本会话能列出的目录（例如会话 cwd 里那个「仓库」其实是别处仓库的 linked worktree）。创建之前（建 `develop` 之前）用 ADR-0035 的 `canAddressCheckout` 证明该主检出可达（cwd 之内、第三道门集合里的 checkout，或工作区文件认证的根自己及其已证明归属的主检出；后者用该根的 common dir 与主检出的 `.git` 精确匹配，不依赖已有池），不可达就报 `flow-worktree-unreachable` 且不写任何东西——否则会建出一个列表永远指不回去的检出，正是本 issue 的原始症状。
- **多仓库会话**：池锚定的是**选中仓库**的主检出，不是 cwd。会话 cwd 不是仓库时（多仓库目录、`.code-workspace` 枢纽），`flow-start` 带 `repo` 选择器解析到目标仓库，落点因此是 `<该仓库主检出>/.agents/worktrees/<分支名>`。动作结果因此回传 `createdCheckout {selector, root, branch}`：池在选中行是 linked worktree 时并不在选中行下面，外部根更在 cwd 之外，client 自己算不出来。`selector` 与列表行的拼写同源——realpath 之后相对 cwd——所以池是符号链接（指回本仓库的合法布局）时，回传的是列表实际携带的那条路径，而不是穿过去的那条。client 收到后先让 `repo-list` 重新读取（它才知道新行），再把选择切到该 selector 并写入标签页记录——创建是用户显式动作，这个工作区就是他要的；重取先启动，是因为列表读取在途时修复逻辑会把「列表里还没有的选择」当成旧选择丢掉（ADR-0038）。对话框用 `primaryRoot` 的目录名与当前「根基」写出「将基于 `仓库` 的 `根基分支` 进行 Feature/Hotfix 开发」，勾选 worktree 时再用 `X/.agents/worktrees/<分支>` 写明落点，多仓库下不必猜落点；仓库名必须取主检出（会话在 linked worktree 里时锚点就是该检出，它的目录名是分支压平后的样子，当仓库名会写成 `multirepo-worktree` 这种名字），分支是这次要派生的基线而不是当前检出。
- **文案证据**：首行仓库名与确切池前缀只在 anchor 有 `primaryRoot`，或工作区行明确为 `role: 'main'` 时显示。`role` 缺失（探测关闭、失败或旧 host）不是主检出的证据：首行退回普通基线说明，不用 linked checkout 的目录名猜仓库名。勾选 worktree 但不能证明池路径时，未填写分支名也显示落点规则句；提示与名称是否有效无关。
- **池自忽略**：只在**本次创建了池**时写 `<pool>/.gitignore` = `*`（`wx`，绝不覆盖），否则 `.agents/` 会作为未跟踪树进入变更页、还可能被误 discard；已存在但没有该文件的池保持原样（与 dsh「只由创建者写」一致）。
- **回滚**：worktree start 的 HEAD 从未移动，回滚即撤销本次创建。`git worktree add -b` 先建分支再校验落点，落点已存在时命令失败但分支会留下，所以 `worktree add` 失败与 `invalid-path` 两条路径都要删掉本次创建的分支（OID 必须仍等于传给命令的 base，避免删掉并发创建的同名分支）；目录只在本次请求前确认不存在且现在为空时才删，内容可能属于别的进程，一律不碰。成功后的 push 失败仍按既有语义回滚检出、分支与本次创建的 `develop`，远端结果未知则报 `flow-partial` 不回滚。创建 / 删除后同时清空 ADR-0035 的 family 认证缓存与 `rootNegCache`，否则已被拒过的 inward selector 仍会在 15 秒内拒绝这次刚创建的检出，并让客户端误删刚写入的标签页选择。新行第一次点击即可选中。
- **finish 先证明再切换**：finish 的序列要依次切到 flow 分支、落点分支（release / hotfix 还有 `develop` 回合并，resume 的链式 release 也要检出），另一个检出占着其中之一时 git 只会在那一步才拒绝——release / hotfix 此时主分支已经移动，只能报 `flow-partial`。因此在第一次 checkout 之前读 `git worktree list`，对「本检出之外、持有需要切换的分支」的记录一次证明（按策略与是否 resume 精确取用）。**记录是否 prunable 不影响判定**：目录被删掉但记录还在时，git 仍然拒绝检出该分支，恰好是本预检最该拦下的状态；这种命中在 message 里提示 `git worktree prune`。命中即 `flow-checkout-conflict`，message 形如 `develop (.agents/worktrees/develop-holder)`；git 读不到记录时不拦截，失败仍由 git 决定，且同样发生在任何 ref 移动之前。

## Consequences

- 正面：Git Flow 的入口、菜单与对话框现在真的执行；成功后面板复用 `onAction` 的快照刷新，无需额外 RPC 或轮询。失败在写之前拒绝，冲突回滚到发起 checkout。
- 正面：带 `worktree` 的 start 完全不打扰当前检出（HEAD、index、未提交改动都不动），成功后 client 主动重取一次 `repo-list` 并把面板切到新检出（host 已清认证缓存），`enter_worktree` 按同一目录名即可进入；finish 的跨检出冲突从「中途失败 + `flow-partial`」变成「写入前点名占用者」的 `flow-checkout-conflict`，代价只是一次只读的 `git worktree list`。
- 正面：`flow` 能力位让新旧 host / client 可以混跑：旧 host 不显示入口，新 host 对未知 action 不会收到请求。
- 代价：finish 要求干净工作区（比 `branch-merge` 严格）。这是有意的：多步序列里只要出现未提交变更，回滚就无法精确到“发起时的样子”。
- 代价：release / hotfix 的部分失败会留下“target 已前进、后续步骤未完成”的状态。host 现在支持验证 tag 和 develop 状态后续作 merge / squash finish，并在远端 push 结果未知时保留现场，但整个序列仍不是远端原子事务。
- 代价：squash 的本地删除需要二次勾选；如果用户不勾选，分支会被保留（可手动删除或再 finish 一次，第二次会因 `nothing-to-commit` 失败）。
- release / hotfix 标签一律 annotated，消息为 `<flow> <tag>`（`release v1.2.0` / `hotfix v1.2.1`）。host 与 client 都要求非空安全 tag。需要自定义消息时仍可在终端操作，面板不提供。
- 删远端不再隐含 fetch：按钮文案已改为“删除远端分支”，与实际命令一致；网络错误照旧分类为 `auth-failed` / `push-rejected`。
- 该实现只覆盖 feature / hotfix / release；`bugfix/*` 与 `support/*` 仍是约定外的分支，菜单不提供入口。
- 代价：worktree 池相对**主检出**而不是当前 `--show-toplevel` 解析（与 dsh 的唯一分歧，目录名规则两边一致）；已有池若缺自忽略 `.gitignore`，本功能不替用户补写；带 `worktree` 的 start 之后面板会切到新检出（一次显式动作的结果，不是跟随），但会话的 cwd 与 `workingDirectory` 不动——dsh 自己的 worktree 服务从 cwd 反解仓库，多仓库 cwd 下仍然进不去，这个缺口由面板的仓库选择器承担，本功能不改 dsh。
- 入口由插件设置 `flowEnabled` 控制（默认开启，`.volatile()`），快照以 `flowEnabled` 下发；关闭只是隐藏入口，`flow-*` 动作在 host 侧照常可用（设置页可重新开启，「什么是 Git Flow」弹窗提供带确认的关闭入口）。旧 host 不下发该字段时 client 视为开启，并仍要求 `capabilities.flow`。
