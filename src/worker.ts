import { execFile } from 'node:child_process'
import type { PluginRequestInput, PluginRequestOutput } from 'orca'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  attentionQueue,
  buildBoard,
  dismiss,
  groupOfEvent,
  groupRows,
  hideDismissed,
  keyLabel,
  GROUP_BY_KEY,
  locate,
  nextAttention,
  numberedSections,
  parseDismissals,
  parseCli,
  placeOf,
  placeOfRow,
  runsIn,
  sections,
  shownChat,
  stepInSection,
  stepSection,
  SHORTCUT_KEYS,
  STATUS_LABELS,
  titleOf,
  unwrap,
  type Board,
  type BoardRow,
  type Dismissals,
  type Place,
  type DropReason,
  type GroupBy,
  type GroupId,
  type PsResult,
  type Repo
} from './board'
import { defaultRevealChat, isNativeChat, type RevealChat } from './chat-tab'
import { createCloud } from './cloud-worker'
import { defaultSystem, type CloudSystem } from './cloud-system'
import './protocol'

/** Runs the `orca` CLI and answers its stdout. */
export type CliRunner = (args: string[]) => Promise<string>

/** Node's process errors carry a `code` such as ENOENT (missing binary) or a numeric exit code. */
type CliError = Error & { code?: string | number }

// Orca's CLI is the only place that lists native chat sessions with their titles; the plugin host
// API's `agents.list` covers terminal agents only. On macOS try the app bundle first, then PATH.
// On Windows a bare `orca` is not safe: the current directory is searched before PATH, and Orca is
// normally started in its own folder, so the name finds the app (Orca.exe) instead of the CLI. Use
// the CLI shipped with the Orca.exe that runs this worker, then `orca.exe` in each absolute PATH
// folder. A folder on PATH can hold the app too (names match ignoring case), so the running Orca.exe
// is skipped. Relative PATH entries are skipped too, since they resolve against the current folder.
export function cliCandidates(platform: string, execPath: string, pathEnv = ''): string[] {
  if (platform !== 'win32') return ['/Applications/Orca.app/Contents/Resources/bin/orca', 'orca']
  const key = (file: string) => file.replace(/\//g, '\\').toLowerCase()
  const bundled = execPath.replace(/[^\\/]*$/, '') + 'resources\\bin\\orca.exe'
  const seen = new Set([key(execPath), key(bundled)])
  const candidates = [bundled]
  for (const entry of pathEnv.split(';')) {
    const dir = entry.trim().replace(/^"(.*)"$/, '$1')
    if (!/^(?:[A-Za-z]:[\\/]|[\\/]{2})/.test(dir)) continue
    const file = dir.replace(/[\\/]+$/, '') + '\\orca.exe'
    if (seen.has(key(file))) continue
    seen.add(key(file))
    candidates.push(file)
  }
  return candidates
}
/** Well above any real workspace count, so `ps` does not cut the list at its default page size. */
const PS_LIMIT = '2000'

// Resource budget. Each CLI call starts a Node process (about 0.5 CPU-seconds and 115 MB), so the
// worker only runs one when Orca's in-process workspace status (a few milliseconds) says something
// changed, and never more often than MIN_GAP_MS. Idle projects cost no CLI runs at all.
/** At most one CLI load per this window, however many changes or refreshes arrive. */
export const MIN_GAP_MS = 15_000
/**
 * The status check is per workspace, so a second chat finishing in a busy workspace, or a working
 * agent's latest reply, does not change it. While anything is working, reload this often anyway.
 */
export const STALE_MS = 90_000
/** Project names and emoji change rarely; re-read them this often. */
export const REPO_TTL_MS = 10 * 60_000
/**
 * How long a status an event put on a row outranks an older CLI answer. The CLI normally catches
 * up within one reload; this only bounds how long a lost update could pin a row.
 */
export const PATCH_TTL_MS = 2 * 60_000
/** How long a removed workspace's chats stay hidden from CLI answers that may predate the removal. */
export const REMOVED_TTL_MS = 60_000
/** Coalesces a burst of agent events into one push to the open panels. */
export const PUSH_DEBOUNCE_MS = 100
function execOnce(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 20000, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout) => {
      if (!error) return resolve(stdout)
      const failure = error as CliError
      // A failing `--json` command still prints Orca's own error envelope; prefer its message.
      try {
        const text = (JSON.parse(stdout) as { error?: { message?: string } } | null)?.error?.message
        if (text) return reject(Object.assign(new Error(text), { code: failure.code }))
      } catch {
        // stdout was not JSON; report the process error below.
      }
      reject(failure)
    })
  })
}

export function defaultRunner(): CliRunner {
  let resolved: string | null = null
  return async (args) => {
    if (resolved) return execOnce(resolved, args)
    for (const candidate of cliCandidates(process.platform, process.execPath, process.env.PATH)) {
      try {
        const out = await execOnce(candidate, args)
        resolved = candidate
        return out
      } catch (error) {
        // Only a missing binary moves on to the next candidate. A timeout or a real CLI error is the
        // answer: retrying it on another path would double the wait and hide the real message.
        if ((error as CliError).code !== 'ENOENT') throw error
      }
    }
    throw new Error("Could not find Orca's command-line tool (orca). Install it from Orca's settings.")
  }
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((item) => b.has(item))
}

function samePath(a: string, b: string): boolean {
  const trim = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p)
  return trim(a) === trim(b)
}

/** Command ids in orca-plugin.json's `contributes.commands`. */
export const NEXT_CHAT_COMMAND = 'agents.nextChat'
export const NEXT_PROJECT_COMMAND = 'agents.nextProject'
export const PREVIOUS_PROJECT_COMMAND = 'agents.previousProject'
export const NEXT_CHAT_IN_PROJECT_COMMAND = 'agents.nextChatInProject'
export const PREVIOUS_CHAT_IN_PROJECT_COMMAND = 'agents.previousChatInProject'
export const SHOW_PANEL_COMMAND = 'agents.showPanel'
/** `agents.project1` … `agents.project9`: the Nth project in the picker's alphabetical order, or on the Status tab the Nth status group. */
export const PROJECT_COMMAND_PREFIX = 'agents.project'
/** Plugin storage key for closed finished projects. */
const DISMISSED_KEY = 'dismissed'
/** At most this many chat titles per reason in the "left out" log line. */
const LOG_TITLES = 20
/** The panel id in orca-plugin.json's `contributes.panels`. */
const PANEL_ID = 'board'
/** This plugin's manifest id; its key is `<publisher>.agent-board`, or `local.agent-board` in development. */
const PLUGIN_ID = 'agent-board'
/** Status bar item id in orca-plugin.json's `contributes.statusBarItems`. */
export const STATUS_ITEM = 'next-chat'
/** How long the status bar shows a shortcut's result before it goes back to its resting label. */
export const FLASH_MS = 4_000
const MAC = process.platform === 'darwin'
/** The default shortcut as the platform writes it: Mod is Cmd on macOS and Ctrl elsewhere. */
const SHORTCUT = keyLabel(SHORTCUT_KEYS.nextChat, MAC)
const RESTING = { text: 'Agents', icon: 'agent', tone: 'neutral', tooltip: `Go to the next chat that needs you (${SHORTCUT})` } as const

type OpenTarget = PluginRequestInput<'board.open'>
type OpenResult = PluginRequestOutput<'board.open'>

/**
 * What Orca's in-process workspace list says, reduced to what a reload depends on. `open` holds the
 * workspaces Orca lists, or null when the list was cut short and cannot be trusted for that.
 * `idle` holds the workspaces with no open chat (`agents.list` is empty), e.g. after you close a
 * chat from Orca's sidebar. Workspaces are matched to chats by id (`placeOf`), never by folder
 * alone: several folder workspaces can share one folder.
 */
type Status = { key: string; working: boolean; open: Place[] | null; idle: Place[] }

function placeIds(places: readonly Place[]): Set<string> {
  return new Set(places.map((place) => place.id))
}

/** A status an `agent.status.changed` event gave a chat, newer than the CLI answer it patches. */
type Patch = { group: GroupId; since: number; at: number }

type AgentEvent = {
  paneKey: string
  state: string
  receivedAt: number
  mainAgent?: { outcome?: string; stateStartedAt: number }
}

/** Selects no tab, so a test that passes no `revealChat` never reaches the running Orca. */
const noReveal: RevealChat = () => Promise.reject(new Error('selecting chat tabs is off'))

export function createActivate(run: CliRunner, clock: () => number = Date.now, system: CloudSystem = defaultSystem(), revealChat: RevealChat = noReveal) {
  return function activate(orca: OrcaWorkerApi): void {
    /** `base` is the last CLI answer as built; `board` is it with event patches laid over. */
    let cached: { base: Board; board: Board; at: number; status: string } | null = null
    let repos: { list: Repo[]; at: number } | null = null
    let inflight: Promise<Board> | null = null
    let lastLoadAt = Number.NEGATIVE_INFINITY
    let lastError: Error | null = null
    /** Event statuses by pane key, kept until a CLI answer is at least as new. */
    const patches = new Map<string, Patch>()
    /** Removed workspaces by id and when, so a CLI answer that predates the removal cannot bring them back. */
    const removed = new Map<string, { place: Place; at: number }>()
    /** An event named a chat the board does not have yet (a new chat): the next request reloads. */
    let unknownChat = false
    /**
     * Panes still unknown after the reload they caused (e.g. sub-agents), and when: they do not force
     * another reload until STALE_MS has passed, so a chat the CLI listed late still shows up.
     */
    const unmatched = new Map<string, number>()
    let unknownPanes = new Set<string>()
    /** Workspaces with no open chat, from the last status check; their rows are hidden. */
    let idle: Place[] = []
    /** The row last opened from the board, by a shortcut or a click; where the section shortcuts start. */
    let lastOpened: string | null = null
    /**
     * The workspace Orca shows, from `workspace.changed` (null: none, or not one Orca lists);
     * undefined until the first event. Marks the panel's current row (see `shownChat`).
     */
    let focus: Place | null | undefined
    /** The cloud session last opened from the board, until the person moves to a workspace. */
    let openCloud: string | null = null
    let reveal: Board['reveal']

    /**
     * Each workspace's agent state, unread flag and number of open chats. `lastActivityAt` is left
     * out on purpose: a working agent bumps it constantly, which would turn every check into a
     * reload. The chat count is what changes when you close a chat: Orca raises no event for that
     * and the workspace state stays the same. Both calls are in-process (about 30 ms for 35
     * workspaces), not CLI runs.
     */
    async function status(): Promise<Status | null> {
      try {
        const { workspaces, truncated } = await orca.host.call('workspace.list', { includeStatus: true })
        const counts = await Promise.all(
          workspaces.map((w) =>
            orca.host
              .call('agents.list', { workspaceId: w.id })
              .then((answer) => answer.agents.length)
              .catch(() => null)
          )
        )
        const parts = workspaces.map(
          (w, i) => `${w.id}:${w.status?.state ?? '-'}:${w.status?.unread ? 1 : 0}:${counts[i] ?? '?'}`
        )
        return {
          key: parts.sort().join('|'),
          working: workspaces.some((w) => w.status?.state === 'working'),
          open: truncated ? null : workspaces,
          idle: workspaces.filter((_, i) => counts[i] === 0)
        }
      } catch (error) {
        // Without the cheap check, fall back to time: reload at most once per MIN_GAP_MS.
        orca.log(`workspace status unavailable: ${error instanceof Error ? error.message : String(error)}`)
        return null
      }
    }

    async function readRepos(): Promise<Repo[]> {
      if (repos && clock() - repos.at < REPO_TTL_MS) return repos.list
      const list = unwrap(parseCli<{ repos?: Repo[] }>(await run(['repo', 'list', '--json']))).repos ?? []
      repos = { list, at: clock() }
      return list
    }

    /**
     * Lays event statuses and removals over a CLI answer (always the unpatched one, so a patch is
     * judged against what the CLI said). A patch is dropped once the answer has caught up with it
     * (same group, or a state change at least as new) or after PATCH_TTL_MS.
     */
    /**
     * `trusted` is false when the board was built without Orca's workspace list (cut short or
     * unreadable): stale chats of closed workspaces can then show up and would wrongly reopen a
     * closed project, so a closed project may show this once but stays closed.
     */
    function settle(
      board: Board,
      now: number,
      onDrop?: (reason: DropReason, row: BoardRow) => void,
      trusted = lastTrusted
    ): Board {
      for (const [id, { at }] of removed) if (now - at >= REMOVED_TTL_MS) removed.delete(id)
      for (const [pane, patch] of patches) if (now - patch.at >= PATCH_TTL_MS) patches.delete(pane)
      const gone = [...removed.values()].map(({ place }) => place)
      const rows: BoardRow[] = []
      for (const row of board.groups.flatMap((group) => group.rows)) {
        if (gone.length > 0 && placeOf(row, gone)) {
          onDrop?.('removed', row)
          continue
        }
        if (idle.length > 0 && placeOf(row, idle)) {
          onDrop?.('no-open-chat', row)
          continue
        }
        const patch = row.paneKey ? patches.get(row.paneKey) : undefined
        if (patch && row.paneKey) {
          if (row.group === patch.group || row.since >= patch.since || now - patch.at >= PATCH_TTL_MS) {
            patches.delete(row.paneKey)
          } else {
            rows.push({ ...row, group: patch.group, since: patch.since })
            continue
          }
        }
        rows.push(row)
      }
      rows.push(...cloud.rows())
      const shown = hideDismissed(rows, dismissed)
      if (trusted && Object.keys(shown.live).length !== Object.keys(dismissed).length) {
        // A closed project came back (a chat in it changed): forget that it was closed.
        dismissed = shown.live
        saveDismissed()
      }
      return {
        ...board,
        groups: groupRows(shown.rows),
        total: shown.rows.length,
        closed: shown.closed,
        mac: MAC,
        current: shown.rows.some((row) => row.key === openCloud) ? openCloud : shownChat(shown.rows, focus, lastOpened),
        ...(reveal ? { reveal } : {})
      }
    }

    /** Whether the board's last CLI answer was filtered by Orca's workspace list (see settle). */
    let lastTrusted = true
    /**
     * Closed finished projects, read from the plugin's storage before the first board. If that read
     * fails, closes work for this session but are not saved (a save would overwrite the stored
     * ones), and the next reload reads again.
     */
    let dismissed: Dismissals = {}
    let dismissedLoaded = false
    function readDismissed(): Promise<void> {
      return orca.host
        .call('storage.get', { key: DISMISSED_KEY })
        .then(({ value }) => {
          // Closes made before the read stay, on top of the stored ones.
          dismissed = Object.assign(parseDismissals(value), dismissed)
          dismissedLoaded = true
        })
        .catch((error: unknown) => {
          orca.log(`closed projects unavailable: ${error instanceof Error ? error.message : String(error)}`)
        })
    }
    let dismissedReady = readDismissed()
    function saveDismissed(): void {
      if (!dismissedLoaded) {
        orca.log('closed projects not saved: the stored ones could not be read')
        return
      }
      orca.host.call('storage.set', { key: DISMISSED_KEY, value: { ...dismissed } }).catch((error: unknown) => {
        orca.log(`saving closed projects failed: ${error instanceof Error ? error.message : String(error)}`)
      })
    }

    let pushTimer: ReturnType<typeof setTimeout> | null = null
    /** Sends the cached board to every open panel, once per burst of events. */
    function push(): void {
      if (pushTimer) return
      pushTimer = setTimeout(() => {
        pushTimer = null
        if (!cached) return
        try {
          orca.panels.post('board.changed', cached.board)
        } catch (error) {
          // Too large or rate-limited: panels still get the board on their next request.
          orca.log(`board push failed: ${error instanceof Error ? error.message : String(error)}`)
        }
      }, PUSH_DEBOUNCE_MS)
      ;(pushTimer as { unref?: () => void }).unref?.()
    }

    /** Re-lays the patches over the last CLI answer, newer than the board panels saw, and pushes it. */
    function resettle(): void {
      if (!cached) return
      const next = settle(cached.base, clock())
      cached = { ...cached, board: { ...next, updatedAt: Math.max(clock(), cached.board.updatedAt + 1) } }
      push()
    }

    /**
     * Moves a chat to its new group the moment Orca reports it, with no CLI run. The workspace-level
     * status the reload check reads misses this when another chat in the same workspace is already
     * working, and a reload is limited to one per MIN_GAP_MS anyway.
     */
    function onAgentStatus(event: AgentEvent): void {
      if (!event.paneKey) return
      const since = event.mainAgent?.stateStartedAt ?? event.receivedAt
      const group = groupOfEvent(event.state, event.mainAgent?.outcome)
      const find = (board: Board | undefined) =>
        board?.groups.flatMap((g) => g.rows).find((r) => r.paneKey === event.paneKey)
      const base = find(cached?.base)
      // A chat of a closed project is not on the board but is in the CLI answer: a change to it
      // must still land, so the project comes back at once.
      const row = find(cached?.board) ?? base
      if (!cached || !row || !base) {
        const at = unmatched.get(event.paneKey)
        if (at === undefined || clock() - at >= STALE_MS) {
          unmatched.delete(event.paneKey)
          unknownChat = true
          unknownPanes.add(event.paneKey)
        }
        return
      }
      // An event older than what the CLI already reported changes nothing.
      if (row.group === group || since < base.since) return
      patches.set(event.paneKey, { group, since, at: clock() })
      orca.log(`event: "${row.title}" ${row.group} -> ${group}`)
      resettle()
    }

    /** Drops a removed workspace's chats now; the CLI may list it until its next answer. */
    function onWorkspaceRemoved(event: { workspaceId: string; workspaceListId?: string; kind: string; path: string }): void {
      const id = event.workspaceListId ?? event.workspaceId
      removed.set(id, { place: { id, kind: event.kind, path: event.path, hostId: null }, at: clock() })
      orca.log(`event: workspace ${id} removed at ${event.path}`)
      resettle()
    }

    /**
     * Logs which chats a reload left out and why, so a chat missing from the board can be traced
     * with `orca plugin logs`. Titles are logged only when the list changes, counts every time.
     */
    let lastDropped = ''
    function logDropped(shown: number, dropped: Map<DropReason, string[]>): void {
      const counts = [...dropped].map(([reason, titles]) => `${reason} ${titles.length}`).join(', ')
      orca.log(`cli load: ${shown} chats shown${counts ? `; left out: ${counts}` : ''}`)
      const list = (titles: string[]) =>
        titles.slice(0, LOG_TITLES).map((t) => `"${t}"`).join(', ') +
        (titles.length > LOG_TITLES ? ` and ${titles.length - LOG_TITLES} more` : '')
      const detail = [...dropped].map(([reason, titles]) => `${reason}: ${list(titles)}`).join('; ')
      if (detail !== lastDropped && detail) orca.log(`left out ${detail}`)
      lastDropped = detail
    }

    function load(statusKey: string, open: Place[] | null): Promise<Board> {
      if (inflight) return inflight
      // New chats this reload is for; handed back if it fails.
      const asked = unknownPanes
      unknownChat = false
      unknownPanes = new Set()
      inflight = (async () => {
        lastLoadAt = clock()
        const [psOut, repoList] = await Promise.all([
          run(['worktree', 'ps', '--limit', PS_LIMIT, '--json']),
          readRepos(),
          cloud.ready(),
          dismissedLoaded ? undefined : (dismissedReady = dismissedReady.then(() => (dismissedLoaded ? undefined : readDismissed())))
        ])
        const dropped = new Map<DropReason, string[]>()
        const base = buildBoard(unwrap(parseCli<PsResult>(psOut)), repoList, clock(), open, (reason, agent) => {
          dropped.set(reason, [...(dropped.get(reason) ?? []), titleOf(agent)])
        })
        lastTrusted = open !== null
        const settled = settle(base, clock(), (reason, row) => {
          dropped.set(reason, [...(dropped.get(reason) ?? []), row.title])
        })
        logDropped(settled.total, dropped)
        // Never older than a board an event already pushed, or panels would ignore it.
        const board = { ...settled, updatedAt: Math.max(settled.updatedAt, (cached?.board.updatedAt ?? 0) + 1) }
        // The status read before this load: if it moved while `ps` ran, the next check reloads.
        cached = { base, board, at: clock(), status: statusKey }
        // Panes the reload did not turn into rows (sub-agents, cleared chats) do not ask again.
        const known = new Set(board.groups.flatMap((g) => g.rows).map((r) => r.paneKey))
        for (const pane of asked) if (!known.has(pane)) unmatched.set(pane, clock())
        for (const [pane, at] of unmatched) if (clock() - at >= STALE_MS) unmatched.delete(pane)
        return board
      })()
        .then((board) => {
          lastError = null
          return board
        })
        .catch((error: Error) => {
          lastError = error
          // The reload a new chat asked for did not happen: ask again next time.
          if (asked.size > 0) {
            unknownChat = true
            for (const pane of asked) unknownPanes.add(pane)
          }
          throw error
        })
        .finally(() => {
          inflight = null
        })
      return inflight
    }

    /** The board, reloading only as the resource budget above allows. `force` reloads now. */
    async function getBoard(force: boolean): Promise<Board> {
      if (inflight) return inflight
      if (force) {
        const current = await status()
        if (current) idle = current.idle
        return load(current?.key ?? '', current?.open ?? null)
      }
      const now = clock()
      const current = await status()
      if (current && !sameSet(placeIds(current.idle), placeIds(idle))) {
        // A chat was closed (or opened): show it now; the reload below, when allowed, fills in the rest.
        idle = current.idle
        resettle()
      }
      if (!cached) {
        // A failing CLI must not be retried on every panel poll: repeat its error inside the gap.
        if (lastError && now - lastLoadAt < MIN_GAP_MS) throw lastError
        return load(current?.key ?? '', current?.open ?? null)
      }
      const changed = current === null || current.key !== cached.status || unknownChat
      const stale = (current?.working ?? true) && now - cached.at >= STALE_MS
      if (!changed && !stale) return cached.board
      // Changed, but a load ran moments ago: answer the last board; the panel asks again shortly.
      if (now - lastLoadAt < MIN_GAP_MS) return cached.board
      return load(current?.key ?? '', current?.open ?? null)
    }

    /** Counts `show` calls: a slow one must not pull Orca back from the chat opened after it. */
    let latestShow = 0
    /**
     * Makes a native chat's tab the active one in its workspace, just opened: opening a
     * workspace alone brings back whichever tab was last used there. False when the row is not a
     * native chat, a newer `show` took over, or Orca would not select it.
     */
    async function selectTab(key: string | undefined, turn: number): Promise<boolean> {
      const row = key && cached?.base.groups.flatMap((g) => g.rows).find((r) => r.key === key)
      if (!row || !isNativeChat(row.paneKey) || turn !== latestShow) return false
      const failed = (error: unknown) => {
        orca.log(`selecting the chat's tab failed: ${error instanceof Error ? error.message : String(error)}`)
        return false
      }
      try {
        const { settled } = await revealChat({ sessionId: row.key, worktreeId: row.worktreeId }, () => turn === latestShow)
        // Not waited for: a shortcut press is dropped while the last one still runs.
        settled.catch(failed)
        return turn === latestShow
      } catch (error) {
        return failed(error)
      }
    }
    /**
     * Shows a row's chat. A terminal agent's own pane is focused when Orca's agent list for the
     * workspace names its terminal (matched on when it entered its current state); a native chat
     * has no terminal, so its workspace is shown and then its tab selected (`selectTab`). The
     * workspace is found by id (`placeOf`): several folder workspaces can share one folder, and
     * opening the first one there would show another workspace's chats.
     * `focused` says whether the chat's own pane or tab is the one Orca shows.
     */
    async function show(target: OpenTarget): Promise<OpenResult & { focused?: boolean }> {
      const { worktreeId, workspaceKind, path, hostId, key, since } = target
      const turn = ++latestShow
      const chat = { worktreeId, workspaceKind, path, hostId }
      const { workspaces } = await orca.host.call('workspace.list')
      const match = placeOf(chat, workspaces)
      if (match) {
        if (since) {
          try {
            const { agents } = await orca.host.call('agents.list', { workspaceId: match.id })
            const terminalId = agents.find((a) => a.terminalId && a.stateStartedAt === since)?.terminalId
            if (terminalId && (await orca.host.call('terminal.focus', { terminalId })).focused) {
              reached(key, match)
              return { opened: true, focused: true }
            }
          } catch (error) {
            orca.log(`focusing the chat's pane failed: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
        await orca.host.call('workspace.open', { workspaceId: match.id })
        if (turn === latestShow) reached(key, match)
        const focused = await selectTab(key, turn)
        return { opened: true, focused }
      }
      if (workspaceKind === 'git' && worktreeId) {
        const answer = await run(['worktree', 'activate', '--worktree', `id:${worktreeId}`, '--json'])
        const envelope = parseCli<{ activated?: boolean }>(answer)
        if (envelope?.ok === false) {
          return { opened: false, reason: envelope.error?.message ?? 'Orca could not open that workspace.' }
        }
        if (turn === latestShow) reached(key, placeOfRow(chat))
        const focused = await selectTab(key, turn)
        return { opened: true, focused }
      }
      orca.log(`board.open: no workspace ${worktreeId || '(no id)'} at ${path} on ${hostId ?? 'this machine'}`)
      return { opened: false, reason: 'Orca no longer lists this workspace.' }
    }
    /**
     * A row the person reached: the section shortcuts start from it while its workspace has focus,
     * and panels mark it. Its workspace is taken as focused now; Orca's `workspace.changed` confirms.
     */
    function reached(key: string | undefined, place: Place): void {
      if (!key) return
      lastOpened = key
      openCloud = null
      focus = { id: place.id, kind: place.kind, path: place.path, hostId: place.hostId }
      resettle()
    }
    /**
     * How many other chats on the board share a chat's workspace. When the chat's own tab could not
     * be selected, any of them may show.
     */
    function othersIn(chat: OpenTarget): number {
      if (!chat.key) return 0
      const workspace = placeOfRow(chat)
      return (cached?.board.groups ?? []).flatMap((g) => g.rows).filter((r) => r.key !== chat.key && runsIn(r, workspace)).length
    }
    async function open(target: OpenTarget): Promise<OpenResult> {
      const { opened, reason, focused } = await show(target)
      if (reason !== undefined) return { opened, reason }
      const others = opened && !focused ? othersIn(target) : 0
      return others > 0 ? { opened, others } : { opened }
    }

    /** Closes finished projects on the board (not in Orca); each comes back when a chat in it changes. */
    async function dismissProjects({ projects }: { projects: string[] }): Promise<Board> {
      const board = await getBoard(false)
      dismissed = dismiss(board, projects, dismissed, clock())
      saveDismissed()
      resettle()
      return cached?.board ?? board
    }
    /** Shows every closed project again. */
    async function restoreProjects(): Promise<Board> {
      dismissed = {}
      saveDismissed()
      resettle()
      return cached?.board ?? (await getBoard(false))
    }

    const cloud = createCloud({
      orca,
      system,
      clock,
      changed: resettle,
      opened: (key) => {
        lastOpened = openCloud = key
        resettle()
      },
      emojiOf: (project) => {
        const icon = repos?.list.find((repo) => repo.displayName === project)?.repoIcon
        return icon?.type === 'emoji' ? (icon.emoji ?? '') : ''
      }
    })

    orca.events.on('agent.status.changed', onAgentStatus)
    orca.events.on('workspace.removed', onWorkspaceRemoved)
    // A workspace made again where one was just removed: its chats may show at once. A Git worktree
    // can come back under another list id at the same path; a folder workspace only by its id.
    orca.events.on('workspace.created', (event) => {
      const id = event.workspaceListId ?? event.workspaceId
      for (const [key, { place }] of removed) {
        if (key === id || (place.kind !== 'folder' && event.kind !== 'folder' && samePath(place.path, event.path))) {
          removed.delete(key)
          unknownChat = true
        }
      }
    })
    orca.panels.handle('board.get', (input) => {
      cloud.panelAsked()
      return getBoard(input?.force === true)
    })
    orca.panels.handle('board.open', open)
    orca.panels.handle('board.dismiss', dismissProjects)
    orca.panels.handle('board.restore', restoreProjects)

    type Tone = 'neutral' | 'success' | 'warning' | 'danger'
    type Answer = { answer: string; tone: Tone }

    /**
     * Registers a shortcut command. Orca drops a keyboard command's return value, so each one shows
     * its result in the status bar too; a failure becomes a message instead of a dead key. A null
     * answer means the result is already on screen, so nothing is flashed.
     */
    function command(id: string, label: string, act: () => Promise<Answer | null>, failure = 'Could not check your chats'): void {
      // A held key repeats the command; a press while the last one still runs is dropped.
      let running = false
      orca.commands.register(id, async () => {
        if (running) return ''
        running = true
        const result = await act()
          .catch((error: unknown) => ({
            answer: `${failure}: ${error instanceof Error ? error.message : String(error)}`,
            tone: 'danger' as const
          }))
          .finally(() => {
            running = false
          })
        if (!result) return ''
        orca.log(`${label}: ${result.answer}`)
        flash(result.answer, result.tone)
        return result.answer
      })
    }

    /**
     * Opens a row's chat, tells open panels which chat that is, and words the result. When
     * the chat's tab could not be selected and its workspace has other chats, Orca shows whichever
     * tab was last open there, so the answer says to pick it.
     */
    async function goTo(row: BoardRow, answer: string): Promise<Answer> {
      if (row.cloud) {
        // It has no workspace to show, so the panel opens on it.
        lastOpened = openCloud = row.key
        reveal = { key: row.key, at: clock() }
        resettle()
        await showPanel()
        return { answer, tone: toneOf(row) }
      }
      const result = await show({ ...row, since: row.since || undefined })
      if (!result.opened) return { answer: result.reason ?? 'Could not open that chat.', tone: 'danger' }
      try {
        orca.panels.post('board.focus', { key: row.key, project: row.project, group: row.group })
      } catch (error) {
        orca.log(`focus push failed: ${error instanceof Error ? error.message : String(error)}`)
      }
      const others = result.focused ? 0 : othersIn(row)
      if (others > 0) {
        return { answer: `${answer}: pick it in Orca's chat tabs (its workspace has ${others + 1} chats)`, tone: 'neutral' }
      }
      return { answer, tone: toneOf(row) }
    }
    const toneOf = (row: BoardRow): Tone => (row.group === 'failed' ? 'danger' : row.group === 'needs-you' ? 'warning' : 'success')

    /**
     * The workspace Orca names by `id`, or null for none or one it cannot match. Orca's focus
     * reports name a workspace by id only; `workspace.list` gives the rest, and a board row's CLI
     * worktree id is the fallback for a workspace that list does not name the same. Throws when
     * Orca's workspace list cannot be read.
     */
    async function placeById(id: string | undefined): Promise<Place | null> {
      if (!id) return null
      const { workspaces } = await orca.host.call('workspace.list')
      const match = workspaces.find((w) => w.id === id)
      if (match) return { id: match.id, kind: match.kind, path: match.path, hostId: match.hostId }
      const row = cached?.board.groups.flatMap((g) => g.rows).find((r) => r.worktreeId === id)
      return row ? placeOfRow(row) : null
    }
    /** The workspace Orca shows now, or null when none is focused or it cannot be matched. */
    async function focusedPlace(): Promise<Place | null> {
      // The person is on a cloud session: the section shortcuts go on from it, not from the workspace behind it.
      if (openCloud) return null
      try {
        return await placeById((await orca.host.call('workspace.readContext'))?.workspaceId)
      } catch (error) {
        orca.log(`focused workspace unavailable: ${error instanceof Error ? error.message : String(error)}`)
        return null
      }
    }

    // The person moved to another workspace, by any means (Orca's sidebar, tabs, another plugin):
    // the panel's marked row follows, so it never points at a chat Orca no longer shows. Only the
    // newest report is applied; one that cannot be resolved leaves the mark as it was.
    let focusReport = 0
    orca.events.on('workspace.changed', ({ context }) => {
      const report = ++focusReport
      placeById(context?.workspaceId)
        .then((place) => {
          if (report !== focusReport || (focus !== undefined && (focus?.id ?? null) === (place?.id ?? null))) return
          focus = place
          openCloud = null
          resettle()
        })
        .catch((error: unknown) => {
          orca.log(`focused workspace unavailable: ${error instanceof Error ? error.message : String(error)}`)
        })
    })

    // Mod+Shift+U by default (orca-plugin.json); rebindable in Orca's keyboard settings. Each press
    // opens the next chat that wants the person, wrapping round, so repeated presses walk the queue.
    let lastVisited: string | null = null
    command(NEXT_CHAT_COMMAND, 'next chat', async () => {
      const row = nextAttention(attentionQueue(await getBoard(false)), lastVisited)
      if (!row) return { answer: 'No chat needs you right now.', tone: 'neutral' }
      lastVisited = row.key
      return goTo(row, `${STATUS_LABELS[row.group]}: ${row.title} (${row.project})`)
    })

    /**
     * The panel's tab, which the section shortcuts follow: next/previous, 1 to 9 and chat-in-section
     * step through projects on the Projects tab and through status groups on the Status tab. The
     * panel keeps its tab in the plugin's storage, so this holds while the panel is closed too.
     */
    async function tab(): Promise<GroupBy> {
      try {
        const { value } = await orca.host.call('storage.get', { key: GROUP_BY_KEY })
        return value === 'status' ? 'status' : 'project'
      } catch (error) {
        orca.log(`panel tab unavailable, using Projects: ${error instanceof Error ? error.message : String(error)}`)
        return 'project'
      }
    }
    function projectAnswer(row: BoardRow): string {
      const place = row.emoji ? `${row.emoji} ${row.project}` : row.project
      return `${place}: ${row.title} (${STATUS_LABELS[row.group]})`
    }
    function statusAnswer(row: BoardRow): string {
      return `${STATUS_LABELS[row.group]}: ${row.title} (${row.project})`
    }
    const sectionAnswer = (row: BoardRow, by: GroupBy) => (by === 'project' ? projectAnswer(row) : statusAnswer(row))

    // Sections in the tab's order (projects most urgent first, or Needs you, Failed, Working, Done),
    // starting from the focused workspace. Each press opens the next section's first chat, wrapping round.
    async function goToSection(step: 1 | -1): Promise<Answer> {
      const [by, board] = await Promise.all([tab(), getBoard(false)])
      const list = sections(board, by)
      const from = await focusedPlace()
      const row = stepSection(list, locate(list, from, lastOpened), by, step)
      if (!row) return { answer: 'No chats on the board yet.', tone: 'neutral' }
      return goTo(row, sectionAnswer(row, by))
    }
    command(NEXT_PROJECT_COMMAND, 'next section', () => goToSection(1))
    command(PREVIOUS_PROJECT_COMMAND, 'previous section', () => goToSection(-1))

    // Mod+Alt+1 … 9: the Nth project in the panel picker's alphabetical order, or on the Status tab
    // the Nth status group, so a number keeps its meaning while statuses change.
    for (let n = 1; n <= 9; n++) {
      command(`${PROJECT_COMMAND_PREFIX}${n}`, `section ${n}`, async () => {
        const [by, board] = await Promise.all([tab(), getBoard(false)])
        const list = numberedSections(board, by)
        const section = list[n - 1]
        if (!section) {
          return by === 'project'
            ? { answer: `No project ${n}: the board has ${list.length}.`, tone: 'neutral' }
            : { answer: `No status ${n}: the Status tab has ${list.length} (${list.map((s) => STATUS_LABELS[s.id as GroupId]).join(', ')}).`, tone: 'neutral' }
        }
        const row = section.rows[0]
        if (!row) return { answer: `No chat in ${STATUS_LABELS[section.id as GroupId]}.`, tone: 'neutral' }
        return goTo(row, `${n}. ${sectionAnswer(row, by)}`)
      })
    }

    // The chats of the current section, in the order the tab lists them, wrapping round.
    async function goToChatInSection(step: 1 | -1): Promise<Answer> {
      const [by, board] = await Promise.all([tab(), getBoard(false)])
      const list = sections(board, by)
      const from = await focusedPlace()
      const current = locate(list, from, lastOpened)
      if (!current) return { answer: 'This workspace has no chat on the board.', tone: 'neutral' }
      const row = stepInSection(list, current, by, step)
      if (!row || row.key === current.key) {
        const place = by === 'project' ? current.project : STATUS_LABELS[current.group]
        return { answer: `${place} has one chat: ${current.title}`, tone: 'neutral' }
      }
      // `show` remembers the row even when Orca cannot select a native chat, so the next press moves on.
      return goTo(row, `${row.title} (${STATUS_LABELS[row.group]}, ${row.project})`)
    }
    command(NEXT_CHAT_IN_PROJECT_COMMAND, 'next chat in section', () => goToChatInSection(1))
    command(PREVIOUS_CHAT_IN_PROJECT_COMMAND, 'previous chat in section', () => goToChatInSection(-1))

    // Plugins cannot show a sidebar panel through the host API, but the `orca` CLI can. The plugin's
    // key differs between an installed copy and a development one, so it is looked up once.
    let pluginKey: string | null = null
    async function resolvePluginKey(): Promise<string> {
      if (pluginKey) return pluginKey
      type Listed = { pluginKey?: string; status?: string; panels?: { id?: string }[] }
      const { plugins = [] } = unwrap(parseCli<{ plugins?: Listed[] }>(await run(['plugin', 'list', '--json'])))
      const ours = plugins.filter(
        (p) => p.pluginKey?.endsWith(`.${PLUGIN_ID}`) && p.panels?.some((panel) => panel.id === PANEL_ID)
      )
      const key = (ours.find((p) => p.status === 'running') ?? ours[0])?.pluginKey
      if (!key) throw new Error('Orca does not list the Agent Board plugin.')
      pluginKey = key
      return key
    }
    async function showPanel(): Promise<void> {
      const openPanel = async (key: string) =>
        unwrap(parseCli<unknown>(await run(['plugin', 'open', key, '--panel', PANEL_ID, '--json'])))
      const key = await resolvePluginKey()
      try {
        await openPanel(key)
      } catch (error) {
        // Most failures (a full-page view such as Settings is showing) are not about the key, so
        // the key is kept. Only an unknown key, as after a reinstall under another key, is looked
        // up again, and the open retried once with the new key.
        if (!/not (found|installed)|unknown plugin|no plugin/i.test(error instanceof Error ? error.message : '')) throw error
        pluginKey = null
        const fresh = await resolvePluginKey()
        if (fresh === key) throw error
        await openPanel(fresh)
      }
    }
    command(
      SHOW_PANEL_COMMAND,
      'show panel',
      async () => {
        await showPanel()
        return null
      },
      'Could not show the Agents panel'
    )

    // Orca drops a keyboard command's return value, so without this a press that finds nothing
    // looks like a dead key. The status bar shows the result briefly, then its resting label.
    let flashTimer: ReturnType<typeof setTimeout> | null = null
    function setItem(patch: { text: string; tone: Tone; tooltip?: string; icon?: typeof RESTING.icon }): void {
      orca.host.call('statusBar.update', { id: STATUS_ITEM, ...patch }).catch((error: unknown) => {
        orca.log(`status bar update failed: ${error instanceof Error ? error.message : String(error)}`)
      })
    }
    function flash(answer: string, tone: Tone): void {
      const text = answer.length > 64 ? `${answer.slice(0, 63)}…` : answer
      setItem({ text, tone, tooltip: answer.slice(0, 256) })
      if (flashTimer) clearTimeout(flashTimer)
      flashTimer = setTimeout(() => {
        flashTimer = null
        setItem({ ...RESTING })
      }, FLASH_MS)
      // Node's timer has unref(); keep the flash from holding the worker open at shutdown.
      ;(flashTimer as { unref?: () => void }).unref?.()
    }
  }
}

export default createActivate(defaultRunner(), Date.now, defaultSystem(), defaultRevealChat())
