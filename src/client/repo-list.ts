/**
 * The repository switcher's row model.
 *
 * The entries are the checkouts the host certifies — the workspace's own
 * repository and its worktrees, plus the repositories a scan found. A cwd that
 * owns no checkout lists only what the scan found: the root itself is not a
 * checkout and gets no row, so a non-git root never offers a "workspace root"
 * choice. Kept pure so the group split (the repository family vs the unrelated
 * repositories of the workspace) and the label rules are unit-tested instead
 * of living in render code.
 */
import type { GitRepoEntry, GitRepoList } from './types.js'

/** Unanswered discovery is not evidence against a remembered selector: a
 * failed probe, an unanswered workspace folder, an environment directory whose
 * certification could not be answered, or a list that stopped at the worktree
 * row ceiling all mean "there may be more rows", so a remembered pick missing
 * from this answer must not be pruned (ADR-0038). */
export function repoListIncomplete(list: GitRepoList | null | undefined): boolean {
  return list?.worktrees === 'failed'
    || list?.worktreesTruncated === true
    || list?.codeWorkspace?.partial === true
    || list?.workspaceEnvironment?.partial === true
}

/** Whether the probe itself failed, as opposed to merely being cut short. Only
 * this rules out following the session's checkout or auto-picking one on the
 * first mount: a truncated list still names the checkouts it does carry, and
 * treating "there are 129 worktrees" as "git did not answer" turned both off
 * silently. */
export function repoProbeFailed(list: GitRepoList | null | undefined): boolean {
  return list?.worktrees === 'failed' || list?.codeWorkspace?.partial === true
}

export interface RepoChoice {
  /** Request tag for the host: '' is the session cwd itself. */
  readonly path: string
  /** Repository basename. */
  readonly name: string
  /** Absolute repository root. */
  readonly root: string
  /** `workspace` = the workspace's own checkout, `worktree` = a linked
   * worktree of a repository, `external` = a repository outside the cwd that
   * an explicit source certifies (the `.code-workspace` file or the DSH
   * workspace environment, ADR-0049), `repo` = a repository of its own inside
   * the cwd. */
  readonly kind: 'workspace' | 'worktree' | 'external' | 'repo'
  /** Display name the workspace file chose for this root; absent → use `name`. */
  readonly label?: string
  /** Identity inside a repository family (see GitRepoEntry.role); absent on an
   * older host that predates the field. */
  readonly role?: 'main' | 'linked' | 'repo'
  /** HEAD branch of this checkout; null = detached, absent = unknown. */
  readonly branch?: string | null
  /** Why the row cannot be chosen: `outside` = outside the session cwd with no
   * relative selector (another Windows drive), `uncertified` = not a checkout
   * this repository owns, or `stale` = its directory is gone. */
  readonly disabled?: 'outside' | 'uncertified' | 'stale'
  /** git's `locked` flag on this worktree. */
  readonly locked?: boolean
}

/**
 * List entries. An empty list means "no repository to pick from" (a host that
 * does not answer repo-list yet, or a scan still in flight) and renders no list
 * block at all.
 */
export function repoChoices(repos: readonly GitRepoEntry[]): readonly RepoChoice[] {
  // A checkout groups with the repository it belongs to, not by where the host
  // happened to list it: a worktree of a nested or external repository is a
  // `nested` row on the wire, but it is that repository's family, so it must not
  // sit under "this checkout's worktrees" while its repository sits under
  // "other repositories" (ADR-0035).
  const byPath = new Map<string, GitRepoEntry>()
  for (const entry of repos) byPath.set(entry.path, entry)
  // A session inside a linked worktree sees the main checkout as a row too; it
  // belongs to the same family (`role: 'main'`), so it groups with the worktrees
  // rather than under the unrelated repositories.
  const baseKind = (entry: GitRepoEntry): RepoChoice['kind'] =>
    entry.kind === 'workspace'
      ? 'workspace'
      : entry.kind === 'external' || entry.kind === 'environment'
        ? 'external'
        : entry.role === 'linked' || entry.role === 'main' ? 'worktree' : 'repo'
  const kindOf = (entry: GitRepoEntry): RepoChoice['kind'] => {
    if (entry.kind === 'workspace') return 'workspace'
    const anchor = entry.anchorPath === undefined ? undefined : byPath.get(entry.anchorPath)
    if (anchor === undefined) return baseKind(entry)
    // A family row is the anchor's checkout, so it belongs where the anchor is:
    // this checkout's worktree for the session's own repository, and the
    // repository group for a nested one (ADR-0035).
    const kind = baseKind(anchor)
    return kind === 'workspace' ? 'worktree' : kind
  }
  return repos.map((entry) => ({
    path: entry.path,
    name: entry.name,
    root: entry.root,
    kind: kindOf(entry),
    ...(entry.label !== undefined ? { label: entry.label } : {}),
    ...(entry.role !== undefined ? { role: entry.role } : {}),
    ...(entry.branch !== undefined ? { branch: entry.branch } : {}),
    ...(entry.disabled !== undefined ? { disabled: entry.disabled } : {}),
    ...(entry.locked !== undefined ? { locked: entry.locked } : {}),
  }))
}

/**
 * The live HEAD of one checkout, written onto the rows that describe it.
 *
 * The rows come from a scan; every write that lands later (`branch-checkout`,
 * `commit-checkout`, a flow step) returns a fresh snapshot and no new list. The
 * snapshot is the live answer for the checkout it was taken in — and only for
 * that one — while a row's `branch` is what the scan saw. The row label, the
 * collapsed head and the search haystack read that field (the chip dedupes
 * against the label), so the checked row would otherwise keep naming the branch
 * the session left.
 *
 * Rows are matched by absolute `root` — the checkout the snapshot was taken
 * in. `path` is only the request tag the host takes and cannot identify a
 * checkout on its own ('' is the cwd, other tags are relative selectors). A
 * null `root` means no live sample — a switch still in flight, or a panel
 * without one — and leaves the list alone. A detached HEAD is a real value
 * (`branch: null`) and is written like any other; an unreported branch
 * (`undefined`) says nothing and also leaves the list alone.
 */
export function repoChoicesWithBranch(
  choices: readonly RepoChoice[],
  root: string | null,
  branch: string | null | undefined,
): readonly RepoChoice[] {
  if (root === null || root === '' || branch === undefined) return choices
  let changed = false
  const rows = choices.map((choice) => {
    if (choice.root !== root || choice.branch === branch) return choice
    changed = true
    return { ...choice, branch }
  })
  return changed ? rows : choices
}

/**
 * The row a files-only panel opens on its own: the first selectable
 * sub-repository. Only a ready list is evidence — rows of a scan still in
 * flight may name a checkout that has just left the work tree, and the session
 * gets a single attempt — so readiness is part of the decision instead of a
 * caller-side guard, and an attempt that failed is not retried from the same
 * rows.
 *
 * @param choices Rows of the list in force.
 * @param ready Whether that list is the current successful read.
 * @param attempted Whether this session already spent its one attempt.
 * @returns The selector to switch to, or null when the panel must wait or has
 * nothing to pick.
 */
export function autoPickRepo(choices: readonly RepoChoice[], ready: boolean, attempted: boolean): string | null {
  if (!ready || attempted) return null
  const target = choices.find((choice) => choice.path !== '' && choice.disabled === undefined)
  return target === undefined ? null : target.path
}

/** Which group a choice belongs to: `own` is the repository family the session
 * cwd itself sits in (its main checkout and worktrees), `foreign` is
 * everything else the workspace offers. */
export type RepoGroupKey = 'own' | 'foreign'

export interface RepoGroup {
  readonly key: RepoGroupKey
  readonly items: readonly RepoChoice[]
  /** How many rows in this group can actually be chosen (disabled rows count
   * in `items` but not here — a group count must say both numbers). */
  readonly selectable: number
}

/**
 * Split the rows into the two groups, own first, dropping empty ones. A single
 * group means the caller renders no group header at all: a "Worktrees" heading
 * over one family, or the flat list of an unrelated-repositories workspace, is
 * noise — the header earns its line only when there is something to separate.
 */
export function repoGroups(choices: readonly RepoChoice[]): readonly RepoGroup[] {
  const own = choices.filter((c) => c.kind === 'workspace' || c.kind === 'worktree')
  const foreign = choices.filter((c) => c.kind === 'repo' || c.kind === 'external')
  const groups: RepoGroup[] = []
  if (own.length > 0) groups.push({ key: 'own', items: own, selectable: own.filter((c) => c.disabled === undefined).length })
  if (foreign.length > 0) groups.push({ key: 'foreign', items: foreign, selectable: foreign.filter((c) => c.disabled === undefined).length })
  return groups
}

/**
 * The word a row leads with, before any path disambiguation. A linked worktree
 * is its branch: the directory name is usually that branch with its slashes
 * flattened (`fix-icode-review` for `fix/icode-review`), which the reader has
 * to translate, and git already guarantees one branch per worktree. `linked`
 * covers both a worktree listed beside the cwd's checkout and the session's
 * own cwd after it moved into one (`kind: 'workspace'`). The main checkout of
 * a worktree session is the repository rather than a branch of it, so it keeps
 * the repository's name; a detached HEAD (`null`) and an unreported branch
 * (`undefined`) have no name to print and keep the directory.
 */
export function repoRowName(choice: RepoChoice): string {
  if (choice.label !== undefined) return choice.label
  if (choice.role !== 'linked') return choice.name
  const branch = choice.branch
  return typeof branch === 'string' && branch !== '' ? branch : choice.name
}

/**
 * Primary label of an entry. The relative path disambiguates two checkouts
 * sharing a basename, but repeating it when the basename already is the whole
 * path only adds noise.
 */
export function repoLabel(choice: RepoChoice): string {
  // A linked worktree is its branch and already gets its path on the detail
  // line; putting the path into the label too would print
  // "feat/x (.agents/worktrees/feat/x)" in a column narrow enough that the
  // name alone is all that fits. `repoRowName` also lets a workspace-file name
  // win over the branch.
  if (choice.kind === 'worktree' || choice.role === 'linked') return repoRowName(choice)
  // A workspace file can name a root (`folders[].name`); that name is the one
  // the user sees in their editor, so it wins over the basename/path pair.
  if (choice.label !== undefined) return choice.label
  // The cwd's own checkout carries an empty path — the repository is the
  // workspace, so there is nothing to disambiguate.
  if (choice.path === '' || choice.name === choice.path) return choice.name
  return `${choice.name} (${choice.path})`
}

/**
 * Secondary line under the name: the checkout path, in full. The workspace's
 * own checkout has no path to state; every other row states the selector the
 * host takes — a first-level directory repeats its name, and a worktree states
 * `.agents/worktrees/feat/sidebar` even though its branch is already the name,
 * because a branch cannot reconstruct where the checkout lives.
 */
export function repoDetail(choice: RepoChoice): string {
  return choice.path
}

/**
 * The text the row's branch chip prints beside the label, or null when the
 * chip has nothing to add. A linked worktree is labelled by its branch, and
 * printing the same word twice on one line reads as a rendering glitch rather
 * than as information, so the chip only serves a row whose label does not
 * state the branch — typically the workspace's own checkout. The hover tip
 * follows the same rule; a detached HEAD (`null`) is reported by the chip's
 * own detached variant.
 */
export function repoBranchChip(label: string, branch: string | null | undefined): string | null {
  if (branch === undefined || branch === null || branch === label) return null
  return branch
}

/** i18n key explaining why a row cannot be chosen; null when it can. */
export function repoDisabledKey(choice: RepoChoice): 'repos.disabled.outside' | 'repos.disabled.uncertified' | 'repos.disabled.stale' | null {
  if (choice.disabled === 'outside') return 'repos.disabled.outside'
  if (choice.disabled === 'uncertified') return 'repos.disabled.uncertified'
  if (choice.disabled === 'stale') return 'repos.disabled.stale'
  return null
}

/** One line of a row's hover tip; the kind decides the leading icon. */
export interface RepoTipLine {
  readonly kind: 'reason' | 'branch' | 'path'
  readonly text: string
}

/**
 * Hover tip of one row: the details a narrow row elides, one per line — the
 * reason it cannot be chosen (disabled rows only), the branch the row reports
 * when the label does not already state it (a detached HEAD prints its state,
 * an unknown branch claims nothing), and the absolute root. The path line is
 * always last; the renderer puts a hairline above it so the branch reads apart
 * from the location.
 */
export function repoRowTip(
  choice: RepoChoice,
  branch: string | null | undefined,
  labels: { readonly detached: string; readonly disabled: string | null },
): readonly RepoTipLine[] {
  const lines: RepoTipLine[] = []
  if (labels.disabled !== null) lines.push({ kind: 'reason', text: labels.disabled })
  const label = repoLabel(choice)
  if (branch === null) lines.push({ kind: 'branch', text: labels.detached })
  else if (branch !== undefined && branch !== '' && branch !== label) lines.push({ kind: 'branch', text: branch })
  lines.push({ kind: 'path', text: choice.root === '' ? label : choice.root })
  return lines
}

/** One candidate root of the browse-root dropdown. */
export interface FilesRootRow {
  /** '' = the project root, otherwise the repository selector tag. */
  readonly selector: string
  readonly kind: 'project' | 'repo'
  /** Absolute root, display only. */
  readonly root: string
  /** The switcher's leading word — a worktree's branch, else the repository
   * basename or the workspace file's display name when it sets one. The
   * project row is labelled by i18n instead. */
  readonly name: string
  /** Grey second line, the same detail rule as the switcher rows. */
  readonly path: string
  readonly disabled?: 'outside' | 'uncertified' | 'stale'
  /** Row the manual pick marks; `pick` null (following) marks none — the
   * follow row is the caller's own and highlights then. */
  readonly active: boolean
}

/** The browse-root dropdown as Panel hands it to the files pane. */
export interface FilesRootMenu {
  readonly rows: readonly FilesRootRow[]
  /** The follow row highlights while no manual pick is active. */
  readonly followActive: boolean
}

/**
 * The checkout a browse-root pick moves the whole panel to. Choosing a root
 * that is itself a selectable checkout switches Git with it — the project root
 * counts when the cwd owns a checkout (the '' entry). null = the pick leaves Git
 * alone: the follow row, a project root that is no repository, a disabled row.
 */
export function gitRepoForFilesRoot(
  selector: string | null,
  entries: readonly { readonly path: string; readonly disabled?: string }[],
): string | null {
  if (selector === null) return null
  const entry = entries.find((e) => e.path === selector)
  return entry === undefined || entry.disabled !== undefined ? null : entry.path
}

/**
 * Candidate roots behind the browse-root dropdown: the project root first,
 * then every checkout; disabled entries stay listed and marked, mirroring the
 * switcher. `pick` is the manual pick ('' = project root, null = following).
 */
export function filesRootRows(projectRoot: string, choices: readonly RepoChoice[], pick: string | null): readonly FilesRootRow[] {
  const rows: FilesRootRow[] = [{
    selector: '',
    kind: 'project',
    root: projectRoot,
    name: '',
    path: '',
    active: pick === '',
  }]
  for (const c of choices) {
    if (c.path === '') continue
    rows.push({
      selector: c.path,
      kind: 'repo',
      root: c.root,
      // The same leading word as the switcher: a linked worktree's branch, else
      // the workspace file's display name, else the basename. Two menus must
      // not show two different names for the same root.
      name: repoRowName(c),
      path: repoDetail(c),
      ...(c.disabled !== undefined ? { disabled: c.disabled } : {}),
      active: pick === c.path,
    })
  }
  return rows
}

/** What a repair does with a remembered pick: `keep` it, fall back for this
 * module load only (`drop`), or `forget` the stored pick as well. */
export type PickVerdict = 'keep' | 'drop' | 'forget'

/**
 * The list's verdict on a remembered selector. A selectable row keeps it. A
 * row git reports as `stale` (its directory is gone) is definitive. A row that
 * is missing or cannot be chosen otherwise only drops it: a missing row can be
 * one the list ceiling cut, or a setting that hides it for now, and the
 * sample's own answer decides whether the selector still resolves.
 */
export function listVerdict(repos: readonly GitRepoEntry[], selector: string): PickVerdict {
  const row = repos.find((entry) => entry.path === selector)
  if (row === undefined) return 'drop'
  if (row.disabled === undefined) return 'keep'
  return row.disabled === 'stale' ? 'forget' : 'drop'
}

/**
 * A failed sample's verdict on the selected repository. Only a refusal git
 * answered forgets the pick; an `unverified` refusal falls back for this load
 * without deleting the record. Missing git falls back without deleting it. Every
 * other failure (timeout, cancel, transport) says nothing about the selector.
 */
export function sampleVerdict(error: { readonly code: string; readonly unverified?: true }): PickVerdict {
  if (error.code === 'invalid-repo') return error.unverified === true ? 'drop' : 'forget'
  if (error.code === 'git-unavailable') return 'drop'
  return 'keep'
}
