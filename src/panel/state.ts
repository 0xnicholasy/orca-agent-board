// What the panel knows and does: the worker's board, what the person set, and the actions. The views
// only read this and call it.
import { byProject, finished, GROUP_BY_KEY, type Board, type BoardRow, type GroupBy, type GroupId, type ProjectGroup } from '../board'
import { createStore, isBoolean, isNumber, isString, message, saveOnChange, savedObject, savedRecord } from '../ui/store'
import '../protocol'

// Resource budget: Orca closes a hidden panel's page, so a hidden panel does nothing. A visible one
// asks the worker every POLL_MS; that is a few-millisecond status check in Orca, and the worker only
// runs the CLI when something changed.
/** Native chats do not all raise agent events, so the panel also asks. */
const POLL_MS = 5000
/** Coalesces bursts of agent events into one request. */
const EVENT_DEBOUNCE_MS = 1000

type State = {
  board: Board | null
  /** Why the board could not be read. */
  loadError: string | null
  /** Why the last thing the person did failed. */
  actionError: string | null
  /** The person pressed Refresh and the answer is not here yet. */
  reloading: boolean
  /** After a click: the chat's workspace has other chats, and Orca shows the tab open there last. */
  note: { key: string; text: string } | null

  // Remembered between openings.
  /** The tab showing. The worker reads it too: the section shortcuts follow it. */
  tab: GroupBy
  query: string
  /** The one project the panel shows, or '' for every project. */
  project: string
  collapsed: Record<string, boolean>
  /** Sections showing all their rows ("Show more"). */
  expanded: Record<string, boolean>
  /** How far each tab is scrolled. */
  scroll: Record<string, number>
  /** The marked chat the scroll position belongs to; a different `current` is scrolled to. */
  scrolledTo: string | null

  /** The chat Orca shows (the worker tracks it; a click or a shortcut sets it at once); its row is marked. */
  current: string | null
}

export const store = createStore<State>({
  board: null,
  loadError: null,
  actionError: null,
  reloading: false,
  note: null,
  tab: 'project',
  query: '',
  project: '',
  collapsed: {},
  expanded: {},
  scroll: {},
  scrolledTo: null,
  current: null
})

const VIEW_KEY = 'panel.view'
const pickView = ({ query, project, collapsed, expanded, scroll, scrolledTo }: State) => ({ query, project, collapsed, expanded, scroll, scrolledTo })

/** Reads back what the person left. Anything malformed falls back to its default. */
async function restore(): Promise<void> {
  const [rawView, rawTab] = await Promise.all([orca.storage.get(VIEW_KEY), orca.storage.get(GROUP_BY_KEY)])
  const view = savedObject(rawView)
  store.set({
    // Anything but 'status' is the Projects tab, as the worker reads it.
    tab: rawTab === 'status' ? 'status' : 'project',
    query: isString(view.query) ? view.query : '',
    project: isString(view.project) ? view.project : '',
    collapsed: savedRecord(view.collapsed, isBoolean),
    expanded: savedRecord(view.expanded, isBoolean),
    scroll: savedRecord(view.scroll, isNumber),
    scrolledTo: isString(view.scrolledTo) ? view.scrolledTo : null
  })
}

export const rowsOf = (board: Board | null): BoardRow[] => (board?.groups ?? []).flatMap((group) => group.rows)

/**
 * Draws `next` when it is newer than the board on screen. The worker answers its last board when
 * nothing changed (same `updatedAt`), and a request answered just before a pushed board arrives
 * must not put the older one back.
 */
function accept(next: Board): void {
  const { board } = store.get()
  if (board && next.updatedAt <= board.updatedAt) return
  // The worker knows which chat Orca shows, including after a move made in Orca itself.
  store.set({ board: next, ...(next.current !== undefined ? { current: next.current } : {}) })
}

/** Only the newest request counts, so a slow older answer never overwrites a newer one. */
let latestRequest = 0

/** `force` is the Refresh button: the worker reloads now instead of checking Orca's status first. */
export async function refresh(force = false): Promise<void> {
  const ticket = ++latestRequest
  if (force) store.set({ reloading: true })
  try {
    const next = await orca.plugin.request('board.get', { force })
    if (ticket !== latestRequest) return
    accept(next)
    store.set({ loadError: null, reloading: false })
  } catch (reason) {
    if (ticket !== latestRequest) return
    store.set({ loadError: `The chats did not load. ${message(reason)}`, reloading: false })
  }
}

/** Orca shows a workspace's last open chat tab, which a plugin cannot change. */
export function tabNote(title: string, chats: number): string {
  return `Its workspace has ${chats} chats. If Orca shows another one, pick "${title}" in the chat tabs.`
}

/** Only the newest click's answer is applied. */
let latestClick = 0

export async function openRow(row: BoardRow): Promise<void> {
  const click = ++latestClick
  store.set({ note: null, actionError: null })
  try {
    const answer = await orca.plugin.request('board.open', {
      worktreeId: row.worktreeId,
      workspaceKind: row.workspaceKind,
      path: row.path,
      hostId: row.hostId,
      key: row.key,
      ...(row.since ? { since: row.since } : {})
    })
    if (click !== latestClick) return
    if (answer.opened) store.set({ current: row.key, note: answer.others ? { key: row.key, text: tabNote(row.title, answer.others + 1) } : null })
    else store.set({ actionError: answer.reason ?? 'Could not open that workspace.' })
  } catch (reason) {
    if (click !== latestClick) return
    store.set({ actionError: `Could not open that workspace: ${message(reason)}` })
  }
}

export const projectId = (project: string) => `project:${project}`

/** Cleared chats are old news: their group starts folded, until the person opens it. */
export const isFolded = (state: State, id: string): boolean => state.collapsed[id] ?? id === 'cleared'

export const toggle = (field: 'collapsed' | 'expanded', id: string, on: boolean) =>
  store.set((state) => ({ [field]: { ...state[field], [id]: on } }) as Partial<State>)

/**
 * A shortcut opened a chat: mark it and unfold its section. When the panel shows one project, switch
 * to that chat's project so the panel follows the keyboard.
 */
function focus({ key, project, group }: { key: string; project: string; group?: GroupId }): void {
  store.set({ current: key, note: null })
  const state = store.get()
  // Only the tab showing is touched, so the other tab's folds stay as the person left them.
  const id = state.tab === 'status' ? group : projectId(project)
  if (id && isFolded(state, id)) toggle('collapsed', id, false)
  // A remembered project that is gone shows every project, so it is forgotten rather than switched.
  if (state.project !== '' && state.project !== project) store.set({ project: shownProject(state) === '' ? '' : project })
}

/** Closes finished projects on the board only; each comes back when a chat in it changes. */
export async function closeProjects(projects: string[]): Promise<void> {
  store.set({ actionError: null })
  try {
    accept(await orca.plugin.request('board.dismiss', { projects }))
  } catch (reason) {
    store.set({ actionError: `Could not close ${projects.length === 1 ? projects[0] : 'those projects'}: ${message(reason)}` })
  }
}

export async function restoreProjects(): Promise<void> {
  store.set({ actionError: null })
  try {
    accept(await orca.plugin.request('board.restore', {}))
  } catch (reason) {
    store.set({ actionError: `Could not show the closed projects: ${message(reason)}` })
  }
}

/** Every project on the board, most urgent first, whatever the search or the filter. */
export const allProjects = (state: State): ProjectGroup[] => byProject(rowsOf(state.board))

/** The one project shown, or '' for all; a remembered project that is gone shows all. */
export const shownProject = (state: State): string => (rowsOf(state.board).some((row) => row.project === state.project) ? state.project : '')

function matches(row: BoardRow, text: string): boolean {
  const needle = text.trim().toLowerCase()
  return !needle || [row.title, row.project, row.workspace ?? '', row.preview].some((field) => field.toLowerCase().includes(needle))
}

export const isShown = (state: State) => {
  const only = shownProject(state)
  return (row: BoardRow) => (only === '' || row.project === only) && matches(row, state.query)
}

/** Projects whose chats are all finished. Counted over every chat, not the ones a search left showing. */
export const finishedProjects = (projects: ProjectGroup[]) => new Set(projects.filter((group) => finished(group.status)).map((group) => group.project))

export async function start(): Promise<void> {
  try {
    // Saved again only if it could be read.
    await restore()
    saveOnChange(store, VIEW_KEY, pickView)
    saveOnChange(store, GROUP_BY_KEY, (state) => state.tab)
  } catch (reason) {
    console.error(`Could not read the saved view: ${message(reason)}`)
  }
  let lastPoll = Date.now()
  let pending: ReturnType<typeof setTimeout> | null = null
  const poll = () => {
    lastPoll = Date.now()
    void refresh()
  }
  const soon = () => {
    if (document.visibilityState === 'hidden') return
    if (pending) clearTimeout(pending)
    pending = setTimeout(poll, EVENT_DEBOUNCE_MS)
  }
  orca.on('agent.status.changed', soon)
  orca.on('workspace.created', soon)
  orca.on('workspace.removed', soon)
  // The worker pushes the board the moment an agent changes status, without a CLI run.
  orca.plugin.on('board.changed', accept)
  orca.plugin.on('board.focus', focus)
  setInterval(() => {
    if (document.visibilityState !== 'hidden') poll()
  }, POLL_MS)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden' && Date.now() - lastPoll >= POLL_MS) poll()
  })
  // The worker answers from its last board at once, so the first paint is usually the chats themselves.
  await Promise.race([refresh(), new Promise((resolve) => setTimeout(resolve, 100))])
}
