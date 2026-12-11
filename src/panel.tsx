// Every chat across all projects, grouped by project (each project rolled up to its most urgent
// chat, as herdr does) or by status (as the Orca phone app does).
import {
  atom,
  Badge,
  Button,
  Callout,
  Collapsible,
  EmptyState,
  IconButton,
  Input,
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
  byProject,
  STATUS_LABELS,
  type Board,
  type BoardGroup,
  type BoardRow,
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
const query = atom('query', '', { persist: 'plugin' })
/** Groups showing all their rows past the first few ("Show more"). */
const expanded = atom<Record<string, boolean>>({})
/** Collapsed project and status sections, remembered across restarts. */
const collapsed = atom<Record<string, boolean>>('collapsed', {}, { persist: 'plugin' })
export type GroupBy = 'project' | 'status'
const groupBy = atom<GroupBy>('groupBy', 'project', { persist: 'plugin' })
/** The one project the panel shows, or '' for every project; remembered across restarts. */
const scope = atom('scope', '', { persist: 'plugin' })
/** The picker's value for every project: Orca's Select refuses an empty option value. */
const ALL_PROJECTS = '*'
/** The chat last opened from the board (a click or a shortcut); its row is marked. */
const current = atom<string | null>(null)

const GROUP_TONE: Record<GroupId, 'warning' | 'danger' | 'accent' | 'neutral'> = {
  'needs-you': 'warning',
  failed: 'danger',
  working: 'accent',
  done: 'neutral'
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
  const current = read(board)
  if (current && next.updatedAt <= current.updatedAt) return
  set(board, next)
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

async function openRow(row: BoardRow): Promise<void> {
  set(current, row.key)
  try {
    const answer = await plugin.request('board.open', {
      worktreeId: row.worktreeId,
      workspaceKind: row.workspaceKind,
      path: row.path,
      hostId: row.hostId,
      key: row.key
    })
    set(error, answer.opened ? null : (answer.reason ?? 'Could not open that workspace.'))
  } catch (reason) {
    set(error, `Could not open that workspace: ${message(reason)}`)
  }
}

/**
 * A shortcut opened a chat: mark it, open its project's section, and when the panel shows one
 * project, switch to that chat's project so the panel follows the keyboard.
 */
export function focus({ key, project }: { key: string; project: string }): void {
  if (closed?.aborted) return
  set(current, key)
  update(collapsed, (state) => (state[`project:${project}`] ? { ...state, [`project:${project}`]: false } : state))
  if (read(scope) !== '' && read(scope) !== project) set(scope, project)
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
export function metaLine(row: BoardRow, now: number, withProject = true): string {
  const age = ageLabel(row.since, now)
  if (!withProject) return [row.workspace, age].filter(Boolean).join(' · ')
  const place = row.workspace ? `${row.project} · ${row.workspace}` : row.project
  return [row.emoji ? `${row.emoji} ${place}` : place, age].filter(Boolean).join(' · ')
}

/** "1 failed · 2 working · 3 done": a project's chats per status, most urgent first. */
export function countsLine(group: ProjectGroup): string {
  const order: GroupId[] = ['needs-you', 'failed', 'working', 'done']
  const parts = order
    .filter((id) => (group.counts[id] ?? 0) > 0)
    .map((id) => `${group.counts[id]} ${STATUS_LABELS[id].toLowerCase()}`)
  if (group.unread > 0) parts.push(`${group.unread} new`)
  return parts.join(' · ')
}

function RowView({ row, inProject = false }: { row: BoardRow; inProject?: boolean }) {
  // Inside a project card the row carries its own status, since rows of every status sit together.
  const status = inProject && row.group !== 'done' ? row.group : null
  return (
    <ListItem current={read(current) === row.key} onPress={() => openRow(row)}>
      <Stack gap="none">
        <Row justify="between" gap="sm">
          <Text weight={row.unread ? 'semibold' : 'medium'} truncate>
            {row.title}
          </Text>
          {status ? (
            <Badge tone={GROUP_TONE[status]}>{STATUS_LABELS[status]}</Badge>
          ) : row.unread ? (
            <Badge tone="accent">New</Badge>
          ) : null}
        </Row>
        {/* The age sits on this line, not beside the title: next to a truncating title Orca squeezes
            it until it wraps letter by letter. */}
        <Text size="xs" muted truncate>
          {metaLine(row, read(clock), !inProject)}
        </Text>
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
      open={read(collapsed)[group.id] !== true}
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
function ProjectView({ group }: { group: ProjectGroup }) {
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
      <ShowMore id={id} hidden={group.rows.length - shown.length} open={more} />
    </Collapsible>
  )
}

export default function Panel() {
  const data = read(board)
  const problem = read(error)
  const text = read(query)
  const mode = read(groupBy)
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
        <IconButton icon="refresh" label="Refresh" onPress={() => refresh(true)} />
      </Row>
      {allProjects.length > 1 ? (
        <Select
          label="Project"
          labelHidden
          value={only || ALL_PROJECTS}
          options={[
            { value: ALL_PROJECTS, label: 'All projects' },
            // Alphabetical, so a project keeps its place in the list as statuses change.
            ...[...allProjects].sort((a, b) => a.project.localeCompare(b.project)).map((group) => ({
              value: group.project,
              label: group.emoji ? `${group.emoji}  ${group.project}` : group.project
            }))
          ]}
          onChange={(value) => set(scope, value === ALL_PROJECTS ? '' : value)}
        />
      ) : null}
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
          title={text ? 'No chats match' : 'No chats yet'}
          description={text ? 'Try another word.' : 'Chats you start in any project show up here.'}
        />
      ) : null}
      {groups.length > 0 ? (
        <Tabs label="Group chats by" value={mode} onChange={(value) => set(groupBy, value === 'status' ? 'status' : 'project')}>
          <Tab value="project" label="Projects">
            <Stack gap="sm">
              {projects.map((group) => (
                <ProjectView key={group.project} group={group} />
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
    </Stack>
  )
}
