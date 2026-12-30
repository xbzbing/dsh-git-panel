/**
 * dsh-git-panel host half: Cordis + typert Remote service.
 *
 * `GitPanelService` binds the `dbGitPanel` namespace and exposes seven @Remote
 * endpoints (snapshot / run / query / suggest / version / openFile / writeFile) that
 * delegate to the framework-neutral command layer. Host services (subprocess / sessions / sessionPersistence)
 * are adapted into a structural `SnapshotDeps` face.
 */
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { createGitRunner, type SubprocessLike } from './git.js'
import { createFsDeps } from './fs-deps.js'
import { normalizeConfig, resolveBrowseRoot, snapshotForSession, DEFAULT_CONFIG, type EnvironmentCacheEntry, type GitPanelConfig, type SnapshotDeps, type WorktreeCertCacheEntry } from './core.js'
import { canOpenWithSystem, openWithSystem } from './open-file.js'
import { writeWorkspaceFile } from './write-file.js'
import { runAction } from './actions.js'
import { isFlowAction, runFlowAction } from './flow-ops.js'
import { runQuery } from './queries.js'
import { runSuggest } from './suggest.js'
import type { AgentDefaultModelFace, LlmFace } from './llm-face.js'
import { sessionModelReader } from './session-model.js'
import type { CodeWorkspaceCacheEntry } from './code-workspace.js'
import { workspaceEnvironmentReader } from './environment.js'
import { checkLatestVersion, readVersionInfo } from './version.js'
import type { GitActionRequest, GitActionResult, GitOpenFileRequest, GitOpenFileResult, GitQueryRequest, GitQueryResponse, GitSnapshotRequest, GitSnapshotResult, GitSuggestRequest, GitSuggestResult, GitVersionInfo, GitVersionRequest, GitWriteFileRequest, GitWriteFileResult, MarkerContent, MarkerPosition, MarkerStyle } from './types.js'
import { EDITABLE_EXTENSIONS, EDITABLE_FILENAMES, MARKER_CONTENTS, MARKER_POSITIONS, MARKER_STYLES } from './types.js'

export type {
  GitSnapshot, GitSnapshotResult, GitSnapshotRequest, GitFailure, GitCommit, GraphCommit, GitRef,
  GitChange, GitChangeStatus, GitAction, GitActionRequest, GitActionResult, GitErrorCode, FlowKind, FlowStrategy,
  GitQuery, GitQueryRequest, GitQueryResponse, GitQueryResult, GitBranch, GitFileStat, WorktreeStats, StashEntry,
  GitVersionRequest, GitVersionInfo, DiffViewMode, GraphStyle, DirEntry, ResetMode, GitPanelPlacement,
  GitSuggestRequest, GitSuggestResult, GitSuggestPromptView, GitSuggestPromptInstructions, GitSuggestPromptPreview, GitRemote, RemoteHostKind, SuggestLanguage, ResolvedLanguage,
  GitOpenFileRequest, GitOpenFileResult, GitRepoEntry, GitRepoList,
  GitWriteFileRequest, GitWriteFileResult, FileEditInfo, FileEditBlock,
  ModelCatalogGroup, ModelCatalogModel, ModelCatalogEffort, ModelCatalogFailure, RemoteMethod,
} from './types.js'

/** The seven wire endpoints, exported so the contract test can pin them. */
export { REMOTE_METHODS } from './types.js'

/** Schema descriptions for the four appearances. Typed as a full record so a
 * new `MarkerStyle` cannot ship without its schema description (the detail-page
 * wording lives in `docs/details/DETAIL.*.md`). */
const MARKER_STYLE_LABELS: Readonly<Record<MarkerStyle, string>> = {
  off: '关闭（改为在 Git 标签旁显示状态圆点）',
  pill: '胶囊（带描边的圆角标记）',
  color: '彩色文本（去掉胶囊描边，保留配色与图标）',
  plain: '纯文本（中性配色与图标）',
}
const MARKER_POSITION_LABELS: Readonly<Record<MarkerPosition, string>> = {
  inline: '输入栏内（平台左侧控件行）',
  above: '输入框上方（独立的信息行，不与输入栏控件争宽度）',
}
const MARKER_CONTENT_LABELS: Readonly<Record<MarkerContent, string>> = {
  full: '目录 + 分支',
  branch: '仅分支',
  repo: '仅目录',
}
export { FLOW_KINDS } from './types.js'
export { normalizeConfig, DEFAULT_CONFIG, snapshotForSession, resolveWorkspace, listSessionRepos, parseFetchRemotes, parsePrimaryRemote, readSuggestLanguage, readPlacement } from './core.js'
export { createGitRunner } from './git.js'
export { parseStatus, parseGraphLog, parseBranches, parseNameStatus, parseStashList, parseTags, sumNumstat } from './parser.js'
export { parseRemote, classifyHost } from './remote.js'
export { isSafePath, planAction, runAction, classifyActionFailure, splitRemoteTrackingRef, planRemoteBranchDelete } from './actions.js'
export { runFlowAction, isFlowAction } from './flow-ops.js'
export { openerArgv, canOpenWithSystem, openWithSystem } from './open-file.js'
export { writeWorkspaceFile } from './write-file.js'
export { editInfo, encodeEdit, eolStyle, sha256Hex } from './edit-info.js'
export { runQuery } from './queries.js'
export { runSuggest, resolveSuggestLanguage, parseStyleHistory, isCjkText, compactLongLines, LONG_LINE_MAX_CHARS } from './suggest.js'
export { buildSuggestPrompt } from './suggest-prompt.js'
export { readVersionInfo, checkLatestVersion, compareVersions, parseRepository } from './version.js'

/**
 * Run one OS-opener argv through the host subprocess service.
 *
 * Output is discarded: an opener reports success through its exit code, and its
 * stderr is not something the panel can act on. Resolves null when the spawn
 * itself fails (no handler installed, binary missing).
 */
async function spawnDetached(subprocess: SubprocessLike, argv: readonly string[]): Promise<number | null> {
  try {
    const handle = subprocess.spawn({
      argv,
      cwd: process.cwd(),
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: 4096 },
        stderr: { maxBytes: 4096 },
      },
      graceMs: 200,
    })
    const outcome = await handle.done
    return outcome.exitCode
  } catch {
    return null
  }
}

/** Structural slice of the Cordis sessions store (live session objects). */
interface SessionsService {
  get(id: string): {
    readonly header?: {
      readonly cwd?: string
      /** Product classification; `subagent` children inherit their creator's environment. */
      readonly origin?: string
      /** Direct creator, present on a subagent session. */
      readonly parentSession?: string
    }
    /** The live Session's host-only environment projection (dsh >= 0.4). */
    readonly readonlyView?: () => {
      readonly getState?: (key: string) => { readonly value?: unknown; readonly meta?: { readonly error?: unknown } } | undefined
    }
  } | undefined
}

/** Structural slice of the sessionPersistence service (persisted cwd). */
interface SessionPersistenceLike {
  stat(id: string): Promise<{ readonly header?: { readonly cwd?: string } } | undefined>
}

/** Cordis service key; also the Typert wire namespace the client calls. */
export const SERVICE_KEY = 'dbGitPanel'

/** Fiber label; install identity lives in package.json and cordis.patch.yml. */
const PLUGIN_NAME = 'git-panel'

export class GitPanelService extends TypertRemoteService {
  static inject = ['subprocess', 'sessions', 'sessionPersistence']

  /**
   * Config schema surfaced on the plugin detail page. `markerStyle`, `markerPosition`,
   * `markerContent`, `hideComposer`, `defaultDiffView`, `changesView`, `graphStyle`,
   * `flowEnabled`, `placement`, `detectCheckouts`, `repoLimit`,
   * `followSessionCheckout`, `filesFollowRepo`, `collapseReposOnPick`, `allowFileEdit`,
   * `compactPackages`, `filesBlame` and the suggest fields are `.volatile()`, so the settings host renders them as
   * live-editable controls; the operational limits stay profile-only and out
   * of the UI form.
   *
   * `markerStyle` deliberately has no schema default. Cordis resolves the entry
   * config through this schema before `apply`, so a default would be
   * materialized even for a profile that never set the field — leaving no way
   * to tell "chosen" from "untouched". An absent value is what marks a profile
   * from before #165, and `normalizeConfig` then reads the legacy boolean.
   * `showInputPill` stays declared (not volatile, so it is not a form control)
   * for exactly that migration, and so a later config write keeps the old value
   * instead of `simplify()` dropping it.
   */
  static Config = Schema.object({
    /** Pre-#165 on/off switch: read once for migration, never written by this
     * version. Its snapshot projection lives in `normalizeConfig`. */
    showInputPill: Schema.boolean().default(true).description('（已由「输入框分支标记」的四档外观取代，仅用于迁移旧配置）'),
    markerStyle: Schema.union(MARKER_STYLES.map((style) => Schema.const(style).description(MARKER_STYLE_LABELS[style])))
      .volatile().description('输入框分支标记的外观（未设置时沿用旧开关）'),
    markerPosition: Schema.union(MARKER_POSITIONS.map((position) => Schema.const(position).description(MARKER_POSITION_LABELS[position])))
      .default(DEFAULT_CONFIG.markerPosition).volatile().description('输入框分支标记的位置：输入栏内，或输入框上方的一行（上方为输入卡片延伸的圆角灰色背景，内为透明按钮）'),
    markerContent: Schema.union(MARKER_CONTENTS.map((content) => Schema.const(content).description(MARKER_CONTENT_LABELS[content])))
      .default(DEFAULT_CONFIG.markerContent).volatile().description('输入框分支标记的内容：目录 + 分支、仅分支或仅目录（linked worktree 的仅分支保留 (worktree) 标注）'),
    flowEnabled: Schema.boolean().default(true).volatile().description('显示 Git Flow 入口（关闭后分支列表不再显示 Git Flow 按钮，其它功能不受影响；可在「什么是 Git Flow」里关闭，也可在这里重新开启）'),
    placement: Schema.union([
      Schema.const('all').description('标签页和侧边栏都显示'),
      Schema.const('tab').description('只在对话区的标签页显示'),
      Schema.const('sidebar').description('只在右侧边栏显示'),
    ]).default('all').volatile().description('Git 面板入口位置'),
    // Client presentation only: the client reads it from the
    // settings mirror and marks <html>; no host endpoint reads it. Volatile so
    // the detail-page form can write it live.
    hideComposer: Schema.boolean().default(false).volatile().description('对话页的 Git 页签隐藏底部输入框（把纵向空间让给面板；审批、提问与计划确认仍会显示。右侧边栏本来没有输入框，不受影响）'),
    defaultDiffView: Schema.union([
      Schema.const('unified').description('统一视图（单栏行内对比）'),
      Schema.const('split').description('并排视图（左右分栏对比）'),
    ]).default('unified').volatile().description('差异对比默认视图'),
    changesView: Schema.union([
      Schema.const('flat').description('平铺（一文件一行）'),
      Schema.const('tree').description('树形（按目录折叠，汇总每个目录的变更数）'),
    ]).default('flat').volatile().description('变更记录列表视图（操作栏尾部的切换图标可随时切换，空间不足时自动隐藏）'),
    graphStyle: Schema.union([
      Schema.const('parallel').description('平行线（VSCode 风格，分支各占一列）'),
      Schema.const('compact').description('紧凑（git log 风格，共享祖先合并为一列）'),
    ]).default('parallel').volatile().description('提交历史图线条样式'),
    fontDelta: Schema.union([
      Schema.const(-1).description('较小'),
      Schema.const(0).description('默认'),
      Schema.const(1).description('较大'),
    ]).default(0).volatile().description('面板字号'),
    detectCheckouts: Schema.boolean().default(true).volatile().description('探测 worktree 和子仓库（关闭后存储库列表只保留工作区主仓库；当前目录不是仓库时列表为空）'),
    followSessionCheckout: Schema.boolean().default(true).volatile().description('跟随会话进入 worktree：会话的工作目录移动到本仓库的另一个检出时，Git 面板自动切换过去（只跟随同一仓库的检出，不跟随无关仓库或工作区外的根）'),
    repoLimit: Schema.number().default(DEFAULT_CONFIG.repoLimit).volatile().description('存储库数量上限（10–100；.code-workspace 与 DSH 工作区环境认证的外部根另算，最多 50 个，数量越多列表渲染越慢）'),
    filesFollowRepo: Schema.boolean().default(false).volatile().description('文件浏览跟随 Git 仓库切换（关闭时文件浏览停在项目根目录）'),
    collapseReposOnPick: Schema.boolean().default(false).volatile().description('切换存储库后立即收起存储库列表（关闭时列表保持展开，只由标题行收起）'),
    allowFileEdit: Schema.boolean().default(true).volatile().description(`允许在文件浏览中编辑配置与文档文件（${EDITABLE_EXTENSIONS.join(' / ')}、${EDITABLE_FILENAMES.join(' / ')}，2 MiB 以内）`),
    compactPackages: Schema.boolean().default(true).volatile().description('文件浏览按 Java/Kotlin 约定折叠包路径：源码根显示为一个节点，连续的单子目录包合并为 com.example… 一行（关闭后显示原始目录树）'),
    filesBlame: Schema.boolean().default(true).volatile().description('文件浏览显示 Git blame：鼠标停在源码行上查看最后修改它的提交，阅读页工具栏的 Blame 按钮可打开逐行标注列（关闭后两者都不显示，也不运行 blame）'),
    codeWorkspace: Schema.string().default('off').volatile().description('从工作区内的 .code-workspace 文件读取多根仓库（关闭 / auto 自动发现 / 指定文件名；外部仓库的文件浏览与编辑随选中的根走，默认关闭）'),
    suggestEnabled: Schema.boolean().default(true).volatile().description('提交框显示 AI 生成按钮'),
    suggestLanguage: Schema.union([
      Schema.const('auto').description('自动跟随仓库历史提交的语言'),
      Schema.const('zh').description('中文'),
      Schema.const('en').description('English'),
    ]).default(DEFAULT_CONFIG.suggestLanguage).volatile().description('AI 生成提交信息的语言'),
    // Preserve malformed optional AI config until readSuggestPrompt rejects it;
    // schema-level string rejection would disable every Git endpoint at startup.
    // No schema default: explicit null must stay invalid, not become an empty rule.
    suggestPrompt: Schema.any().volatile().description('AI 生成提交信息的自定义写作规范（仅执行字符串；留空使用默认；非空替换默认规范，最多 16 KiB UTF-8）'),
    // Defaults come from DEFAULT_CONFIG (which itself reads SUGGEST_LIMITS) —
    // a literal here could silently drift from what normalizeConfig enforces.
    suggestMaxBytes: Schema.number().default(DEFAULT_CONFIG.suggestMaxBytes).volatile().description('AI 生成输入预算（diff 字节上限，16–512 KiB）'),
    suggestMaxOutputTokens: Schema.number().default(DEFAULT_CONFIG.suggestMaxOutputTokens).volatile().description('AI 生成输出上限（tokens，256–16384）'),
    suggestTimeoutMs: Schema.number().default(DEFAULT_CONFIG.suggestTimeoutMs).volatile().description('AI 生成超时（毫秒，5–120 秒）'),
    // Fixed model route: both halves of the pair must be non-empty to take
    // effect (normalizeConfig); effort is omitted from the request when blank.
    // No .default(): without one the field stays optional in the object schema.
    suggestProvider: Schema.string().volatile().description('AI 生成固定模型的 provider（留空 = 跟随会话默认）'),
    suggestModel: Schema.string().volatile().description('AI 生成固定模型的 model id（须与 provider 成对）'),
    suggestReasoningEffort: Schema.string().volatile().description('AI 生成固定模型的推理强度（留空 = 不设置，用模型默认）'),
  })

  private readonly deps: SnapshotDeps
  private config: GitPanelConfig
  private readonly rawConfig: unknown

  constructor(ctx: Context, config: unknown) {
    super(ctx, SERVICE_KEY)
    this.rawConfig = config
    this.config = normalizeConfig(config)
    this.deps = this.buildDeps(ctx, this.config)
  }

  private buildDeps(ctx: Context, config: GitPanelConfig): SnapshotDeps {
    const rootCache = new Map<string, string>()
    const rootNegCache = new Map<string, number>()
    // The checkout role survives a failed probe: it is a property of the
    // checkout, not of one poll (see SnapshotDeps.checkoutRoles).
    const checkoutRoles = new Map<string, 'main' | 'linked'>()
    const codeWorkspaceCache = new Map<string, CodeWorkspaceCacheEntry>()
    // Environment directory certification, keyed by environment id + updatedAt.
    // The registry is read again on every request; this only avoids repeating
    // the filesystem + git certification within its short window.
    const environmentCache = new Map<string, EnvironmentCacheEntry>()
    // Worktree records are host-local and change only through git commands, so
    // the certified set is cached briefly rather than re-read per request.
    const worktreeCache = new Map<string, WorktreeCertCacheEntry>()
    const get = (key: string): unknown => (ctx as unknown as { get(k: string): unknown }).get(key)
    const fs: SnapshotDeps['fs'] = createFsDeps()
    // `static inject` gates activation on subprocess, so it is always present
    // here; the runner throws only if a future refactor drops that guard.
    const subprocess = get('subprocess') as SubprocessLike | undefined
    const run = subprocess === undefined
      ? { run: async (): Promise<never> => { throw new Error('subprocess service unavailable') } }
      : createGitRunner(subprocess, config.timeoutMs, config.maxBytes)
    // The system opener is not git: it needs one short argv and an exit code,
    // so it keeps the raw service face instead of the git-configured runner.
    this.spawnOpener = subprocess === undefined
      ? null
      : (argv) => spawnDetached(subprocess, argv)
    const sessions = get('sessions') as SessionsService | undefined
    const persistence = get('sessionPersistence') as SessionPersistenceLike | undefined
    return {
      run,
      fs,
      sessions: {
        liveCwd: (id) => sessions?.get(id)?.header?.cwd,
        persistedMeta: async (id) => {
          if (persistence === undefined) return undefined
          try {
            const snap = await persistence.stat(id)
            return snap?.header?.cwd === undefined ? undefined : { cwd: snap.header.cwd }
          } catch {
            return undefined
          }
        },
      },
      rootCache,
      rootNegCache,
      checkoutRoles,
      codeWorkspaceCache,
      environmentCache,
      worktreeCache,
      // Optional model services, resolved per request so a provider fiber that
      // activates late or restarts is picked up — absent in deployments without
      // a model backend, where the suggest endpoint reports `llm-unavailable`
      // rather than failing activation (kept out of `static inject` on purpose).
      getLlm: () => get('llm') as LlmFace | undefined,
      getAgentDefaultModel: () => get('agentDefaultModel') as AgentDefaultModelFace | undefined,
      // Session model selection, resolved per request like the services above:
      // sessionProjections is not in `static inject`, so it may come up after
      // activation or restart under a live plugin.
      getSessionModel: sessionModelReader(get),
      // DSH workspace environments (dsh >= 0.4, ADR-0049): another explicit
      // source of repository rows. Looked up per request like the optional
      // services above — the workspace registry is not in `static inject`, so
      // it may mount later or restart, and older hosts simply lack it.
      workspaceEnvironment: workspaceEnvironmentReader(get, sessions),
    }
  }

  @Remote('snapshot')
  async snapshot(request: GitSnapshotRequest, signal?: AbortSignal): Promise<GitSnapshotResult> {
    return snapshotForSession(this.withSignal(signal), this.liveConfig(), request.sessionId, { fullChanges: request.fullChanges === true, repo: request.repo })
  }

  @Remote('run')
  async run(request: GitActionRequest, signal?: AbortSignal): Promise<GitActionResult> {
    // Git Flow is a multi-step sequence with its own probes and rollback, not a
    // single planned argv, so it is dispatched before the action pipeline.
    if (isFlowAction(request.action)) return runFlowAction(this.withSignal(signal), this.liveConfig(), request)
    return runAction(this.withSignal(signal), this.liveConfig(), request)
  }

  @Remote('query')
  async query(request: GitQueryRequest, signal?: AbortSignal): Promise<GitQueryResponse> {
    return runQuery(this.withSignal(signal), this.liveConfig(), request)
  }

  @Remote('suggest')
  async suggest(request: GitSuggestRequest, signal?: AbortSignal): Promise<GitSuggestResult> {
    return runSuggest(this.withSignal(signal), this.liveConfig(), request)
  }

  @Remote('version')
  async version(request: GitVersionRequest): Promise<GitVersionInfo> {
    // The only endpoint that reads/parses package.json; a missing or corrupt
    // manifest must degrade to a typed value, not reject the RPC.
    try {
      return request.check === true ? await checkLatestVersion() : await readVersionInfo()
    } catch (error) {
      return { current: '0.0.0', updateAvailable: false, checkedRemote: false, error: error instanceof Error ? error.message : 'version unavailable' }
    }
  }

  /** Runs one OS-opener argv; null when the host has no subprocess service. */
  private spawnOpener: ((argv: readonly string[]) => Promise<number | null>) | null = null

  @Remote('openFile')
  async openFile(request: GitOpenFileRequest): Promise<GitOpenFileResult> {
    if (!canOpenWithSystem(process.platform)) {
      return { ok: false, error: { code: 'git-error', message: 'this host cannot open files in a desktop application' } }
    }
    if (this.spawnOpener === null) {
      return { ok: false, error: { code: 'git-error', message: 'subprocess service unavailable' } }
    }
    const config = this.liveConfig()
    const browse = await resolveBrowseRoot(this.withSignal(undefined), request.sessionId, request.repo, config.codeWorkspace)
    if (!browse.ok) return { ok: false, error: browse.error }
    try {
      return await openWithSystem(this.deps, browse.root, request.path, this.spawnOpener)
    } catch (error) {
      return { ok: false, error: { code: 'git-error', message: error instanceof Error ? error.message : String(error) } }
    }
  }

  @Remote('writeFile')
  async writeFile(request: GitWriteFileRequest): Promise<GitWriteFileResult> {
    const config = this.liveConfig()
    if (!config.allowFileEdit) return { ok: false, error: { code: 'edit-disabled' } }
    const browse = await resolveBrowseRoot(this.withSignal(undefined), request.sessionId, request.repo, config.codeWorkspace)
    if (!browse.ok) return { ok: false, error: browse.error }
    try {
      return await writeWorkspaceFile(this.deps, config, browse.root, request)
    } catch (error) {
      return { ok: false, error: { code: 'git-error', message: error instanceof Error ? error.message : String(error) } }
    }
  }

  /** Re-read config so a live-edited volatile field (markerStyle) is current. */
  private liveConfig(): GitPanelConfig {
    this.config = normalizeConfig(this.rawConfig)
    return this.config
  }

  private withSignal(signal?: AbortSignal): SnapshotDeps {
    if (signal === undefined) return this.deps
    return { ...this.deps, signal }
  }
}

/**
 * Guard a second mount of the same service key.
 *
 * The service key is global to the plugin tree: a profile that composes this
 * package twice (a duplicate entry, or a diagnostic row next to the real one)
 * would otherwise fail the second activation with a registration error. That
 * mount has nothing to add — the first instance already serves every session —
 * so it stays inert and says so once. The service belongs to the applying
 * fiber and unregisters with it, so a config change never meets this guard: the
 * old fiber is torn down before the new one applies.
 */
function apply(ctx: Context, config: unknown): void {
  // Non-strict on purpose: the question is whether the key is taken, not
  // whether its provider is active. A sibling fiber that registered the
  // service moments ago is still in state 1 (loading) while it applies, and a
  // provider restart reloads every dependent in the same batch — a strict
  // lookup returns undefined in both windows, the next `provide` then throws
  // "already registered".
  if (ctx.get(SERVICE_KEY, false) !== undefined) {
    ctx.logger.warn('%s: %s is already registered; this mount leaves the existing service in place', PLUGIN_NAME, SERVICE_KEY)
    return
  }
  new GitPanelService(ctx, config)
}

export default {
  name: PLUGIN_NAME,
  inject: GitPanelService.inject,
  Config: GitPanelService.Config,
  apply,
}
