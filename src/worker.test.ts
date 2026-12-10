// Runs the worker's activate(orca) over a mock host, with the orca CLI replaced by fixtures.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { Board } from './board'
import { cliJson, NOW, ps, repos } from './fixtures'
import {
  createActivate,
  MIN_GAP_MS,
  NEXT_CHAT_COMMAND,
  PUSH_DEBOUNCE_MS,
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
  assert.equal(first.total, 5)
  assert.deepEqual(second, first)
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0], ['worktree', 'ps', '--limit', '2000', '--json'])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('board.open shows the workspace Orca lists at that path', async () => {
  const host = mockHost({
    results: {
      'workspace.list': { workspaces: [{ id: 'ws-1', kind: 'folder', name: 'main', path: '/w/youtube', branch: null, hostId: 'local' }], truncated: false },
      'workspace.open': { opened: true }
    }
  })
  const worker = await mountWorker({ default: createActivate(fakeCli([]), () => NOW) }, { host })
  const answer = await worker.request('board.open', { worktreeId: 'folder:abc', workspaceKind: 'folder-workspace', path: '/w/youtube/', hostId: 'local' })
  assert.deepEqual(answer, { opened: true })
  assert.deepEqual(host.callsOf('workspace.open'), [{ workspaceId: 'ws-1' }])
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
  const listed = ['/w/frontend/stickleback', '/w/dev-tools/sockeye', '/w/youtube']
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: listed.map((path, i) => ({ id: `ws-${i}`, kind: 'worktree', name: path, path, branch: null, hostId: 'local', status: { state: 'working', unread: false, terminalCount: 0, lastActivityAt: 1 } })),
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
  const listed = ['/w/frontend/stickleback', '/w/dev-tools/sockeye', '/w/youtube']
  const closed = new Set<string>()
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: listed.map((path) => ({ id: path, kind: 'worktree', name: path, path, branch: null, hostId: 'local', status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: 1 } })),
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

  closed.add('/w/youtube')
  now += 1_000
  const after = (await worker.request('board.get', {})) as Board
  assert.equal(groupOfKey(after, 'chat-done-new'), undefined)
  assert.equal(groupOfKey(after, 'chat-done-old'), undefined)
  assert.ok(groupOfKey(after, 'chat-working'), 'other workspaces keep their chats')
  assert.equal(calls.length, runs, 'hidden without waiting for a CLI run')
  await waitForPush()
  assert.equal(groupOfKey(worker.posts.at(-1)?.payload as Board, 'chat-done-new'), undefined)

  // Opening a chat there again brings the rows back.
  closed.delete('/w/youtube')
  now += MIN_GAP_MS
  const reopened = (await worker.request('board.get', {})) as Board
  assert.ok(groupOfKey(reopened, 'chat-done-new'))
  await worker.deactivate()
})
