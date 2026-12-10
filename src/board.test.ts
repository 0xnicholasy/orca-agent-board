import { assert, test } from 'orca/testing'
import { ageLabel, attentionQueue, buildBoard, byProject, groupOfEvent, nextAttention, pathSet, titleOf, unwrap } from './board'
import { NOW, ps, repos } from './fixtures'

const board = buildBoard(ps, repos, NOW)
const byGroup = Object.fromEntries(board.groups.map((g) => [g.id, g.rows.map((r) => r.key)]))

test('groups chats by what needs attention, newest first', () => {
  assert.deepEqual(byGroup, {
    'needs-you': ['chat-needs'],
    failed: ['chat-failed'],
    working: ['chat-working'],
    done: ['chat-done-new', 'chat-done-old']
  })
  assert.equal(board.total, 5)
})

test('skips archived workspaces and chats cleared from activity', () => {
  const keys = board.groups.flatMap((g) => g.rows.map((r) => r.key))
  assert.ok(!keys.includes('chat-archived'))
  assert.ok(!keys.includes('chat-hidden'))
})

test('titles come from the chat name, else the first prompt line', () => {
  const rows = board.groups.flatMap((g) => g.rows)
  const find = (key: string) => rows.find((r) => r.key === key)
  assert.equal(find('chat-working')?.title, 'Landing page redesign')
  assert.equal(find('chat-needs')?.title, 'Claude API request in dev-tools')
  assert.equal(find('chat-working')?.preview, 'Building variant F now.')
})

test('shows the project emoji and drops a workspace name that repeats the project', () => {
  const rows = board.groups.flatMap((g) => g.rows)
  const working = rows.find((r) => r.key === 'chat-working')
  const needs = rows.find((r) => r.key === 'chat-needs')
  const plain = rows.find((r) => r.key === 'chat-done-new')
  assert.deepEqual([working?.emoji, working?.project, working?.workspace], ['🖥️', 'webapp-frontend', 'dev'])
  assert.equal(needs?.workspace, null)
  assert.equal(plain?.emoji, '')
})

test('unwrap surfaces a CLI error', () => {
  assert.throws(() => unwrap({ ok: false, error: { message: 'runtime not reachable' } }), /runtime not reachable/)
})

test('ages stay one short token so they never wrap', () => {
  const at = (ms: number) => ageLabel(NOW - ms, NOW)
  assert.deepEqual(
    [at(5_000), at(47 * 60_000), at(3 * 3_600_000), at(50 * 3_600_000), at(-1_000)],
    ['now', '47m', '3h', '2d', 'now']
  )
})

test('titles keep underscores and # inside words, and drop only markdown markers', () => {
  assert.equal(titleOf({ conversationName: '## Fix **claude_cpu_watcher** for #123' }), 'Fix claude_cpu_watcher for #123')
  assert.equal(titleOf({ prompt: '> `__init__.py` fails' }), '__init__.py fails')
})

test('a chat with no recorded time sorts last and shows no age', () => {
  assert.equal(ageLabel(0, NOW), '')
})

test('project view rolls each project up to its most urgent chat and lists urgent projects first', () => {
  const projects = byProject(board.groups.flatMap((g) => g.rows))
  const summary = projects.map((p) => [p.project, p.status, p.rows.map((r) => r.key)])
  assert.deepEqual(summary, [
    ['dev-tools', 'needs-you', ['chat-needs']],
    ['webapp-frontend', 'failed', ['chat-failed', 'chat-working']],
    ['youtube', 'done', ['chat-done-new', 'chat-done-old']]
  ])
  assert.deepEqual(projects[1]?.counts, { failed: 1, working: 1 })
  // Every chat appears exactly once, under its own project.
  assert.equal(projects.reduce((n, p) => n + p.rows.length, 0), board.total)
  for (const p of projects) assert.ok(p.rows.every((r) => r.project === p.project), p.project)
  // Statuses only get less urgent going down the list.
  const order = ['needs-you', 'failed', 'working', 'done']
  const ranks = projects.map((p) => order.indexOf(p.status))
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b), JSON.stringify(summary))
  // A project's status is the most urgent of its chats.
  for (const p of projects) assert.equal(order.indexOf(p.status), Math.min(...p.rows.map((r) => order.indexOf(r.group))))
})

test('the next-chat shortcut visits needs-you, then failed, then unread, and wraps round', () => {
  const unreadDone = buildBoard(
    {
      worktrees: (ps.worktrees ?? []).map((w) => ({
        ...w,
        agents: (w.agents ?? []).map((a) =>
          a.orcaSessionId === 'chat-done-new' ? { ...a, activity: { ...a.activity, unread: true } } : a
        )
      }))
    },
    repos,
    NOW
  )
  const queue = attentionQueue(unreadDone)
  assert.deepEqual(queue.map((row) => row.key), ['chat-needs', 'chat-failed', 'chat-done-new'])
  // A finished chat that was already read is not in the queue.
  assert.deepEqual(attentionQueue(board).map((row) => row.key), ['chat-needs', 'chat-failed'])
  assert.equal(nextAttention(queue, null)?.key, 'chat-needs')
  assert.equal(nextAttention(queue, 'chat-needs')?.key, 'chat-failed')
  assert.equal(nextAttention(queue, 'chat-done-new')?.key, 'chat-needs')
  assert.equal(nextAttention(queue, 'chat-gone')?.key, 'chat-needs')
  assert.equal(nextAttention([], null), null)
})

test('leaves out chats of workspaces Orca no longer lists, and keeps all when the list is unknown', () => {
  const open = pathSet(['/w/frontend/stickleback/', '/w/dev-tools/sockeye'])
  const keys = buildBoard(ps, repos, NOW, open).groups.flatMap((g) => g.rows.map((r) => r.key))
  assert.deepEqual(keys.sort(), ['chat-failed', 'chat-needs', 'chat-working'])
  assert.equal(buildBoard(ps, repos, NOW, null).total, 5)
})

test('an agent status event maps to the same groups as the CLI', () => {
  assert.equal(groupOfEvent('working'), 'working')
  assert.equal(groupOfEvent('waiting'), 'needs-you')
  assert.equal(groupOfEvent('blocked'), 'needs-you')
  assert.equal(groupOfEvent('done', 'interruption'), 'failed')
  assert.equal(groupOfEvent('done', 'success'), 'done')
})
