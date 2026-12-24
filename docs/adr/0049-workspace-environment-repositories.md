# ADR-0049：DSH 工作区环境作为第四类外部仓库来源

- 状态：Accepted（2026-12-24）
- 相关：ADR-0030（`.code-workspace` 外部根）、ADR-0035（anchor family 认证）、ADR-0038（选择修复与不完整列表）、ADR-0041（跟随 `workingDirectory`）

## Context

dsh 0.4 给 Workspace 增加了一个已保存环境（environment）：有序的本机目录列表，第一个是新会话的主目录。会话按环境 id 跟随它；其余目录在下一轮起成为该会话的额外可写根，并进入模型上下文（`Other directories of this session`）。这是会话权限与上下文的概念，不是多根编辑器：DSH 的文件视图、`@` 引用、改动摘要与语言服务仍只看当前目录；`setResources` 不写任何会话，也不改变 `workingDirectory`。

插件原来的仓库来源只有两种：会话 cwd 自身/嵌套扫描，以及 cwd 里 `.code-workspace` 文件认证的 folders（ADR-0030，默认关闭）。用户已经在 DSH 工作区里显式维护了多个目录，却还需要在 cwd 放一个 `.code-workspace` 文件，才能让这些仓库进入切换器；文件还必须在 cwd，会话进入 worktree 后就不在。

候选做法：

- 把环境目录当成 `workingDirectory` 或自动跟随的信号。不行：DSH 不因环境变化移动会话，ADR-0041 只跟随本仓库自己的检出；自动切到另一个仓库也会推翻「一个请求一个根」。
- 让客户端把环境目录作为路径列表发给 host，由 host 直接放行。不行：客户端提交的路径是 wire 值，放宽现有三道门等于新增一个任意目录出口。
- 只加一条展示用的行，不进入任何门。不行：列表承诺可选、点了却报 `invalid-repo` 正是 ADR-0035 要消灭的不一致；列表的可选性必须等于门实际会放行的集合。

## Decision

**environment 是第四类显式的仓库 anchor，有自己的门；它只增加候选，不改变跟随。**

**host 自己读取环境。** `ctx.workspaceRegistry` 和 `ctx.agents` 不在插件的 `static inject` 里（旧 host 没有它们，它们也可能晚于插件挂载或在运行中重启），所以每个请求都通过 `ctx.get(...)` 取；服务缺席时这个来源什么都不贡献，cwd 扫描与 `.code-workspace` 的行为不变。解析规则与平台 `session-environment` 一致：先读 live Session 的 host-only `environment` 投影（`readonlyView().getState('environment')`）中的 `environment/change` 记录；有记录就按记录的环境 id 取 `environments.get(id)`，包括继承了复制事件的 fork。只有记录为 `null`（尚未记录）才回退到 `workspaceRegistry.resolveBySession(sessionId)` 的 `defaultEnvironmentId`，或对子代理使用仍然 live 的创建者 Agent 自己记录的环境。已删除、格式错误、投影报错或无法确认的记录不猜测另一个环境；读不到 live Session 时也不猜测。读的是环境的 `kind: 'dir'` 资源，保持存储顺序、按路径去重，别的 `kind` 忽略。

**每个目录要重新认证，且只看它自己是不是 work-tree 顶层。** `sessionEnvironment` 对每个资源依次做：必须是绝对路径；`realpath(dir)` 必须等于存储的路径本身（注册表存的是物理路径；现在解析到别处就不再是用户加的那个目录）；必须是目录；有 `.git` 标记；`git rev-parse --show-toplevel` 必须等于它。目录存在但不是仓库、或是某个仓库的子目录，只表示这个资源不贡献行，不算错误。目录不存在是确定的缺失；文件系统或 git 未能应答（超时、权限）才把这次扫描标 `partial`。一次扫描最多尝试 200 个目录、认证 50 个根，文件系统探测有界并发 8，并带 10 秒总预算；请求取消立即停止后续探测并返回 `cancelled`，不写缓存。认证结果按「环境 id + `updatedAt` + 有序资源列表」缓存：完整应答 60 秒（`ENVIRONMENT_CACHE_TTL_MS`），`partial` 应答保留标记并短缓存 15 秒（`ENVIRONMENT_PARTIAL_CACHE_TTL_MS`，上限 32）；持续不可应答的目录不会让每次 `repo-list` / 向外选择器都重跑完整探测。编辑环境换 `updatedAt` 或资源列表就立刻失效。缓存命中仍复验 realpath、目录类型和 `.git` 标记：消失/换目录/失去标记立即移除；标记变化重新跑顶层认证；无法复核的根不进入本次可选集合并标 `partial`。

**第四道门 `repoDirEnvironment(fs, cwd, rel, roots)`。** 与 `repoDirExternal` 同形：只接受向外选择器，realpath 必须精确等于本次请求从注册表读出的环境目录之一；不接受 cwd 内的选择器（那是 `repoDirFor` 的命名空间），不认 `.git`，不放宽 `isSafePath`。`resolveWorkspace` 的顺序是 cwd 嵌套 → `.code-workspace` → environment → 已认证 checkout。environment anchor 和 `.code-workspace` 根一样是「另一道门已经认可的 anchor」，它的 worktree family 进入第三道门的已认证集合；`canAddressCheckout` 也接受环境根自己及其已证明归属的主检出。环境扫描结果在同一次请求内传给 `admittedCheckouts`（包括 fresh 重试），两类显式来源共用一份有界 family 读取，先按 realpath 去掉重叠根再查 worktree 记录，缓存命中仍重验每个 checkout 的归属。列表里的嵌套根如果同时也被 `.code-workspace` 或 environment 明确列出，保留先到的展示类型，但合并来源并取得 `certifiesFamily` 资格，使列表的可选性和门一致。被其他门拒绝的向外选择器，如果 environment 扫描是 `partial`，或环境 family 探测未应答，拒绝必须标 `unverified`——不能当作确定的消失。

**wire 与列表。** `GitRepoEntry.kind` 增加 `'environment'`：环境根那一行是 `environment`，它的 family 行仍沿用 `nested` + `anchorPath`（与 `.code-workspace` 根相同）。`GitRepoList.workspaceEnvironment?: { roots: number; partial?: true }` 在存在环境时下发（没有环境、旧 host 都没有这个字段）：`roots` 是认证成 work-tree 顶层的目录数，`partial` 表示至少一个目录没能认证。行按 realpath 与 cwd、嵌套、`.code-workspace` 去重，保留先到来源的展示类型并合并认证资格，排在这些来源之后；目录在别的 Windows 盘符上时没有 cwd 相对选择器，和 `.code-workspace` 的 folder 一样直接跳过。client 把 `environment` 行归入既有的「其他仓库」组（`RepoChoice.kind` 仍用 `external`，不新增显示类型）；旧 client 看到未知的 `kind` 会按 `role: 'repo'` 落进同一个组。

**partial 只挡修剪，不关跟随。** `repoListIncomplete` 包含 `workspaceEnvironment.partial`，所以选择修复不会把不完整环境里看不到的已记住选择删掉。`repoProbeFailed` 不包含它：环境是附加来源，它的未答不改变 cwd 家族和 `.code-workspace` 的认证结果；覆盖父行的跟随与首次自动挑库照旧可用（`worktreesTruncated` 也只挡修剪）。环境根的 family 探针失败会照常体现在 `worktrees: 'failed'` 上。

**client 只订阅，不授权。** 新增 `watchWorkspaceEnvironment`：通过 `ctx.inject(['workspaces'], …)` 软注入官方客户端服务，订阅 `workspaces.list` 与 `workspaces.environments` 的 `subscribe`。成功绑定后主动失效一次（provider 可能在模型已有 baseline 时被替换，而 store 的 subscribe 不会重放）；之后按环境资源、Workspace 归属和默认环境组成的摘要过滤，标题、置顶和排序通知不取消在途读取。相关变化调用共享检出生命周期的 `refreshCheckoutLists()`；它在一个微任务里合并一次编辑发出的多条通知，只对有可见观察者的 controller 发 `refetch`（无观察者的 controller 等下次激活时自己重取），后到的通知会取代仍在途的旧读取。服务缺席、只提供一个源、某个 `subscribe` 抛错都静默降级。客户端算不出也不提交环境目录；`repo-list` 的内容与放行仍由 host 决定。

**跟随不变。** environment 不写 `workingDirectory`，也不参与 `planFollow`：`followSessionCheckout` 仍只按 `workingDirectory` 投影跟随本仓库的 `main` / `linked` 行；`environment` 行的 `role` 是 `repo`，`checkoutForDirectory` 不会选中它，也不会回退到父行。显式来源的 family 行带非空 `anchorPath`，即使 `role` 是 `main` / `linked` 也不会被跟随；只有本仓库自己的 family（`anchorPath: ''`）可以跟随，缺少该字段的旧 host 保持按 role 判断。环境改主目录只影响之后新建的会话（新会话的 `header.cwd` 由平台的 `mainDirectory` 决定，插件照常从新 cwd 扫描）；已有会话的目录不动，下一轮只是多/少一个可写目录。用户要切到环境里的另一个仓库，走仓库选择器的显式选择。**不删除 `.code-workspace`**：它仍是仓库内可共享的配置与旧 host 的唯一外部来源，两个来源按 realpath 去重并存。

## Consequences

- dsh 0.4 用户在「编辑工作区」里加几个文件夹，下一轮就能在仓库选择器里看到这些仓库（目录本身是 work-tree 顶层才出现），不用在 cwd 放 `.code-workspace`，也不受会话进入 worktree 后 cwd 里没有文件的影响。
- 旧 host（没有 `workspaceRegistry`）不产生环境行、不改变任何既有行为；旧 client 忽略新字段、按 role 归类新 kind；新 client 对没有该字段的旧 host 照旧。
- 环境来源没有开关：目录是用户在 DSH 工作区编辑器里显式维护的，像 cwd 扫描一样默认生效。改环境不需要改插件配置，client 订阅到变化就重取列表。
- 这个来源只认环境目录本身是 work-tree 顶层，不在环境目录内递归找嵌套仓库（cwd 的嵌套扫描照旧）。想让一个包含多个仓库的目录贡献多行，把它们分别加进工作区。
- 目录的认证成本与 `.code-workspace` 相当：每个目录一次 realpath + 一次 git；完整扫描按环境版本和有序资源列表缓存 60 秒，未应答的 `partial` 结果短缓存 15 秒并保留 `partial`。每次 `repo-list` 仍要读注册表（同步缓存读）；命中缓存只复验目录和 `.git` 标记，标记未变不再起 git，变化时重新认证。
- 选择器仍是 cwd 相对路径。环境根在 cwd 外时用 `../…`，与 `.code-workspace` 根一致；在另一块 Windows 盘符上的环境目录无法用现有 wire 表达，被跳过而不是列成永远点不动的行。
- 列表可能因一个未应答的环境目录标 `partial` 并保留旧选择；此时没有专门的可见提示，DSH 的工作区编辑器自己会把不可用目录标出来。要更显眼的提示是后续的 UI 决定。
- 平台的「一个会话一个环境」不变：没有切换环境的入口；fork 继承记录，子代理只从仍 live 且已有记录的创建者继承；会话跨工作区移动后仍使用自己的记录，记录删除或损坏时不猜测别的环境。
