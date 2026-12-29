# 架构决策记录（ADR）

本目录记录 `dsh-git-panel` 已经做出的架构决策。

这些决策原先散落在 `AGENTS.md`、`README.md`、代码注释、测试断言与提交信息里：规则还在，**理由会丢**。提交信息里的论证（例如「为什么 host 绝不压缩」「为什么 e2e 不能用 `&&` 串联」）只有翻历史才看得到，而 ADR 把它固定在仓库里。本轮迁移自 2026-10-18 的代码与文档现状，不是新决策。

## 约定

- 一个 ADR 只记一个决策；文件名 `NNNN-短横线标题.md`，编号单调递增、**不复用**。
- 状态取值：`Accepted`（生效中）、`Superseded by ADR-XXXX`（被取代，正文保留）、`Deprecated`（不再适用）。
- 决策被推翻时**不改写历史**：新写一份 ADR，把旧的标为 Superseded 并互相链接，让人能看到完整的决策链。
- 结构固定为 Context（当时的约束与备选）→ Decision（我们做什么）→ Consequences（代价与后续），一到两页。
- **与 `AGENTS.md` 的分工**：`AGENTS.md` 是操作手册（怎么写代码、改哪里、跑什么门禁），ADR 解释这些规则**为什么存在**、当时放弃了什么。改规则时两处一起改，别只改一处。

## 索引

| 编号 | 决策 | 领域 |
| --- | --- | --- |
| [ADR-0001](0001-two-halves-and-rpc-boundary.md) | 双半架构与 typert RPC 边界 | 架构 |
| [ADR-0002](0002-wire-types-single-source.md) | wire 类型单源与向后兼容 | 契约 |
| [ADR-0003](0003-committed-artifacts-and-install-identity.md) | 安装端零构建、禁止安装期脚本与安装身份 | 分发 |
| [ADR-0004](0004-build-shape.md) | 构建形态：host 与 shared 逐模块不压缩 + client 单 bundle + 懒加载 chunk | 构建 |
| [ADR-0005](0005-git-execution-contract.md) | git 执行契约：argv、无 shell、锁仓库根、有界输出 | 安全 |
| [ADR-0006](0006-trust-boundary-validation.md) | 信任边界单点校验与 `--end-of-options` | 安全 |
| [ADR-0007](0007-write-operations-stay-in-bounds.md) | 写操作不越权：push / pull / publish / set-upstream / 检出 | 安全 |
| [ADR-0008](0008-untracked-discard-boundary.md) | 未跟踪条目删除的边界 | 安全 |
| [ADR-0009](0009-snapshot-single-source.md) | 快照单一来源与业务/刷新分离 | 数据流 |
| [ADR-0010](0010-visibility-gating-and-on-demand-queries.md) | 可见性门控与按需查询 | 数据流 |
| [ADR-0011](0011-merge-commits-first-parent.md) | 合并提交按 first-parent 三处同源 | 正确性 |
| [ADR-0012](0012-large-repository-limits.md) | 大仓库限流与有界展开 | 性能 |
| [ADR-0013](0013-incomplete-data-is-never-silent.md) | 不完整数据不静默 | 正确性 |
| [ADR-0014](0014-suggest-language-and-budget.md) | AI 提交生成的语言、预算、自定义规范与提示词预览 | AI |
| [ADR-0015](0015-rendering-security-boundary.md) | 渲染安全边界：HTML / Markdown 图片 / mermaid | 安全 |
| [ADR-0016](0016-client-rendering-performance.md) | 客户端渲染性能约定 | 性能 |
| [ADR-0017](0017-test-and-gate-strategy.md) | 测试与门禁策略 | 工程 |
| [ADR-0018](0018-distribution-channels.md) | 分发渠道与产物来源（正式版 npm + Release 附件；预发布只走 GitHub） | 分发 |
| [ADR-0019](0019-release-process.md) | 发布流程与发布说明 | 分发 |
| [ADR-0020](0020-html-preview-asset-packing.md) | HTML 预览：`blob:` 独立进程的交互预览 + 相对资源以 data: 内联（静态可选） | 安全 |
| [ADR-0021](0021-release-notes-record-stable-only.md) | 发布正文归档只收正式版（rc 页面照写但不归档） | 分发 |
| [ADR-0022](0022-panel-placement-and-sidebar.md) | Git 面板的入口位置配置与右侧边栏接入 | UI |
| [ADR-0023](0023-sidebar-three-mode-layout.md) | 侧边栏三模式布局（wide / stacked / compact） | UI |
| [ADR-0024](0024-workspace-file-edit-boundary.md) | 工作区文件编辑的边界：白名单、2 MiB、比对写与原子替换 | 安全 |
| [ADR-0025](0025-editor-codemirror-lazy-chunk.md) | 编辑器以 CodeMirror 6 懒加载 chunk 引入 | 构建 |
| [ADR-0026](0026-history-path-search-contract.md) | 历史文件 / 路径搜索：受控 pathspec 与响应能力门控 | 契约 |
| [ADR-0027](0027-changes-list-two-views.md) | 变更列表的平铺 / 树形两种视图 | UI |
| [ADR-0028](0028-context-menu-ownership.md) | 右键菜单：自有目标族、平台动作借用、面板实例归属 | UI |
| [ADR-0029](0029-unique-service-key-and-idempotent-mount.md) | 服务键与 RPC / locale 命名空间唯一化，重复挂载保持惰性 | 架构 |
| [ADR-0030](0030-external-roots-from-code-workspace.md) | 由 `.code-workspace` 文件认证工作区外的仓库根 | 安全 |
| [ADR-0031](0031-host-wire-contract-src-reflection.md) | host 端点经 typert SRC 反射发布，参数名即 wire 键名 | 契约 |
| [ADR-0032](0032-client-inject-lists-package-rows-only.md) | `dsh.client.inject` 只声明客户端包边，平台 seed 不在此表 | 契约 |
| [ADR-0033](0033-commit-row-column-widths.md) | 提交历史的列宽按 locale 与列表宽度实测决定 | UI |
| [ADR-0034](0034-java-package-folding.md) | 文件浏览按 Java/Kotlin 约定折叠包路径并投影源码根 | UI |
| [ADR-0035](0035-code-workspace-discoverability.md) | 工作区文件的可发现性与 cwd 外 worktree 的可选性 | 安全 |
| [ADR-0036](0036-diverged-merge-sync.md) | 分叉状态的合并式同步（fetch + merge 上游 + 普通 push） | 安全 |
| [ADR-0037](0037-git-flow-operations.md) | Git Flow 按分支名约定执行，写操作复用 run 端点 | 安全 |
| [ADR-0038](0038-repo-pick-tab-persistence.md) | 仓库选择按标签页持久化，只在确定的否决时删除 | 数据流 |
| [ADR-0039](0039-diff-review-quotes.md) | 差异行内评论以引用写入输入框，格式对齐平台「本地变更」页签 | UI |
| [ADR-0040](0040-commit-and-push-composition.md) | 提交并推送 = 提交 + 普通 push，不折入需要确认的远程写 | 安全 |
| [ADR-0041](0041-follow-session-worktree.md) | 跟随会话的实时工作目录，只在同一仓库的检出之间切换 | 数据流 |
| [ADR-0042](0042-unified-change-blocks.md) | 统一差异按连续变更块先删后增，增删底色覆盖整块 | UI |
| [ADR-0043](0043-word-emphasis-heuristic.md) | 词级强调采用保守的 60% 启发式 | UI |
| [ADR-0044](0044-marker-appearances.md) | 输入框标记四档外观，外观只分 CSS 类，旧配置靠 schema 无默认值迁移 | UI |
| [ADR-0045](0045-files-git-status-decoration.md) | 文件浏览的 Git 状态装饰只读共享快照，不新增状态查询 | UI |
| [ADR-0046](0046-file-source-line-changes.md) | 文件源码行旁只读标记相对 HEAD 的净变更 | 数据流 |
| [ADR-0047](0047-explicit-single-tag-push.md) | 从标签行显式推送单个标签，不依赖分支状态 | 安全 |
| [ADR-0048](0048-files-blame-bound-to-displayed-text.md) | 文件浏览的 blame 答复与显示中的文本绑定，按需请求 | 数据流 |
| [ADR-0049](0049-workspace-environment-repositories.md) | DSH 工作区环境作为第四类外部仓库来源 | 数据流 |

## 有效期

ADR 记录的是**决策与它的有效期**，不是当前实现的快照。当实现按计划演进时，旧 ADR 不删除、不重写，而是标注新状态并链接取代者：

- **ADR-0003** 的稳定不变量（安装端零构建、禁止安装期脚本、安装身份三处一致、产物新鲜度门禁）持续有效；其中「`lib/` 入库」已退出，由 **ADR-0018** 取代（`lib/` 已移出 main）。
- **ADR-0018** 已生效：`lib/` 不再提交到 main，GitHub 安装走 Release 附件 tgz。
- **ADR-0001** 的双半边界与端点语义持续有效；其中的命名空间名与端点数量已由 **ADR-0029** 与实现更新（`dbGitPanel`，七个端点）。
- **ADR-0022** 的「平台包依赖」决策持续有效；其中把 `dsh.client.inject` 括注成「platform seed 包」的说法由 **ADR-0032** 澄清（seed 不在该表声明）。
- **ADR-0004** 的 client 构建形态与懒加载 chunk 决策持续有效；其中「平台模块（含 `@deepseek-ai/*`）由宿主提供并 external」已按 DSH 官方要求更新（2026-12-29）：client external 只剩 React 四项，客户端不得导入 `@deepseek-ai/*`，UI 控件改为本地实现（见 `AGENTS.md`）。
- **ADR-0032** 的「`dsh.client.inject` 只声明客户端包行、平台 seed 不由插件声明」持续有效；其中第 2 条里「`build.mjs` 把 `@deepseek-ai/*` 保持 external」的实现已更新为 React 四项 external（2026-12-29），原则不变。
- **ADR-0007** 的「分叉时 push 与 pull 都不提供」条款由 **ADR-0036** 取代（2026-11-19）：分叉时提供合并式同步；no-force、`pull-ff` 只快进、远程引用字面量等其余边界继续有效。

## 新增一份 ADR

复制下面的骨架到 `NNNN-标题.md`（编号取索引里最大的 +1），然后在上表补一行：

```markdown
# ADR-000N：一句话说清的决定

- 状态：Accepted（YYYY-MM-DD）
- 相关：issue / PR / 代码位置

## Context

当时面对什么约束、有哪些备选、为什么它们不够好。写事实，不写立场。

## Decision

我们做什么。用完整句子、主动语态；能被后来的人照着判断「这个改动违不违反它」。

## Consequences

正面、负面、中性后果都要写：代价是什么、后续必须跟着做什么、什么情况下该回来重新评估。
```
