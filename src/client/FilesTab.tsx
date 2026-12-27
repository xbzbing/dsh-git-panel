/**
 * Files tab: a lazy directory tree of the working tree on the left, a preview
 * of the selected file on the right. Directories fetch their children on
 * expand (dir-list); files fetch content on select (file-content). Code/text
 * uses the platform's lazy syntax highlighter; images render inline, other
 * binaries show a placeholder. Left column width is drag-resizable.
 */
import { createElement as h, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { JSX, RefObject } from 'react'
import type { GitPanelRemote } from './rpc.js'
import { queryAs } from './rpc.js'
import { BLAME_MAX_LINES, type DirEntry, type FileLineChange, type GitSnapshot } from './types.js'
import type { GitKey } from './locales.js'
import { ArrowLeftIcon, BlameIcon, CheckIcon, ChevronIcon, CloseIcon, CopyIcon, FolderIcon, FullscreenIcon, InfoIcon, RefreshIcon, RepoIcon, ScreenIcon, SyncIcon, WrapIcon } from './icons.js'
import { useResizableColumn, useStackedSplit } from './resizable.js'
import { MarkdownText, SegmentedControl } from '@deepseek-ai/dsh-client-ui-primitives'
import { FilePropsModal, type FilePropsInput } from './FilePropsModal.js'
import { useDialogFocus } from './dialog-focus.js'
import { canCopyContent } from './copy-content.js'
import { useCopyFeedback } from './copy-feedback.js'
import { ShortTip } from './platform-tip.js'
import { TipPortalContext } from './tip-context.js'
import { rtlPathText } from './rtl-path.js'
import { pathCopyButton } from './path-copy-button.js'
import { InfoTip } from './info-tip.js'
import { createPathImages, type PathImages } from './path-images.js'
import { splitMermaidSegments, markdownKbdToCode, type MermaidSegment } from './mermaid-blocks.js'
import { formatBytes } from './bytes.js'
import { renderModalShell } from './ops-modals.js'
import { usePanelMenu } from './menu-context.js'
import { MENU_KIND } from './menu-owners.js'
import { entryIgnored } from './files-types.js'
import type { MenuTriggerHandlers } from './menu-types.js'
import { NoticeBar, useDismissedNotices } from './notice.js'
import { inertAttr } from './inert.js'
import { useRowSlider } from './row-slider.js'
import { HtmlFrame, type HtmlFrameSpec } from './HtmlFrame.js'
import { useHtmlPreview } from './use-html-preview.js'
import { MermaidFigure } from './MermaidFigure.js'
import { fileStateOf, renderPreview, renderSourceView, type BlameSourceViewProps, type FileState } from './files-preview.js'
import { clearFileBlameCache } from './use-file-blame.js'
import { MarkdownPane } from './MarkdownPane.js'
import { renderTree } from './files-tree.js'
import { filesStatusSnapshot, indexFilesGitStatus, parkedTreeMatches, type FilesListedRoot } from './files-git-status.js'
import type { Loaded } from './files-types.js'
import { wrapCapOk } from './wrap-cap.js'
import { isSvgPath } from './diff.js'
import { screenFailKeyOf, SCREEN_TIMEOUT_MS } from './screen-full.js'
import type { FilesRootMenu } from './repo-list.js'
import type { GitQueryResult } from './types.js'
import { useFileEdit } from './use-file-edit.js'
import { hasStashedUnsavedEdit, stashDraft } from './edit-store.js'
import { renderEditControls, useEditPreview } from './files-edit-ui.js'
import { editAvailability } from './edit-buffer.js'
import { controllerFor } from './registry.js'
import { matchesLineChangesHead, rememberFileHead, type FileHead } from './files-line-changes.js'

interface FilesTabProps {
  /** The tagged remote face for the browser's requests (`withRepo` wrapper). */
  readonly remote: GitPanelRemote
  /** The untagged panel remote the edit hook derives per-draft tagged faces
   * from; Panel's plain `remote`, not its tagged `filesRemote`. */
  readonly editBaseRemote: GitPanelRemote
  readonly sessionId: string
  /** Compact (single-column drill-in) layout for a narrow panel. */
  readonly compact: boolean
  /** Whether this Files surface is the visible tab; observed invalidation can wait. */
  readonly visible: boolean
  /** Stacked layout: a tall narrow right sidebar — tree above, preview below,
   * selection updates the preview in place (no drilling). */
  readonly stacked: boolean
  /** Work-tree generation (see Panel): a bump means a branch switch replaced the
   * files under the root, so the preserved browser state and the per-directory
   * cache are stale and must be dropped. */
  readonly worktreeGen: number
  /** The sample of the checkout the browser is rooted in; null when there is
   * none (non-git degrade) or the browser shows another root than the panel
   * follows — properties then skip the Git facts. */
  readonly snapshot: GitSnapshot | null
  /** Absolute browse root Panel resolved for the browser's selector; null
   * until the list (or the error's cwd) names it — the bar then shows only
   * the refresh control. */
  readonly browseRoot: string | null
  /** The browser's root selector (repo-select.ts); an edit draft is bound to
   * the one it was read under. */
  readonly rootKey: string
  /** The host's file-edit switch, from the latest sample (true when unknown). */
  readonly allowEdit: boolean
  /** The host's package-folding switch, from the latest sample (true when
   * unknown). A flip re-lists every open directory in place. */
  readonly compactPackages: boolean
  /** The host answers blame queries and the plugin setting is on. Off → no
   * blame is requested or shown, whatever the file. */
  readonly blame: boolean
  /** Bring a commit into view in the Git overview; with `path`, its change to
   * that file opens on top. */
  readonly onLocateCommit?: (commit: string, path?: string) => void
  /** Candidate roots for the address dropdown; null = not following (or no
   * second root) and the address keeps its click-to-copy behaviour. */
  readonly rootMenu?: FilesRootMenu | null
  /** Root a picked selector ('' = the project root), or null to resume
   * following the switched repository. */
  readonly onPickRoot?: (selector: string | null) => void
  readonly t: (key: GitKey, params?: Record<string, string | number>) => string
}

function isMarkdownPath(path: string): boolean { return /\.(?:md|markdown)$/i.test(path) }
function isHtmlPath(path: string): boolean { return /\.(?:html?|xhtml)$/i.test(path) }
/** Text files that offer a rendered view beside their source. */
function isRichPath(path: string): boolean { return isMarkdownPath(path) || isHtmlPath(path) }


/**
 * Preserved Files-tab state so a quick return (within the same ~1-minute
 * window the panel uses for its sub-tab) keeps the opened directories,
 * selection, and preview instead of resetting to the root. Keyed per session;
 * an entry older than the window is dropped on read.
 */
interface FilesState {
  readonly dirs: ReadonlyMap<string, Loaded>
  readonly open: ReadonlySet<string>
  readonly selected: string | null
  readonly file: FileState
  readonly previewRoot: string | null
  /** Last same-root HEAD, even if the panel no longer samples this browser root. */
  readonly fileHead: FileHead | undefined
  readonly renderMarkdown: boolean
  /** Source-view word wrap (default on); nowrap scrolls horizontally. */
  readonly wrap: boolean
  /** Compact drill pane ('tree' = list, 'preview' = open file); wide ignores it. */
  readonly pane: 'tree' | 'preview'
  /** The package-folding setting the listings were fetched under; restoring a
   * cache across a change would show labels the host no longer computes. */
  readonly compactPackages: boolean
  /** The blame column beside the line numbers of a source view. */
  readonly blameColumn: boolean
}
const FILES_STICKY_MS = 60_000
const filesCache = new Map<string, { state: FilesState; leftAt: number }>()
/** Pending eviction per session, so a parked entry never outlives its window. */
const filesEvict = new Map<string, ReturnType<typeof setTimeout>>()

function stashFilesState(sessionId: string, state: FilesState): void {
  // A mid-flight load can't resume after remount; persist it as idle so the
  // restore path re-selects and refetches the file. Only completed directories
  // can be restored; an open child without a reply must be opened again.
  const file: FileState = state.file.kind === 'loading' ? { kind: 'idle' } : state.file
  const dirs = new Map<string, Loaded>()
  for (const [path, loaded] of state.dirs) if (loaded.status === 'ready') dirs.set(path, loaded)
  filesCache.set(sessionId, { state: { ...state, file, dirs }, leftAt: Date.now() })
  // A parked entry holds the loaded document text (up to the read cap), so it
  // is dropped when the restore window closes — not whenever some tab happens
  // to mount again and notice the expiry.
  const pending = filesEvict.get(sessionId)
  if (pending !== undefined) clearTimeout(pending)
  filesEvict.set(sessionId, setTimeout(() => {
    filesEvict.delete(sessionId)
    const entry = filesCache.get(sessionId)
    // The browser state an unsaved draft sits in is never dropped by the
    // clock: only a save, a confirmed discard or a page reload ends it.
    if (entry !== undefined && !hasStashedUnsavedEdit(sessionId) && Date.now() - entry.leftAt >= FILES_STICKY_MS) filesCache.delete(sessionId)
  }, FILES_STICKY_MS + 1_000))
}

function restoreFilesState(sessionId: string, compactPackages: boolean, root: string | null, head: FilesListedRoot['head']): FilesState | null {
  const entry = filesCache.get(sessionId)
  if (entry === undefined) return null
  if (!hasStashedUnsavedEdit(sessionId) && Date.now() - entry.leftAt > FILES_STICKY_MS) { filesCache.delete(sessionId); return null }
  // The listings carry labels the host computed under one setting and rows of
  // one work tree, so a flip of the setting, a follow into another checkout or
  // a commit made while the tab was parked invalidates the tree. The selection
  // and the preview stay: a parked unsaved draft is only handed back to a mount
  // whose selection is its path, and dropping that would strand the draft.
  const rootListing = entry.state.dirs.get('')
  if (entry.state.compactPackages !== compactPackages || rootListing?.status !== 'ready' || !parkedTreeMatches(rootListing.origin, { root, head })) {
    const previousRoot = entry.state.previewRoot
    const clearPreview = root !== null && previousRoot !== null && previousRoot !== root && !hasStashedUnsavedEdit(sessionId)
    return { ...entry.state, dirs: new Map(), open: new Set(['']), compactPackages,
      ...(clearPreview ? { selected: null, file: { kind: 'idle' }, pane: 'tree', previewRoot: null } : {}),
    }
  }
  const dirs = new Map([...entry.state.dirs].filter(([, listing]) => listing.status === 'ready' && parkedTreeMatches(listing.origin, { root, head })))
  return { ...entry.state, dirs, open: new Set(['', ...[...entry.state.open].filter((path) => dirs.has(path))]) }
}

export function FilesTab({ remote, editBaseRemote, sessionId, compact, visible, stacked, worktreeGen, snapshot, browseRoot, rootKey, allowEdit, compactPackages, blame, onLocateCommit, rootMenu, onPickRoot, t }: FilesTabProps): JSX.Element {
  // The panel publishes its menu face through context; the tree renderer is a
  // plain function, so the binder is read here and passed down as a value.
  const menu = usePanelMenu()
  const bindMenu = menu?.row
  // Restore a recently-left state once (per mount); null when none/expired.
  const sampledHead = snapshot !== null && snapshot.root === browseRoot ? snapshot.head : undefined
  const restored = useRef<FilesState | null | undefined>(undefined)
  if (restored.current === undefined) restored.current = restoreFilesState(sessionId, compactPackages, browseRoot, sampledHead)
  const init = restored.current
  // Per-directory listing cache + expansion set, both keyed by relative path
  // ('' = root). The tree renders from these; expanding a dir fetches it once.
  const [dirs, setDirs] = useState<ReadonlyMap<string, Loaded>>(() => init?.dirs ?? new Map())
  const rootListing = dirs.get('')
  const listedRoot = rootListing?.status === 'ready' ? rootListing.origin : null
  const listedHead = listedRoot?.head
  const [open, setOpen] = useState<ReadonlySet<string>>(() => init?.open ?? new Set(['']))
  const [selected, setSelected] = useState<string | null>(() => init?.selected ?? null)
  const [file, setFile] = useState<FileState>(() => init?.file ?? { kind: 'idle' })
  // The preview's picture is a workspace file: its menu is the file row's
  // (absolute path included), bound through the same face. It binds the file the
  // body is actually rendering, not the selection: a read that has not landed
  // yet still shows the previous picture, and an edit draft shows the file being
  // edited — naming the selected path there would point "reveal" and "copy path"
  // at a file the pane is not showing. The entry's ignored flag gates the later
  // Git group; the tree computes it per entry.
  const shownPath = file.kind === 'idle' || file.kind === 'loading' ? null : file.path
  const previewMenu = useMemo<MenuTriggerHandlers | undefined>(() => {
    if (shownPath === null || menu === undefined) return undefined
    return menu.row(shownPath, MENU_KIND.file, entryIgnored(dirs, shownPath), { tabIndex: -1 })
  }, [menu, shownPath, dirs])
  // The preview bar describes the file that is actually on screen. A read in
  // flight blanks the body, so the bar keeps the last settled shape: taking its
  // controls from the loading state would unmount the mode switch and the
  // content actions for that frame. The path still follows the selection.
  const settled = useRef<FileState>(file)
  if (file.kind !== 'loading') settled.current = file
  const barFile = file.kind === 'loading' ? settled.current : file
  const [renderMarkdown, setRenderMarkdown] = useState(() => init?.renderMarkdown ?? true)
  const [wrap, setWrap] = useState(() => init?.wrap ?? true)
  // The blame column is a reading preference of this browser, like wrap.
  const [blameColumn, setBlameColumn] = useState(() => init?.blameColumn ?? false)
  useEffect(() => {
    // Switched off: nothing may be asked, shown or kept from before.
    if (blame) return
    clearFileBlameCache()
    setBlameColumn(false)
  }, [blame])
  // Copy feedback comes from the shared hook, so the toolbar's confirmation
  // expires on the same clock as the two diff-header paths (1.6 s) and a late
  // write for a file the user has left cannot repaint the next one.
  const pathCopy = useCopyFeedback(selected)
  const contentCopy = useCopyFeedback(selected)
  // The status bar's copy target: the root Panel resolved for the browser's
  // selector. Keyed on the path itself, so a switch repaints the bar without
  // carrying the old root's ✓.
  const rootCopy = useCopyFeedback(browseRoot)
  const [showProps, setShowProps] = useState(false)
  // The fullscreen reader restyles this tab's own preview in place instead of
  // rendering a second copy: a rendered HTML page keeps its document (a new
  // frame would re-run its scripts) and a code view keeps scroll and find state.
  const [fullscreen, setFullscreen] = useState(false)
  // Browser fullscreen of the reader card, tracked from the browser's own state.
  const [screenFull, setScreenFull] = useState(false)
  // Set to the notice key naming why the request could not take effect
  // (refused, policy-blocked, unsupported, or never answered): the toggle
  // then does nothing on its own, so the panel states the reason instead of
  // leaving a dead control silent.
  const [screenFail, setScreenFail] = useState<GitKey | null>(null)
  // Watchdog for a request the host never answers: cancelled when the
  // promise settles, when full screen is entered, and on unmount.
  const screenTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const fsCardRef = useRef<HTMLDivElement | null>(null)
  const fsCloseRef = useRef<HTMLButtonElement | null>(null)
  const fsTriggerRef = useRef<HTMLButtonElement | null>(null)
  // Compact drill-in: 'tree' lists the working tree, 'preview' shows the file.
  // Ignored by the wide layout (tree + preview side by side).
  const [pane, setPane] = useState<'tree' | 'preview'>(() => init?.pane ?? 'tree')
  // Manual refresh from the status bar's refresh button: re-lists the open
  // directories and re-reads the selected file. `refreshFlight` keeps one
  // refresh at a time (the button is disabled while it runs). `dirGen` drops
  // every listing a branch switch made stale; `dirSeq` keeps the newest request
  // per directory, so an older listing that lands last cannot overwrite a
  // refresh that already arrived.
  const [refreshing, setRefreshing] = useState(false)
  const refreshFlight = useRef(false)
  const dirGen = useRef(0)
  const dirSeq = useRef(new Map<string, number>())
  // A matching sample known before the request can date a listing, but can
  // never prove where the host actually read it from.
  const filesSample = useRef(snapshot)
  filesSample.current = snapshot
  const treeScope = useRef<{ readonly key: string; readonly gen: number; readonly root: string | null; readonly head: FilesListedRoot['head']; readonly sampled: boolean; readonly packages: boolean; readonly load: (path: string, force?: boolean) => Promise<void> } | null>(null)
  // Instance-scoped ids for the official source/render SegmentedControl: its
  // tabs name `<id>-<value>-panel`, so compact keeps one panel per mode.
  const modeId = useId()
  const markdownLabels = useMemo(() => ({ code: { copyLabel: t('files.copy'), copiedLabel: t('files.copied') }, footnotes: t('files.footnotes') }), [t])
  // Official local-image contract: rendered Markdown resolves relative image
  // destinations beside the document through the authenticated api/file
  // route. Identity stays stable per loaded file so MarkdownText's parse is
  // not repeated on unrelated re-renders (find, toolbar state).
  const pathImages = useMemo(
    () => file.kind === 'text' && file.absolutePath !== undefined ? createPathImages(document.baseURI, file.absolutePath) : undefined,
    [file],
  )
  // The rendered-Markdown document (mermaid split + kbd rewrite) derives from
  // the file content, so it is computed once per loaded file. Unrelated
  // re-renders (find input, column drag, toolbar, snapshot ticks) reuse the
  // same segment identities instead of re-splitting the whole text per frame.
  const markdownSegments = useMemo<MermaidSegment[] | undefined>(() => {
    if (file.kind !== 'text') return undefined
    return splitMermaidSegments(file.content).map((segment) => segment.kind === 'mermaid'
      ? segment
      : { kind: 'markdown' as const, text: markdownKbdToCode(segment.text) })
  }, [file])
  const fileSeq = useRef(0)
  const fileScope = useRef({ rootKey, worktreeGen, browseRoot, remote })
  fileScope.current = { rootKey, worktreeGen, browseRoot, remote }
  const parkedRoot = useRef(init?.previewRoot ?? null)
  const parkedUnverified = parkedRoot.current !== null && parkedRoot.current !== browseRoot
  const foregroundRead = useRef<number | null>(null)
  const lastBackgroundRead = useRef<{ path: string; head: typeof sampledHead } | null>(null)
  const canRefreshLineMarks = useRef(false)
  const fileHead = useRef(init?.fileHead)
  fileHead.current = rememberFileHead(fileHead.current, browseRoot, sampledHead)
  const knownHead = fileHead.current?.root === browseRoot ? fileHead.current.head : undefined

  // Read bytes and their decorations together. Preserve the preview while a
  // refresh runs; a background decoration refresh must not blank valid text.
  const loadFile = useCallback((path: string, clear: boolean, background = false): Promise<void> => {
    const scope = fileScope.current
    parkedRoot.current = null
    const seq = ++fileSeq.current
    const head = fileHead.current?.root === scope.browseRoot ? fileHead.current.head : undefined
    if (background) lastBackgroundRead.current = { path, head }
    else {
      foregroundRead.current = seq
      lastBackgroundRead.current = null
    }
    const current = (): boolean => seq === fileSeq.current && fileScope.current.rootKey === scope.rootKey
      && fileScope.current.worktreeGen === scope.worktreeGen && (scope.browseRoot === null || fileScope.current.browseRoot === scope.browseRoot)
    const fail = (code?: string): void => {
      if (!background || clear) setFile({ kind: 'error', path, ...(code === undefined ? {} : { code }) })
    }
    if (clear) setFile({ kind: 'loading', path })
    const release = () => { if (foregroundRead.current === seq) foregroundRead.current = null }
    return scope.remote.query({ sessionId, query: { kind: 'file-content', path, includeLineChanges: true, ...(scope.browseRoot === null ? {} : { expectedRoot: scope.browseRoot }) } }).then((res) => {
      release()
      if (!current()) return
      if (background && !canRefreshLineMarks.current) {
        // Returning to source can try again. Do not replace the file object
        // underneath a rendered, possibly stateful HTML preview.
        lastBackgroundRead.current = null
        return
      }
      const fc = queryAs(res, 'file-content')
      if (fc === null) { fail(res.ok ? undefined : res.error.code); return }
      const root = fileScope.current.browseRoot
      if (fc.path !== path || (root !== null && fc.root !== undefined && fc.root !== root)) { fail('invalid-repo'); return }
      setFile(fileStateOf(path, fc, head))
    }).catch(() => {
      release()
      if (!current()) return
      fail()
    })
  }, [sessionId])

  // A write returns the new bytes immediately but omits comparison metadata.
  // Reuse the ordinary visible-file read if the saved file remains selected.
  const onSaved = useCallback((fc: Extract<GitQueryResult, { kind: 'file-content' }>, written: boolean) => {
    fileSeq.current += 1
    foregroundRead.current = null
    lastBackgroundRead.current = null
    // A conflict reload is dispatched by the editor; the current HEAD here
    // may already have moved. Don't stamp an unavailable reply at settle time.
    const next = fileStateOf(fc.path, fc)
    const root = fc.root ?? fileScope.current.browseRoot
    setFile(written && next.kind === 'text' && next.lineComparison === undefined && root !== null
      ? { ...next, lineComparison: { kind: 'saved', root } } : next)
  }, [])
  const onWritten = useCallback(() => { void controllerFor(sessionId).refresh() }, [sessionId])
  // The selection under a detached draft belongs to the root the browser
  // left: once the draft ends (saved or discarded), it goes too.
  const onDetachedEnd = useCallback(() => {
    fileSeq.current += 1
    foregroundRead.current = null
    lastBackgroundRead.current = null
    setSelected(null)
    setFile({ kind: 'idle' })
    setPane('tree')
  }, [])
  const fileEdit = useFileEdit({
    remote: editBaseRemote, sessionId, file, rootKey, rootPath: browseRoot, allowEdit,
    restoreSelected: init?.selected ?? null, onSaved, onWritten, onDetachedEnd, t,
  })
  // Edit mode follows the draft, not the latest read: a refresh that finds the
  // file gone keeps the draft on screen (its save then reports the loss).
  const editing = fileEdit.draft !== null && fileEdit.draft.path === selected
  const editPreview = useEditPreview(editing)
  const { guard: guardEdit, drop: dropEdit, detached: editDetached } = fileEdit
  const editDirtyRef = useRef(fileEdit.dirty)
  editDirtyRef.current = fileEdit.dirty

  // The rendered HTML preview: packing, the blob: URL, the heavy-document
  // question, the stopped render and the static hint all live in the hook.
  const htmlPreview = useHtmlPreview({
    file: !parkedUnverified && file.kind === 'text' && isHtmlPath(file.path) ? file : null,
    renderMarkdown,
    onRenderChange: setRenderMarkdown,
    remote,
    sessionId,
    t,
  })
  // The selection callback depends on this one stable action, not on the whole
  // result object, which is rebuilt on every render.
  const resetHtmlPreview = htmlPreview.resetForSelection

  // Browser fullscreen belongs to the browser: the system UI or Esc can leave
  // it, so the button mirrors `fullscreenchange` instead of a local flag. Only
  // this card counts — another element going full screen is not our state.
  useEffect(() => {
    const sync = (): void => {
      const own = document.fullscreenElement === fsCardRef.current
      setScreenFull(own)
      // A granted request (or any later state where the card owns the screen)
      // retires the failure notice.
      if (own) setScreenFail(null)
    }
    document.addEventListener('fullscreenchange', sync)
    return () => {
      document.removeEventListener('fullscreenchange', sync)
      if (screenTimer.current !== null) { clearTimeout(screenTimer.current); screenTimer.current = null }
    }
  }, [])
  const closeFullscreen = useCallback(() => {
    if (document.fullscreenElement !== null && document.fullscreenElement === fsCardRef.current) {
      void document.exitFullscreen().catch(() => undefined)
    }
    setScreenFail(null)
    setFullscreen(false)
  }, [])
  const toggleScreenFull = useCallback(() => {
    const card = fsCardRef.current
    if (card === null) return
    if (document.fullscreenElement === card) { void document.exitFullscreen().catch(() => undefined); return }
    // Every way this request can fail must leave a visible reason instead of
    // a dead control: a host that denies fullscreen rejects the promise
    // (Chrome reports a Permissions-Policy lockout as a TypeError), an engine
    // without the API throws synchronously, and a host that never settles
    // the promise is caught by the watchdog below.
    const clearTimer = (): void => {
      if (screenTimer.current !== null) { clearTimeout(screenTimer.current); screenTimer.current = null }
    }
    clearTimer()
    setScreenFail(null)
    if (typeof card.requestFullscreen !== 'function') { setScreenFail('files.screenFullUnsupported'); return }
    screenTimer.current = setTimeout(() => {
      screenTimer.current = null
      if (document.fullscreenElement !== card) setScreenFail('files.screenFullNoResponse')
    }, SCREEN_TIMEOUT_MS)
    try {
      void card.requestFullscreen().then(() => {
        clearTimer()
        // The spec resolves only after fullscreenElement is set; a host that
        // resolves without entering is reported like a silent one.
        if (document.fullscreenElement !== card) setScreenFail('files.screenFullNoResponse')
      }, (error: unknown) => {
        clearTimer()
        setScreenFail(screenFailKeyOf(error))
      })
    } catch {
      clearTimer()
      setScreenFail('files.screenFullUnsupported')
    }
  }, [])

  const leftCol = useResizableColumn({ storageKey: 'gp.files.left', initial: 300, min: 180, reserve: 220, edge: 'end', resetTitle: t('resizer.resetWidth') })
  // Stacked only reads it here (hooks run unconditionally); the shared split
  // keeps this tab's bands aligned with the overview and changes tabs.
  const split = useStackedSplit(t('resizer.resetHeight'))

  // Listing of one directory. `force` re-reads a directory that is already
  // listed, keeping its current entries mounted until the new listing lands;
  // the normal path only starts a listing that is missing or failed. A
  // response from before a branch switch is dropped by `dirGen`; a response
  // superseded by a newer request for the same directory is dropped by
  // `dirSeq`, whichever order they arrive in.
  const loadDir = useCallback((path: string, force = false): Promise<void> => {
    const gen = dirGen.current
    const sample = filesSample.current
    const scope = treeScope.current
    const seq = (dirSeq.current.get(path) ?? 0) + 1
    dirSeq.current.set(path, seq)
    const current = (): boolean => gen === dirGen.current && dirSeq.current.get(path) === seq
    setDirs((prev) => {
      const cur = prev.get(path)
      if (cur !== undefined && (force ? cur.status === 'ready' : cur.status !== 'error')) return prev
      const next = new Map(prev)
      next.set(path, { status: 'loading' })
      return next
    })
    return remote.query({ sessionId, query: { kind: 'dir-list', path, ...(compactPackages ? { packages: true as const } : {}) } }).then((res) => {
      if (!current()) return
      const dl = queryAs(res, 'dir-list')
      const root = dl?.root ?? null
      // An independent browse root may temporarily lose its sample while the
      // panel looks elsewhere. Keep its last known HEAD; if a later sample
      // contradicts it, the scope effect invalidates all of these listings.
      const head = sample !== null && sample.root === root ? sample.head
        : root !== null && scope?.key === rootKey && scope.gen === worktreeGen && scope.root === root ? scope.head : undefined
      setDirs((prev) => {
        const next = new Map(prev)
        next.set(path, dl === null ? { status: 'error' } : {
          status: 'ready', entries: dl.entries, truncated: dl.truncated,
          origin: { key: rootKey, gen: worktreeGen, root, head },
        })
        return next
      })
    }).catch(() => {
      if (!current()) return
      setDirs((prev) => { const next = new Map(prev); next.set(path, { status: 'error' }); return next })
    })
  }, [remote, sessionId, compactPackages, rootKey, worktreeGen])

  // Re-list on one scope transition, regardless of whether it was a selector
  // pick, the host resolving the same selector elsewhere, a changed HEAD, or
  // a change in the host's package projection. Don't forget a known HEAD
  // just because the panel temporarily stops sampling this browser root.
  const pendingRootList = useRef(false)
  useEffect(() => {
    const previous = treeScope.current
    const parkedMoved = browseRoot !== null && parkedRoot.current !== null && parkedRoot.current !== browseRoot
    if (browseRoot !== null) parkedRoot.current = null
    const switched = previous !== null && (previous.key !== rootKey || previous.gen !== worktreeGen)
    const knownRoot = browseRoot ?? (switched ? null : previous?.root ?? null)
    const rootChanged = previous !== null && previous.root !== knownRoot
    const sampled = sampledHead !== undefined
    const head = !sampled && !switched && !rootChanged ? previous?.head : sampledHead
    const needsStamp = sampled && previous?.sampled === false && listedHead !== sampledHead
    const reset = previous !== null && (switched || rootChanged || previous.head !== head || needsStamp || previous.packages !== compactPackages)
    treeScope.current = { key: rootKey, gen: worktreeGen, root: knownRoot, head, sampled, packages: compactPackages, load: loadDir }
    if (reset) {
      dirGen.current += 1
      dirSeq.current.clear()
      filesCache.delete(sessionId)
      setDirs(new Map())
      setOpen(new Set(['']))
    }
    if (previous === null || previous.load !== loadDir || reset) pendingRootList.current = true
    // Explicit switches already re-list on the hidden Files tab. New
    // snapshot-driven reads can wait for the tab to become visible again.
    if (pendingRootList.current && (visible || switched)) {
      pendingRootList.current = false
      void loadDir('')
    }
    // Preserve the same-root preview across an observed HEAD or package change.
    // A draft remains attached to its original version even across root changes.
    if (!(parkedMoved || switched || (rootChanged && previous?.root != null))) return
    fileSeq.current += 1
    foregroundRead.current = null
    lastBackgroundRead.current = null
    if (editDirtyRef.current) return
    dropEdit()
    setSelected(null)
    setFile({ kind: 'idle' })
    setPane('tree')
  }, [rootKey, worktreeGen, browseRoot, sampledHead, listedHead, compactPackages, sessionId, loadDir, dropEdit, visible])

  const toggleDir = useCallback((path: string) => {
    const willOpen = !open.has(path)
    setOpen((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
    // Fetch outside the updater: a state updater must stay pure (React may run
    // it twice), and a directory without a *usable* listing — never loaded, or
    // restored in its error state — needs a read either way.
    if (willOpen && dirs.get(path)?.status !== 'ready') void loadDir(path)
  }, [open, dirs, loadDir])

  // Bumped on every open — including a second click on the same path — so the
  // preview can tell "this document was opened again" from "same document, one
  // more render" (the Markdown outline comes back on a re-open).
  const [openSeq, setOpenSeq] = useState(0)
  // The open whose outline the reader closed, if any. Storing the sequence
  // rather than a flag is what makes re-opening (or opening another file)
  // restore it for free, and keeps the choice across a remount of the preview
  // (the source/render switch unmounts it).
  const [tocClosedAt, setTocClosedAt] = useState<number | null>(null)
  const openFile = useCallback((path: string) => {
    setSelected(path)
    setOpenSeq((n) => n + 1)
    if (compact) setPane('preview')
    // Rendered view is the default for Markdown; HTML defaults to source so a
    // page never auto-executes on selection — the user opts into the preview.
    setRenderMarkdown(!isHtmlPath(path))
    setShowProps(false)
    // A stopped render and a declined heavy document belong to the file that
    // was loaded: any selection, including the same path again, starts from a
    // clean slate.
    resetHtmlPreview()
    void loadFile(path, true)
  }, [compact, loadFile, resetHtmlPreview])
  // Picking another file leaves the draft only once that is safe (a confirm
  // when it is unsaved); picking the file being edited again just shows it.
  const editingPath = fileEdit.draft?.path ?? null
  const selectFile = useCallback((path: string) => {
    if (path === editingPath) { if (compact) setPane('preview'); return }
    guardEdit(() => openFile(path))
  }, [editingPath, compact, guardEdit, openFile])

  // Manual refresh (the tree's top-right button): re-list every expanded
  // directory and re-read the selected file, so an edit made outside the panel
  // (a checkout in a terminal, an editor save) shows up without leaving the
  // tab. Update the decorations through the same controller, but only if its
  // snapshot is about this browser root. Collapsed listings are dropped and
  // read again on the next expand.
  const canRefreshStatus = snapshot !== null && snapshot.root === browseRoot
  const refresh = useCallback((): void => {
    if (refreshFlight.current) return
    refreshFlight.current = true
    setRefreshing(true)
    const openDirs = open
    setDirs((prev) => new Map([...prev].filter(([path]) => openDirs.has(path))))
    const pending: Array<Promise<void>> = [...openDirs].map((path) => loadDir(path, true))
    if (canRefreshStatus) pending.push(controllerFor(sessionId).refresh())
    // A detached draft's file lives under the root the browser left: reading
    // the same path here would load another file under it.
    if (selected !== null && !editDetached && !parkedUnverified) pending.push(loadFile(selected, false))
    const settle = (): void => {
      refreshFlight.current = false
      setRefreshing(false)
    }
    void Promise.all(pending).then(settle, settle)
  }, [open, selected, editDetached, parkedUnverified, loadDir, loadFile, canRefreshStatus, sessionId])

  // Persist the browsing state when the panel unmounts (view-tab switch or
  // session change) so a quick return restores it; a ref carries the latest
  // values into the unmount-only cleanup.
  const comparison = file.kind === 'text' || file.kind === 'image' ? file.lineComparison : undefined
  const previewRoot = comparison?.root ?? (file.kind === 'text' ? file.root : undefined) ?? (parkedRoot.current ?? browseRoot)
  const liveRef = useRef<FilesState>({ dirs, open, selected, file, previewRoot, fileHead: fileHead.current, renderMarkdown, wrap, pane, compactPackages, blameColumn })
  liveRef.current = { dirs, open, selected, file, previewRoot, fileHead: fileHead.current, renderMarkdown, wrap, pane, compactPackages, blameColumn }
  const editSnapshot = fileEdit.snapshot
  useEffect(() => () => {
    stashDraft(sessionId, editSnapshot())
    stashFilesState(sessionId, liveRef.current)
  }, [sessionId, editSnapshot])

  // A restored selection whose preview was still loading at unmount comes back
  // as idle; refetch it once on mount so the preview isn't left blank.
  const rehydrated = useRef(false)
  useEffect(() => {
    if (rehydrated.current || !visible || editDetached || parkedUnverified) return
    rehydrated.current = true
    if (init !== null && selected === init.selected && init.selected !== null && file.kind === 'idle') openFile(init.selected)
  }, [init, selected, file.kind, openFile, visible, editDetached, parkedUnverified])

  const knownFileScope = treeScope.current
  const sameFileScope = knownFileScope === null || (knownFileScope.key === rootKey && knownFileScope.gen === worktreeGen)
  const comparisonForRoot = sameFileScope && comparison?.root === browseRoot ? comparison : undefined
  const oldLineChanges = comparisonForRoot?.kind === 'available' && knownHead !== undefined
    && !matchesLineChangesHead(comparisonForRoot.head, knownHead)
  const refreshComparison = comparisonForRoot?.kind === 'saved' || oldLineChanges || (
    comparisonForRoot?.kind === 'unavailable' && knownHead !== undefined && knownHead !== comparisonForRoot.attemptedHead)
  const canRefresh = visible && !parkedUnverified && (!compact || stacked || pane === 'preview') && !editing && !editDetached && selected !== null
    && (file.kind === 'text' ? file.path === selected && (!renderMarkdown || !isRichPath(file.path))
      : file.kind === 'image' && file.path === selected && file.content !== undefined && !renderMarkdown)
  canRefreshLineMarks.current = canRefresh
  // Opening and manual refresh already read the marks. Only retake a known
  // comparison after a confirmed same-root HEAD change, and never retry the
  // same HEAD automatically if the host still can't return a comparison.
  useEffect(() => {
    if (!canRefresh || selected === null || !refreshComparison || foregroundRead.current !== null) return
    const last = lastBackgroundRead.current
    if (last?.path !== selected || last.head !== knownHead) {
      void loadFile(selected, false, true)
    }
  }, [canRefresh, selected, file, refreshComparison, knownHead, loadFile])
  const shownLineChanges = !editing && !oldLineChanges && comparisonForRoot?.kind === 'available' ? comparisonForRoot.changes : undefined

  const alignedSnapshot = filesStatusSnapshot(listedRoot, { key: rootKey, gen: worktreeGen }, snapshot, browseRoot)
  // A capped list, or one that names a directory instead of the files under
  // it, leaves rows unmarked without proving them unchanged, so the tree says
  // so while the sample is incomplete.
  const dismissedNotices = useDismissedNotices()
  const partialStatusNotice = t('files.gitStatusPartial')
  const changes = alignedSnapshot?.changes
  const aliases = alignedSnapshot?.worktreePathAliases
  const gitStatus = useMemo(() => changes === undefined ? null : indexFilesGitStatus(changes, aliases), [changes, aliases])
  const statusRoot = alignedSnapshot?.root
  const statusHead = alignedSnapshot?.head
  const treeRows = useMemo(
    () => renderTree('', 0, { dirs, open, selected, toggleDir, selectFile, gitStatus, statusRoot, statusHead, t, ...(bindMenu === undefined ? {} : { bindMenu }) }),
    [dirs, open, selected, toggleDir, selectFile, gitStatus, statusRoot, statusHead, t, bindMenu],
  )

  // Both copy actions go through the platform helper (inside useCopyFeedback):
  // its async Clipboard path is unavailable on a remote plain-HTTP origin
  // (non-secure context, no `navigator.clipboard`), where it falls back to
  // `execCommand('copy')`.
  // Re-checked at click time: only a loaded text document, or an SVG whose
  // markup came with the picture, may reach the clipboard — never a binary or
  // oversized body, and never a content-less image.
  const copyContent = (): void => {
    // Both copyable shapes carry their body in `content` (a text file's own, or
    // the markup that rides beside an SVG picture).
    const body = file.kind === 'text' || file.kind === 'image' ? file.content : undefined
    if (body === undefined || !canCopyContent(file)) return
    contentCopy.copy(body)
  }

  // Properties dialog input: the loaded preview already carries path/size/
  // mtime/lines; the ignored flag comes from the parent dir's listing entry.
  const propsInput: FilePropsInput | null = (() => {
    if (selected === null) return null
    if (file.kind !== 'text' && file.kind !== 'image' && file.kind !== 'binary' && file.kind !== 'tooLarge') return null
    const slash = selected.lastIndexOf('/')
    const parent = slash < 0 ? '' : selected.slice(0, slash)
    const name = slash < 0 ? selected : selected.slice(slash + 1)
    const parentListing = dirs.get(parent)
    const entry: DirEntry | undefined = parentListing?.status === 'ready'
      ? parentListing.entries.find((e) => !e.dir && e.name === name)
      : undefined
    return {
      path: selected,
      kind: file.kind,
      ...(file.size !== undefined ? { size: file.size } : {}),
      ...(file.mtimeMs !== undefined ? { mtimeMs: file.mtimeMs } : {}),
      ...(file.kind === 'text' ? { lines: file.lines } : {}),
      ...(file.kind === 'image' ? { dataUrl: file.dataUrl } : {}),
      ignored: entry?.ignored === true,
    }
  })()

  // The reader card is this same preview element with a dialog role: the body
  // stays mounted in place, so nothing is re-rendered or reloaded. Everything
  // beside the card is made inert while it is open, so `aria-modal` is true.
  const fsActive = fullscreen && selected !== null && file.kind === 'text'
  // A reused button must stop describing the previous document/view without
  // remounting its anchor (the reader's editor and HTML frame stay in place).
  const tipResetKey = JSON.stringify([rootKey, selected, openSeq, editing, renderMarkdown, editPreview.text !== null, fsActive])
  // What a source view needs to show blame for the file on screen. Every
  // source view of a host that offers blame gets this (with `enabled: false`
  // for a file there is no blame to get): whether the frame around the code
  // view exists must not depend on the file, or a file gaining or losing its
  // blame — after a save, or once it is added to Git — would remount the code
  // and lose its scroll position and find state.
  // The answer is filed under the checkout's root and HEAD as well as the
  // text: the same lines blame differently once a commit claims them. Without
  // a known HEAD (another root than the panel follows) answers are still
  // shown, just never reused for a later look at the file.
  // Blame needs the text's identity from the host and a file Git knows. A file
  // that cannot be blamed keeps a disabled button with the reason: hiding it
  // would leave no way to tell why hovering a line shows nothing.
  const blameUntracked = gitStatus?.files.get(selected ?? '') === 'untracked'
  const blameTooLarge = file.kind === 'text' && file.lines > BLAME_MAX_LINES
  const blameText = file.kind === 'text' || (file.kind === 'image' && file.content !== undefined) ? file.contentSha256 : undefined
  const blameOn = blameText !== undefined && !blameUntracked && !blameTooLarge
  const blameScope = knownHead !== undefined && browseRoot !== null ? JSON.stringify([browseRoot, knownHead]) : undefined
  const blameSource = useMemo<BlameSourceViewProps | null>(() => blame ? {
    remote, sessionId, contentSha256: blameText, root: browseRoot, scope: blameScope, enabled: blameOn,
    column: blameColumn, onColumnChange: setBlameColumn,
    onStale: () => { if (selected !== null && !parkedUnverified) void loadFile(selected, false, true) },
    onOpenDiff: (commit, path) => onLocateCommit?.(commit, path),
    onLocate: (commit) => onLocateCommit?.(commit),
  } : null, [blame, blameOn, blameText, blameScope, browseRoot, remote, sessionId, blameColumn, selected, parkedUnverified, loadFile, onLocateCommit])

  // The refresh control sits in the tree column's status bar, above the
  // scrolling entries: same re-list/re-read behaviour, one refresh at a time
  // via `refreshFlight`, busy state on the button itself.
  const refreshButton = h(ShortTip, { key: 'refresh', className: 'gp-files__refresh-slot', resetKey: tipResetKey, label: t('files.refresh'), children: h('button', {
    type: 'button', className: `gp-files__refresh${refreshing ? ' gp-files__refresh--busy' : ''}`,
    'aria-label': t('files.refresh'),
    'aria-busy': refreshing, disabled: refreshing,
    onClick: () => refresh(),
  }, h(RefreshIcon, { size: 14 })) })

  // A second candidate root gives the address a list instead of copy: it opens
  // under the bar, closes on an outside press or Escape, and offers the
  // follow state, the project root, every checkout, and a copy entry. The
  // config default decides nothing here — the list is the session's override.
  const [rootMenuOpen, setRootMenuOpen] = useState(false)
  const rootMenuRef = useRef<HTMLDivElement | null>(null)
  // The list does not need a resolved root: it is how the session gets one.
  const menuable = rootMenu !== undefined && rootMenu !== null
  useEffect(() => { if (!menuable) setRootMenuOpen(false) }, [menuable])
  useEffect(() => {
    if (!rootMenuOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      const el = rootMenuRef.current
      if (el !== null && !el.contains(event.target as Node)) setRootMenuOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => { if (event.key === 'Escape') setRootMenuOpen(false) }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [rootMenuOpen])

  const rootMenuNode = !menuable || !rootMenuOpen || rootMenu === null || rootMenu === undefined
    ? null
    : h('div', { key: 'rootmenu', ref: rootMenuRef, className: 'gp-files__rootmenu', role: 'listbox', 'aria-label': t('files.rootMenuLabel') }, [
      h('button', {
        key: 'follow', type: 'button', role: 'option', 'aria-selected': rootMenu.followActive,
        className: `gp-files__rootmenu__item${rootMenu.followActive ? ' gp-files__rootmenu__item--active' : ''}`,
        onClick: () => { setRootMenuOpen(false); guardEdit(() => onPickRoot?.(null)) },
      }, [
        h('span', { key: 'i', className: 'gp-files__rootmenu__icon' }, h(SyncIcon, { size: 13 })),
        h('span', { key: 'n', className: 'gp-files__rootmenu__name' }, t('files.rootFollowGit')),
      ]),
      ...rootMenu.rows.map((row) => h('button', {
        key: row.selector === '' ? 'project' : `repo:${row.selector}`,
        type: 'button', role: 'option', 'aria-selected': row.active,
        ...(row.disabled !== undefined ? { 'aria-disabled': true as const } : {}),
        className: `gp-files__rootmenu__item${row.active ? ' gp-files__rootmenu__item--active' : ''}${row.disabled !== undefined ? ' gp-files__rootmenu__item--disabled' : ''}`,
        onClick: () => {
          if (row.disabled !== undefined) return
          setRootMenuOpen(false)
          guardEdit(() => onPickRoot?.(row.selector))
        },
      }, [
        h('span', { key: 'i', className: 'gp-files__rootmenu__icon' }, row.kind === 'project' ? h(FolderIcon, { size: 13 }) : h(RepoIcon, { size: 13 })),
        h('span', { key: 't', className: 'gp-files__rootmenu__text' }, [
          h('span', { key: 'n', className: 'gp-files__rootmenu__name' }, row.kind === 'project' ? t('files.rootProject') : row.name),
          h('span', {
            key: 'p',
            className: row.kind === 'project' ? 'gp-files__rootmenu__path gp-files__rootmenu__path--abs' : 'gp-files__rootmenu__path',
          }, row.kind === 'project' ? rtlPathText(row.root) : row.path),
        ]),
      ])),
      browseRoot === null ? null : h('button', {
        key: 'copy', type: 'button', className: 'gp-files__rootmenu__item gp-files__rootmenu__copy',
        onClick: () => { setRootMenuOpen(false); rootCopy.copy(browseRoot) },
      }, [
        rootCopy.feedback === 'copied' ? h(CheckIcon, { key: 'ok', size: 13 }) : h(CopyIcon, { key: 'i', size: 13 }),
        h('span', { key: 'n', className: 'gp-files__rootmenu__name' },
          rootCopy.feedback === 'copied' ? t('files.rootCopied') : t('files.copyRootMenu')),
      ]),
    ])

  // The tree column's own header row: the absolute browse root on the left —
  // click to copy, or (with a second candidate root) to open the candidate-root
  // list — the refresh control on the right. It belongs to the directory tree
  // column only and it is where the degrade (no snapshot at all) names where
  // the browser is rooted. The tree wrap carries the reader's inert state.
  const statusBar = h('div', {
    key: 'status', className: 'gp-files__statusbar',
  }, [
    browseRoot === null && !menuable
      ? null
      : h(InfoTip, {
        key: 'root', className: 'gp-info-tip-anchor--grow', disabled: rootMenuOpen,
        content: (browseRoot === null ? [] : [browseRoot]).concat(rootCopy.feedback === 'copied'
          ? t('files.rootCopied') : menuable ? t('files.chooseRoot') : t('files.copyRoot')).join('\n'),
        children: h('button', {
          key: 'root', type: 'button',
          className: `gp-files__status-path${rootCopy.feedback === 'copied' ? ' gp-files__status-path--copied' : ''}${menuable && rootMenuOpen ? ' gp-files__status-path--open' : ''}`,
          ...(menuable
            ? { 'aria-haspopup': 'listbox' as const, 'aria-expanded': rootMenuOpen, 'aria-label': t('files.chooseRoot') }
            : { 'aria-label': rootCopy.feedback === 'copied' ? t('files.rootCopied') : t('files.copyRoot') }),
          // The information card carries the full path; the visible text elides
          // from the left, slash included.
          onClick: () => {
            if (menuable) setRootMenuOpen((open) => !open)
            else if (browseRoot !== null) rootCopy.copy(browseRoot)
          },
        }, [
          h('code', { key: 'p', className: 'gp-files__status-code' }, [
            h('span', { key: 'body', className: 'gp-files__status-body' }, browseRoot === null ? t('files.chooseRoot') : rtlPathText(browseRoot)),
          ]),
          menuable
            ? h(ChevronIcon, { key: 'chev', size: 12, open: rootMenuOpen })
            : rootCopy.feedback === 'copied'
              ? h(CheckIcon, { key: 'ok', size: 12 })
              : h(CopyIcon, { key: 'i', size: 12 }),
          h('span', { key: 'live', className: 'gp-copy-live', 'aria-live': 'polite' },
            rootCopy.feedback === 'copied' ? t('files.rootCopied') : ''),
        ]),
      }),
    rootMenuNode,
    refreshButton,
  ])

  // The entry rows share the panel's travelling fill (see row-slider.tsx); the
  // tree is rebuilt on every fold and every directory load, hence the deps.
  const treeSlider = useRowSlider({ activeSelector: '.gp-files__entry.gp-tree-row--active', deps: [selected, treeRows] })
  const treeBlock = h('div', {
    key: 'left', className: 'gp-files__tree-wrap',
    // Stacked takes the shared top/bottom split; only the wide row layout
    // needs the drag-resized horizontal basis.
    style: stacked ? { flex: `0 0 ${split.pct}%` } : compact ? undefined : { flex: `0 0 ${leftCol.width}px` },
    ...inertAttr(fsActive),
  }, [
    // The header leads in DOM order (keyboard users reach it before the entry
    // rows) and sits outside the scrolling child, so it stays put.
    statusBar,
    (alignedSnapshot?.truncated === true || alignedSnapshot?.untrackedCollapsed === true || gitStatus?.partial === true)
      && !dismissedNotices.isDismissed(partialStatusNotice)
      ? h(NoticeBar, { key: 'partial-status', status: true, text: partialStatusNotice, closeLabel: t('common.close'), onClose: () => dismissedNotices.dismiss(partialStatusNotice) })
      : null,
    h('div', { key: 'tree', className: 'gp-files__tree', ref: treeSlider.ref }, [treeSlider.slider, treeRows]),
  ])

  const richPreview = barFile.kind === 'text' && isRichPath(barFile.path)
  // An SVG is a picture and also markup, so it renders by default and offers a
  // source face — the same split the diff view uses for these files.
  const svgSource = barFile.kind === 'image' && barFile.content !== undefined && isSvgPath(barFile.path)
  const modeSwitchable = richPreview || svgSource
  // One definition per toolbar control; the compact and wide bars compose the
  // same nodes so a new mode / action cannot land on only one layout. The edit
  // entry keeps the shape of the settled file too; its click already no-ops
  // while the next read is in flight (start() rejects a non-text file).
  const barAvailability = allowEdit ? editAvailability(barFile) : { state: 'hidden' as const }
  const isMarkdownEdit = editing && fileEdit.draft !== null && isMarkdownPath(fileEdit.draft.path)
  const { editButton, editActions, editWrapButton, editModeSeg } = renderEditControls({
    fileEdit, editing, markdown: isMarkdownEdit, preview: editPreview, availability: barAvailability,
    wrap, toggleWrap: () => setWrap((w) => !w), tipResetKey, modeId, t,
  })
  const modeSeg = editing
    ? editModeSeg
    : modeSwitchable
    ? h(SegmentedControl, {
      key: 'mode',
      className: 'gp-files__mode-seg',
      id: modeId,
      label: t('files.previewMode'),
      value: renderMarkdown ? 'render' : 'source',
      options: [
        { value: 'source', label: t('files.source') },
        { value: 'render', label: t('files.render') },
      ],
      // Switching back to the rendered view retries a render the user stopped:
      // the frame was unmounted, so a new one starts from scratch.
      onChange: (next: string) => htmlPreview.changeView(next === 'render'),
    })
    : null
  // The click guards keep a press that lands mid-read from opening the reader
  // (or flipping script permission) for a file that is not on screen yet.
  const fullscreenButton = barFile.kind === 'text'
    ? h(ShortTip, { key: 'full', resetKey: tipResetKey, label: t('files.fullscreen'), children: h('button', {
      ref: fsTriggerRef, type: 'button', className: 'gp-files__props',
      'aria-label': t('files.fullscreen'),
      onClick: () => { if (file.kind === 'text') setFullscreen(true) },
    }, h(FullscreenIcon, { size: 14 })) })
    : null
  // Script permission exists only for the rendered HTML view: on by default,
  // and this button is the only way to turn it off (static preview).
  const scriptToggle = barFile.kind === 'text' && isHtmlPath(barFile.path) && renderMarkdown
    ? h(ShortTip, { key: 'scripts', resetKey: tipResetKey, label: htmlPreview.mode === 'interactive' ? t('files.scriptsOn') : t('files.scriptsOff'), children: h('button', {
      type: 'button', className: 'gp-files__props gp-files__scripts',
      'aria-label': t('files.runScripts'),
      'aria-pressed': htmlPreview.mode === 'interactive',
      onClick: () => { if (file.kind === 'text') htmlPreview.toggleScripts() },
    }, 'JS') })
    : null
  // Word wrap only affects the source/code body (rendered Markdown already wraps).
  // Over the wrap cap the toggle stays visible but disabled — hiding it would
  // discard the preference with no explanation (the body falls back to nowrap).
  const isTextSource = barFile.kind === 'text'
    ? (richPreview ? !renderMarkdown : true)
    : svgSource && !renderMarkdown
  const sourceText = barFile.kind === 'text'
    ? { content: barFile.content, lines: barFile.lines }
    : barFile.kind === 'image' && barFile.content !== undefined
      ? { content: barFile.content, lines: barFile.lines ?? 0 }
      : null
  const capOk = sourceText === null ? false : wrapCapOk(sourceText.content, sourceText.lines)
  const wrapButton = isTextSource
    ? h(ShortTip, { key: 'wrap', resetKey: tipResetKey, label: capOk ? t('files.wrap') : t('files.wrapDisabled'), children: h('button', {
      type: 'button', className: 'gp-files__props',
      'aria-label': t('files.wrap'),
      'aria-pressed': capOk && wrap,
      disabled: !capOk,
      onClick: () => setWrap((w) => !w),
    }, h(WrapIcon, { size: 14 })) })
    : null
  const blameToggle = blame && isTextSource
    ? h(ShortTip, {
      key: 'blame', resetKey: tipResetKey,
      label: blameUntracked ? t('files.blameUntracked') : blameTooLarge ? t('files.blameTooLarge', { max: BLAME_MAX_LINES })
        : blameColumn ? t('files.blameColumnHint') : t('files.blameHint'),
      children: h('button', {
        type: 'button', className: 'gp-files__props', 'aria-label': t('files.blame'), 'aria-pressed': blameColumn,
        disabled: !blameOn, onClick: () => setBlameColumn((on) => !on),
      }, h(BlameIcon, { size: 14 })),
    })
    : null
  // The read in flight has no stats to show; dimming the entry for that frame
  // would change the bar's look without telling the user anything, so it keeps
  // its settled look and the click is ignored until the file is there.
  const propsButton = h(ShortTip, { key: 'props', resetKey: tipResetKey, label: t('files.propsTitle'), children: h('button', {
    type: 'button', className: 'gp-files__props',
    'aria-label': t('files.propsTitle'),
    disabled: propsInput === null && file.kind !== 'loading',
    onClick: () => { if (propsInput !== null) setShowProps(true) },
  }, h(InfoIcon, { size: 14 })) })
  // The filename is the copy control: clicking it copies the relative path, in
  // the same shape and on the same feedback clock as the two diff headers
  // (path-copy-button.tsx). The directory elides from its left, tail kept, so
  // the name stays whole at any width.
  const pathButton = pathCopyButton({
    elementKey: 'path',
    path: selected ?? '',
    feedback: pathCopy.feedback,
    onCopy: () => pathCopy.copy(),
    t,
    rootClass: 'gp-files__path',
    dirClass: 'gp-files__path-dir',
    nameClass: 'gp-files__path-name',
    disabled: selected === null,
  })
  // Icon-only: the label rides aria-label, the outcome rides the hover tip (the
  // live region is screen-reader only, so a sighted user needs the tip to say
  // which of the two happened) and the check glyph on success.
  const copyContentButton = canCopyContent(barFile)
    ? h(ShortTip, {
      key: 'copy-content', resetKey: tipResetKey,
      label: t(contentCopy.feedback === 'copied' ? 'files.contentCopied' : contentCopy.feedback === 'error' ? 'files.contentCopyFailed' : 'files.copyContent'),
      children: h('button', {
        type: 'button',
        className: `gp-files__copy-path gp-files__copy-icon${contentCopy.feedback === 'copied' ? ' gp-files__copy-path--copied' : contentCopy.feedback === 'error' ? ' gp-files__copy-path--error' : ''}`,
        'aria-label': t('files.copyContent'),
        onClick: copyContent,
      }, [
        contentCopy.feedback === 'copied' ? h(CheckIcon, { key: 'ok', size: 14 }) : h(CopyIcon, { key: 'i', size: 14 }),
        h('span', { key: 'live', className: 'gp-copy-live', 'aria-live': 'polite' },
          contentCopy.feedback === 'idle' ? '' : t(contentCopy.feedback === 'copied' ? 'files.contentCopied' : 'files.contentCopyFailed')),
      ]),
    })
    : null

  // Compact toolbar: back, the source/render switcher, then the icon group
  // (wrap / fullscreen / copy-content / properties). The relative path is
  // wide-only.
  const compactBar = compact
    ? h('div', { key: 'bar', className: 'gp-files__bar gp-files__bar--compact' }, [
      h('button', { key: 'back', type: 'button', className: 'gp-subhead__back', onClick: () => guardEdit(() => setPane('tree')) }, [h(ArrowLeftIcon, { key: 'i', size: 14 }), t('files.backToTree')]),
      modeSeg,
      // Trailing icons keep their own right-aligned group: without the mode
      // switcher (plain files) they sit next to the back button otherwise.
      editing
        ? h('div', { key: 'end', className: 'gp-files__bar-end' }, [editWrapButton, fullscreenButton, editActions])
        : h('div', { key: 'end', className: 'gp-files__bar-end' }, [editButton, scriptToggle, blameToggle, wrapButton, fullscreenButton, copyContentButton, propsButton]),
    ])
    : null

  const wideBar = compact
    ? null
    : editing
      ? h('div', { key: 'bar', className: 'gp-files__bar' }, [
        pathButton,
        modeSeg,
        // One flex item: a wrap moves the whole trailing cluster instead of
        // splitting its buttons across rows.
        h('div', { key: 'end', className: 'gp-files__bar-end' }, [editWrapButton, fullscreenButton, editActions]),
      ])
      : h('div', { key: 'bar', className: 'gp-files__bar' }, [
        pathButton,
        modeSeg,
        // One flex item: a wrap moves the whole trailing cluster instead of
        // splitting its buttons across rows. Hidden (not disabled) for
        // binary/image/too-large/error previews and for documents at/above the
        // copy envelope — no dead control to click.
        h('div', { key: 'end', className: 'gp-files__bar-end' }, [
          editButton, copyContentButton, scriptToggle, blameToggle, wrapButton, fullscreenButton, propsButton,
        ]),
      ])

  // The switcher that owns these tabs is hidden in the reader, so the panel
  // role (and its now-dangling label reference) goes with it; the nodes and
  // their keys stay, so the preview body is not remounted.
  const tabPanel = (mode: 'source' | 'render' | 'edit' | 'preview'): Record<string, string> => (fsActive
    ? { id: `${modeId}-${mode}-panel` }
    : { id: `${modeId}-${mode}-panel`, role: 'tabpanel', 'aria-labelledby': `${modeId}-${mode}` })
  const draftFile: FileState | null = editing && editPreview.text !== null && file.kind === 'text' ? { ...file, content: editPreview.text } : null
  // One open at a time: closing the outline stamps the current open sequence,
  // so the next open (any file, or the same one again) mismatches and shows it.
  const tocState = useMemo(
    () => ({ hidden: tocClosedAt === openSeq, onDismiss: () => setTocClosedAt(openSeq) }),
    [tocClosedAt, openSeq],
  )
  const previewContent = isMarkdownEdit
    ? [
      // The editor stays mounted under the draft preview, so undo history and
      // the cursor survive a look at the rendered draft.
      h('div', {
        key: 'ed', ...tabPanel('edit'),
        style: editPreview.text === null ? { display: 'contents' } : { display: 'none' },
      }, fileEdit.editorNode(wrap, editPreview.text !== null)),
      h('div', {
        key: 'pv', ...tabPanel('preview'),
        style: editPreview.text === null ? { display: 'none' } : { display: 'contents' },
      }, draftFile === null ? null : renderContent(draftFile, true, wrap, visible, markdownLabels, pathImages, editPreview.segments, undefined, undefined, undefined, openSeq, tocState, t, previewMenu, undefined, null)),
    ]
    : editing
    ? fileEdit.editorNode(wrap, false)
    : modeSwitchable
    ? [
      h('div', {
        key: 'src', ...tabPanel('source'),
        style: renderMarkdown ? { display: 'none' } : { display: 'contents' },
      }, renderMarkdown ? null : renderContent(file, false, wrap, visible, markdownLabels, pathImages, markdownSegments, htmlPreview.frame, htmlPreview.hint, htmlPreview.stop, openSeq, tocState, t, previewMenu, shownLineChanges, blameSource)),
      h('div', {
        key: 'rnd', ...tabPanel('render'),
        style: renderMarkdown ? { display: 'contents' } : { display: 'none' },
      }, renderMarkdown ? renderContent(file, true, wrap, visible, markdownLabels, pathImages, markdownSegments, htmlPreview.frame, htmlPreview.hint, htmlPreview.stop, openSeq, tocState, t, previewMenu, undefined, null) : null),
    ]
    : renderContent(file, renderMarkdown, wrap, visible, markdownLabels, pathImages, markdownSegments, htmlPreview.frame, htmlPreview.hint, htmlPreview.stop, openSeq, tocState, t, previewMenu, shownLineChanges, blameSource)

  // A heavy document asks in a modal before its frame is mounted: the choice
  // is about a page that can freeze the whole app while it paints, so it must
  // be deliberate rather than a bar that is easy to click past.
  const heavyQuestion = htmlPreview.heavy
  const heavyNotice = heavyQuestion !== null && file.kind === 'text'
    ? h(HeavyPreviewModal, {
      key: 'heavy',
      path: heavyQuestion.path,
      bytes: heavyQuestion.bytes,
      canOpen: heavyQuestion.canOpen,
      opening: heavyQuestion.opening,
      error: heavyQuestion.error,
      onOpen: () => { void heavyQuestion.openExternally() },
      onRender: heavyQuestion.approve,
      onCancel: heavyQuestion.cancel,
      t,
    })
    : null


  const previewBlock = parkedUnverified && !editing ? h('div', { key: 'right', className: 'gp-files__preview', 'aria-busy': true }) : h('div', {
    key: 'right',
    className: `gp-files__preview${fsActive ? ' gp-files__preview--full' : ''}`,
    ...(fsActive ? { ref: fsCardRef, role: 'dialog', 'aria-modal': true, 'aria-label': file.kind === 'text' ? file.path : '' } : {}),
  }, [
    fsActive
      ? h('div', { key: 'fsbar', className: 'gp-modal__bar gp-files__fsbar' }, [
        h('code', { key: 'path', className: 'gp-modal__path', title: file.path }, file.path),
        editing ? editActions : editButton,
        // The reader has a bar of its own, so the column toggle rides in it too.
        blameToggle,
        h(ShortTip, { key: 'screen', resetKey: tipResetKey, label: screenFull ? t('files.exitFullscreen') : t('files.enterFullscreen'), children: h('button', {
          type: 'button',
          // Labelled: the card is opened by the icon-only fullscreen button
          // outside, so this one carries its own text and a display glyph.
          className: 'gp-btn gp-files__fs-screen',
          'aria-label': screenFull ? t('files.exitFullscreen') : t('files.screenFull'),
          'aria-pressed': screenFull, onClick: toggleScreenFull,
        }, [
          h(ScreenIcon, { key: 'i', size: 14 }),
          h('span', { key: 'l', className: 'gp-files__fs-screen-label' }, screenFull ? t('files.exitFullscreen') : t('files.screenFull')),
        ]) }),
        h(ShortTip, { key: 'close', resetKey: tipResetKey, label: t('common.close'), children: h('button', {
          ref: fsCloseRef, type: 'button', className: 'gp-icon-btn gp-modal__close',
          'aria-label': t('common.close'), onClick: closeFullscreen,
        }, h(CloseIcon, { size: 15 })) }),
      ])
      : null,
    fsActive
      ? h(FullscreenFocus, { key: 'fsfocus', cardRef: fsCardRef, initialRef: fsCloseRef, restoreRef: fsTriggerRef, onClose: closeFullscreen })
      : null,
    selected !== null && !fsActive ? (compact ? compactBar : wideBar) : null,
    fileEdit.noticeNode,
    // In the reader the card is a focus-trapping dialog (and, in browser
    // fullscreen, the only element on screen): the confirmation renders
    // inside it.
    fileEdit.confirmNode(fsActive ? fsCardRef.current : null),
    heavyNotice,
    // The browser-fullscreen toggle sits in this same card, so a failure is
    // reported where the user just clicked, naming its reason (the live
    // region announces it).
    screenFail !== null
      ? h(NoticeBar, {
        key: 'fs-fail', status: true,
        text: t(screenFail), closeLabel: t('common.close'),
        onClose: () => setScreenFail(null),
      })
      : null,
    h('div', { key: 'content', className: 'gp-files__preview-content' }, previewContent),
    propsInput !== null && showProps
      ? h(FilePropsModal, { key: 'props-modal', input: propsInput, root: browseRoot, snapshot, onClose: () => setShowProps(false), t })
      : null,
  ])

  // Dims the app behind the reader card. A real node, not a huge spread shadow:
  // a 100vmax shadow paints a viewport-sized layer for as long as it is open.
  const fsBackdrop = fsActive
    ? h('div', { key: 'fs-desk', className: 'gp-files__fs-backdrop', 'aria-hidden': 'true', onClick: closeFullscreen })
    : null

  // A native full-screen element owns the browser's top layer. Portaling its
  // hints to body would put them behind that layer; keep the same anchors and
  // let the public Tooltip render inline until native full screen ends.
  const withTipPortal = (node: JSX.Element): JSX.Element => h(TipPortalContext.Provider, { value: !screenFull }, node)

  // Stacked: a tall narrow sidebar shows the tree above and the preview below;
  // picking a file updates the preview in place (the wide semantics — there is
  // no drill state to enter, so no back bar).
  if (stacked) {
    return withTipPortal(h('div', { className: 'gp-files gp-files--stacked' }, [
      treeBlock,
      h('div', {
        key: 'split', className: 'gp-resizer gp-resizer--row', role: 'separator',
        'aria-orientation': 'horizontal',
        ...split.dividerProps,
      }),
      previewBlock,
      fsBackdrop,
    ]))
  }

  // Compact: a single column drilling from the tree into the file preview.
  if (compact) {
    // An open draft keeps the preview in front: entering compact from a
    // wider tier must not unmount the editor (its undo history and the
    // unsaved marker live there), and the back button asks before leaving.
    const shown = (pane === 'preview' && !parkedUnverified) || fileEdit.draft !== null ? previewBlock : treeBlock
    return withTipPortal(h('div', { className: 'gp-files gp-files--compact' }, [shown, fsBackdrop]))
  }

  return withTipPortal(h('div', { className: 'gp-files' }, [
    treeBlock,
    leftCol.divider,
    previewBlock,
    fsBackdrop,
  ]))
}

/** Preview body: rendered Markdown/HTML/SVG when the mode is on, else raw preview. */
function renderContent(
  file: FileState,
  renderMarkdown: boolean,
  wrap: boolean,
  visible: boolean,
  markdownLabels: { code: { copyLabel: string; copiedLabel: string }; footnotes: string },
  pathImages: PathImages | undefined,
  markdownSegments: MermaidSegment[] | undefined,
  htmlFrame: HtmlFrameSpec | null | undefined,
  htmlHint: { readonly run: () => void } | undefined,
  htmlStop: (() => void) | undefined,
  // Rendered Markdown only: `openToken` bumps on every file open, so opening a
  // document again restores an outline the reader dismissed (and starts it
  // collapsed again — the outline always starts as its corner button).
  openToken: number,
  toc: { readonly hidden: boolean; readonly onDismiss: () => void },
  t: (key: GitKey, params?: Record<string, string | number>) => string,
  imageMenu?: MenuTriggerHandlers,
  lineChanges?: readonly FileLineChange[],
  // Source views only (`null` for a rendered view or a draft): what the blame
  // surface of this file needs, or null when the file has none to show.
  blame?: BlameSourceViewProps | null,
): JSX.Element {
  // An SVG has both faces in hand: the picture, or its markup as source.
  if (file.kind === 'image' && file.content !== undefined) {
    return renderMarkdown ? renderPreview(file, wrap, visible, t, imageMenu)
      : renderSourceView({ content: file.content, path: file.path, wrap, visible, t, lineChanges }, blame ?? null, t)
  }
  if (file.kind === 'text' && renderMarkdown && isMarkdownPath(file.path) && markdownSegments !== undefined) {
    const markdownProps = { labels: markdownLabels, variant: 'body' as const, ...(pathImages !== undefined ? { pathImages } : {}) }
    // The pane owns the floating outline; the document keeps its two boxes
    // (scrollport + inset body) so a sticky code banner still sticks flush.
    const pane = (body: JSX.Element | JSX.Element[]): JSX.Element => h(MarkdownPane, {
      body, source: file.content, openToken, hidden: toc.hidden, onDismiss: toc.onDismiss, t,
    })
    if (markdownSegments.length === 1 && markdownSegments[0].kind === 'markdown') {
      return pane(h(MarkdownText, { text: markdownSegments[0].text, ...markdownProps }))
    }
    // Mermaid fences render through the lazy engine chunk; every other
    // segment stays on the official MarkdownText, in document order, with
    // kbd hints already rewritten (see the memoized markdownSegments).
    return pane(markdownSegments.map((segment, index) => segment.kind === 'mermaid'
      ? h(MermaidFigure, { key: index, source: segment.source, t })
      : h(MarkdownText, { key: index, text: segment.text, ...markdownProps })))
  }
  if (file.kind === 'text' && htmlFrame !== undefined) {
    // The pack is in flight: hold the source preview instead of flashing an
    // unstyled page (the pack resolves in a few local RPC round-trips).
    if (htmlFrame === null) return renderPreview(file, wrap, visible, t, imageMenu, lineChanges, blame ?? null)
    // A static preview is handed no script permission at all and carries a CSP
    // that blocks the network; the interactive one opts into allow-scripts.
    return h('div', { className: 'gp-files__html-wrap' }, [
      htmlHint !== undefined
        ? h('div', { key: 'hint', className: 'gp-files__html-note' }, [
          h('span', { key: 'text', className: 'gp-files__html-note-text' }, t('files.scriptsSkipped')),
          h(ShortTip, { key: 'run', resetKey: file.path, label: t('files.scriptsOff'), children: h('button', {
            type: 'button', className: 'gp-files__html-note-run',
            'aria-label': t('files.runScripts'), onClick: htmlHint.run,
          }, t('files.runScripts')) }),
        ])
        : null,
      // Keyed on the frame identity: a sandbox attribute updated after the
      // document loaded does not re-run the scripts it already blocked, so a
      // permission change must remount the frame (and its loading mask).
      h(HtmlFrame, { key: `frame:${htmlFrame.kind}:${htmlFrame.kind === 'interactive' ? htmlFrame.src : ''}`, frame: htmlFrame, title: file.path, t, ...(htmlStop !== undefined ? { onStop: htmlStop } : {}) }),
    ])
  }
  return renderPreview(file, wrap, visible, t, imageMenu, lineChanges, blame ?? null)
}


/**
 * The confirmation a heavy HTML document asks for before its frame is mounted.
 *
 * A modal rather than a bar: the choice is about a page that can freeze the
 * whole app while it paints, so it must not be dismissed by accident, and it
 * has to be readable before anything starts.
 */
function HeavyPreviewModal(props: {
  path: string
  bytes: number
  readonly canOpen: boolean
  readonly opening: boolean
  readonly error: string | null
  readonly onOpen: () => void
  readonly onRender: () => void
  readonly onCancel: () => void
  t: (key: GitKey, params?: Record<string, string | number>) => string
}): JSX.Element {
  const { t } = props
  const body: (JSX.Element | null)[] = [
    h('div', { key: 'wrap', 'data-gp-heavy-modal': '' }, [
      h('p', { key: 'why', className: 'gp-modal__confirmtext' }, t('files.htmlHeavyWhy', { size: formatBytes(props.bytes) })),
      h('p', { key: 'inline', className: 'gp-modal__confirmtext' }, t('files.htmlHeavyInline')),
      props.canOpen ? null : h('p', { key: 'remote', className: 'gp-modal__confirmtext' }, t('files.htmlHeavyRemote')),
      props.error !== null ? h('p', { key: 'err', className: 'gp-feedback', role: 'alert' }, props.error) : null,
    ]),
  ]
  const footer = h('div', { key: 'footer', className: 'gp-modal__footer' }, [
    h('button', { key: 'cancel', type: 'button', className: 'gp-btn', disabled: props.opening, onClick: props.onCancel }, t('common.cancel')),
    props.canOpen
      ? h('button', {
        key: 'open', type: 'button', className: 'gp-btn', disabled: props.opening, onClick: props.onOpen,
      }, t(props.opening ? 'files.htmlOpening' : 'files.htmlOpenInBrowser'))
      : null,
    h('button', {
      key: 'render', type: 'button', className: 'gp-btn gp-btn--primary', disabled: props.opening, onClick: props.onRender,
    }, t('files.htmlHeavyRun')),
  ])
  return renderModalShell({
    onClose: props.onCancel,
    busy: props.opening,
    title: props.path,
    portalKey: 'file-heavy-preview',
    body,
    footer,
    t,
  }) as JSX.Element
}

/**
 * Focus lifecycle of the fullscreen reader. A component of its own so the
 * shared dialog contract only runs while the reader is open — wrapping the
 * preview in a conditional component instead would remount it.
 */
function FullscreenFocus(props: {
  cardRef: RefObject<HTMLDivElement | null>
  initialRef: RefObject<HTMLButtonElement | null>
  restoreRef: RefObject<HTMLButtonElement | null>
  onClose: () => void
}): null {
  useDialogFocus(props.cardRef, props.onClose, props.initialRef, props.restoreRef)
  return null
}
