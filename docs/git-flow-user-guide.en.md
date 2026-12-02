# Git Flow User Guide

Git Flow is a branching model that organizes versioned development around long-lived and short-lived branches. It fits projects with explicit releases, a release-hardening phase, or a need to maintain a published version while the next version is being developed. Git does not enforce one branching model, so the team should agree on its main-line names, release policy and branch-cleanup rules before adopting Git Flow.

Git Flow is available from the branch list in the Git Overview. It is intended for repositories that use `develop`, `main` or `master`, `feature/*`, `release/*`, and `hotfix/*` by convention.

When the host does not declare `capabilities.flow`, the panel hides the Git Flow entries. Normal branch operations remain available.

## Core concepts

- `main` / `master` is the long-lived production or published-version line. Release and Hotfix finishes create an annotated tag on it.
- `develop` integrates work for the next version. Features finish into it, and Release or Hotfix finishes merge the main-line result back into it.
- `feature/*` holds one feature or a closely related set of changes. It normally starts from `develop` and finishes back into `develop`.
- `release/*` prepares a version after feature work is frozen. It starts from `develop`, finishes into the main line with a tag, and then merges back into `develop`.
- `hotfix/*` repairs a published version. It starts from the main line, finishes there with a tag, and then merges back into `develop`.
- A tag is the stable identifier for a published version. The panel creates annotated tags for Release and Hotfix, and pushes the tag when push is selected.

```mermaid
flowchart LR
    main["main / master<br/>published versions"]:::main
    develop["develop<br/>next version integration"]:::develop
    feature["feature/*<br/>feature work"]:::feature
    release["release/*<br/>release hardening"]:::release
    hotfix["hotfix/*<br/>production fix"]:::hotfix

    develop -->|"start / finish"| feature
    feature -->|"finish Feature"| develop
    develop -->|"start Release"| release
    release -->|"finish + annotated tag"| main
    main -->|"Release back-merge"| develop
    main -->|"start Hotfix"| hotfix
    hotfix -->|"finish + annotated tag"| main
    main -->|"Hotfix back-merge"| develop

    classDef main fill:#e9f7ef,stroke:#258653,color:#155b38
    classDef develop fill:#edf3ff,stroke:#3d71db,color:#244b9b
    classDef feature fill:#fff7e6,stroke:#b9790e,color:#7a4f00
    classDef release fill:#f5f5f5,stroke:#555,color:#222
    classDef hotfix fill:#fff0ef,stroke:#cc4944,color:#8e2e2a
```

In classic Git Flow, a Hotfix may also need to be synchronized into an in-progress Release branch. The panel's current automated finish path uses the main line → `develop` back-merge path. Special release coordination still needs to be handled manually.

## Screenshots from the rendered plugin

The screenshots below were captured from the built client bundle rendered in Chrome. They show the About, Start Feature, Integrate develop and Finish Release interfaces. The repository data comes from an isolated test repository and does not represent a real project's history.

![Git Flow core concepts and branch diagram](assets/screenshots/git-flow-about-en.png)

![Start Feature: create feature/payment from develop and preview its push](assets/screenshots/git-flow-start-feature-en.png)

![Integrate develop: merge develop into the current feature](assets/screenshots/git-flow-integrate-develop-en.png)

![Finish Release: merge into the main line, tag, back-merge develop and push](assets/screenshots/git-flow-finish-release-en.png)

## Example: from feature work to a release

Suppose the team is preparing `v1.3.0` while production needs an urgent `v1.3.1` fix. A typical sequence is:

1. Start `feature/payment` from `develop` and implement the payment work.
2. Integrate the latest `develop` into the feature branch to find conflicts early.
3. Finish the Feature into `develop`, optionally enabling chained creation of `release/1.3.0`.
4. Keep the Release branch focused on release hardening and release blockers.
5. Finish the Release. The panel integrates it into the main line, creates the annotated `v1.3.0` tag and merges the main-line result back into `develop`.
6. If production needs a fix, start `hotfix/1.3.1` from the main line. Finish it to create `v1.3.1` and merge the fix back into `develop`.

```mermaid
flowchart TD
    A["develop"] -->|"Start Feature"| B["feature/payment"]
    B -->|"Finish Feature"| C["develop"]
    C -->|"Start Release"| D["release/1.3.0"]
    D -->|"Finish Release"| E["main / master<br/>tag v1.3.0"]
    E -->|"Back-merge"| C
    E -->|"Start Hotfix"| F["hotfix/1.3.1"]
    F -->|"Finish Hotfix"| G["main / master<br/>tag v1.3.1"]
    G -->|"Back-merge"| C
```

Both the Release and Hotfix create a tag on the main line. When push is selected, the panel also pushes the long-lived branches moved by the operation and the new tag. Finish is a multi-step write, so review the preview and confirmation before submitting.

## Start a flow branch

### Start a feature

1. Open the menu on the `develop` branch row.
2. Choose **Start Feature**.
3. Enter a name. The panel creates `feature/<name>`.
4. Choose whether to publish the branch.
5. Review the preview and submit.

When the repository has no local `develop`, the first feature start can create it from the selected base branch.

### Start a release

1. Open the menu on the `develop` row.
2. Choose **Start Release**.
3. Enter a version or release name. The panel creates `release/<name>`.
4. Confirm the base branch and publish choice.

A release branch is intended for release hardening and release-only fixes after feature work has been frozen.

### Start a hotfix

1. Open the menu on the `main` or `master` row.
2. Choose **Start Hotfix**.
3. Enter a version or fix name. The panel creates `hotfix/<name>`.
4. Confirm the base branch and publish choice.

A hotfix starts from the production line and is merged into both the production line and `develop` when finished.

### Start in a worktree

The start form offers **Create in a worktree** (shown only when the host declares the capability, off by default):

1. With it checked, the form shows that the branch will land in `.agents/worktrees/<branch name>` — and, in a session that can reach several repositories, which repository it belongs to. When checkout detection is off or fails, or an older host provides no primary-checkout evidence, the form does not guess the repository name or path. It shows the fallback rule as soon as the option is checked, even before the name is entered. When the list can prove the repository's primary checkout, the form's first line reads "Starting Feature development in `repo` from `base`": the repository is named after its primary checkout, the branch is the Base picker's current value, and each identifier is set as inline code — so a session sitting in a linked worktree does not mistake the checkout directory for the repository. The line is absent while the list is not ready or on an older host that lacks the fields; the sentence below it still says which base the branch comes from.
2. The panel creates that directory and a linked worktree in the repository's primary checkout. The branch name is the directory name (`feature/payment` → `.agents/worktrees/feature/payment`), the same directory and naming rules dsh's own worktree pool uses.
3. The current checkout keeps its branch and its uncommitted changes; the new checkout appears in the repository switcher at once and the panel selects it (remembering that choice), and the panel keeps following the session into it (`enter_worktree`) according to the follow setting.
4. Publishing, the first-run `develop` creation and the failure rollback behave exactly as they do without the option.

The pool directory gets a self-ignoring `.gitignore` (contents `*`) when it is first created, so `.agents/` never shows up in the changes list; an existing pool without that file is left as it is. The directory is fixed to `.agents/worktrees` (the default `directory` of dsh's worktree service): if that setting was changed, the panel still writes here and `enter_worktree` will not find it by name. If another checkout holds a branch a finish must switch to (the flow branch itself, the landing branch or `develop`), the finish refuses with `flow-checkout-conflict` before writing anything and names the checkout holding it — so finish a worktree-started branch from that checkout (the panel follows the session there). When a directory was deleted but its worktree record remains, git still refuses to check the branch out; the message points at `git worktree prune` first.

## Integrate develop into a feature

On a `feature/*` branch, open the `develop` row menu and choose **Integrate develop**. The panel merges develop into the current feature branch.

When a conflict occurs, the panel tries to abort the merge and restore the previous state. The panel does not provide a conflict editor. Resolve conflicts in a terminal or another Git client.

## Finish a feature

1. Open the menu on the `feature/*` row.
2. Choose **Finish Feature**.
3. Choose merge, squash, or rebase.
4. Confirm that the target is `develop`.
5. Choose whether to delete the local branch and its remote upstream.
6. Choose whether to push `develop`.
7. Optionally enable chained creation of the next release.
8. Click **Finish**, then review the step confirmation.

After a squash, the flow branch is outside the target branch's ancestry. Deleting the local branch therefore needs the additional force-delete acknowledgement.

## Finish a release or hotfix

A release or hotfix finish follows these steps:

1. Integrate the flow branch into the main line.
2. Create an annotated tag on the integrated main-line commit.
3. Merge the main-line result back into `develop`.
4. Push the long-lived branches when selected.
5. Delete the remote and local flow branches when selected.

The tag identifies the release or hotfix. Finish push includes the new annotated tag and every long-lived branch moved by the operation. Remote deletion uses the expected OID with a lease. Before deleting, the finish checks whether the remote branch has commits the local branch lacks: a local branch that is ahead completes normally (every remote commit is already local), while a remote that is ahead or diverged is refused and kept, so sync it before finishing.

## Confirmation

Finish is a multi-step write operation. The confirmation lists:

- The strategy and target branch.
- The tag.
- The back-merge into develop.
- Branch push.
- Local branch deletion.
- Remote branch deletion.
- Chained release creation.

Remote branch deletion requires an additional acknowledgement in the confirmation dialog.

## Failure states

- A dirty worktree blocks finish. Commit or stash first.
- `merge-conflict` means the first integration conflicted and the panel restored the starting state.
- `merge-stuck` means automatic recovery failed. Stop retrying and inspect whether Git is still in a merge or rebase state.
- `flow-partial` means the long-lived target branch already moved and a later step failed. Refresh and inspect branches, tags, and remote refs.
- An uncertain network result does not prove that the remote stayed unchanged. Inspect the remote before retrying.

There is no separate finish-resume dialog. When a Release or Hotfix already has its mainline merge, tag and develop back-merge, repeating the same finish request lets the host recognize the completed state and continue. For other partial results, preserve the state and inspect it first:

```bash
git status
git branch -vv
git log --oneline --decorate --graph --all
git tag --list
```

## Safe usage

- Refresh the panel before finishing a flow in a shared repository.
- Confirm the complete remote and branch names before deleting a remote branch.
- Do not force-delete a remote branch that may have been advanced by another contributor.
- Check that the release or hotfix tag exists on the remote after finishing.
- When push is rejected, inspect whether the remote is ahead or diverged. Do not use force push.

## Turning the entries off and back on

The Git Flow entries are on by default. If the team does not use this model, click **Turn off Git Flow** at the bottom of the "What is Git Flow" dialog and confirm: the Git overview stops showing the Git Flow button, while branches, commits, files and the other actions are unaffected.

Turn them back on from the plugin settings page by enabling "Show Git Flow entries". While they are off, the AI can still run Git Flow operations from the conversation — hiding the entries does not disable the host actions.

## Current scope

- Feature, Release, and Hotfix are supported.
- There are no dedicated entries for `bugfix/*` or `support/*`.
- The feature does not depend on the `git flow` CLI.
- The panel has no conflict-resolution editor.
- Force push is not available.
- The behavior follows branch-name conventions and does not automatically read `gitflow.*` configuration.
- A start can create the branch as a linked worktree under the **selected repository's** primary checkout `.agents/worktrees` (see [ADR-0037](adr/0037-git-flow-operations.md)); in a workspace of several repositories, or when the cwd is not a repository (a `.code-workspace` hub), the destination follows the selected repository and the action reports the new checkout's selector, so the panel can switch to it. A finish proves first that no other checkout holds a branch it must switch to and otherwise refuses with `flow-checkout-conflict`.
