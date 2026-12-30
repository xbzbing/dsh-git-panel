# dsh-git-panel

[English](https://github.com/xbzbing/dsh-git-panel/blob/main/README.en.md) | 简体中文

![dsh-git-panel](https://cdn.jsdelivr.net/gh/xbzbing/dsh-git-panel@main/docs/assets/banner-zh.png)

`dsh-git-panel` 是一个 DSH Web GUI 插件，在对话工作区里提供 IDE 风格的 Git 面板：分支与提交历史、变更的暂存与提交、差异对照和文件浏览集中在一个常驻标签页，输入框左侧另有 zsh 风格的分支标记，对话过程中不必切到终端或 IDE。

面板只操作当前会话工作目录所在的 Git 仓库。Git 命令经宿主 subprocess 服务以 argv 数组执行，不拼接 shell，工作目录锁定在仓库根，并带超时与输出上限；默认不修改 git 配置，写操作都有明确入口。更细的边界见「权限与数据边界」。

## 安装

当前 DSH 安装准入范围为 `>=0.3.0-rc.1 <0.5.0-0`：包含 `0.3.x` 与 `0.4.x` 的正式版和预发布版，不包含 `0.5.0` 的任何预发布版。准入不等于实测，已固定的宿主测试版本与覆盖范围见 [DSH 兼容门禁](https://github.com/xbzbing/dsh-git-panel/blob/main/test/compat/README.md#pinned-dsh-host-and-release-module-gates)。

```bash
# 正式版（npm）
dsh plugin --profile web add @xbzbing/dsh-git-panel@latest

# 预发布（GitHub Release 附件，不发 npm）
dsh plugin --profile web add https://github.com/xbzbing/dsh-git-panel/releases/download/<TAG>/xbzbing-dsh-git-panel-<VERSION>.tgz
```

通过 dsh 的插件更新机制可以直接更新到新版本；手动更新需先卸载旧版本，再安装新版本。直接通过 `add` 安装新版本时，dsh 可能提示需要重启。

## 功能

- **Git 总览**：分支 / 标签列表、提交历史图与提交详情，点文件即可查看该提交的差异。历史支持按消息、哈希或文件路径搜索，并可按作者、日期、分支 / 标签筛选。
- **变更记录**：逐文件或批量暂存 / 放弃、提交与 **Amend**、贮藏，支持平铺 / 树形列表和目录级操作。提交按钮可切换为「提交并推送」（<kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>Alt</kbd>+<kbd>K</kbd> 始终提交并推送）；推送失败不会撤销提交。
- **常用 Git 操作**：切换 / 新建 / 合并 / 删除分支，拣选提交，增删标签，还原 / 重置，以及 Fetch、Pull、Push 与分叉同步。破坏性操作会二次确认，合并与拣选冲突会自动中止并恢复到操作前状态，不会强制推送。
- **Git Flow**：支持 Feature、Release、Hotfix 的开始、整合和完成，按 `develop`、`main` / `master` 等约定工作；完成前会预览步骤并要求确认。详见 [Git Flow 使用帮助](docs/git-flow-user-guide.zh.md)。
- **AI 生成提交信息**：默认参考仓库既有提交风格，模型跟随当前会话、可在详情页固定；也可自定义提交规范并查看最终提示词。**生成会把 diff 和自定义规范发送给所选模型的供应商。**
- **输入框 Git 标记**：zsh 风格的 `<仓库名> (<分支>)`，绿色表示已同步，橙色表示有未提交变更，点击跳转面板；在 linked worktree 中显示为 `<分支> (worktree)`。外观可在设置中切换为胶囊、彩色文本、纯文本或关闭；位置可选输入栏内或输入框上方的一行（上方使用符合 DSH 设计规范的与输入卡片等宽、对齐的轻薄半透明圆角灰色背景，叠加 DSH 同款背景模糊，底部与输入卡片融为一体，按钮默认透明融入背景、悬停显示更深的灰色，不再与模型名等控件争宽度）；内容可选目录 + 分支（默认）、仅分支或仅目录。上方位置固定为整宽轻薄半透明圆角灰色背景 + 透明按钮，始终显示跟随面板当前页的图标和状态圆点，屏幕变窄时只保留图标与状态圆点；胶囊、彩色文本与纯文本只作用于输入栏内，「关闭」在两个位置都会隐藏标记。
- **多仓库切换**：自动识别会话仓库的 worktree 与工作区子目录里的独立仓库，也可读取 VS Code 的 `.code-workspace` 多根工作区（默认关闭），以及 dsh 0.4 工作区环境里配置的目录（见[下文](#多仓库与工作区来源)）；会话在本仓库的 worktree 间移动时会自动跟随。
- **文件浏览**：目录树与代码、Markdown（含 Mermaid）、HTML、图片预览，配置与文档类文件可直接编辑保存；源码预览支持逐行 Git blame 标注，树和源码行上会标出未提交的 Git 变更。
- **差异与源码查看**：统一 / 对照 / 变更前 / 变更后四种视图，语法高亮、词级强调、上下文按需展开与查找，支持在差异行上写评论并带入输入框；提交差异可切换到只读「文件」视图查看和复制该版本的完整内容。

## AI 提交规范

在插件详情页的「AI 生成提交信息」中编辑「自定义提交规范」并保存即可生效；清空草稿后保存恢复内置默认。规范最多 16 KiB，用来约定格式与详略，不执行其中的命令；设置作用于本插件的所有仓库，自定义规范优先于历史风格，生成语言仍由语言设置控制。点「查看默认」或「查看最终提示词」可在弹窗中查看内置指令与已保存配置实际使用的提示词，不会调用模型；未保存的草稿不影响预览。

## Git Flow

入口位于 Git 总览的分支列表，默认开启，可在「什么是 Git Flow」弹窗里关闭，并在插件设置中重新开启。支持 `develop`、`main` / `master` 与 `feature/*`、`release/*`、`hotfix/*` 约定；开始分支时可以选择在 worktree 中创建（分支建在所选仓库主检出的 `.agents/worktrees/<分支名>`）。完成前会预览分支、集成方式、tag、push 和删除步骤并要求确认。完整操作与失败处理见 [Git Flow 使用帮助](docs/git-flow-user-guide.zh.md)，安全约束见 [ADR-0037](docs/adr/0037-git-flow-operations.md)。

## 多仓库与工作区来源

仓库切换器默认跟随会话工作目录所在的仓库，同时列出会话仓库的所有 worktree 和工作区子目录里的独立仓库；会话在本仓库的 worktree 间移动时，面板与输入框标记会自动跟随（可在插件设置的「存储库」区关闭）。选中的仓库和文件浏览根按会话记在当前标签页（`sessionStorage`），刷新或热重载后保持。

`.code-workspace` 支持默认关闭：它读取磁盘上的工作区文件，让文件里 `folders` 列出的仓库（通常在工作区之外）出现在切换器中。在**存储库**设置的 `codeWorkspace` 里选择：

- **关闭**（默认）：不读取任何工作区文件。
- **自动发现**：会话目录里只有唯一一个 `*.code-workspace` 时使用它；有多个时不猜测。
- **指定文件名**：只填文件名（如 `team.code-workspace`），文件必须在会话目录里。

开启后，只有通过仓库验证的 folder 才会成为列表行，并展开它自己的 worktree family；关闭设置或文件不再列出该仓库时，对应行一并消失。会话目录里有工作区文件而设置仍关闭时，切换器会提示并支持一键开启。

**DSH 工作区环境**（dsh 0.4 及以上）：工作区里通过「编辑工作区」添加的目录也会进入仓库切换器。插件读取会话实际跟随的环境记录（尚未记录时回退到所属工作区的默认环境），只把本身是 Git 检出顶层的目录列成行，并展开它的 worktree family；不用在会话目录放文件，也不受会话进入 worktree 后 cwd 变化的影响。环境目录变化时 client 会重新读取仓库列表。这个来源只增加候选：跟随仍只看会话的 `workingDirectory` 和本仓库自己的检出，不会因为环境改了目录就自动切换仓库；`.code-workspace` 继续保留，两个来源按 realpath 去重。

## 权限与数据边界

插件以 DSH 进程权限运行，主要边界如下：

- **Git 命令**：经宿主 `subprocess` 服务以 argv 数组执行，不拼接 shell，工作目录锁定在仓库根，带超时与输出上限。不强制推送；删除本地分支先走安全删除，确认后才可能使用 `-D`；删除远端分支必须确认。除设置上游、发布等写入 tracking 的操作外，不改动 git 配置。
- **文件访问**：默认只读写工作区内的文件，路径经校验并做 realpath 包含检查，拒绝越界软链与 `.git`。可访问的工作区外检出仅限会话自己仓库的 worktree（需证明归属），以及 `.code-workspace` 中经认证的 folder（默认关闭）、dsh 0.4 工作区环境里经 host 认证的目录及其 worktree family；每个检出都要证明属于该仓库。
- **写盘**：只有「放弃未跟踪条目」（确认后删除）和文件浏览里编辑已有文件（白名单后缀、不超过 2 MiB、UTF-8、保存前比对版本并原子替换）。
- **网络**：插件自身只请求 GitHub releases API 检查新版本；fetch / pull / push 等均在你操作后由 git 联网。凭据由 git 管理，插件不读取、不存储、不返回令牌。
- **外部服务**：只有「AI 生成提交信息」会把 diff 与自定义规范发送给所选模型供应商；查看提示词不调用模型。
- **系统依赖**：需要 `git` CLI；未安装 git 或目录不是 Git 仓库时只显示文件浏览。

插件不采集遥测；面板字号、分栏宽度等界面偏好只保存在浏览器 localStorage，不含仓库内容。

## 界面

| Git 总览 | 文件差异弹窗 |
| :---: | :---: |
| ![Git 总览](https://cdn.jsdelivr.net/gh/xbzbing/dsh-git-panel@main/docs/assets/screenshots/1-git-panel-overview.png) | ![文件差异弹窗](https://cdn.jsdelivr.net/gh/xbzbing/dsh-git-panel@main/docs/assets/screenshots/2-overview-tab.png) |
| 变更记录 | 文件浏览 |
| ![变更记录](https://cdn.jsdelivr.net/gh/xbzbing/dsh-git-panel@main/docs/assets/screenshots/3-changes.png) | ![文件浏览](https://cdn.jsdelivr.net/gh/xbzbing/dsh-git-panel@main/docs/assets/screenshots/4-files.png) |
| 窄面板 / 移动端 | 插件配置 |
| ![窄面板 / 移动端](https://cdn.jsdelivr.net/gh/xbzbing/dsh-git-panel@main/docs/assets/screenshots/5-mobile-panel.png) | ![插件配置](https://cdn.jsdelivr.net/gh/xbzbing/dsh-git-panel@main/docs/assets/screenshots/6-plugin-config.png) |

## 架构

插件分 host 与 client 两半，经 typert Remote 网关通信：

- **Host**（`lib/host/`）：`dbGitPanel` 命名空间上的 Cordis + typert 服务，暴露 `snapshot`、`run`、`query`、`suggest`、`version`、`openFile` 与 `writeFile` 端点；Git 命令经宿主 subprocess 服务执行，`suggest` 经宿主 LLM 服务生成提交信息。
- **Client**（`lib/client.js`）：React bundle，注册 `conversation.view` 面板，以及标记的两个挂载面（`conversation.input.left` 输入栏内、`conversation.input.dock` 输入卡片上方；同一时刻只渲染一个标记）。每会话一个快照控制器（轮询、turn 完成后刷新、连接重置重拉）统一供各视图使用；每会话另有一个共享检出生命周期维护仓库列表、跟随与选择修复，避免重复查询。

## 开发

```bash
npm ci --prefix test/compat/react19 --ignore-scripts # 独立 React 19 测试依赖
npm ci --prefix test/compat/dsh-rc030 --ignore-scripts --include=optional
npm ci --prefix test/compat/dsh-alpha040 --ignore-scripts --include=optional
npm ci --prefix test/compat/dsh-alpha0402 --ignore-scripts --include=optional
npm ci --prefix test/compat/dsh-rc040 --ignore-scripts --include=optional
node build.mjs           # 构建 host 与 client 产物
npm run typecheck        # 类型检查
npm run test:unit        # 纯算法与 host 端点单测
npm run test:e2e         # 隔离的 file:// 无头浏览器 E2E
npm run check            # lint + 双版本类型 / hook / E2E + 开发模式回归
npm run test:compat:dsh  # 四个 DSH 版本兼容门禁
```

同一套断言在 React 18 与独立 React 19 依赖上运行。`test:compat:dsh` 验证最低支持的 `0.3.0-rc.1`、旧布局 `0.4.0-alpha.1`、布局切换点 `0.4.0-alpha.2` 与 `0.4.0-rc.1` 的真实平台类型、宿主服务、会话布局 CSS 与发布 UI；浏览器测试使用隔离的服务与 RPC 夹具，不等同于完整 Profile 验收。

`lib/` 是本地构建产物、不入库。host 与 `src/shared/` 纯模块逐模块输出到 `lib/host`、`lib/shared` 且不压缩；client 构建后由运行的 DSH 热重载，host 改动需重新加载插件或重启。本地联调：在 web profile 的 `dsh.profile.bundles` 加入本插件，并用 `file:` 依赖指向本目录，`node build.mjs` 后即可生效。

## 项目结构

```text
src/
  host/        GitPanelService、Git 命令执行、查询与提交信息生成
  client/      面板与各页、差异 / 文件视图、快照控制器、输入框标记
test/
  unit/        纯算法与 host 端点测试
  e2e/         隔离的 file:// 无头浏览器回归
  compat/      React 18/19 与 DSH 版本兼容门禁
docs/
  adr/         架构与安全决策
  releases/    正式版发布说明
```

## 致谢

感谢 [@ivanant](https://github.com/ivanant) 持续的优化建议、迭代需求与代码贡献。移动端布局、变更记录的批量选择、AI 生成提交信息、提交图与图标细节、没有远程分支时的发布，以及 Git Flow（#133）等改进，很多来自他反馈的真实使用场景，把面板从「能用」推到了现在的形态。

感谢 [@QianYI-Yan](https://github.com/QianYI-Yan) 为工作区多仓库支持打下的基础（#83、#85）：扫描子目录里的独立仓库、切换工作树，以及之后 worktree 识别与文件浏览根都构建在这之上。

感谢 [@homily707](https://github.com/homily707) 减少高频操作的打断（#109）：快进拉取 / 推送与干净工作树切分支不再弹确认。

感谢 [@GandzyTM](https://github.com/GandzyTM) 提出并实现 `.code-workspace` 支持（#121、#122），让会话可以停在多根工作区的枢纽目录。

感谢 [@KeepUpWithJason](https://github.com/KeepUpWithJason) 报告拖动分栏时的 Git 面板白屏并提交修复（#183、#187）。

## 许可证

本项目采用 [MIT License](https://github.com/xbzbing/dsh-git-panel/blob/main/LICENSE)。
