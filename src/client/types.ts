/**
 * Client-side re-export of the host wire types. The host is the authoritative
 * source (src/host/types.ts); this file mirrors the type surface so client
 * modules import from one place without reaching across into host code.
 */
export type {
  GitSnapshot, GitSnapshotResult, GitSnapshotRequest, GitFailure, GitCommit, GraphCommit, GitGraphNode, GitRef,
  GitChange, GitChangeStatus, GitAction, GitActionRequest, GitActionResult, GitErrorCode, FlowKind, FlowStrategy,
  GitQuery, GitQueryRequest, GitQueryResponse, GitQueryResult, GitBranch, GitFileStat, WorktreeStats, StashEntry,
  GitVersionRequest, GitVersionInfo, DiffViewMode, ChangesViewMode, GraphStyle, FontDelta, DirEntry, ResetMode, GitPanelPlacement, MarkerStyle, MarkerPosition, MarkerContent,
  GitOpenFileRequest, GitOpenFileResult, GitRepoEntry, GitRepoList, WorkspaceInvalidReason,
  GitWriteFileRequest, GitWriteFileResult, FileEditInfo, FileEditBlock, FileLineChange,
  FileBlameRange, FileBlameCommit,
  GitSuggestRequest, GitSuggestResult, GitSuggestPromptView, GitSuggestPromptInstructions, GitSuggestPromptPreview, GitRemote, RemoteHostKind, SuggestLanguage, ResolvedLanguage, TruncationReason,
  ModelCatalogGroup, ModelCatalogModel, ModelCatalogEffort, ModelCatalogFailure, RemoteMethod,
} from '../host/types.js'

export { imageMimeFor, isEditablePath, EDIT_MAX_BYTES, EDITABLE_EXTENSIONS, EDITABLE_FILENAMES, isHistoryFiltered, HISTORY_PATH_SEARCH_MAX_LENGTH, REPO_LIMITS, SUGGEST_LIMITS, SUGGEST_PROMPT_MAX_BYTES, SUGGEST_PROMPT_WRAPPER_MAX_BYTES, SUGGEST_PROMPT_PREVIEW_MAX_BYTES, DIFF_EXPAND_CONTEXT, FILE_COPY_MAX_BYTES, FILE_LINES_MAX_LINES, BLAME_MAX_LINES, SUGGEST_LANGUAGES, SUGGEST_LANGUAGE_DEFAULT, FLOW_KINDS, FLOW_WORKTREE_POOL, MARKER_STYLES, isMarkerStyle, MARKER_POSITIONS, isMarkerPosition, MARKER_CONTENTS, isMarkerContent } from '../host/types.js'
import type { GitQueryResult } from '../host/types.js'

/**
 * The diff query's payload as the views carry it: text and new-side line count
 * travel together (they come from one query and are cleared together), so the
 * projection is derived from the wire type instead of being respelled per view.
 */
export type GitDiffPayload = Pick<Extract<GitQueryResult, { kind: 'diff' }>, 'text' | 'newLines' | 'truncated'>
