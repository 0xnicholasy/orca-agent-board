// Runs the worker's activate(orca) over a mock host, with the orca CLI replaced by fixtures.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { Board } from './board'
import { cliJson, NOW, ps, repos } from './fixtures'
import {
  cliCandidates,
  createActivate,
  MIN_GAP_MS,
  NEXT_CHAT_COMMAND,
  NEXT_CHAT_IN_PROJECT_COMMAND,
  NEXT_PROJECT_COMMAND,
  PREVIOUS_CHAT_IN_PROJECT_COMMAND,
  PREVIOUS_PROJECT_COMMAND,
  PROJECT_COMMAND_PREFIX,
  PUSH_DEBOUNCE_MS,
  SHOW_PANEL_COMMAND,
  REPO_TTL_MS,
  STALE_MS,
  STATUS_ITEM,
  type CliRunner
} from './worker'

const groupOfKey = (board: Board, key: string) =>
  board.groups.find((group) => group.rows.some((row) => row.key === key))?.id
/** `agents.list` answering one open chat for every workspace, as Orca does for workspaces with a chat. */
const oneChat = { agents: [{ terminalId: null, title: null, agent: 'claude', state: 'done' as const, stateStartedAt: 1 }] }
const waitForPush = () => new Promise((resolve) => setTimeout(resolve, PUSH_DEBOUNCE_MS + 50))

function fakeCli(calls: string[][]): CliRunner {
  return async (args) => {
    calls.push(args)
    if (args[0] === 'worktree' && args[1] === 'ps') return cliJson(ps)
    if (args[0] === 'repo') return cliJson({ repos })
    if (args[0] === 'worktree' && args[1] === 'activate') return cliJson({ activated: true })
    throw new Error(`unexpected orca ${args.join(' ')}`)
  }
}

test('board.get builds the board from the CLI and shares one run between quick requests', async () => {
  const calls: string[][] = []
  const worker = await mountWorker({ default: createActivate(fakeCli(calls), () => NOW) }, { host: mockHost() })
  const first = (await worker.request('board.get', {})) as Board
  const second = (await worker.request('board.get', {})) as Board
  assert.equal(first.total, 6)
  assert.deepEqual(second, first)
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0], ['worktree', 'ps', '--limit', '2000', '--json'])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

/**
 * A `workspace.list` row as Orca gives it: a Git worktree under its own list id, the fixtures'
 * folder workspace (`folder:abc`) under the same id the CLI uses.
 */
function listedAs(entry: string, id: string): { id: string; kind: 'worktree' | 'folder'; path: string } {
  return entry === 'folder:abc' ? { id: entry, kind: 'folder', path: '/w/youtube' } : { id, kind: 'worktree', path: entry }
}

test('board.open shows the workspace Orca lists at that path', async () => {
  const host = mockHost({
    results: {
      'workspace.list': { workspaces: [{ id: 'folder:abc', kind: 'folder', name: 'main', path: '/w/youtube', branch: null, hostId: 'local' }], truncated: false },
      'workspace.open': { opened: true }
    }
  })
  const worker = await mountWorker({ default: createActivate(fakeCli([]), () => NOW) }, { host })
  const answer = await worker.request('board.open', { worktreeId: 'folder:abc', workspaceKind: 'folder-workspace', path: '/w/youtube/', hostId: 'local' })
  assert.deepEqual(answer, { opened: true })
  assert.deepEqual(host.callsOf('workspace.open'), [{ workspaceId: 'folder:abc' }])
  await worker.deactivate()
})

test('board.open falls back to the CLI for a git worktree the host does not list', async () => {
  const calls: string[][] = []
  const host = mockHost({ results: { 'workspace.list': { workspaces: [], truncated: false } } })
  const worker = await mountWorker({ default: createActivate(fakeCli(calls), () => NOW) }, { host })
  const answer = await worker.request('board.open', { worktreeId: 'repo-web::/w/x', workspaceKind: 'git', path: '/w/x', hostId: null })
  assert.deepEqual(answer, { opened: true })
  assert.deepEqual(calls.at(-1), ['worktree', 'activate', '--worktree', 'id:repo-web::/w/x', '--json'])
  const folder = await worker.request('board.open', { worktreeId: 'folder:z', workspaceKind: 'folder-workspace', path: '/w/z', hostId: null })
  assert.equal((folder as { opened: boolean }).opened, false)
  await worker.deactivate()
})

test('the Refresh button reloads even when nothing changed', async () => {
  const calls: string[][] = []
  const worker = await mountWorker({ default: createActivate(fakeCli(calls), () => NOW) }, { host: mockHost() })
  await worker.request('board.get', {})
  await worker.request('board.get', { force: true })
  assert.equal(calls.filter((args) => args[1] === 'ps').length, 2)
  await worker.deactivate()
})

test('board.open does not open a same-path workspace on another host', async () => {
  const calls: string[][] = []
  const host = mockHost({
    results: {
      'workspace.list': { workspaces: [{ id: 'ws-remote', kind: 'worktree', name: 'app', path: '/home/dev/app', branch: 'main', hostId: 'ssh:box' }], truncated: false }
    }
  })
  const worker = await mountWorker({ default: createActivate(fakeCli(calls), () => NOW) }, { host })
  await worker.request('board.open', { worktreeId: 'repo::/home/dev/app', workspaceKind: 'git', path: '/home/dev/app', hostId: 'local' })
  assert.deepEqual(host.callsOf('workspace.open'), [])
  assert.equal(calls.at(-1)?.[1], 'activate')
  await worker.deactivate()
})

/** A host whose workspace status the test changes, and a clock the test moves. */
function liveHost() {
  const state = { agent: 'done' as 'working' | 'done', unread: false }
  const host = mockHost({
    results: {
      'workspace.list': () => ({
        workspaces: [
          { id: 'ws-1', kind: 'worktree', name: 'dev', path: '/w/x', branch: 'dev', hostId: 'local', status: { state: state.agent, unread: state.unread, terminalCount: 0, lastActivityAt: 1 } }
        ],
        truncated: false
      })
    }
  })
  return { host, state }
}

test('an unchanged Orca status answers the last board without running the CLI', async () => {
  const calls: string[][] = []
  let now = NOW
  const { host } = liveHost()
  const worker = await mountWorker({ default: createActivate(fakeCli(calls), () => now) }, { host })
  await worker.request('board.get', {})
  const after = calls.length
  for (let i = 0; i < 20; i++) {
    now += 5_000
    await worker.request('board.get', {})
  }
  assert.equal(calls.length, after, 'idle polling must not spawn the CLI')
  await worker.deactivate()
})

test('a status change reloads, at most once per gap, and reuses the project list', async () => {
  const calls: string[][] = []
  let now = NOW
  const { host, state } = liveHost()
  const worker = await mountWorker({ default: createActivate(fakeCli(calls), () => now) }, { host })
  await worker.request('board.get', {})
  const ps = () => calls.filter((args) => args[1] === 'ps').length

  // A burst of changes inside one gap: no reload until the gap has passed.
  for (let i = 0; i < 10; i++) {
    state.unread = !state.unread
    now += 1_000
    await worker.request('board.get', {})
  }
  assert.equal(ps(), 1)
  now += MIN_GAP_MS
  state.agent = 'working'
  await worker.request('board.get', {})
  assert.equal(ps(), 2)
  assert.equal(calls.filter((args) => args[0] === 'repo').length, 1, 'project list is cached')

  // While something works, a reload still happens every STALE_MS to pick up new replies.
  now += STALE_MS
  await worker.request('board.get', {})
  assert.equal(ps(), 3)
  now += REPO_TTL_MS
  state.agent = 'done'
  await worker.request('board.get', {})
  assert.equal(calls.filter((args) => args[0] === 'repo').length, 2, 'project list re-read after its TTL')
  await worker.deactivate()
})

test('a failing CLI is not retried on every poll', async () => {
  let attempts = 0
  let now = NOW
  const failing: CliRunner = async () => {
    attempts += 1
    throw new Error('orca CLI not found')
  }
  const { host } = liveHost()
  const worker = await mountWorker({ default: createActivate(failing, () => now) }, { host })
  for (let i = 0; i < 3; i++) {
    await worker.request('board.get', {}).catch(() => undefined)
    now += 5_000
  }
  assert.ok(attempts <= 2, `CLI attempts: ${attempts}`)
  await worker.deactivate()
})

test('the next-chat shortcut walks the chats that need you and opens each', async () => {
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          { id: 'ws-tools', kind: 'worktree', name: 'sockeye', path: '/w/dev-tools/sockeye', branch: null, hostId: null },
          { id: 'ws-web', kind: 'worktree', name: 'dev', path: '/w/frontend/stickleback', branch: 'dev', hostId: null }
        ],
        truncated: false
      },
      'workspace.open': { opened: true },
      'agents.list': oneChat
    }
  })
  const worker = await mountWorker({ default: createActivate(fakeCli([]), () => NOW) }, { host })
  const first = await worker.command(NEXT_CHAT_COMMAND)
  const second = await worker.command(NEXT_CHAT_COMMAND)
  const third = await worker.command(NEXT_CHAT_COMMAND)
  assert.match(String(first), /^Needs you: /)
  assert.match(String(second), /^Failed: /)
  assert.equal(third, first, 'wraps round to the first chat')
  assert.equal(host.callsOf('workspace.open').length, 3)
  await worker.deactivate()
})

test('a shortcut press with nothing to open still says so in the status bar', async () => {
  const quiet: CliRunner = async (args) => {
    if (args[0] === 'worktree' && args[1] === 'ps') return cliJson({ ...ps, worktrees: [] })
    if (args[0] === 'repo') return cliJson({ repos })
    throw new Error(`unexpected orca ${args.join(' ')}`)
  }
  const host = mockHost()
  const worker = await mountWorker({ default: createActivate(quiet, () => NOW) }, { host })
  const answer = await worker.command(NEXT_CHAT_COMMAND)
  assert.equal(answer, 'No chat needs you right now.')
  const updates = host.callsOf('statusBar.update') as { id: string; text?: string }[]
  assert.equal(updates.length, 1)
  assert.equal(updates[0]?.id, STATUS_ITEM)
  assert.equal(updates[0]?.text, 'No chat needs you right now.')
  await worker.deactivate()
})

test('a finished chat that gets a new message moves to Working at once, with no CLI run', async () => {
  const calls: string[][] = []
  let now = NOW
  const listed = ['/w/frontend/stickleback', '/w/dev-tools/sockeye', 'folder:abc']
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: listed.map((path, i) => ({ ...listedAs(path, `ws-${i}`), name: path, branch: null, hostId: 'local', status: { state: 'working', unread: false, terminalCount: 0, lastActivityAt: 1 } })),
        truncated: false
      },
      'agents.list': oneChat
    }
  })
  const worker = await mountWorker({ default: createActivate(fakeCli(calls), () => now) }, { host })
  const before = (await worker.request('board.get', {})) as Board
  assert.equal(groupOfKey(before, 'chat-done-new'), 'done')
  const runs = calls.length

  now += 2_000
  await worker.emit('agent.status.changed', {
    workspaceId: null,
    paneKey: 'pane-done-new',
    state: 'working',
    receivedAt: now,
    mainAgent: { state: 'working', stateStartedAt: now }
  })
  const after = (await worker.request('board.get', {})) as Board
  assert.equal(groupOfKey(after, 'chat-done-new'), 'working')
  assert.ok(after.updatedAt > before.updatedAt, 'a newer board, so the panel draws it')
  assert.equal(calls.length, runs, 'the event alone moves the chat')

  await waitForPush()
  const pushed = worker.posts.filter((post) => post.event === 'board.changed')
  assert.equal(pushed.length, 1)
  assert.equal(groupOfKey(pushed[0]?.payload as Board, 'chat-done-new'), 'working')

  // A second chat's event must not drop the first chat's patch.
  await worker.emit('agent.status.changed', {
    workspaceId: null,
    paneKey: 'pane-working',
    state: 'waiting',
    receivedAt: now,
    mainAgent: { state: 'waiting', stateStartedAt: now }
  })

  // A CLI answer that predates the events must not move either chat back.
  const reloaded = (await worker.request('board.get', { force: true })) as Board
  assert.equal(calls.filter((args) => args[1] === 'ps').length, 2)
  assert.equal(groupOfKey(reloaded, 'chat-done-new'), 'working')
  assert.equal(groupOfKey(reloaded, 'chat-working'), 'needs-you')
  await worker.deactivate()
})

test('a removed workspace drops its chats at once, even from a CLI answer that still lists it', async () => {
  const calls: string[][] = []
  const worker = await mountWorker({ default: createActivate(fakeCli(calls), () => NOW) }, { host: mockHost() })
  const before = (await worker.request('board.get', {})) as Board
  assert.ok(groupOfKey(before, 'chat-done-new'))
  await worker.emit('workspace.removed', { workspaceId: 'folder:abc', kind: 'folder', path: '/w/youtube/' })
  const after = (await worker.request('board.get', {})) as Board
  assert.equal(groupOfKey(after, 'chat-done-new'), undefined)
  assert.equal(groupOfKey(after, 'chat-done-old'), undefined)
  assert.equal(after.total, before.total - 2)
  const reloaded = (await worker.request('board.get', { force: true })) as Board
  assert.equal(groupOfKey(reloaded, 'chat-done-new'), undefined)
  await worker.deactivate()
})

test('a status event for a chat the board lacks reloads once, not on every later event', async () => {
  const calls: string[][] = []
  let now = NOW
  const { host } = liveHost()
  const worker = await mountWorker({ default: createActivate(fakeCli(calls), () => now) }, { host })
  await worker.request('board.get', {})
  const ps = () => calls.filter((args) => args[1] === 'ps').length
  const event = () =>
    worker.emit('agent.status.changed', { workspaceId: null, paneKey: 'pane-subagent', state: 'working', receivedAt: now })

  await event()
  now += MIN_GAP_MS
  await worker.request('board.get', {})
  assert.equal(ps(), 2, 'a new chat is loaded without waiting for STALE_MS')

  // The reload did not produce that pane (e.g. a sub-agent): more events for it cost nothing.
  await event()
  now += MIN_GAP_MS
  await worker.request('board.get', {})
  assert.equal(ps(), 2)

  // After STALE_MS it may ask once more, in case the CLI only listed the chat late.
  now += STALE_MS
  await event()
  await worker.request('board.get', {})
  assert.equal(ps(), 3)
  await worker.deactivate()
})

test('closing the chats of a workspace hides its rows at the next check, before any CLI run', async () => {
  const calls: string[][] = []
  let now = NOW
  const listed = ['/w/frontend/stickleback', '/w/dev-tools/sockeye', 'folder:abc']
  const closed = new Set<string>()
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: listed.map((path) => ({ ...listedAs(path, path), name: path, branch: null, hostId: 'local', status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: 1 } })),
        truncated: false
      },
      // Orca's sidebar "close" leaves the workspace listed but with no chats.
      'agents.list': (params: unknown) => (closed.has((params as { workspaceId: string }).workspaceId) ? { agents: [] } : oneChat)
    }
  })
  const worker = await mountWorker({ default: createActivate(fakeCli(calls), () => now) }, { host })
  const before = (await worker.request('board.get', {})) as Board
  assert.ok(groupOfKey(before, 'chat-done-new'))
  const runs = calls.length

  closed.add('folder:abc')
  now += 1_000
  const after = (await worker.request('board.get', {})) as Board
  assert.equal(groupOfKey(after, 'chat-done-new'), undefined)
  assert.equal(groupOfKey(after, 'chat-done-old'), undefined)
  assert.ok(groupOfKey(after, 'chat-working'), 'other workspaces keep their chats')
  assert.equal(calls.length, runs, 'hidden without waiting for a CLI run')
  await waitForPush()
  assert.equal(groupOfKey(worker.posts.at(-1)?.payload as Board, 'chat-done-new'), undefined)

  // Opening a chat there again brings the rows back.
  closed.delete('folder:abc')
  now += MIN_GAP_MS
  const reopened = (await worker.request('board.get', {})) as Board
  assert.ok(groupOfKey(reopened, 'chat-done-new'))
  await worker.deactivate()
})

/** A host listing every fixture workspace, with `focused` as the workspace Orca shows. */
function focusedHost(focused: string | null, storage: Record<string, string> = {}) {
  return mockHost({
    storage,
    results: {
      'workspace.list': {
        workspaces: [
          { id: 'ws-tools', kind: 'worktree', name: 'sockeye', path: '/w/dev-tools/sockeye', branch: null, hostId: null },
          { id: 'ws-web', kind: 'worktree', name: 'dev', path: '/w/frontend/stickleback', branch: 'dev', hostId: null },
          { id: 'folder:abc', kind: 'folder', name: 'main', path: '/w/youtube', branch: null, hostId: null }
        ],
        truncated: false
      },
      'workspace.readContext': focused ? { workspaceId: focused, branch: '', displayName: '', terminals: [] } : null,
      'workspace.open': { opened: true },
      'agents.list': oneChat
    }
  })
}

test('the project shortcuts step from the focused workspace to the next and previous project', async () => {
  const host = focusedHost('ws-web')
  const worker = await mountWorker({ default: createActivate(fakeCli([]), () => NOW) }, { host })
  // Projects tab order: dev-tools, webapp-frontend, youtube. The focused workspace is webapp-frontend.
  assert.match(String(await worker.command(NEXT_PROJECT_COMMAND)), /^youtube: Research YouTube Shorts trends/)
  assert.match(String(await worker.command(PREVIOUS_PROJECT_COMMAND)), /^🛠️ dev-tools: Claude API request/)
  assert.deepEqual(host.callsOf('workspace.open'), [{ workspaceId: 'folder:abc' }, { workspaceId: 'ws-tools' }])
  assert.deepEqual(
    worker.posts.filter((p) => p.event === 'board.focus').map((p) => p.payload),
    [
      { key: 'chat-done-new', project: 'youtube', group: 'done' },
      { key: 'chat-needs', project: 'dev-tools', group: 'needs-you' }
    ]
  )
  await worker.deactivate()
})

test('the next-chat-in-project shortcut walks the focused project, and says when it has one chat', async () => {
  const worker = await mountWorker({ default: createActivate(fakeCli([]), () => NOW) }, { host: focusedHost('ws-web') })
  assert.match(String(await worker.command(NEXT_CHAT_IN_PROJECT_COMMAND)), /^Landing page redesign/)
  // The chat just opened is in the focused workspace, so the next press starts from it.
  assert.match(String(await worker.command(NEXT_CHAT_IN_PROJECT_COMMAND)), /^Fix flaky checkout tests/)
  await worker.deactivate()
  // dev-tools with only its waiting chat.
  const oneChatCli: CliRunner = async (args) =>
    args[0] === 'worktree' && args[1] === 'ps'
      ? cliJson({
          worktrees: (ps.worktrees ?? []).map((w) => ({
            ...w,
            agents: (w.agents ?? []).filter((a) => a.orcaSessionId !== 'chat-hidden')
          }))
        })
      : fakeCli([])(args)
  const single = await mountWorker({ default: createActivate(oneChatCli, () => NOW) }, { host: focusedHost('ws-tools') })
  assert.match(String(await single.command(NEXT_CHAT_IN_PROJECT_COMMAND)), /^dev-tools has one chat/)
  await single.deactivate()
})

test('with no focused workspace, next project starts at the most urgent project', async () => {
  const worker = await mountWorker({ default: createActivate(fakeCli([]), () => NOW) }, { host: focusedHost(null) })
  assert.match(String(await worker.command(NEXT_PROJECT_COMMAND)), /dev-tools: /)
  await worker.deactivate()
})

test('on the Status tab the section shortcuts step through status groups instead of projects', async () => {
  // The panel keeps its tab in the plugin's storage; the worker reads it on each press.
  const host = focusedHost('ws-web', { groupBy: 'status' })
  const worker = await mountWorker({ default: createActivate(fakeCli([]), () => NOW) }, { host })
  // Status tab order: Needs you, Failed, Working, Done. The focused workspace's current chat is the failed one.
  assert.match(String(await worker.command(NEXT_PROJECT_COMMAND)), /^Working: Landing page redesign \(webapp-frontend\)/)
  assert.match(String(await worker.command(PREVIOUS_PROJECT_COMMAND)), /^Failed: Fix flaky checkout tests/)
  assert.match(String(await worker.command(`${PROJECT_COMMAND_PREFIX}1`)), /^1\. Needs you: Claude API request/)
  assert.match(String(await worker.command(`${PROJECT_COMMAND_PREFIX}5`)), /^5\. Cleared: Cleared from activity/)
  assert.match(String(await worker.command(`${PROJECT_COMMAND_PREFIX}6`)), /^No status 6: the Status tab has 5 \(Needs you, Failed, Working, Done, Cleared\)/)
  // Done holds chats from two projects; chat-in-section walks them in the tab's order.
  assert.match(String(await worker.command(`${PROJECT_COMMAND_PREFIX}4`)), /^4\. Done: /)
  const focusPosts = () => worker.posts.filter((p) => p.event === 'board.focus').map((p) => p.payload as { key: string; group: string })
  const doneFirst = focusPosts().at(-1)!
  // Orca now shows the youtube workspace the shortcut opened.
  host.respond('workspace.readContext', { workspaceId: 'folder:abc', branch: '', displayName: '', terminals: [] })
  await worker.command(PREVIOUS_CHAT_IN_PROJECT_COMMAND)
  const doneOther = focusPosts().at(-1)!
  assert.equal(doneFirst.group, 'done')
  assert.equal(doneOther.group, 'done')
  assert.notEqual(doneOther.key, doneFirst.key)
  await worker.deactivate()
})

test('the section shortcuts fall back to projects when the panel tab cannot be read', async () => {
  const host = focusedHost('ws-web', { groupBy: 'status' })
  host.respond('storage.get', () => {
    throw new Error('storage offline')
  })
  const worker = await mountWorker({ default: createActivate(fakeCli([]), () => NOW) }, { host })
  assert.match(String(await worker.command(NEXT_PROJECT_COMMAND)), /^youtube: /)
  await worker.deactivate()
})

test('the marked row follows a move made in Orca itself, not only the last chat the board opened', async () => {
  // dev-tools with only its waiting chat, so focusing that workspace shows exactly one chat.
  const cli: CliRunner = async (args) =>
    args[0] === 'worktree' && args[1] === 'ps'
      ? cliJson({
          worktrees: (ps.worktrees ?? []).map((w) => ({
            ...w,
            agents: (w.agents ?? []).filter((a) => a.orcaSessionId !== 'chat-hidden')
          }))
        })
      : fakeCli([])(args)
  const worker = await mountWorker({ default: createActivate(cli, () => NOW) }, { host: focusedHost('ws-web') })
  const current = async () => ((await worker.request('board.get', {})) as Board).current
  const moveTo = async (workspaceId: string | null) => {
    await worker.emit('workspace.changed', {
      context: workspaceId ? { workspaceId, branch: '', displayName: '', terminals: [] } : null
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  await worker.command(NEXT_CHAT_IN_PROJECT_COMMAND)
  assert.equal(await current(), 'chat-working')
  // As reported: the person opened another chat from Orca's sidebar. youtube has two chats and
  // Orca does not say which tab shows, so no row is marked rather than a wrong one.
  await moveTo('folder:abc')
  assert.equal(await current(), null)
  // Open panels get it without asking.
  await waitForPush()
  const pushed = worker.posts.filter((p) => p.event === 'board.changed').at(-1)?.payload as Board
  assert.equal(pushed.current, null)
  // A workspace with one chat: that chat is the one showing.
  await moveTo('ws-tools')
  assert.equal(await current(), 'chat-needs')
  // Back where the board last opened a chat: that chat again.
  await moveTo('ws-web')
  assert.equal(await current(), 'chat-working')
  // No workspace showing (Settings, say): nothing marked.
  await moveTo(null)
  assert.equal(await current(), null)
  await worker.deactivate()
})

test('the show-panel shortcut opens the Agents panel under the key Orca lists for this plugin', async () => {
  const calls: string[][] = []
  const base = fakeCli(calls)
  const cli: CliRunner = async (args) => {
    if (args[0] === 'plugin' && args[1] === 'list') {
      calls.push(args)
      return cliJson({
        plugins: [
          { pluginKey: 'someone.agent-board-extra', status: 'running', panels: [{ id: 'board' }] },
          { pluginKey: 'local.agent-board', status: 'running', panels: [{ id: 'board' }] }
        ]
      })
    }
    if (args[0] === 'plugin' && args[1] === 'open') {
      calls.push(args)
      return cliJson({ opened: true })
    }
    return base(args)
  }
  const host = mockHost()
  const worker = await mountWorker({ default: createActivate(cli, () => NOW) }, { host })
  await worker.command(SHOW_PANEL_COMMAND)
  await worker.command(SHOW_PANEL_COMMAND)
  assert.deepEqual(
    calls.filter((args) => args[0] === 'plugin'),
    [
      ['plugin', 'list', '--json'],
      ['plugin', 'open', 'local.agent-board', '--panel', 'board', '--json'],
      ['plugin', 'open', 'local.agent-board', '--panel', 'board', '--json']
    ]
  )
  // A press that worked flashes nothing: the panel itself is the answer.
  assert.equal(host.callsOf('statusBar.update').length, 0)
  await worker.deactivate()
})

test('each reload logs the chats it left out and why, so a missing chat can be traced', async () => {
  const worker = await mountWorker({ default: createActivate(fakeCli([]), () => NOW) }, { host: mockHost() })
  await worker.request('board.get', {})
  assert.ok(worker.logs.some((line) => line.includes('6 chats shown; left out: archived 1')), worker.logs.join('\n'))
  assert.ok(worker.logs.some((line) => line.includes('left out archived: "Untitled chat"')), worker.logs.join('\n'))
  await worker.deactivate()
})

test('closing a finished project hides it from the board and the shortcuts, and survives a restart', async () => {
  const host = focusedHost(null)
  const worker = await mountWorker({ default: createActivate(fakeCli([]), () => NOW) }, { host })
  const after = (await worker.request('board.dismiss', { projects: ['youtube'] })) as Board
  assert.deepEqual(after.closed, ['youtube'])
  assert.equal(after.total, 4)
  assert.match(String(await worker.command(`${PROJECT_COMMAND_PREFIX}3`)), /^No project 3: the board has 2/)
  assert.deepEqual(Object.keys(host.data().storage.dismissed as object), ['youtube'])
  await worker.deactivate()

  // A new worker reads the closed projects back before its first board.
  const again = await mountWorker(
    { default: createActivate(fakeCli([]), () => NOW) },
    { host: mockHost({ storage: host.data().storage as Record<string, never> }) }
  )
  assert.deepEqual(((await again.request('board.get', {})) as Board).closed, ['youtube'])
  const restored = (await again.request('board.restore', {})) as Board
  assert.equal(restored.total, 6)
  assert.deepEqual(restored.closed, [])
  await again.deactivate()
})

test('Cmd+Alt+N opens the Nth project in alphabetical order', async () => {
  const host = focusedHost(null)
  const worker = await mountWorker({ default: createActivate(fakeCli([]), () => NOW) }, { host })
  assert.match(String(await worker.command(`${PROJECT_COMMAND_PREFIX}2`)), /^2\. 🖥️ webapp-frontend: Fix flaky checkout tests/)
  assert.deepEqual(host.callsOf('workspace.open'), [{ workspaceId: 'ws-web' }])
  assert.match(String(await worker.command(`${PROJECT_COMMAND_PREFIX}9`)), /^No project 9/)
  await worker.deactivate()
})

test("a terminal agent's own pane gets focus; a native chat in a workspace with other chats says to pick it in Orca", async () => {
  const host = focusedHost('ws-web')
  // Orca's agent list names the terminal of the working chat, matched on when it entered its state.
  host.respond('agents.list', {
    agents: [{ terminalId: 'term-1', title: null, agent: 'claude', state: 'working', stateStartedAt: NOW - 60_000 }]
  })
  host.respond('terminal.focus', { focused: true })
  const worker = await mountWorker({ default: createActivate(fakeCli([]), () => NOW) }, { host })
  // From the failed chat (most urgent in the focused workspace) to the working one: a terminal.
  assert.match(String(await worker.command(NEXT_CHAT_IN_PROJECT_COMMAND)), /^Landing page redesign \(Working/)
  assert.deepEqual(host.callsOf('terminal.focus'), [{ terminalId: 'term-1' }])
  assert.equal(host.callsOf('workspace.open').length, 0)
  // Back to the failed chat, which has no terminal: Orca can only show the workspace.
  const back = String(await worker.command(NEXT_CHAT_IN_PROJECT_COMMAND))
  assert.match(back, /^Fix flaky checkout tests .*pick it in Orca's chat tabs \(its workspace has 2 chats\)$/)
  assert.deepEqual(host.callsOf('workspace.open'), [{ workspaceId: 'ws-web' }])
  await worker.deactivate()
})

test("opening a native chat selects its own tab after its workspace, and says to pick it when Orca will not", async () => {
  const steps: string[] = []
  let refuse = false
  const host = focusedHost('ws-web')
  host.respond('workspace.open', () => {
    steps.push('workspace')
    return { opened: true }
  })
  const revealChat = async ({ sessionId }: { sessionId: string }) => {
    steps.push(sessionId)
    if (refuse) throw new Error('This chat is no longer on this host.')
    return { settled: Promise.resolve() }
  }
  const worker = await mountWorker({ default: createActivate(fakeCli([]), () => NOW, undefined, revealChat) }, { host })
  const board = (await worker.request('board.get', {})) as Board
  const { worktreeId, workspaceKind, path, hostId, key } = board.groups.flatMap((g) => g.rows).find((r) => r.key === 'chat-failed')!
  const click = () => worker.request('board.open', { worktreeId, workspaceKind, path, hostId, key })
  assert.deepEqual(await click(), { opened: true })
  assert.deepEqual(steps, ['workspace', 'chat-failed'])
  refuse = true
  assert.deepEqual(await click(), { opened: true, others: 1 })
  await worker.deactivate()
})

test('a click still waiting for its tab gives way to a newer click', async () => {
  let started = () => {}
  let release = () => {}
  const waiting = new Promise<void>((resolve) => (started = resolve))
  let stillWanted: boolean | undefined
  const revealChat = async (_chat: unknown, wanted: () => boolean) => {
    started()
    await new Promise<void>((resolve) => (release = resolve))
    stillWanted = wanted()
    return { settled: Promise.resolve() }
  }
  const worker = await mountWorker({ default: createActivate(fakeCli([]), () => NOW, undefined, revealChat) }, { host: focusedHost('ws-web') })
  const rows = ((await worker.request('board.get', {})) as Board).groups.flatMap((g) => g.rows)
  const click = (wantedKey: string) => {
    const { worktreeId, workspaceKind, path, hostId, key } = rows.find((r) => r.key === wantedKey)!
    return worker.request('board.open', { worktreeId, workspaceKind, path, hostId, key })
  }
  const first = click('chat-failed')
  await waiting
  await click('chat-working')
  release()
  await first
  assert.equal(stillWanted, false)
  assert.equal(((await worker.request('board.get', {})) as Board).current, 'chat-working')
  await worker.deactivate()
})

test('the show-panel shortcut keeps its key when opening fails for another reason, and re-lists an unknown key', async () => {
  const calls: string[][] = []
  let installed = 'local.agent-board'
  const cli: CliRunner = async (args) => {
    calls.push(args)
    if (args[1] === 'list') return cliJson({ plugins: [{ pluginKey: installed, status: 'running', panels: [{ id: 'board' }] }] })
    if (args[1] === 'open') {
      if (args[2] !== installed) return JSON.stringify({ ok: false, error: { message: `plugin ${args[2]} not found` } })
      return JSON.stringify({ ok: false, error: { message: 'no_workspace: a full-page view is showing' } })
    }
    return fakeCli([])(args)
  }
  const worker = await mountWorker({ default: createActivate(cli, () => NOW) }, { host: mockHost() })
  assert.match(String(await worker.command(SHOW_PANEL_COMMAND)), /no_workspace/)
  assert.match(String(await worker.command(SHOW_PANEL_COMMAND)), /no_workspace/)
  assert.equal(calls.filter((args) => args[1] === 'list').length, 1, 'a non-key failure does not re-list')
  installed = '0xnicholasy.agent-board'
  assert.match(String(await worker.command(SHOW_PANEL_COMMAND)), /no_workspace/)
  assert.equal(calls.filter((args) => args[1] === 'list').length, 2, 'an unknown key is looked up once more')
  assert.deepEqual(calls.at(-1), ['plugin', 'open', '0xnicholasy.agent-board', '--panel', 'board', '--json'])
  await worker.deactivate()
})

test('a status event for a chat of a closed project brings the project back at once, with no CLI run', async () => {
  const calls: string[][] = []
  const host = focusedHost(null)
  const worker = await mountWorker({ default: createActivate(fakeCli(calls), () => NOW) }, { host })
  await worker.request('board.dismiss', { projects: ['youtube'] })
  const runs = calls.length
  await worker.emit('agent.status.changed', {
    paneKey: 'pane-done-new',
    workspaceId: null,
    state: 'working',
    receivedAt: NOW + 1_000
  } as never)
  await waitForPush()
  const pushed = worker.posts.filter((p) => p.event === 'board.changed').at(-1)?.payload as Board
  assert.deepEqual(pushed.closed, [])
  assert.equal(groupOfKey(pushed, 'chat-done-new'), 'working')
  assert.equal(calls.length, runs)
  assert.deepEqual(host.data().storage.dismissed, {})
  await worker.deactivate()
})

test('a reload without a trustworthy workspace list does not forget a closed project', async () => {
  // Orca's list is cut short, so a stale chat of a workspace it no longer lists shows up once.
  const stale = { ...ps, worktrees: [...(ps.worktrees ?? []), { worktreeId: 'folder:old', workspaceKind: 'folder-workspace', repoId: 'repo-plain', repo: 'youtube', path: '/w/youtube-old', agents: [{ orcaSessionId: 'chat-stale', state: 'done' }] }] }
  const cli: CliRunner = async (args) => (args[1] === 'ps' ? cliJson(stale) : fakeCli([])(args))
  const host = mockHost({
    results: {
      'workspace.list': { workspaces: [{ id: 'folder:abc', kind: 'folder', name: 'main', path: '/w/youtube', branch: null, hostId: null }], truncated: true },
      'agents.list': oneChat
    },
    storage: { dismissed: { youtube: { at: NOW, keys: ['chat-done-new', 'chat-done-old'] } } }
  })
  const worker = await mountWorker({ default: createActivate(cli, () => NOW) }, { host })
  await worker.request('board.get', { force: true })
  assert.deepEqual(Object.keys(host.data().storage.dismissed as object), ['youtube'])
  await worker.deactivate()
})

test('closes are not saved over the stored ones when those could not be read', async () => {
  const host = mockHost({
    results: {
      'storage.get': () => {
        throw new Error('store busy')
      }
    },
    storage: { dismissed: { youtube: { at: NOW, keys: ['chat-done-new', 'chat-done-old'] } } }
  })
  const worker = await mountWorker({ default: createActivate(fakeCli([]), () => NOW) }, { host })
  const board = (await worker.request('board.dismiss', { projects: ['dev-tools'] })) as Board
  // dev-tools has a waiting chat, so nothing closes; and nothing is written over the stored value.
  assert.deepEqual(board.closed, [])
  assert.equal(host.callsOf('storage.set').length, 0)
  await worker.deactivate()
})

/**
 * Several folder workspaces on one folder, as Orca allows (one project folder opened as "e2e" and
 * twice under the same name): they share path and even name, so only the id tells them apart.
 */
function sibling(id: string, name: string, key: string, title: string) {
  return {
    worktreeId: id,
    workspaceKind: 'folder-workspace',
    repoId: 'repo-plain',
    repo: 'youtube',
    path: '/w/youtube',
    displayName: name,
    agents: [{ orcaSessionId: key, state: 'working', conversationName: title, stateStartedAt: NOW - 60_000, activity: { listed: true, status: 'working', unread: false } }]
  }
}
const siblings = [
  sibling('folder:mon', 'site workspace', 'chat-mon', 'Production site monitoring'),
  sibling('folder:scan', 'site workspace', 'chat-scan', 'Pre-launch security scan'),
  sibling('folder:e2e', 'e2e', 'chat-e2e', 'E2E test coverage audit')
]

test('folder workspaces sharing one folder are told apart by id when opening, closing chats, removing and marking', async () => {
  const cli: CliRunner = async (args) =>
    args[0] === 'worktree' && args[1] === 'ps' ? cliJson({ ...ps, worktrees: [...siblings, ...(ps.worktrees ?? [])] }) : fakeCli([])(args)
  // Orca lists the sibling it would open first by path ahead of the others.
  const ids = [...siblings.map((s) => s.worktreeId), 'folder:abc']
  const idle = new Set<string>()
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          { id: 'ws-tools', kind: 'worktree', name: 'sockeye', path: '/w/dev-tools/sockeye', branch: null, hostId: null },
          { id: 'ws-web', kind: 'worktree', name: 'dev', path: '/w/frontend/stickleback', branch: 'dev', hostId: null },
          ...ids.map((id) => ({ id, kind: 'folder' as const, name: id, path: '/w/youtube', branch: null, hostId: null }))
        ],
        truncated: false
      },
      'workspace.open': { opened: true },
      'agents.list': (params: unknown) => (idle.has((params as { workspaceId: string }).workspaceId) ? { agents: [] } : oneChat)
    }
  })
  const worker = await mountWorker({ default: createActivate(cli, () => NOW) }, { host })
  const keys = (board: Board) => board.groups.flatMap((g) => g.rows.map((r) => r.key))
  const board = (await worker.request('board.get', {})) as Board
  assert.ok(['chat-mon', 'chat-scan', 'chat-e2e', 'chat-done-new'].every((key) => keys(board).includes(key)))

  // Clicking the e2e chat opens the e2e workspace, not the first one at that folder.
  const e2e = board.groups.flatMap((g) => g.rows).find((r) => r.key === 'chat-e2e')!
  const { worktreeId, workspaceKind, path, hostId } = e2e
  assert.deepEqual(await worker.request('board.open', { worktreeId, workspaceKind, path, hostId, key: e2e.key }), { opened: true })
  assert.deepEqual(host.callsOf('workspace.open'), [{ workspaceId: 'folder:e2e' }])
  assert.equal(((await worker.request('board.get', {})) as Board).current, 'chat-e2e')
  // The e2e workspace has one chat; the fixtures' folder workspace has two, so Orca may show the other.
  assert.deepEqual(
    await worker.request('board.open', { worktreeId: 'folder:abc', workspaceKind: 'folder-workspace', path: '/w/youtube', hostId: null, key: 'chat-done-new' }),
    { opened: true, others: 1 }
  )
  assert.deepEqual(host.callsOf('workspace.open').at(-1), { workspaceId: 'folder:abc' })

  // Moving to a sibling in Orca marks that sibling's only chat.
  await worker.emit('workspace.changed', { context: { workspaceId: 'folder:mon', branch: '', displayName: '', terminals: [] } })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(((await worker.request('board.get', {})) as Board).current, 'chat-mon')

  // Closing the chats of one sibling hides only that sibling's chats.
  idle.add('folder:mon')
  const afterClose = keys((await worker.request('board.get', {})) as Board)
  assert.ok(!afterClose.includes('chat-mon'))
  assert.ok(['chat-scan', 'chat-e2e', 'chat-done-new'].every((key) => afterClose.includes(key)))

  // Removing one sibling drops only its chats.
  await worker.emit('workspace.removed', { workspaceId: 'folder:scan', workspaceListId: 'folder:scan', kind: 'folder', path: '/w/youtube' })
  const afterRemove = keys((await worker.request('board.get', {})) as Board)
  assert.ok(!afterRemove.includes('chat-scan'))
  assert.ok(['chat-e2e', 'chat-done-new'].every((key) => afterRemove.includes(key)))
  await worker.deactivate()
})

test('on Windows the CLI shipped beside the running Orca.exe is used, not a bare name that can find the app', () => {
  assert.deepEqual(cliCandidates('win32', 'C:\\Programs\\orca\\Orca.exe'), ['C:\\Programs\\orca\\resources\\bin\\orca.exe'])
})

test('on Windows PATH folders come after the shipped CLI, never as the running app or relative to the current folder', () => {
  const path = [
    'C:\\Programs\\orca', // holds the running Orca.exe itself
    'c:/programs/orca/resources/bin/', // the shipped CLI again
    '.',
    'bin',
    'C:', // drive C's current folder, not its root
    'C:tools',
    '',
    '"D:\\Tools\\Orca CLI\\"',
    'D:\\Tools\\Orca CLI',
    '\\\\server\\share\\orca',
  ].join(';')
  assert.deepEqual(cliCandidates('win32', 'C:\\Programs\\orca\\Orca.exe', path), [
    'C:\\Programs\\orca\\resources\\bin\\orca.exe',
    'D:\\Tools\\Orca CLI\\orca.exe',
    '\\\\server\\share\\orca\\orca.exe',
  ])
})

test('off Windows the CLI is the macOS bundle, then PATH', () => {
  assert.deepEqual(cliCandidates('darwin', '/x/Orca', '/usr/bin'), ['/Applications/Orca.app/Contents/Resources/bin/orca', 'orca'])
  assert.deepEqual(cliCandidates('linux', '/opt/orca/orca', '/usr/bin'), ['/Applications/Orca.app/Contents/Resources/bin/orca', 'orca'])
})
