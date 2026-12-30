# dsh-git-panel

English | [简体中文](https://github.com/xbzbing/dsh-git-panel/blob/main/README.md)

![dsh-git-panel](https://cdn.jsdelivr.net/gh/xbzbing/dsh-git-panel@main/docs/assets/banner.png)

`dsh-git-panel` is a DSH Web GUI plugin that brings an IDE-style Git panel into the conversation workspace: branch and commit history, staging and committing changes, diffs and file browsing live in one resident tab, with a zsh-style branch marker at the left of the input bar — so you can check repository status and commit changes without leaving the conversation.

The panel only operates on the Git repository at the current session's working directory. Git commands run through the host subprocess service as argv arrays — no shell string concatenation — with the working directory locked to the repository root and timeout and output caps. It leaves your git config alone by default, and every write has an explicit entry point. See "Permissions and data boundaries" below for the finer limits.

## Install

The current DSH admission range is `>=0.3.0-rc.1 <0.5.0-0`: it includes stable and prerelease `0.3.x` and `0.4.x` versions and excludes every `0.5.0` prerelease. Admission is not a runtime test; see the [DSH compatibility gate](https://github.com/xbzbing/dsh-git-panel/blob/main/test/compat/README.md#pinned-dsh-host-and-release-module-gates) for pinned host versions and coverage.

```bash
# Stable release (npm)
dsh plugin --profile web add @xbzbing/dsh-git-panel@latest

# Pre-release (GitHub Release asset; never published to npm)
dsh plugin --profile web add https://github.com/xbzbing/dsh-git-panel/releases/download/<TAG>/xbzbing-dsh-git-panel-<VERSION>.tgz
```

New versions can be installed directly through dsh's plugin update mechanism; to update manually, uninstall the old version first and then install the new one. Installing a new version directly with `add` may ask you to restart DSH.

## Features

- **Overview** — branch / tag list, commit history graph and commit details; click a file to see that commit's diff. Search history by message, hash or file path, and filter by author, date and branch / tag.
- **Changes** — stage and discard per file or in batches, commit and **Amend**, stash, and switch between flat and tree lists with folder-level actions. The commit button can switch to **Commit and Push** (<kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>Alt</kbd>+<kbd>K</kbd> always commits and pushes); a failed push never undoes the commit.
- **Common Git actions** — switch, create, merge and delete branches; cherry-pick commits; create and delete tags; revert / reset; Fetch, Pull, Push and diverged sync. Destructive actions confirm first, conflicting merges and cherry-picks are aborted and restored, and the plugin never force-pushes.
- **Git Flow** — start, integrate and finish Feature, Release and Hotfix branches using the `develop`, `main` / `master` and conventional branch prefixes. Finish previews the steps before asking for confirmation. See the [Git Flow user guide](docs/git-flow-user-guide.en.md).
- **AI commit-message suggestion** — follows the repository's existing style by default; the model follows the current session and can be pinned on the detail page. You can also write custom rules and preview the final prompt. **Generation sends your diff and custom rules to the provider of the selected model.**
- **Input-bar Git marker** — a zsh-style `<repo> (<branch>)`, green when in sync and orange with uncommitted changes; click it to jump to the panel. In a linked worktree it reads `<branch> (worktree)`. The appearance can be switched among capsule, colour text, plain text or off in settings; place it in the input bar or on a slim full-width semi-transparent rounded grey strip above the input box (following DSH design norms, with the platform’s backdrop blur, the same width as the input card and merging with it, with a button that is transparent until hover and then shows a darker grey, so it no longer competes with the model name), and show the directory + branch (default), the branch only, or the directory only. The above position is always a slim full-width semi-transparent rounded grey strip with a transparent button (showing the icon for the panel’s current page and a status dot; it keeps only its page icon and status dot in a narrow workspace); capsule, colour text and plain text apply to the input-bar position only, while off hides the marker in both positions.
- **Multiple repositories** — automatically detects worktrees of the session repository and independent repositories in workspace subdirectories, can read a VS Code `.code-workspace` multi-root file (off by default), and lists the directories configured in a dsh 0.4 workspace environment (see [below](#multiple-repositories-and-workspace-sources)). Follows the session when it moves between worktrees of its own repository.
- **File browser** — directory tree with previews for code, Markdown (including Mermaid), HTML and images; config and document files can be edited and saved in place. Source previews include line-by-line Git blame, and uncommitted Git changes are marked in the tree and source rows.
- **Diffs and source views** — unified, split, before and after views with syntax highlighting, word-level emphasis, on-demand context and find; you can comment on diff lines and take the comment into the composer. Commit diffs also offer a read-only **File** view to inspect and copy that version's full content.

## AI commit writing rules

Edit **Custom commit writing rules** under **AI commit message** on the plugin detail page and save to apply; clearing the draft and saving restores the built-in default. Rules are limited to 16 KiB and describe format and detail; commands inside them are not executed. The setting applies to every repository in the plugin: custom rules take precedence over repository history style, while the language setting still controls the output language. **View defaults** and **View saved prompt** open dialogs showing the built-in instructions and the prompt actually used for saved settings, without calling a model. Unsaved drafts do not change the preview.

## Git Flow

Entries live in the branch list of the Git Overview and are on by default; the "What is Git Flow" dialog can turn them off, and the plugin settings turn them back on. It supports the `develop`, `main` / `master` and `feature/*`, `release/*`, `hotfix/*` conventions. Starting a branch can optionally create it in a worktree at `<primary checkout>/.agents/worktrees/<branch name>` of the selected repository. Finish previews the target branch, integration strategy, tag, push and deletion steps and asks for confirmation before writing. See the [Git Flow user guide](docs/git-flow-user-guide.en.md) for the full workflow and failure handling, and [ADR-0037](docs/adr/0037-git-flow-operations.md) for safety limits.

## Multiple repositories and workspace sources

The repository switcher follows the repository of the session's working directory by default, and also lists every worktree of the session repository and independent repositories in workspace subdirectories. When the session moves between worktrees of its own repository, the panel and the input-bar marker follow automatically (this can be turned off in the **Repositories** section of plugin settings). The selected repository and the file-browser root are kept per session in the current tab (`sessionStorage`), so they survive refresh and hot reload.

`.code-workspace` support is off by default: it reads a workspace file on disk so that repositories listed in its `folders` (usually outside the workspace) can join the switcher. Choose the `codeWorkspace` mode in the **Repositories** settings:

- **Off** (default): no workspace file is read.
- **Auto-detect**: use the single `*.code-workspace` in the session directory; with several files the panel does not guess.
- **A specific file name**: the file name only (e.g. `team.code-workspace`); the file must live in the session directory.

Once enabled, a folder becomes a row only after repository validation, and its own worktree family is expanded alongside it; turning the setting off or a file no longer listing the repository removes those rows. If the session directory contains a workspace file while the setting is off, the switcher shows a hint with a one-click way to enable it.

**DSH workspace environment** (dsh 0.4 and later): directories added through **Edit workspace** also join the repository switcher. The plugin reads the environment recorded for the session (falling back to the workspace's default only before a record exists), lists only directories that are themselves Git work-tree tops, and expands their worktree families. No file in the session directory is needed, and it keeps working after the session moves into a worktree. A change to the environment re-reads the repository list on the client. This source only adds candidates: following still uses only the session's `workingDirectory` and its own checkouts, so editing the environment never switches repositories automatically; `.code-workspace` stays supported and the two sources are deduplicated by realpath.

## Permissions and data boundaries

The panel runs with the DSH process's privileges. The main boundaries are:

- **Git commands** — run through the host `subprocess` service as argv arrays, with cwd locked to the repository root and timeout and output caps. No force pushes; local branch deletion uses safe `-d` first and only uses `-D` after confirmation; remote branch deletion always requires confirmation. Apart from tracking writes such as setting upstream and publishing, git config is not changed.
- **File access** — by default only files inside the workspace are read and written, with path validation and realpath containment checks that reject escaping symlinks and `.git`. The only outside checkouts reachable are worktrees of the session's own repository (which must prove ownership), folders certified by `.code-workspace` (off by default), and directories certified by the host from a dsh 0.4 workspace environment — each with its worktree family; every checkout must prove it belongs to that repository.
- **Disk writes** — only discarding untracked entries (delete after confirmation) and editing existing files in the file browser (suffix allowlist, up to 2 MiB, UTF-8, version check and atomic replace).
- **Network** — the plugin itself only calls the GitHub releases API to check for a newer version; fetch / pull / push and similar commands contact the network through git only after you act. Credentials stay with git: the plugin never reads, stores or returns a token.
- **External service** — only **AI commit message** sends the diff and custom rules to the selected model provider; prompt previews do not call a model.
- **System dependency** — the `git` CLI. Without git, or outside a Git repository, only the file browser is shown.

The plugin collects no telemetry. UI-only preferences such as panel font size and pane widths live in browser localStorage and never contain repository content.

## Screenshots

| Overview | File-diff dialog |
| :---: | :---: |
| ![Overview](https://cdn.jsdelivr.net/gh/xbzbing/dsh-git-panel@main/docs/assets/screenshots/1-git-panel-overview.png) | ![File-diff dialog](https://cdn.jsdelivr.net/gh/xbzbing/dsh-git-panel@main/docs/assets/screenshots/2-overview-tab.png) |
| Changes | File browser |
| ![Changes](https://cdn.jsdelivr.net/gh/xbzbing/dsh-git-panel@main/docs/assets/screenshots/3-changes.png) | ![File browser](https://cdn.jsdelivr.net/gh/xbzbing/dsh-git-panel@main/docs/assets/screenshots/4-files.png) |
| Narrow / mobile | Plugin settings |
| ![Narrow / mobile](https://cdn.jsdelivr.net/gh/xbzbing/dsh-git-panel@main/docs/assets/screenshots/5-mobile-panel.png) | ![Plugin settings](https://cdn.jsdelivr.net/gh/xbzbing/dsh-git-panel@main/docs/assets/screenshots/6-plugin-config.png) |

## Architecture

The plugin has a host half and a client half communicating over the typert Remote gateway:

- **Host** (`lib/host/`) — a Cordis + typert service on the `dbGitPanel` namespace exposing `snapshot`, `run`, `query`, `suggest`, `version`, `openFile` and `writeFile`. Git commands run through the host subprocess service; `suggest` produces one-shot commit messages through the host LLM service.
- **Client** (`lib/client.js`) — a React bundle that registers the `conversation.view` panel and the marker’s two homes (`conversation.input.left` in the input bar and `conversation.input.dock` above the input card; only one marker is rendered at a time). One snapshot controller per session (polling, refresh after each turn, refetch on connection reset) feeds every view; a shared per-session checkout lifecycle owns the repository list, following and selection repair, avoiding duplicate queries.

## Development

```bash
npm ci --prefix test/compat/react19 --ignore-scripts # isolated React 19 test dependencies
npm ci --prefix test/compat/dsh-rc030 --ignore-scripts --include=optional
npm ci --prefix test/compat/dsh-alpha040 --ignore-scripts --include=optional
npm ci --prefix test/compat/dsh-alpha0402 --ignore-scripts --include=optional
npm ci --prefix test/compat/dsh-rc040 --ignore-scripts --include=optional
node build.mjs           # build host and client output
npm run typecheck        # type check
npm run test:unit        # pure-algorithm and host-endpoint unit tests
npm run test:e2e         # isolated file:// headless-browser E2E
npm run check            # lint + dual-version types / hooks / E2E + development-mode checks
npm run test:compat:dsh  # four pinned DSH compatibility gates
```

The same assertions run on React 18 and an isolated React 19 dependency. `test:compat:dsh` exercises the real platform types, host service, conversation-layout CSS and published UI modules of the minimum supported `0.3.0-rc.1`, the legacy-layout `0.4.0-alpha.1`, the layout threshold `0.4.0-alpha.2`, and `0.4.0-rc.1`; browser tests use isolated fixture services and RPC data and are not full-profile acceptance.

`lib/` is local build output and is not committed. Host and pure `src/shared/` modules are emitted per file to `lib/host` and `lib/shared` and never minified; rebuilt client output is hot-reloaded by the running DSH, while host changes need the plugin reloaded or DSH restarted. For local development, add the plugin to a web profile's `dsh.profile.bundles` with a `file:` dependency pointing at this directory, then run `node build.mjs`.

## Project structure

```text
src/
  host/        GitPanelService, git command execution, queries and commit-message generation
  client/      panel and tabs, diff / file views, snapshot controller, input-bar marker
test/
  unit/        pure-algorithm and host-endpoint tests
  e2e/         isolated file:// headless-browser regressions
  compat/      React 18/19 and DSH version compatibility gates
docs/
  adr/         architecture and safety decisions
  releases/    stable release notes
```

## Acknowledgements

Thanks to [@ivanant](https://github.com/ivanant) for ongoing optimization suggestions, iteration requests and code. Mobile layout, batch selection in Changes, AI commit messages, commit-graph and icon polish, publishing a branch without an upstream, and Git Flow (#133) all came largely from his real-world usage reports — feedback that moved the panel well past "it works".

Thanks to [@QianYI-Yan](https://github.com/QianYI-Yan) for the foundation of workspace multi-repo support (#83, #85): scanning subdirectories for independent repositories, switching work trees, and the later worktree detection and file-browser roots built on it.

Thanks to [@homily707](https://github.com/homily707) for removing confirmation prompts from high-frequency operations (#109): fast-forward pull and push, and switching branches on a clean worktree, now run immediately.

Thanks to [@GandzyTM](https://github.com/GandzyTM) for proposing and implementing `.code-workspace` support (#121, #122), letting a session stay in its multi-root hub directory.

Thanks to [@KeepUpWithJason](https://github.com/KeepUpWithJason) for reporting the blank Git panel after dragging a divider and contributing the fix (#183, #187).

## License

[MIT License](https://github.com/xbzbing/dsh-git-panel/blob/main/LICENSE).
