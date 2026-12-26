// Turns `orca worktree ps --json` and `orca repo list --json` output into the rows the panel shows.
// Pure functions only, so tests can feed them fixtures.
import type { CloudView } from './cloud'

/**
 * A chat's status group. `cleared` is a finished chat you cleared in Orca: Orca's sidebar then shows
 * it with no status, so the board does not call it Done either. `unknown` is a cloud session whose
 * last check read nothing.
 */
export type GroupId = 'needs-you' | 'failed' | 'working' | 'unknown' | 'done' | 'cleared'

export type BoardRow = {
  /** Orca session id of the chat or terminal agent; unique per row. */
  key: string
  /** The pane Orca's `agent.status.changed` events name, so an event can update this row in place. */
  paneKey: string | null
  group: GroupId
  /** What the chat is for: its conversation name, task title or first prompt line. */
  title: string
  /** Project the workspace belongs to, as Orca's sidebar names it. */
  project: string
  /** Project emoji from Orca's project icon setting, or an empty string. */
  emoji: string
  /** Workspace name, or null when it only repeats the project name. */
  workspace: string | null
  /** Agent kind, e.g. claude or codex. */
  agent: string | null
  /** The agent's last reply, cut to one short line. */
  preview: string
  unread: boolean
  /** Milliseconds since the epoch when the agent entered its current state. */
  since: number
  worktreeId: string
  workspaceKind: string
  path: string
  /** Host that owns the workspace (`local`, `ssh:…`, `runtime:…`), or null when Orca records none. */
  hostId: string | null
  /** Set for a Claude session that runs in the cloud and has no workspace here. */
  cloud?: CloudView
}

export type BoardGroup = { id: GroupId; label: string; rows: BoardRow[] }

export type Board = {
  groups: BoardGroup[]
  total: number
  updatedAt: number
  /** True when Orca's CLI cut the workspace list short, so some chats are missing. */
  truncated?: boolean
  /** Hosts (e.g. paired servers) the CLI could not cover, so their chats are missing. */
  missingHosts?: string[]
  /** Finished projects the person closed, hidden until one of their chats changes. */
  closed?: string[]
  /** Whether Orca runs on macOS, so shortcut hints say ⌘ and ⌥ instead of Ctrl and Alt. */
  mac?: boolean
  /** The chat Orca shows now, as far as a plugin can tell (see `shownChat`); the panel marks its row. */
  current?: string | null
  /** A shortcut went to this cloud session at `at`: the panel opens it, also when it was closed then. */
  reveal?: { key: string; at: number }
}

export type PsAgent = {
  orcaSessionId?: string | null
  paneKey?: string | null
  state?: string | null
  agentType?: string | null
  prompt?: string | null
  taskTitle?: string | null
  displayName?: string | null
  conversationName?: string | null
  lastAssistantMessage?: string | null
  stateStartedAt?: number | null
  updatedAt?: number | null
  mainAgent?: { state?: string | null; outcome?: string | null; stateStartedAt?: number | null } | null
  activity?: { listed?: boolean; status?: string | null; unread?: boolean; sortAt?: number | null } | null
}

export type PsWorktree = {
  worktreeId?: string
  workspaceKind?: string
  repoId?: string
  repo?: string
  path?: string
  hostId?: string | null
  displayName?: string | null
  branch?: string | null
  isArchived?: boolean
  agents?: PsAgent[]
}

export type PsResult = {
  worktrees?: PsWorktree[]
  truncated?: boolean
  hostScope?: { hostIds?: string[]; omittedHostIds?: string[] } | null
}

export type Repo = {
  id?: string
  displayName?: string
  repoIcon?: { type?: string; emoji?: string } | null
}

type CliEnvelope<T> = { ok?: boolean; result?: T; error?: { message?: string } }

const GROUP_LABELS: Record<GroupId, string> = {
  'needs-you': 'Needs you',
  failed: 'Failed',
  working: 'Working',
  unknown: 'Unknown',
  done: 'Done',
  cleared: 'Cleared'
}

const GROUP_ORDER: GroupId[] = ['needs-you', 'failed', 'working', 'unknown', 'done', 'cleared']
/** Unknown has no number, so the numbers of the others are the same with and without cloud sessions. */
const NUMBERED = GROUP_ORDER.filter((id) => id !== 'unknown')

const NEEDS_YOU = new Set(['blocked', 'waiting', 'permission', 'needs-input', 'input'])
const FAILED_OUTCOMES = new Set(['failure', 'interruption'])
const WORKING = new Set(['working', 'monitoring', 'running'])

/** Parses a `--json` answer, with a readable error when the CLI printed something else. */
export function parseCli<T>(text: string): CliEnvelope<T> | null {
  try {
    return JSON.parse(text) as CliEnvelope<T> | null
  } catch {
    const head = text.trim().split('\n')[0]?.slice(0, 120) ?? ''
    throw new Error(head ? `orca CLI did not answer JSON: ${head}` : 'orca CLI printed nothing')
  }
}

/** Reads the `result` object Orca's CLI wraps every `--json` answer in. */
export function unwrap<T>(envelope: CliEnvelope<T> | null): T {
  if (!envelope || typeof envelope !== 'object') throw new Error('orca CLI gave no answer')
  if (envelope.ok === false) throw new Error(envelope.error?.message ?? 'orca CLI reported an error')
  if (envelope.result === undefined || envelope.result === null) throw new Error('orca CLI answer had no result')
  return envelope.result
}

/** The group an `agent.status.changed` event puts a chat in: its state and the main agent's outcome. */
export function groupOfEvent(state: string, outcome?: string | null): GroupId {
  return groupOf({ state, mainAgent: { outcome: outcome ?? null } })
}

export function groupOf(agent: PsAgent): GroupId {
  const state = agent.state ?? ''
  const activity = agent.activity?.status ?? ''
  if (NEEDS_YOU.has(state) || NEEDS_YOU.has(activity)) return 'needs-you'
  // Orca lists a chat in its activity feed until you clear it there (`listed: false` after). A
  // cleared chat that is not working keeps only its old state, which is not news any more.
  if (agent.activity?.listed === false && !WORKING.has(state)) return 'cleared'
  if (activity === 'failed') return 'failed'
  if (state === 'done' && FAILED_OUTCOMES.has(agent.mainAgent?.outcome ?? '')) return 'failed'
  if (WORKING.has(state) || WORKING.has(activity)) return 'working'
  return 'done'
}

function firstLine(text: string | null | undefined, max: number): string {
  if (!text) return ''
  // Strip markdown markers only where they are markup: leading heading/quote/list marks and paired
  // bold or code marks. Underscores and `#` inside words (claude_cpu_watcher, #123) stay.
  const line = text
    .split('\n')
    .map((part) =>
      part
        .replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+)+/, '')
        .replace(/\*\*|`/g, '')
        .trim()
    )
    .find((part) => part.length > 0)
  if (!line) return ''
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line
}

export function titleOf(agent: PsAgent): string {
  return (
    firstLine(agent.conversationName, 80) ||
    firstLine(agent.taskTitle, 80) ||
    firstLine(agent.displayName, 80) ||
    firstLine(agent.prompt, 80) ||
    'Untitled chat'
  )
}

function shortBranch(branch: string | null | undefined): string {
  return (branch ?? '').replace(/^refs\/heads\//, '')
}

export function workspaceLabel(worktree: PsWorktree, project: string): string | null {
  const name = (worktree.displayName ?? '').trim() || shortBranch(worktree.branch)
  if (!name || name.toLowerCase() === project.toLowerCase()) return null
  return name
}

function trimPath(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, '') : path
}

/** True when `path` is one of `paths`, ignoring a trailing slash. */
export function hasPath(paths: ReadonlySet<string>, path: string): boolean {
  return paths.has(trimPath(path))
}

/** Paths in the form `hasPath` looks up. */
export function pathSet(paths: Iterable<string>): Set<string> {
  return new Set([...paths].map(trimPath))
}

/** A workspace as Orca's `workspace.list` names it: `kind` is `worktree` or `folder`. */
export type Place = { id: string; kind: string; path: string; hostId: string | null }

/** Where a chat runs, as the CLI names its workspace. */
export type ChatPlace = Pick<BoardRow, 'worktreeId' | 'workspaceKind' | 'path' | 'hostId'>

/** A board row's workspace as a `Place`, for when Orca's list does not name it. */
export function placeOfRow(row: ChatPlace): Place {
  return { id: row.worktreeId, kind: isFolder(row) ? 'folder' : 'worktree', path: row.path, hostId: row.hostId }
}

function isFolder(row: ChatPlace): boolean {
  // The CLI says `folder-workspace`, `workspace.list` says `folder`.
  return row.workspaceKind === 'folder-workspace' || row.workspaceKind === 'folder' || row.worktreeId.startsWith('folder:')
}

/**
 * Workspaces in `places` that a chat Orca's list names by another id could be: those at its path
 * on its host, leaving out every `folder:` workspace (that id form is the same in the CLI and the
 * list, so a different one is another workspace). A Git worktree can be any other kind (a
 * folder-type project's worktree is listed as `folder` too); a folder workspace only a folder.
 */
function candidates(row: ChatPlace, places: readonly Place[]): Place[] {
  // A `folder:` chat is named the same in both lists: no id match means its workspace is not listed.
  if (row.worktreeId.startsWith('folder:')) return []
  const at = trimPath(row.path)
  const folder = isFolder(row)
  return places.filter(
    (place) =>
      !place.id.startsWith('folder:') &&
      (!folder || place.kind === 'folder') &&
      trimPath(place.path) === at &&
      (row.hostId === null || place.hostId === null || place.hostId === row.hostId)
  )
}

/**
 * The workspace in `places` a chat runs in, or undefined for none or when it cannot be told. The
 * id decides first: Orca names a folder workspace `folder:<id>` in both the CLI and
 * `workspace.list`, and several folder workspaces can share one folder (one project folder opened
 * as "e2e", "dev items" and so on), so the folder alone never picks one of those. A chat whose
 * workspace the list names by another id (a Git worktree's identity key) falls back to the only
 * workspace at its path that it could be.
 */
export function placeOf(row: ChatPlace, places: readonly Place[]): Place | undefined {
  const byId = row.worktreeId ? places.find((place) => place.id === row.worktreeId) : undefined
  if (byId) return byId
  const found = candidates(row, places)
  return found.length === 1 ? found[0] : undefined
}

/**
 * True when Orca lists the chat's workspace. Unlike `placeOf`, a chat that could be any of several
 * workspaces counts as listed: hiding it would be worse than not knowing which one it is in.
 */
export function listed(row: ChatPlace, places: readonly Place[]): boolean {
  return placeOf(row, places) !== undefined || candidates(row, places).length > 1
}

function chatPlace(worktree: PsWorktree): ChatPlace {
  return {
    worktreeId: worktree.worktreeId ?? '',
    workspaceKind: worktree.workspaceKind ?? '',
    path: worktree.path ?? '',
    hostId: worktree.hostId ?? null
  }
}

/** True when the chat runs in `place`. */
export function runsIn(row: ChatPlace, place: Place): boolean {
  return placeOf(row, [place]) !== undefined
}

/** Sorts rows into the status groups, needing-you first, unread then newest first inside each. */
export function groupRows(rows: BoardRow[]): BoardGroup[] {
  // Only cloud sessions can be Unknown, so that group is there only when it has one.
  return GROUP_ORDER.filter((id) => id !== 'unknown' || rows.some((row) => row.group === id)).map((id) => ({
    id,
    label: GROUP_LABELS[id],
    rows: rows
      .filter((row) => row.group === id)
      .sort((a, b) => Number(b.unread) - Number(a.unread) || b.since - a.since)
  }))
}

/**
 * Why a chat is left off the board. `buildBoard` gives the first four; the worker adds `removed`
 * (its workspace was just closed) and `no-open-chat` (Orca's agent list for its workspace is empty).
 * The worker logs a count of each after every reload.
 */
export type DropReason = 'archived' | 'closed-workspace' | 'no-id' | 'duplicate' | 'removed' | 'no-open-chat'

/**
 * `open` is the workspaces Orca lists right now (`workspace.list`); a workspace the CLI still
 * reports but Orca no longer lists (see `placeOf`) is a closed workspace, so its chats are left out. Null
 * when that list is unavailable or cut short: then nothing is left out. `onDrop` hears every chat
 * left out and why, so a missing chat can be traced in the plugin log.
 */
export function buildBoard(
  ps: PsResult,
  repos: Repo[],
  now: number,
  open: readonly Place[] | null = null,
  onDrop?: (reason: DropReason, agent: PsAgent) => void
): Board {
  const repoById = new Map<string, Repo>()
  for (const repo of repos) if (repo.id) repoById.set(repo.id, repo)

  const rows: BoardRow[] = []
  const seen = new Set<string>()

  for (const worktree of ps.worktrees ?? []) {
    const skip = worktree.isArchived
      ? 'archived'
      : open && !listed(chatPlace(worktree), open)
        ? 'closed-workspace'
        : null
    if (skip) {
      for (const agent of worktree.agents ?? []) onDrop?.(skip, agent)
      continue
    }
    const repo = worktree.repoId ? repoById.get(worktree.repoId) : undefined
    const project = repo?.displayName || worktree.repo || 'Other'
    const emoji = repo?.repoIcon?.type === 'emoji' ? (repo.repoIcon.emoji ?? '') : ''
    for (const agent of worktree.agents ?? []) {
      // `activity.listed` is not a filter: Orca's CLI reports open chats only, and it marks most of
      // them unlisted (every chat the desktop activity feed no longer shows, and chats started from
      // the phone), so filtering on it hid most open chats.
      const key = agent.orcaSessionId || agent.paneKey
      if (!key || seen.has(key)) {
        onDrop?.(key ? 'duplicate' : 'no-id', agent)
        continue
      }
      seen.add(key)
      rows.push({
        key,
        paneKey: agent.paneKey ?? null,
        group: groupOf(agent),
        title: titleOf(agent),
        project,
        emoji,
        workspace: workspaceLabel(worktree, project),
        agent: agent.agentType ?? null,
        preview: firstLine(agent.lastAssistantMessage, 140),
        unread: agent.activity?.unread === true,
        // 0 when Orca records no time: the row sorts last and shows no age, rather than a fake "now".
        since: agent.stateStartedAt ?? agent.activity?.sortAt ?? agent.updatedAt ?? 0,
        worktreeId: worktree.worktreeId ?? '',
        workspaceKind: worktree.workspaceKind ?? '',
        path: worktree.path ?? '',
        hostId: worktree.hostId ?? null
      })
    }
  }

  return {
    groups: groupRows(rows),
    total: rows.length,
    updatedAt: now,
    truncated: ps.truncated === true,
    missingHosts: ps.hostScope?.omittedHostIds ?? []
  }
}

/** One project's chats, for the panel's project view. */
export type ProjectGroup = {
  project: string
  emoji: string
  rows: BoardRow[]
  /** The most urgent status among its chats: what the project's header shows. */
  status: GroupId
  /** Chats per status, e.g. { working: 2, done: 3 }. */
  counts: Partial<Record<GroupId, number>>
  unread: number
}

export const STATUS_LABELS = GROUP_LABELS
/** Every status group, most urgent first. */
export const ALL_STATUSES: readonly GroupId[] = GROUP_ORDER
/** The status groups Cmd+Alt+1 to 5 open on the Status tab. */
export const STATUS_ORDER: readonly GroupId[] = NUMBERED

/**
 * Regroups the board by project, the way herdr rolls each workspace up to its most urgent agent:
 * projects needing you come first, then failed, working and done, newest activity first inside
 * each. Inside a project, chats keep the same urgency-then-recency order.
 */
export function byProject(rows: BoardRow[]): ProjectGroup[] {
  const rank = (id: GroupId) => GROUP_ORDER.indexOf(id)
  const groups = new Map<string, ProjectGroup>()
  for (const row of rows) {
    let group = groups.get(row.project)
    if (!group) {
      group = { project: row.project, emoji: row.emoji, rows: [], status: 'cleared', counts: {}, unread: 0 }
      groups.set(row.project, group)
    }
    group.rows.push(row)
    group.counts[row.group] = (group.counts[row.group] ?? 0) + 1
    if (row.unread) group.unread += 1
    if (rank(row.group) < rank(group.status)) group.status = row.group
    if (!group.emoji && row.emoji) group.emoji = row.emoji
  }
  const latest = (group: ProjectGroup) => Math.max(...group.rows.map((row) => row.since))
  const order = (a: BoardRow, b: BoardRow) =>
    rank(a.group) - rank(b.group) || Number(b.unread) - Number(a.unread) || b.since - a.since
  for (const group of groups.values()) group.rows.sort(order)
  return [...groups.values()].sort(
    (a, b) => rank(a.status) - rank(b.status) || latest(b) - latest(a) || a.project.localeCompare(b.project)
  )
}

/**
 * Chats that want the person, in the order the "next chat that needs you" shortcut visits them:
 * needs you, then failed, then finished but unread; most recent first inside each.
 */
export function attentionQueue(board: Board): BoardRow[] {
  const rows = board.groups.flatMap((group) => group.rows)
  const tier = (row: BoardRow) =>
    row.group === 'needs-you' ? 0 : row.group === 'failed' ? 1 : row.unread && row.group === 'done' ? 2 : -1
  return rows
    .filter((row) => tier(row) >= 0)
    .sort((a, b) => tier(a) - tier(b) || b.since - a.since)
}

/** The chat after `lastKey` in the queue, wrapping round; the first one when `lastKey` is gone. */
export function nextAttention(queue: BoardRow[], lastKey: string | null): BoardRow | null {
  return stepAround(queue, lastKey === null ? -1 : queue.findIndex((row) => row.key === lastKey), 1)
}

/**
 * The item `step` places from index `at`, wrapping round both ends. When `at` is -1 (nothing
 * current) a step forward lands on the first item and a step back on the last.
 */
export function stepAround<T>(items: readonly T[], at: number, step: 1 | -1): T | null {
  const n = items.length
  if (n === 0) return null
  if (at < 0) return items[step > 0 ? 0 : n - 1] ?? null
  return items[(((at + step) % n) + n) % n] ?? null
}

/** Projects in the order the panel's Projects tab lists them: most urgent first. */
export function projectOrder(board: Board): ProjectGroup[] {
  return byProject(board.groups.flatMap((group) => group.rows))
}

/** How the panel groups chats: its Projects or Status tab. The section shortcuts follow it. */
export type GroupBy = 'project' | 'status'
/** Plugin storage key holding the panel's tab, shared by the panel and the worker. */
export const GROUP_BY_KEY = 'groupBy'

/** One section of a panel tab: a project on the Projects tab, a status group on the Status tab. */
export type Section = { id: string; rows: BoardRow[] }

/**
 * A tab's sections in the order it lists them: projects most urgent first, or the status groups
 * that have chats (Needs you, Failed, Working, Done).
 */
export function sections(board: Board, by: GroupBy): Section[] {
  return by === 'project'
    ? projectOrder(board).map((project) => ({ id: project.project, rows: project.rows }))
    : board.groups.filter((group) => group.rows.length > 0).map((group) => ({ id: group.id, rows: group.rows }))
}

/** The section a chat sits in on a tab: its project, or its status group. */
export function sectionOf(row: BoardRow, by: GroupBy): string {
  return by === 'project' ? row.project : row.group
}

/**
 * The chat the person is on now, for the section shortcuts: the one they last went to with a
 * shortcut or a click while it is still in the focused workspace, else the most urgent chat of the
 * focused workspace (`focused`), else the last opened one wherever it is. Null when neither exists.
 */
export function locate(sections: readonly { rows: BoardRow[] }[], focused: Place | null, lastKey: string | null): BoardRow | null {
  const rows = sections.flatMap((section) => section.rows)
  const inFocus = (row: BoardRow) => focused !== null && runsIn(row, focused)
  const last = lastKey === null ? undefined : rows.find((row) => row.key === lastKey)
  if (last && (focused === null || inFocus(last))) return last
  // A focused workspace with no chat on the board (a terminal-only one): start from the last chat.
  return rows.find(inFocus) ?? last ?? null
}

/**
 * The chat Orca shows now, for the panel's marked row: the chat last opened from the board while
 * its workspace still has focus, else the focused workspace's only chat. Null when no workspace has
 * focus, or the focused one has no chat on the board, or several and none was opened from the
 * board: Orca tells plugins which workspace is focused but not which of its chat tabs shows.
 * `focus` is undefined until Orca first reports the focused workspace; the last opened chat is
 * used until then.
 */
export function shownChat(rows: readonly BoardRow[], focus: Place | null | undefined, lastKey: string | null): string | null {
  if (focus === undefined) return lastKey !== null && rows.some((row) => row.key === lastKey) ? lastKey : null
  if (focus === null) return null
  const inFocus = rows.filter((row) => runsIn(row, focus))
  if (lastKey !== null && inFocus.some((row) => row.key === lastKey)) return lastKey
  return inFocus.length === 1 ? inFocus[0]!.key : null
}

/**
 * Where the next- and previous-section shortcuts go: the first chat of the section `step` places
 * from the current chat's section, wrapping round. With no current chat, forward starts at the top.
 */
export function stepSection(sections: Section[], current: BoardRow | null, by: GroupBy, step: 1 | -1): BoardRow | null {
  const at = current === null ? -1 : sections.findIndex((section) => section.id === sectionOf(current, by))
  return stepAround(sections, at, step)?.rows[0] ?? null
}

/**
 * Where the next- and previous-chat-in-section shortcuts go: the chat `step` places from the
 * current one inside its section, wrapping round. Null with no current chat.
 */
export function stepInSection(sections: Section[], current: BoardRow | null, by: GroupBy, step: 1 | -1): BoardRow | null {
  if (current === null) return null
  const rows = sections.find((section) => section.id === sectionOf(current, by))?.rows ?? []
  return stepAround(rows, rows.findIndex((row) => row.key === current.key), step)
}

/**
 * The section Cmd+Alt+N opens: the Nth project in the picker's alphabetical order, or the Nth status
 * group (1 Needs you, 2 Failed, 3 Working, 4 Done). Numbers never shift as chats change, so a
 * status group with no chats is still counted; its `rows` are then empty.
 */
export function numberedSections(board: Board, by: GroupBy): Section[] {
  return by === 'project'
    ? alphabetical(projectOrder(board)).map((project) => ({ id: project.project, rows: project.rows }))
    : NUMBERED.map((id) => ({ id, rows: board.groups.find((group) => group.id === id)?.rows ?? [] }))
}

/**
 * Finished projects the person closed, by project name: when, and which chats it had then. Kept in
 * the plugin's storage so a closed project stays closed across restarts.
 */
export type Dismissals = Record<string, { at: number; keys: string[] }>

/** Whether a status means the chat is finished: Done, or Done and since cleared in Orca. */
export function finished(id: GroupId): boolean {
  return id === 'done' || id === 'cleared'
}

/** A closed project stays hidden only while every chat in it is one it had, finished, and unchanged. */
function stillDismissed(rows: BoardRow[], entry: { at: number; keys: string[] }): boolean {
  const keys = new Set(entry.keys)
  return rows.every((row) => finished(row.group) && keys.has(row.key) && row.since <= entry.at)
}

/**
 * Leaves out the rows of closed projects. A project comes back on its own, and its entry is
 * dropped from `live`, as soon as a chat in it starts working, wants the person, fails, finishes
 * again, or a new chat appears. `live` is the dismissals still in force.
 */
export function hideDismissed(rows: BoardRow[], dismissed: Dismissals): { rows: BoardRow[]; closed: string[]; live: Dismissals } {
  const byName = new Map<string, BoardRow[]>()
  for (const row of rows) byName.set(row.project, [...(byName.get(row.project) ?? []), row])
  // Null-prototype maps and own-key checks, so a project named `constructor` or `__proto__` works.
  const live: Dismissals = Object.create(null)
  for (const [project, entry] of Object.entries(dismissed)) {
    const own = byName.get(project)
    // A project missing from this board (its workspace briefly unlisted, a paired host out of
    // reach) stays closed: a new chat in it is still caught by the `keys` check when it returns.
    if (!own || stillDismissed(own, entry)) live[project] = entry
  }
  return {
    rows: rows.filter((row) => !Object.hasOwn(live, row.project)),
    closed: Object.keys(live)
      .filter((project) => byName.has(project))
      .sort((a, b) => a.localeCompare(b)),
    live
  }
}

/** Reads closed projects back from storage, keeping only well-formed entries. */
export function parseDismissals(value: unknown): Dismissals {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Dismissals = Object.create(null)
  for (const [project, entry] of Object.entries(value as Record<string, unknown>)) {
    const { at, keys } = (entry ?? {}) as { at?: unknown; keys?: unknown }
    if (typeof at === 'number' && Array.isArray(keys) && keys.every((key) => typeof key === 'string')) {
      out[project] = { at, keys: keys as string[] }
    }
  }
  return out
}

/** Closes each named project whose chats are all finished; others are left as they are. */
export function dismiss(board: Board, projects: readonly string[], dismissed: Dismissals, now: number): Dismissals {
  const next: Dismissals = Object.assign(Object.create(null), dismissed)
  for (const group of byProject(board.groups.flatMap((g) => g.rows))) {
    if (!projects.includes(group.project) || !finished(group.status)) continue
    next[group.project] = { at: Math.max(now, ...group.rows.map((row) => row.since)), keys: group.rows.map((row) => row.key) }
  }
  return next
}

/** Projects in the picker's order: alphabetical, so a project keeps its number as statuses change. */
export function alphabetical(projects: ProjectGroup[]): ProjectGroup[] {
  return [...projects].sort((a, b) => a.project.localeCompare(b.project))
}

/** The default key of each shortcut, as written in orca-plugin.json (Mod is Cmd on macOS, Ctrl elsewhere). */
export const SHORTCUT_KEYS = {
  nextChat: 'Mod+Shift+U',
  nextProject: 'Mod+Alt+]',
  previousProject: 'Mod+Alt+[',
  nextChatInProject: 'Mod+Alt+.',
  previousChatInProject: 'Mod+Alt+,',
  showPanel: 'Mod+Shift+J',
  project: (n: number) => `Mod+Alt+${n}`
} as const

/**
 * A manifest key as the platform writes it: `⇧⌘U` on macOS (Apple's modifier order: ⌃ ⌥ ⇧ ⌘),
 * `Ctrl+Shift+U` elsewhere.
 */
export function keyLabel(key: string, mac: boolean): string {
  const parts = key.split(/\+(?=.)/)
  const main = parts.pop() ?? ''
  if (!mac) return [...parts.map((part) => (part === 'Mod' ? 'Ctrl' : part)), main].join('+')
  const symbol: Record<string, string> = { Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Mod: '⌘' }
  const order = ['Ctrl', 'Alt', 'Shift', 'Mod']
  const mods = [...parts].sort((a, b) => order.indexOf(a) - order.indexOf(b)).map((part) => symbol[part] ?? part)
  return mods.join('') + main
}
