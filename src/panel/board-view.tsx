import { useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { LuBot, LuCloud, LuKeyboard, LuListFilter, LuPlus, LuRefreshCw, LuX } from 'react-icons/lu'
import { alphabetical, byProject, finished, keyLabel, SHORTCUT_KEYS, STATUS_LABELS, STATUS_ORDER, type BoardRow, type GroupBy, type ProjectGroup } from '../board'
import { Button, Callout, Chip, Empty, IconButton, LoadingRows, Row, RowAction, SearchField, Section, ShowMore, Tabs, UnreadDot } from '../ui/controls'
import { useListNav, useSearchKey } from '../ui/list-nav'
import { MenuButton, MenuPage, MenuRadio, MenuSeparator } from '../ui/menu'
import { useSavedScroll } from '../ui/scroll'
import { useStore } from '../ui/store'
import { useNow } from '../ui/time'
import { CloudDetail } from './cloud-view'
import { SessionForm } from './session-form'
import { openCloud, openForm } from './sessions'
import { allProjects, closeProjects, finishedProjects, isFolded, isShown, openRow, projectId, refresh, restoreProjects, rowsOf, shownProject, store, toggle } from './state'
import { Counts, countsLine, StatusIcon, TONE } from './status'

/** Rows per status group before "Show more". */
const STATUS_PAGE = 6
/** Rows per project before "Show more"; sections stay short so many projects fit. */
const PROJECT_PAGE = 4

const named = (group: ProjectGroup) => (group.emoji ? `${group.emoji} ${group.project}` : group.project)

/** The list of chats, or the page the person opened from it. */
export function Page() {
  const { composing, detail, board } = useStore(store)
  if (composing) return <SessionForm />
  const row = detail === null ? undefined : rowsOf(board).find((item) => item.key === detail)
  return row?.cloud ? <CloudDetail row={row} cloud={row.cloud} /> : <BoardView />
}

function BoardView() {
  const state = useStore(store)
  const panelId = useId()
  const scroller = useRef<HTMLDivElement>(null)
  const { board, tab } = state
  useSavedScroll(store, scroller, tab, board !== null)
  useCurrentInView(scroller, state.current, state.scrolledTo)
  useListNav(scroller)
  useSearchKey()

  const projects = allProjects(state)
  const ready = projects.length > 0
  return (
    <div className="panel">
      <header className="header">
        <div className="toolbar">
          <SearchField label="Search chats" placeholder="Chats, projects or replies" value={state.query} onChange={(query) => store.set({ query })} />
          {projects.length > 1 ? <ProjectMenu projects={projects} /> : null}
          {board ? <Shortcuts mac={board.mac ?? true} tab={tab} projects={Math.min(projects.length, 9)} /> : null}
          <IconButton icon={LuPlus} label="New session" onClick={() => void openForm()} />
          <IconButton icon={LuRefreshCw} label="Refresh" busy={state.reloading} onClick={() => void refresh(true)} />
        </div>
        {ready ? (
          <Tabs
            label="Group chats by"
            panelId={panelId}
            value={tab}
            options={[
              { value: 'project', label: 'Projects' },
              { value: 'status', label: 'Status' }
            ]}
            onChange={(next) => store.set({ tab: next })}
          />
        ) : null}
      </header>
      <main ref={scroller} id={panelId} className="scroll" {...(ready ? { role: 'tabpanel', 'aria-labelledby': `${panelId}-${tab}` } : {})}>
        <Messages />
        <ActiveProject projects={projects} />
        <Chats projects={projects} />
      </main>
      <Footer projects={projects} />
    </div>
  )
}

/** Scrolls to the marked row when the mark moves, also while the panel was closed, so it follows a shortcut. */
function useCurrentInView(scroller: RefObject<HTMLElement | null>, current: string | null, scrolledTo: string | null): void {
  useLayoutEffect(() => {
    if (current === scrolledTo) return
    const row = scroller.current?.querySelector('.row.is-current, .section-header.is-current')
    if (current !== null && !row) return
    store.set({ scrolledTo: current })
    row?.scrollIntoView?.({ block: 'nearest' })
  })
}

function Messages() {
  const { board, loadError, actionError, note, notice, current } = useStore(store)
  // The note holds only while its chat is the marked one: moving anywhere else in Orca ends it.
  const hint = note !== null && note.key === current && !actionError ? note.text : null
  const missing = board?.truncated
    ? 'Orca cut its workspace list short, so older chats are not shown.'
    : board?.missingHosts?.length
      ? `Chats on ${board.missingHosts.join(', ')} are not shown: Orca's CLI does not reach them from here.`
      : null
  if (!loadError && !actionError && !hint && !notice && !missing) return null
  return (
    <div className="messages">
      {actionError ? (
        <Callout tone="bad" onDismiss={() => store.set({ actionError: null })}>
          {actionError}
        </Callout>
      ) : null}
      {notice ? (
        <Callout tone="muted" onDismiss={() => store.set({ notice: null })}>
          {notice}
        </Callout>
      ) : null}
      {hint ? (
        <Callout tone="muted" onDismiss={() => store.set({ note: null })}>
          {hint}
        </Callout>
      ) : null}
      {loadError ? (
        <Callout
          tone="bad"
          action={
            <Button className="slim" onClick={() => void refresh(true)}>
              Try again
            </Button>
          }
        >
          {loadError}
        </Callout>
      ) : null}
      {missing ? <Callout tone="warn">{missing}</Callout> : null}
    </div>
  )
}

function ActiveProject({ projects }: { projects: ProjectGroup[] }) {
  const only = shownProject(useStore(store))
  const group = projects.find((project) => project.project === only)
  if (!group) return null
  return (
    <div className="chips">
      <Chip label="Show all projects" onRemove={() => store.set({ project: '' })}>
        {named(group)}
      </Chip>
    </div>
  )
}

function ProjectMenu({ projects }: { projects: ProjectGroup[] }) {
  const state = useStore(store)
  const only = shownProject(state)
  const mac = state.board?.mac ?? true
  return (
    <MenuButton icon={LuListFilter} label="Filter by project" active={only !== ''}>
      <MenuPage>
        <MenuRadio checked={only === ''} onSelect={() => store.set({ project: '' })}>
          All projects
        </MenuRadio>
        <MenuSeparator />
        {/* Alphabetical, so a project keeps its place as statuses change. On the Projects tab the
            first nine show the shortcut that opens them; on the Status tab it opens a status. */}
        {alphabetical(projects).map((group, i) => (
          <MenuRadio
            key={group.project}
            checked={only === group.project}
            hint={state.tab === 'project' && i < 9 ? keyLabel(SHORTCUT_KEYS.project(i + 1), mac) : undefined}
            onSelect={() => store.set({ project: group.project })}
          >
            {named(group)}
          </MenuRadio>
        ))}
      </MenuPage>
    </MenuButton>
  )
}

/**
 * The keyboard shortcuts, as Orca binds them by default (rebinding them in Orca's keyboard settings
 * is not visible to plugins). The section shortcuts follow the tab.
 */
function Shortcuts({ mac, tab, projects }: { mac: boolean; tab: GroupBy; projects: number }) {
  const key = (combo: string) => keyLabel(combo, mac)
  const range = (n: number) => [n === 1 ? key(SHORTCUT_KEYS.project(1)) : `${key(SHORTCUT_KEYS.project(1))}…${n}`]
  const section = tab === 'status' ? 'status' : 'project'
  const items: [string, string[]][] = [
    ['Next chat that needs you', [key(SHORTCUT_KEYS.nextChat)]],
    [`Previous / next ${section}`, [key(SHORTCUT_KEYS.previousProject), key(SHORTCUT_KEYS.nextProject)]],
    ...(tab === 'status'
      ? [[`Go to ${STATUS_ORDER.map((id) => STATUS_LABELS[id]).join(', ')}`, range(STATUS_ORDER.length)] as [string, string[]]]
      : projects > 0
        ? [[projects === 1 ? 'Go to project 1' : `Go to project 1–${projects}`, range(projects)] as [string, string[]]]
        : []),
    [`Previous / next chat in ${section}`, [key(SHORTCUT_KEYS.previousChatInProject), key(SHORTCUT_KEYS.nextChatInProject)]],
    ['Show this panel', [key(SHORTCUT_KEYS.showPanel)]]
  ]
  return (
    <MenuButton icon={LuKeyboard} label="Keyboard shortcuts" popup="dialog">
      <dl className="shortcuts">
        {items.map(([label, keys]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              {keys.map((combo) => (
                <kbd key={combo}>{combo}</kbd>
              ))}
            </dd>
          </div>
        ))}
      </dl>
    </MenuButton>
  )
}

function Chats({ projects }: { projects: ProjectGroup[] }) {
  const state = useStore(store)
  const now = useNow()
  const { board, tab, current } = state
  if (board === null) return state.loadError ? null : <LoadingRows label="Loading chats" />

  const shown = isShown(state)
  const groups = board.groups.map((group) => ({ ...group, rows: group.rows.filter(shown) })).filter((group) => group.rows.length > 0)
  if (groups.length === 0) {
    if (state.query.trim() !== '') {
      return <Empty icon={LuBot} title="No chats match" action={<Button onClick={() => store.set({ query: '', project: '' })}>Clear search</Button>} />
    }
    return (board.closed?.length ?? 0) > 0 ? (
      <Empty icon={LuBot} title="Every project is closed" action={<Button onClick={() => void restoreProjects()}>Show closed projects</Button>}>
        Closed projects come back when a chat in them changes.
      </Empty>
    ) : (
      <Empty icon={LuBot} title="No chats yet" action={<Button onClick={() => void openForm()}>New session</Button>}>
        Chats you start in any project show up here.
      </Empty>
    )
  }

  const section = (id: string, rows: BoardRow[]) => {
    const open = !isFolded(state, id)
    return { open, current: !open && rows.some((row) => row.key === current), onToggle: () => toggle('collapsed', id, open) }
  }
  if (tab === 'status') {
    return groups.map((group) => {
      const unread = group.rows.filter((row) => row.unread).length
      return (
        <Section
          key={group.id}
          title={group.label}
          leading={<StatusIcon status={group.id} />}
          extra={
            <>
              {unread > 0 ? <UnreadDot label={`${unread} new`} /> : null}
              <span className="total">{group.rows.length}</span>
            </>
          }
          {...section(group.id, group.rows)}
        >
          <ChatRows id={group.id} rows={group.rows} page={STATUS_PAGE} now={now} />
        </Section>
      )
    })
  }
  const done = finishedProjects(projects)
  return byProject(groups.flatMap((group) => group.rows)).map((group) => {
    const id = projectId(group.project)
    return (
      <Section
        key={id}
        title={group.project}
        leading={group.emoji ? <span className="emoji">{group.emoji}</span> : null}
        extra={<Counts group={group} />}
        tip={countsLine(group)}
        action={
          done.has(group.project) ? (
            <RowAction icon={LuX} label={`Close ${group.project}`} data-tip="Hide this finished project until one of its chats changes" onClick={() => void closeProjects([group.project])} />
          ) : null
        }
        {...section(id, group.rows)}
      >
        <ChatRows id={id} rows={group.rows} page={PROJECT_PAGE} now={now} inProject />
      </Section>
    )
  })
}

function ChatRows({ id, rows, page, now, inProject = false }: { id: string; rows: BoardRow[]; page: number; now: number; inProject?: boolean }) {
  const { expanded, current } = useStore(store)
  const all = expanded[id] === true
  // The chat Orca shows is always listed, so a shortcut never lands on a row behind "Show more".
  const shown = all ? rows : rows.filter((row, i) => i < page || row.key === current)
  return (
    <>
      <ul className="rows">
        {shown.map((row) => (
          <ChatRow key={row.key} row={row} now={now} inProject={inProject} />
        ))}
      </ul>
      <ShowMore hidden={rows.length - shown.length} open={all && rows.length > page} onToggle={() => toggle('expanded', id, !all)} />
    </>
  )
}

function ChatRow({ row, now, inProject }: { row: BoardRow; now: number; inProject: boolean }) {
  const { current } = useStore(store)
  // Status rows sit under their status's heading, so only a project's rows name theirs. A finished
  // chat shows no status, as in Orca's sidebar; only its icon and its mark when it is new.
  const place: ReactNode[] = []
  if (inProject && !finished(row.group) && row.group !== 'working') {
    place.push(
      <span key="status" className={`tone-${TONE[row.group]}`}>
        {STATUS_LABELS[row.group]}
      </span>
    )
  }
  if (!inProject) {
    place.push(
      <span key="project" className="truncate">
        {row.emoji ? `${row.emoji} ${row.project}` : row.project}
      </span>
    )
  }
  if (row.cloud) {
    place.push(
      <span key="cloud" className="with-icon">
        <LuCloud aria-hidden="true" />
        Cloud
      </span>
    )
  }
  if (row.workspace) {
    place.push(
      <span key="workspace" className="truncate">
        {row.workspace}
      </span>
    )
  }
  return (
    <Row
      id={row.key}
      icon={<StatusIcon status={row.group} unread={row.unread} label={STATUS_LABELS[row.group]} />}
      title={row.title}
      strong={row.unread}
      at={row.since}
      now={now}
      current={current === row.key}
      onOpen={() => (row.cloud ? openCloud(row) : void openRow(row))}
      trailing={row.unread ? <UnreadDot label="New" /> : null}
    >
      {row.preview ? <span className="row-preview truncate">{row.preview}</span> : null}
      {place.length > 0 ? <span className="row-line">{place}</span> : null}
    </Row>
  )
}

function Footer({ projects }: { projects: ProjectGroup[] }) {
  const state = useStore(store)
  const closed = state.board?.closed ?? []
  const shown = new Set(rowsShown(state))
  const done = [...finishedProjects(projects)].filter((project) => shown.has(project))
  // With every project closed, the empty state offers them instead.
  if (projects.length === 0 || (closed.length === 0 && done.length < 2)) return null
  return (
    <footer className="footer">
      {closed.length > 0 ? (
        <Button variant="ghost" aria-label={`Show ${closed.length} closed ${closed.length === 1 ? 'project' : 'projects'}`} tip={closed.join(', ')} onClick={() => void restoreProjects()}>
          {`Show ${closed.length} closed`}
        </Button>
      ) : null}
      {done.length > 1 ? (
        <Button variant="ghost" tip={`Hide until a chat in them changes: ${done.join(', ')}`} onClick={() => void closeProjects(done)}>
          {`Close ${done.length} finished`}
        </Button>
      ) : null}
    </footer>
  )
}

/** The projects of the rows the filter and the search leave showing. */
const rowsShown = (state: ReturnType<typeof store.get>) => (state.board?.groups ?? []).flatMap((group) => group.rows.filter(isShown(state)).map((row) => row.project))
