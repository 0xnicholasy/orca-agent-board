// Every chat across all projects, grouped by project (each project rolled up to its most urgent
// chat, as herdr does) or by status (as the Orca phone app does).
import {
  atom,
  Box,
  Button,
  Callout,
  Collapsible,
  EmptyState,
  IconButton,
  Input,
  KeyValue,
  List,
  ListItem,
  on,
  plugin,
  read,
  Row,
  Select,
  set,
  Skeleton,
  Stack,
  Tab,
  Tabs,
  Text,
  update,
  type PanelContext
} from 'orca'
import {
  ageLabel,
  alphabetical,
  byProject,
  finished as isFinished,
  GROUP_BY_KEY,
  keyLabel,
  SHORTCUT_KEYS,
  STATUS_LABELS,
  STATUS_ORDER,
  type Board,
  type BoardGroup,
  type BoardRow,
  type GroupBy,
  type GroupId,
  type ProjectGroup
} from './board'
import './protocol'

/** Rows shown per status group before "Show more". */
export const PAGE = 6
/** Rows shown per project card before "Show more"; cards stay short so many projects fit. */
export const PROJECT_PAGE = 4
// Resource budget: a hidden panel does nothing. A visible one asks the worker every POLL_MS; that
// is a few-millisecond status check in Orca, and the worker only runs the CLI when something changed.
/** How often a visible panel asks for the board; native chats do not all raise agent events. */
const POLL_MS = 5000
/** How often the panel checks whether it just became visible, so a reopened panel is not stale. */
const TICK_MS = 1000
/** Ages ("47m") are redrawn this often while visible, without asking the worker. */
const CLOCK_MS = 30_000
/** Coalesces bursts of agent events into one request. */
const EVENT_DEBOUNCE_MS = 1000

const board = atom<Board | null>(null)
/** The time ages are drawn against; moves every CLOCK_MS while visible. */
const clock = atom(Date.now())
const error = atom<string | null>(null)
/** After a click: the chat's workspace has other chats, and Orca shows the tab open there last. */
const note = atom<{ key: string; text: string } | null>(null)
/** Only the newest click's answer is applied. */
let latestClick = 0
const query = atom('query', '', { persist: 'plugin' })
/** Groups showing all their rows past the first few ("Show more"). */
const expanded = atom<Record<string, boolean>>({})
/** Collapsed project and status sections, remembered across restarts. */
const collapsed = atom<Record<string, boolean>>('collapsed', {}, { persist: 'plugin' })
/** The tab showing. Kept in the plugin's storage, where the worker reads it: the section shortcuts follow it. */
const groupBy = atom<GroupBy>(GROUP_BY_KEY, 'project', { persist: 'storage' })
/** Storage values skip `migrate`, so anything but 'status' reads as the Projects tab, as the worker reads it. */
const tabOf = (value: unknown): GroupBy => (value === 'status' ? 'status' : 'project')
/** The one project the panel shows, or '' for every project; remembered across restarts. */
const scope = atom('scope', '', { persist: 'plugin' })
/** The picker's value for every project: Orca's Select refuses an empty option value. */
const ALL_PROJECTS = '*'
/** The chat Orca shows (the worker tracks it; a click or a shortcut sets it at once); its row is marked. */
const current = atom<string | null>(null)

const GROUP_TONE: Record<GroupId, 'warning' | 'danger' | 'accent' | 'neutral'> = {
  'needs-you': 'warning',
  failed: 'danger',
  working: 'accent',
  done: 'neutral',
  cleared: 'neutral'
}

// `unknown` because a rejected host request can carry any thrown value.
function message(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

/** Only the newest request may write the atoms, so a slow older answer never overwrites a newer one. */
let latestRequest = 0
let closed: AbortSignal | null = null

/**
 * Draws `next` when it is newer than the board on screen. The worker answers its last board when
 * nothing changed (same `updatedAt`), and a request answered just before a pushed board arrives
 * must not put the older one back.
 */
export function accept(next: Board): void {
  if (closed?.aborted) return
  const drawn = read(board)
  if (drawn && next.updatedAt <= drawn.updatedAt) return
  set(board, next)
  // The worker knows which chat Orca shows, including after a move made in Orca itself.
  if (next.current !== undefined) set(current, next.current)
  set(clock, Date.now())
}

/** `force` is the Refresh button: the worker reloads now instead of checking Orca's status first. */
export async function refresh(force = false): Promise<void> {
  const ticket = ++latestRequest
  try {
    const next = await plugin.request('board.get', { force })
    if (ticket !== latestRequest || closed?.aborted) return
    accept(next)
    if (read(error) !== null) set(error, null)
  } catch (reason) {
    if (ticket !== latestRequest || closed?.aborted) return
    set(error, `Could not read Orca's chats: ${message(reason)}`)
  }
}

/** Orca shows a workspace's last open chat tab, which a plugin cannot change. */
export function tabNote(title: string, chats: number): string {
  return `Its workspace has ${chats} chats. If Orca shows another one, pick "${title}" in the chat tabs.`
}

async function openRow(row: BoardRow): Promise<void> {
  const click = ++latestClick
  set(note, null)
  try {
    const answer = await plugin.request('board.open', {
      worktreeId: row.worktreeId,
      workspaceKind: row.workspaceKind,
      path: row.path,
      hostId: row.hostId,
      key: row.key,
      ...(row.since ? { since: row.since } : {})
    })
    if (click !== latestClick) return
    if (answer.opened) set(current, row.key)
    set(error, answer.opened ? null : (answer.reason ?? 'Could not open that workspace.'))
    set(note, answer.opened && answer.others ? { key: row.key, text: tabNote(row.title, answer.others + 1) } : null)
  } catch (reason) {
    if (click !== latestClick) return
    set(error, `Could not open that workspace: ${message(reason)}`)
  }
}

/**
 * A shortcut opened a chat: mark it, open its project's section and its status group (past "Show
 * more" too), and when the panel shows one project, switch to that chat's project so the panel
 * follows the keyboard.
 */
export function focus({ key, project, group }: { key: string; project: string; group?: GroupId }): void {
  if (closed?.aborted) return
  set(current, key)
  set(note, null)
  // Only the tab showing is touched, so the other tab's folds stay as the person left them.
  const onStatus = tabOf(read(groupBy)) === 'status'
  const id = onStatus ? group : `project:${project}`
  if (id) {
    update(collapsed, (state) => (state[id] === false ? state : { ...state, [id]: false }))
    // Counted over every chat: a search or a one-project view only moves the chat up, never down.
    const groups = read(board)?.groups ?? []
    const rows = onStatus ? groups.find((g) => g.id === group)?.rows : byProject(groups.flatMap((g) => g.rows)).find((p) => p.project === project)?.rows
    const at = (rows ?? []).findIndex((row) => row.key === key)
    if (at >= (onStatus ? PAGE : PROJECT_PAGE) && read(expanded)[id] !== true) update(expanded, (state) => ({ ...state, [id]: true }))
  }
  // Follows only a one-project view the person can see; a remembered project that is gone shows
  // every project, so it is forgotten rather than switched.
  const only = read(scope)
  if (only === '' || only === project) return
  const onBoard = (read(board)?.groups ?? []).some((group) => group.rows.some((row) => row.project === only))
  set(scope, onBoard ? project : '')
}

/** Closes finished projects on the board only; each comes back when a chat in it changes. */
async function closeProjects(projects: string[]): Promise<void> {
  try {
    accept(await plugin.request('board.dismiss', { projects }))
    set(error, null)
  } catch (reason) {
    set(error, `Could not close ${projects.length === 1 ? projects[0] : 'those projects'}: ${message(reason)}`)
  }
}

async function restoreProjects(): Promise<void> {
  try {
    accept(await plugin.request('board.restore', {}))
    set(error, null)
  } catch (reason) {
    set(error, `Could not show the closed projects: ${message(reason)}`)
  }
}

export function matches(row: BoardRow, text: string): boolean {
  const needle = text.trim().toLowerCase()
  if (!needle) return true
  return [row.title, row.project, row.workspace ?? '', row.preview].some((field) =>
    field.toLowerCase().includes(needle)
  )
}

export function setup(ctx: PanelContext): void {
  closed = ctx.signal
  let pending: ReturnType<typeof setTimeout> | null = null
  // Events while hidden are dropped: the panel asks as soon as it becomes visible again.
  const soon = () => {
    if (!read(ctx.visible)) return
    if (pending) clearTimeout(pending)
    pending = setTimeout(() => {
      pending = null
      void refresh()
    }, EVENT_DEBOUNCE_MS)
  }
  ctx.subscriptions.push(on('agent.status.changed', soon))
  ctx.subscriptions.push(on('workspace.created', soon))
  ctx.subscriptions.push(on('workspace.removed', soon))
  // The worker pushes the board the moment an agent changes status, without a CLI run.
  ctx.subscriptions.push(plugin.on('board.changed', accept))
  ctx.subscriptions.push(plugin.on('board.focus', focus))
  let wasVisible = read(ctx.visible)
  let lastPoll = Date.now()
  const timer = setInterval(() => {
    const visible = read(ctx.visible)
    const now = Date.now()
    if (visible && (!wasVisible || now - lastPoll >= POLL_MS)) {
      lastPoll = now
      void refresh()
    }
    if (visible && now - read(clock) >= CLOCK_MS) set(clock, now)
    wasVisible = visible
  }, TICK_MS)
  ctx.subscriptions.push({
    dispose() {
      clearInterval(timer)
      if (pending) clearTimeout(pending)
    }
  })
  void refresh()
}

/**
 * "🖥️ webapp-frontend · dev · 47m": where the chat lives, then how long ago it changed. Inside a
 * project card the project is already in the card's header, so only the workspace (none for the project folder itself) and age remain.
 */
export function metaLine(row: BoardRow, now: number, withProject = true, withAge = true): string {
  const age = withAge ? ageLabel(row.since, now) : ''
  if (!withProject) return [row.workspace, age].filter(Boolean).join(' · ')
  const place = row.workspace ? `${row.project} · ${row.workspace}` : row.project
  return [row.emoji ? `${row.emoji} ${place}` : place, age].filter(Boolean).join(' · ')
}

/** "1 failed · 2 working · 3 done": a project's chats per status, most urgent first. */
export function countsLine(group: ProjectGroup): string {
  const parts = STATUS_ORDER
    .filter((id) => (group.counts[id] ?? 0) > 0)
    .map((id) => `${group.counts[id]} ${STATUS_LABELS[id].toLowerCase()}`)
  if (group.unread > 0) parts.push(`${group.unread} new`)
  return parts.join(' · ')
}

/**
 * A chat row in Orca's sidebar style: the title with its age on the right, then a coloured dot and
 * status in Orca's tone (as Orca writes "● Needs you"), then where the chat lives, then its last line.
 */
function RowView({ row, inProject = false }: { row: BoardRow; inProject?: boolean }) {
  // Status rows sit under their status's heading, so only a project card names each row's status.
  // A finished chat shows no status, as in Orca's sidebar; only its age and "New" mark.
  const status = inProject && !isFinished(row.group) ? row.group : null
  const now = read(clock)
  const age = ageLabel(row.since, now)
  const place = metaLine(row, now, !inProject, false)
  return (
    <ListItem current={read(current) === row.key} onPress={() => openRow(row)}>
      <Stack gap="none">
        <Row justify="between" gap="sm">
          <Box grow minWidth={0}>
            <Text weight={row.unread ? 'semibold' : 'regular'} truncate>
              {row.title}
            </Text>
          </Box>
          {/* Kept at its size, or Orca squeezes it beside a long title until it wraps letter by letter. */}
          {age ? (
            <Box shrink={false}>
              <Text size="xs" muted>
                {age}
              </Text>
            </Box>
          ) : null}
        </Row>
        {status || row.unread || place ? (
          <Row gap="xs">
            {status ? (
              <Box shrink={false}>
                <Text size="xs" tone={GROUP_TONE[status]}>{`● ${STATUS_LABELS[status]}`}</Text>
              </Box>
            ) : null}
            {row.unread ? (
              <Box shrink={false}>
                <Text size="xs" tone="accent">
                  ● New
                </Text>
              </Box>
            ) : null}
            {place ? (
              <Box grow minWidth={0}>
                <Text size="xs" muted truncate>
                  {place}
                </Text>
              </Box>
            ) : null}
          </Row>
        ) : null}
        {row.preview ? (
          <Text size="xs" muted truncate>
            {row.preview}
          </Text>
        ) : null}
      </Stack>
    </ListItem>
  )
}

/** One status group, drawn as an Orca collapsible section like the project ones. */
function GroupView({ group, rows }: { group: BoardGroup; rows: BoardRow[] }) {
  const more = read(expanded)[group.id] === true
  const shown = more ? rows : rows.slice(0, PAGE)
  return (
    <Collapsible
      title={`${group.label}  ${rows.length}`}
      // Cleared chats are old news: their group starts folded, until you open it.
      open={!(read(collapsed)[group.id] ?? group.id === 'cleared')}
      onChange={(open) => update(collapsed, (state) => ({ ...state, [group.id]: !open }))}
    >
      <List label={group.label}>
        {shown.map((row) => (
          <RowView key={row.key} row={row} />
        ))}
      </List>
      <ShowMore id={group.id} hidden={rows.length - shown.length} open={more} />
    </Collapsible>
  )
}

function ShowMore({ id, hidden, open }: { id: string; hidden: number; open: boolean }) {
  if (hidden <= 0 && !open) return null
  return (
    <Button variant="ghost" size="xs" onPress={() => update(expanded, (state) => ({ ...state, [id]: !open }))}>
      {open ? 'Show less' : `Show ${hidden} more`}
    </Button>
  )
}

/**
 * One Orca collapsible section per project: the project's emoji and name, a count per status
 * underneath, and its chats inside. Collapsing is remembered, like Orca's own project groups.
 */
function ProjectView({ group, finished }: { group: ProjectGroup; finished: boolean }) {
  const id = `project:${group.project}`
  const more = read(expanded)[id] === true
  const shown = more ? group.rows : group.rows.slice(0, PROJECT_PAGE)
  return (
    <Collapsible
      title={group.emoji ? `${group.emoji}  ${group.project}` : group.project}
      description={countsLine(group)}
      open={read(collapsed)[id] !== true}
      onChange={(open) => update(collapsed, (state) => ({ ...state, [id]: !open }))}
    >
      <List label={group.project}>
        {shown.map((row) => (
          <RowView key={row.key} row={row} inProject />
        ))}
      </List>
      <Row justify="between" gap="xs">
        <ShowMore id={id} hidden={group.rows.length - shown.length} open={more} />
        {finished ? (
          <IconButton
            icon="close"
            label={`Close ${group.project}`}
            tooltip="Close: hide this finished project until one of its chats changes"
            variant="ghost"
            size="xs"
            onPress={() => closeProjects([group.project])}
          />
        ) : null}
      </Row>
    </Collapsible>
  )
}

export default function Panel() {
  const data = read(board)
  const problem = read(error)
  // The note holds only while its chat is the marked one: moving anywhere else in Orca ends it.
  const noted = read(note)
  const hint = noted !== null && noted.key === read(current) ? noted.text : null
  const text = read(query)
  const mode = tabOf(read(groupBy))
  // Every project on the board, for the picker; a remembered project that is gone shows them all.
  const allProjects = byProject((data?.groups ?? []).flatMap((group) => group.rows))
  const only = allProjects.some((group) => group.project === read(scope)) ? read(scope) : ''
  const groups = (data?.groups ?? [])
    .map((group) => ({
      group,
      rows: group.rows.filter((row) => (only === '' || row.project === only) && matches(row, text))
    }))
    .filter(({ rows }) => rows.length > 0)
  const projects = byProject(groups.flatMap(({ rows }) => rows))
  const mac = data?.mac ?? true
  const key = (combo: string) => keyLabel(combo, mac)
  // Whether a project is finished comes from all its chats, not the ones a search left showing.
  const done = new Set(allProjects.filter((group) => isFinished(group.status)).map((group) => group.project))
  const finished = projects.filter((group) => done.has(group.project)).map((group) => group.project)
  const closedCount = data?.closed?.length ?? 0

  return (
    <Stack gap="md">
      <Row gap="xs">
        <Input
          label="Search chats"
          labelHidden
          type="search"
          placeholder="Search chats or projects"
          value={text}
          onChange={(value) => set(query, value)}
        />
        <IconButton icon="refresh" label="Refresh" variant="ghost" size="sm" onPress={() => refresh(true)} />
      </Row>
      {allProjects.length > 1 || finished.length > 1 ? (
        <Row gap="xs">
          {allProjects.length > 1 ? (
            // Fills the row like the search field; a Select in a Row otherwise shrinks to its text.
            <Box grow minWidth={0}>
              <Select
                label="Project"
                labelHidden
                value={only || ALL_PROJECTS}
                options={[
                  { value: ALL_PROJECTS, label: 'All projects' },
                  // Alphabetical, so a project keeps its place as statuses change. On the Projects tab
                  // the first nine show the shortcut that opens them; on the Status tab it opens a status.
                  ...alphabetical(allProjects).map((group, i) => ({
                    value: group.project,
                    label: `${group.emoji ? `${group.emoji}  ` : ''}${group.project}${mode === 'project' && i < 9 ? `   ${key(SHORTCUT_KEYS.project(i + 1))}` : ''}`
                  }))
                ]}
                onChange={(value) => set(scope, value === ALL_PROJECTS ? '' : value)}
              />
            </Box>
          ) : null}
          {finished.length > 1 ? (
            <IconButton
              icon="close"
              label={`Close ${finished.length} done projects`}
              tooltip={`Close ${finished.length} done projects: ${finished.join(', ')}`}
              variant="ghost"
              size="sm"
              onPress={() => closeProjects(finished)}
            />
          ) : null}
        </Row>
      ) : null}
      {hint && !problem ? <Callout tone="neutral">{hint}</Callout> : null}
      {problem ? (
        <Callout tone="danger" title="Agent board">
          {problem}
        </Callout>
      ) : null}
      {data?.truncated || (data?.missingHosts?.length ?? 0) > 0 ? (
        <Callout tone="warning" title="Some chats are missing">
          {data?.truncated
            ? "Orca cut its workspace list short, so older chats are not shown."
            : `Chats on ${data?.missingHosts?.join(', ')} are not shown: Orca's CLI does not reach them from here.`}
        </Callout>
      ) : null}
      {data === null && !problem ? <Skeleton lines={6} label="Loading chats" /> : null}
      {data !== null && groups.length === 0 ? (
        <EmptyState
          icon="agent"
          title={text ? 'No chats match' : closedCount > 0 ? 'Every project is closed' : 'No chats yet'}
          description={
            text ? 'Try another word.' : closedCount > 0 ? 'Closed projects come back when a chat in them changes.' : 'Chats you start in any project show up here.'
          }
        />
      ) : null}
      {groups.length > 0 ? (
        <Tabs label="Group chats by" value={mode} onChange={(value) => set(groupBy, value === 'status' ? 'status' : 'project')}>
          <Tab value="project" label="Projects">
            <Stack gap="sm">
              {projects.map((group) => (
                <ProjectView key={group.project} group={group} finished={done.has(group.project)} />
              ))}
            </Stack>
          </Tab>
          <Tab value="status" label="Status">
            <Stack gap="md">
              {groups.map(({ group, rows }) => (
                <GroupView key={group.id} group={group} rows={rows} />
              ))}
            </Stack>
          </Tab>
        </Tabs>
      ) : null}
      {closedCount > 0 ? (
        <Row>
          <Button variant="ghost" size="xs" tooltip={`Show ${data?.closed?.join(', ')}`} onPress={restoreProjects}>
            {`Hiding ${closedCount} closed ${closedCount === 1 ? 'project' : 'projects'}`}
          </Button>
        </Row>
      ) : null}
      {data !== null ? <Shortcuts mac={mac} mode={mode} projects={Math.min(allProjects.length, 9)} /> : null}
    </Stack>
  )
}

/**
 * The keyboard shortcuts, as Orca binds them by default (rebinding them in Orca's keyboard settings
 * is not visible to plugins). The section shortcuts follow the tab: projects on the Projects tab,
 * status groups on the Status tab. Collapsing is remembered.
 */
function Shortcuts({ mac, mode, projects }: { mac: boolean; mode: GroupBy; projects: number }) {
  const key = (combo: string) => keyLabel(combo, mac)
  const pair = (a: string, b: string) => `${key(a)}  ${key(b)}`
  const range = (n: number) => (n === 1 ? key(SHORTCUT_KEYS.project(1)) : `${key(SHORTCUT_KEYS.project(1))}…${n}`)
  const numbered =
    mode === 'status'
      ? [{ label: `Go to ${STATUS_ORDER.map((id) => STATUS_LABELS[id]).join(', ')}`, value: range(STATUS_ORDER.length) }]
      : projects > 0
        ? [{ label: projects === 1 ? 'Go to project 1' : `Go to project 1–${projects}`, value: range(projects) }]
        : []
  const section = mode === 'status' ? 'status' : 'project'
  const items = [
    { label: 'Next chat that needs you', value: key(SHORTCUT_KEYS.nextChat) },
    { label: `Previous / next ${section}`, value: pair(SHORTCUT_KEYS.previousProject, SHORTCUT_KEYS.nextProject) },
    ...numbered,
    { label: `Previous / next chat in ${section}`, value: pair(SHORTCUT_KEYS.previousChatInProject, SHORTCUT_KEYS.nextChatInProject) },
    { label: 'Show this panel', value: key(SHORTCUT_KEYS.showPanel) }
  ]
  return (
    <Collapsible
      title="Shortcuts"
      open={read(collapsed).shortcuts !== true}
      onChange={(open) => update(collapsed, (state) => ({ ...state, shortcuts: !open }))}
    >
      <KeyValue label="Keyboard shortcuts" items={items.map((item) => ({ ...item, code: true }))} />
    </Collapsible>
  )
}
