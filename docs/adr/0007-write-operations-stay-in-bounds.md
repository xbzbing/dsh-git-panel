# ADR-0007：写操作不越权：push / pull / publish / 检出

- 状态：Accepted（2026-10-18，迁移自现有实现；2026-10-19 补充 publish 的可用条件与双入口，issue #63；2026-11-04 变更页入口收敛为工具栏上传图标；2026-11-09 增加 set-upstream，多远端时由用户选择；2026-11-19 分叉状态的合并式同步由 ADR-0036 规定，本 ADR 的「分叉不提供入口」条款被取代，其余边界不变；2026-12-14 补充普通 push / publish 的标签范围，issue #198）
- 相关：`src/client/push-policy.ts`、`src/client/sync-flow.ts`、`src/host/actions.ts`、`src/client/overview-statusbar.tsx`、`src/client/ChangesToolbar.tsx`、`src/client/PublishModal.tsx`、`src/client/SetUpstreamModal.tsx`、ADR-0036

## Context

面板能对远程仓库动手，而这些操作**不可逆或难以回滚**：`push --force` 会覆盖别人的提交，`pull` 的默认合并会产生意料之外的 merge commit，直接检出远程引用会留下游离 HEAD 让用户以为「我的分支没了」。

这些是 git 本身提供的灵活性，不是 bug；问题在于 GUI 上的一次误点就能触发。用户预期面板是「安全的日常操作入口」，危险动作应该留在终端里。

## Decision

- **push 绝不 `--force`**，且普通分支 push 只在当前分支**严格领先**（ahead > 0 且 behind = 0）时提供；分叉（ahead > 0 且 behind > 0）时 push 与 pull 都不提供，UI 不给「赌一把」的入口。（2026-11-19：分叉的合并式同步见 ADR-0036；它不是普通 push、不是 pull、也不是 force，不改变本条对普通 push 的限制。）
- **pull 只走 `--ff-only`**：本地与远程分叉时直接拒绝，绝不产生 merge commit 或 rebase。ADR-0036 的 `pull-merge` 是另一个显式动作（合并，不叫 pull），`pull-ff` 本身不变。
- **绝不直接检出远程引用**：`branch-checkout` 带 `createFrom`（如 `origin/x`）时落为同名本地分支并设置跟踪（`git checkout -b x --track origin/x`），避免游离 HEAD。
- **publish 的 `HEAD`、pull-preview 的 `@{upstream}` 是固定字面量**，不接受来自 RPC 的拼接；remote 名来自 client 已持有的远端候选，由用户在对话框中选择，host 侧再校验一次。
- 这些策略在 client 与 host 两侧都有实现：`push-policy.ts` 的 `pushIntent`（`canSync` / `canPush` / `canSetUpstream` / `canPublish` 四选一，绝不并存；2026-11-19 起增加分叉的 sync，见 ADR-0036）决定每个上传按钮的意图与可用性，被总览状态栏与变更页工具栏共用；host 侧不依赖 UI 的自律——请求不合规时照样拒绝。
- **publish 的可用条件**（issue #63）：当前分支**只存在于本地**（无上游、HEAD 在分支上、至少有一个提交、存在远程）即提供 publish——在远程创建同名分支不可能覆盖任何东西，无需领先/落后对账；两个入口——总览状态栏按钮、变更页工具栏的上传图标——共用同一个 `PublishModal` 二次确认。游离 HEAD 或尚无提交时 git 无法从 `HEAD` 推出远程目标名，host 以 `no-branch` 拒绝而不是把 git 的 refspec 提示漏给用户；`canPublish` 也让这两个状态在 UI 上根本不出现该入口。
- **set-upstream 的可用条件**（2026-11-09）：当前分支无上游，但**至少一个远端已有同名分支且指向 HEAD** 时，上传控件改为「设置上游」——此时分支本身无需推送，缺的只是本地跟踪配置。客户端把该动作对应的远端候选（`remoteCandidates`，按 `git remote -v` 顺序）列成单选对话框，**即使只有一个候选也弹框**，默认勾选 origin（不在候选中则选第一个），用户确认后才执行 `git branch --set-upstream-to=refs/remotes/<remote>/<name>`：不 push、不联网，只写 `.git/config`。host 在写配置前重新探测：已有上游则 `has-upstream` 拒绝（不覆盖别处刚设好的配置），所选远端未配置或同名远端分支消失则 `upstream-missing` 拒绝（客户端快照已过期）。`pushIntent` 因此是三态且互斥：push（严格领先）、set-upstream（无上游且至少一个远端同名分支在 HEAD）、publish（无上游且没有任何远端有该分支）。旧 host 不返回该列表（`undefined`），客户端视为无候选，上传控件仍走 publish。
- **普通 `push` 与 `publish` 显式加 `--follow-tags`**（issue #198）。沿用 [Git 的规则](https://git-scm.com/docs/git-push#OPTIONS)：附带远端尚无同名引用的附注标签，可达性由 Git 判断，既考虑本次推送的引用，也考虑远端通告的既有引用。已存在的同名标签即使不同也跳过；不使用 `--tags`，避免连轻量标签和无关历史上的标签一起发出。提交并推送（ADR-0040）与合并式同步（ADR-0036）的推送半段复用普通 `push`，沿用各自门槛；不修改 Git Flow 的显式推送，也不新增后台网络请求。分支不能推送或只想推一个标签时使用 [ADR-0047](0047-explicit-single-tag-push.md) 的显式动作。
- 破坏性本地操作（discard、reset、stash-drop、删除标签、带贮藏的分支切换）必须二次确认；硬重置还要列出将丢失的改动并额外勾选。

## Consequences

- 面板永远不会「吃掉」远程历史，也不需要用户理解 force-push 的语义。
- 沿用非原子推送：分支被拒绝时可能已有标签发布，反过来也一样；`publish` 还可能已设置上游。用 [`--porcelain`](https://git-scm.com/docs/git-push#_output) 的逐引用回执报告可确认的部分成功，并由客户端刷新当前检出；不把标签拒绝误报为分支落后。输出截断或连接中断时，不能据此断言远端未变。提交并推送保留已完成的提交，合并式同步保留已完成的合并，两者都展示推送的实际结果。不强加 `--atomic`，避免让不支持原子推送的服务器拒绝整次操作。
- set-upstream 是面板新增的一处 git 配置写入（既有的 publish `push -u` 与 `--track` 检出也会写分支的 tracking 配置），且只在用户点击或确认时发生；README 的「不改动 git 配置」表述必须随这三处例外一起更新。
- 代价：分叉状态下面板帮不上忙，用户必须去终端——这是刻意的，分叉意味着需要人来判断。该代价自 2026-11-19 起由 ADR-0036 缓解（提供一次确认后的合并式同步）；冲突仍需终端。
- 二次确认增加了日常操作的点击成本；「放弃更改」只作用于工作区侧，暂存侧的改动必须先取消暂存，避免一次点击同时丢两边。
- 任何「顺手放开一点」的改动（例如为了便利加上 force、或让 pull 允许合并）都违反本 ADR，需要新写一份 ADR 说明理由；ADR-0036 即因此新增。
