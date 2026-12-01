# ADR-0044：仓库行以检出自身命名，当前行取实时快照的分支

- 状态：Accepted（2026-12-01）
- 相关：issue #161、PR #163 / #164、`src/client/repo-list.ts`、`src/client/repo-search.ts`、`test/unit/repo-list.test.mjs`、`test/e2e/repo-switcher.mjs`

## Context

仓库切换器的每一行要同时说清「这是哪个检出」和「它在哪里」。旧规则把 basename 与相对路径拼成 `name (path)`；worktree 的目录名通常是分支名把斜杠压平的结果（`fix-icode-review` 对应 `fix/icode-review`），读者得自己翻译，而仓库列表里没有别处写出分支。列宽很窄，拼接还会挤掉真正的名字。

备选做法：只显示分支（丢失位置，分支无法重建检出目录）；继续显示目录名、把分支放徽标（读者仍要先翻译目录名）；在下拉框里显示另一种名字（两个菜单对同一个 root 给出两个名字）。

行的数据来自一次扫描，而切分支、检出提交这类写操作只返回快照、不重取列表。如果命名只读列表里的 `branch`，行的名字、折叠头和搜索会停在旧分支，旁边的徽标却已经换成快照里的新分支。

## Decision

一行的名字按身份优先级取：`.code-workspace` 的 `folders[].name`（若有）→ linked worktree 的非空分支 → 仓库 basename。worktree 行（包括会话自己已经进入的那一个：`kind: 'workspace'` 且 `role: 'linked'`）都走这条规则；主检出不按分支命名，仍用仓库名。第二行灰字是 host 的请求选择器（完整相对路径），工作区自己的 checkout 为空。名字已经是分支时不再渲染分支徽标；detached HEAD 由单独的徽标说明。浏览根下拉框复用同一名字。

当前行的分支以快照为准：写操作成功后，把快照的 `branch` 写到 `root` 相同的行上（`repoChoicesWithBranch`），再由这份行列表统一生成标签、徽标、折叠头和搜索 haystack。列表的 `branch` 只是扫描时的值；快照是当前检出的实时答案，但它只属于被采样的那个 root（切换在途时不覆盖），`undefined`（旧 host 未报告）也不覆盖。搜索 haystack 用的是行标签，因此当前行最新的分支可搜，目录名与路径也仍然可搜。

## Consequences

- 切分支之后行无需重取列表就与快照一致；扫描仍是列表状态的唯一来源，快照只覆盖被采样 checkout 的分支。
- `.code-workspace` 的 `folders[].name` 优先于分支，名字可能仍然不是分支；那是用户自己给 root 取的名字，保留。
- 目录名与路径仍在搜索范围内；若 root 不包含旧分支，切走后的旧分支不再可搜（行已经不代表它）。
- 覆盖按 root 匹配，因此快照的 root 必须与行的 root 对得上；面板切换在途时两者本就不同，覆盖不会发生。
- 新增或调整命名规则时，`repoRowName` / `repoLabel` / `repoDetail` / `repoBranchChip` / `filesRootRows` 与搜索、README 要一起改；要推翻这条规则时另写 ADR 并链接本份。
