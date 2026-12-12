import { assert, test } from 'orca/testing'
import {
  alphabetical,
  ageLabel,
  dismiss,
  hideDismissed,
  parseDismissals,
  attentionQueue,
  buildBoard,
  byProject,
  groupOfEvent,
  locate,
  nextAttention,
  listed,
  placeOf,
  type Place,
  projectOrder,
  stepAround,
  numberedSections,
  sections,
  shownChat,
  stepInSection,
  stepSection,
  titleOf,
  unwrap,
  type DropReason,
  type PsAgent,
  keyLabel,
  type PsResult
} from './board'
import { NOW, ps, repos } from './fixtures'

/** A Git worktree as `workspace.list` names it: by an id the CLI does not use, so it matches by path. */
const wt = (path: string): Place => ({ id: `identity:${path}`, kind: 'worktree', path, hostId: null })
/** The fixtures' folder workspace, which `workspace.list` names by the CLI's id. */
const youtube: Place = { id: 'folder:abc', kind: 'folder', path: '/w/youtube', hostId: null }

const board = buildBoard(ps, repos, NOW)
const byGroup = Object.fromEntries(board.groups.map((g) => [g.id, g.rows.map((r) => r.key)]))

test('groups chats by what needs attention, newest first', () => {
  assert.deepEqual(byGroup, {
    'needs-you': ['chat-needs'],
    failed: ['chat-failed'],
    working: ['chat-working'],
    done: ['chat-done-new', 'chat-done-old'],
    // Cleared in Orca's activity feed: no longer reported as Done.
    cleared: ['chat-hidden']
  })
  assert.equal(board.total, 6)
})

test('skips archived workspaces, and keeps open chats the desktop activity list leaves out', () => {
  const keys = board.groups.flatMap((g) => g.rows.map((r) => r.key))
  assert.ok(!keys.includes('chat-archived'))
  // Orca marks most open chats `listed: false`, including chats started from the phone.
  assert.ok(keys.includes('chat-hidden'))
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
    ['dev-tools', 'needs-you', ['chat-needs', 'chat-hidden']],
    ['webapp-frontend', 'failed', ['chat-failed', 'chat-working']],
    ['youtube', 'done', ['chat-done-new', 'chat-done-old']]
  ])
  assert.deepEqual(projects[1]?.counts, { failed: 1, working: 1 })
  // Every chat appears exactly once, under its own project.
  assert.equal(projects.reduce((n, p) => n + p.rows.length, 0), board.total)
  for (const p of projects) assert.ok(p.rows.every((r) => r.project === p.project), p.project)
  // Statuses only get less urgent going down the list.
  const order = ['needs-you', 'failed', 'working', 'done', 'cleared']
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
  const open = [wt('/w/frontend/stickleback/'), wt('/w/dev-tools/sockeye')]
  const keys = buildBoard(ps, repos, NOW, open).groups.flatMap((g) => g.rows.map((r) => r.key))
  assert.deepEqual(keys.sort(), ['chat-failed', 'chat-hidden', 'chat-needs', 'chat-working'])
  assert.equal(buildBoard(ps, repos, NOW, null).total, 6)
})

test('an agent status event maps to the same groups as the CLI', () => {
  assert.equal(groupOfEvent('working'), 'working')
  assert.equal(groupOfEvent('waiting'), 'needs-you')
  assert.equal(groupOfEvent('blocked'), 'needs-you')
  assert.equal(groupOfEvent('done', 'interruption'), 'failed')
  assert.equal(groupOfEvent('done', 'success'), 'done')
})

/** The fixture with one more chat in the dev-tools workspace. */
function withChat(agent: PsAgent): PsResult {
  return {
    worktrees: (ps.worktrees ?? []).map((w) =>
      w.worktreeId === 'repo-tools::/w/dev-tools/sockeye' ? { ...w, agents: [...(w.agents ?? []), agent] } : w
    )
  }
}

test('keeps an unlisted chat; one you cleared in Orca shows as Cleared, not its old status', () => {
  const cases: [string, PsAgent, string][] = [
    // Running again or wanting you is news, cleared or not.
    ['working', { state: 'working', activity: { listed: false } }, 'working'],
    ['waiting', { state: 'waiting', activity: { listed: false } }, 'needs-you'],
    // As reported: a finished chat you cleared kept showing Done. Its old outcome is not news either.
    ['done, cleared', { state: 'done', mainAgent: { state: 'done', outcome: 'success' }, activity: { listed: false } }, 'cleared'],
    ['interrupted, cleared', { state: 'done', mainAgent: { state: 'done', outcome: 'interruption' }, activity: { listed: false } }, 'cleared'],
    // Still in the activity feed: its status stands.
    ['done, listed', { state: 'done', activity: { listed: true, status: 'done', unread: false } }, 'done']
  ]
  for (const [name, agent, group] of cases) {
    const built = buildBoard(withChat({ ...agent, orcaSessionId: 'chat-phone' }), repos, NOW)
    assert.equal(built.groups.find((g) => g.rows.some((r) => r.key === 'chat-phone'))?.id, group, name)
  }
})

test('reports every chat it leaves out, with the reason', () => {
  const dropped: [DropReason, string][] = []
  const input = withChat({ orcaSessionId: 'chat-working', state: 'working', conversationName: 'Same pane again' })
  buildBoard(input, repos, NOW, [wt('/w/frontend/stickleback'), wt('/w/dev-tools/sockeye')], (reason, agent) => {
    dropped.push([reason, titleOf(agent)])
  })
  assert.deepEqual(dropped.sort(), [
    ['archived', 'Untitled chat'],
    ['closed-workspace', 'Research YouTube Shorts trends'],
    ['closed-workspace', 'Write video script outline'],
    ['duplicate', 'Same pane again']
  ].sort() as [DropReason, string][])
})

test('stepping wraps round both ends and starts at the matching end with nothing current', () => {
  const items = ['a', 'b', 'c']
  assert.deepEqual(
    [stepAround(items, 0, 1), stepAround(items, 2, 1), stepAround(items, 0, -1), stepAround(items, -1, 1), stepAround(items, -1, -1)],
    ['b', 'a', 'c', 'a', 'c']
  )
  assert.equal(stepAround([], 0, 1), null)
})

test('project shortcuts step through projects in the Projects tab order from the focused workspace', () => {
  const projects = sections(board, 'project')
  assert.deepEqual(projects.map((p) => p.id), ['dev-tools', 'webapp-frontend', 'youtube'])
  // The focused workspace picks the current chat: its most urgent one.
  const here = locate(projects, wt('/w/frontend/stickleback/'), null)
  assert.equal(here?.key, 'chat-failed')
  assert.equal(stepSection(projects, here, 'project', 1)?.key, 'chat-done-new')
  assert.equal(stepSection(projects, here, 'project', -1)?.key, 'chat-needs')
  // From the last project, next wraps to the first.
  assert.equal(stepSection(projects, locate(projects, youtube, null), 'project', 1)?.key, 'chat-needs')
  // A workspace with no chat on the board: next starts at the top, previous at the bottom.
  const nowhere = locate(projects, wt('/w/elsewhere'), null)
  assert.equal(nowhere, null)
  assert.equal(stepSection(projects, nowhere, 'project', 1)?.key, 'chat-needs')
  assert.equal(stepSection(projects, nowhere, 'project', -1)?.key, 'chat-done-new')
})

test('the chat last opened from the board stays current only while its workspace has focus', () => {
  const projects = projectOrder(board)
  assert.equal(locate(projects, wt('/w/frontend/stickleback'), 'chat-working')?.key, 'chat-working')
  // The person moved to another workspace by hand: that workspace wins.
  assert.equal(locate(projects, youtube, 'chat-working')?.key, 'chat-done-new')
  // No focused workspace known: the last opened chat is used.
  assert.equal(locate(projects, null, 'chat-working')?.key, 'chat-working')
  assert.equal(locate(projects, null, 'chat-gone'), null)
})

test('chat-in-project shortcuts walk the current project only, wrapping round', () => {
  const projects = sections(board, 'project')
  const failed = locate(projects, wt('/w/frontend/stickleback'), null)
  assert.equal(stepInSection(projects, failed, 'project', 1)?.key, 'chat-working')
  assert.equal(stepInSection(projects, failed, 'project', -1)?.key, 'chat-working')
  const working = locate(projects, wt('/w/frontend/stickleback'), 'chat-working')
  assert.equal(stepInSection(projects, working, 'project', 1)?.key, 'chat-failed')
  // A project with one chat steps back onto it; no current chat gives nothing.
  const one = projects.map((p) => (p.id === 'dev-tools' ? { ...p, rows: p.rows.slice(0, 1) } : p))
  assert.equal(stepInSection(one, locate(one, wt('/w/dev-tools/sockeye'), null), 'project', 1)?.key, 'chat-needs')
  assert.equal(stepInSection(projects, null, 'project', 1), null)
})

test('closing a finished project hides it until one of its chats changes or a new one starts', () => {
  const rows = board.groups.flatMap((g) => g.rows)
  // Only a project whose chats are all done closes: webapp-frontend has a working chat.
  const closed = dismiss(board, ['youtube', 'webapp-frontend'], {}, NOW)
  assert.deepEqual(Object.keys(closed), ['youtube'])
  const hidden = hideDismissed(rows, closed)
  assert.deepEqual(hidden.closed, ['youtube'])
  assert.ok(hidden.rows.every((row) => row.project !== 'youtube'))
  assert.equal(hidden.rows.length, rows.length - 2)

  const changed = (patch: (row: (typeof rows)[number]) => (typeof rows)[number]) =>
    hideDismissed(rows.map((row) => (row.key === 'chat-done-new' ? patch(row) : row)), closed)
  // A chat that starts working again brings the project back, and the dismissal is dropped.
  const working = changed((row) => ({ ...row, group: 'working', since: NOW + 1 }))
  assert.ok(working.rows.some((row) => row.key === 'chat-done-new'))
  assert.deepEqual({ ...working.live }, {})
  // A chat that finishes again after the close (a new reply) also brings it back.
  assert.deepEqual(changed((row) => ({ ...row, since: NOW + 5 })).closed, [])
  // A new chat in the project brings it back.
  const extra = { ...rows.find((row) => row.key === 'chat-done-new')!, key: 'chat-new' }
  assert.deepEqual(hideDismissed([...rows, extra], closed).closed, [])
  // A closed project missing from one board (its workspace briefly unlisted) stays closed.
  const absent = hideDismissed(rows.filter((row) => row.project !== 'youtube'), closed)
  assert.deepEqual(Object.keys(absent.live), ['youtube'])
  assert.deepEqual(absent.closed, [])
  assert.deepEqual(hideDismissed(rows, absent.live).closed, ['youtube'])
})

test('on the Status tab the section shortcuts step through status groups, skipping empty ones', () => {
  const groups = sections(board, 'status')
  assert.deepEqual(groups.map((g) => g.id), ['needs-you', 'failed', 'working', 'done', 'cleared'])
  // The focused workspace's most urgent chat is the failed one: its group is the current one.
  const here = locate(groups, wt('/w/frontend/stickleback'), null)
  assert.equal(here?.key, 'chat-failed')
  assert.equal(stepSection(groups, here, 'status', 1)?.key, 'chat-working')
  assert.equal(stepSection(groups, here, 'status', -1)?.key, 'chat-needs')
  // Same chat, same project: on the Projects tab it would stay in webapp-frontend.
  assert.equal(stepInSection(groups, here, 'status', 1)?.key, 'chat-failed')
  // Inside Done, chats from different projects are walked in the tab's order.
  const done = groups.find((g) => g.id === 'done')!.rows
  assert.equal(stepInSection(groups, done[0]!, 'status', 1)?.key, done[1]!.key)
  // An empty group is skipped by next/previous but keeps its number.
  const noFailed = { ...board, groups: board.groups.map((g) => (g.id === 'failed' ? { ...g, rows: [] } : g)) }
  assert.equal(stepSection(sections(noFailed, 'status'), done[0]!, 'status', 1)?.key, 'chat-hidden')
  const cleared = groups.find((g) => g.id === 'cleared')!.rows[0]!
  assert.equal(stepSection(sections(noFailed, 'status'), cleared, 'status', 1)?.key, 'chat-needs')
  const needs = groups.find((g) => g.id === 'needs-you')!.rows[0]!
  assert.equal(stepSection(sections(noFailed, 'status'), needs, 'status', 1)?.key, 'chat-working')
  assert.deepEqual(numberedSections(noFailed, 'status').map((g) => [g.id, g.rows.length]), [['needs-you', 1], ['failed', 0], ['working', 1], ['done', 2], ['cleared', 1]])
})

test('the shown chat follows the focused workspace and is never a guess', () => {
  const rows = board.groups.flatMap((g) => g.rows)
  // Before Orca reports focus: the last opened chat, if it is still on the board.
  assert.equal(shownChat(rows, undefined, 'chat-working'), 'chat-working')
  assert.equal(shownChat(rows, undefined, 'chat-gone'), null)
  // The last opened chat while its workspace has focus.
  assert.equal(shownChat(rows, wt('/w/frontend/stickleback/'), 'chat-working'), 'chat-working')
  // Moved to a workspace with two chats: Orca does not say which tab shows.
  assert.equal(shownChat(rows, youtube, 'chat-working'), null)
  // A workspace with one chat: that one.
  const single = rows.filter((row) => row.key !== 'chat-done-old')
  assert.equal(shownChat(single, youtube, 'chat-working'), 'chat-done-new')
  // No workspace focused, or one with no chat on the board.
  assert.equal(shownChat(rows, null, 'chat-working'), null)
  assert.equal(shownChat(rows, wt('/w/elsewhere'), null), null)
})

test('project numbers follow alphabetical order, as the picker lists them', () => {
  assert.deepEqual(alphabetical(projectOrder(board)).map((p) => p.project), ['dev-tools', 'webapp-frontend', 'youtube'])
})

test('closed projects read back from storage keep only well-formed entries', () => {
  assert.deepEqual(
    { ...parseDismissals({ ok: { at: 5, keys: ['a'] }, noKeys: { at: 5 }, badKey: { at: 5, keys: [1] }, junk: 'x' }) },
    { ok: { at: 5, keys: ['a'] } }
  )
  assert.deepEqual({ ...parseDismissals(null) }, {})
  assert.deepEqual({ ...parseDismissals(['x']) }, {})
})

test('a project named like an Object property can be closed and shown again', () => {
  const rows = board.groups.flatMap((g) => g.rows).map((row) => (row.project === 'youtube' ? { ...row, project: 'constructor' } : row))
  // Not closed: nothing is hidden.
  assert.equal(hideDismissed(rows, {}).rows.length, rows.length)
  const closed = parseDismissals(JSON.parse('{"__proto__": {"at": 1, "keys": ["x"]}}'))
  assert.deepEqual(Object.keys(closed), ['__proto__'])
})

test('shortcut labels follow each platform’s convention', () => {
  assert.equal(keyLabel('Mod+Shift+U', true), '⇧⌘U')
  assert.equal(keyLabel('Mod+Alt+]', true), '⌥⌘]')
  assert.equal(keyLabel('Mod+Alt+,', true), '⌥⌘,')
  assert.equal(keyLabel('Mod+Shift+U', false), 'Ctrl+Shift+U')
  assert.equal(keyLabel('Mod+Alt+[', false), 'Ctrl+Alt+[')
})

test('a chat finds its workspace by id; only a Git worktree falls back to its path, and only when one matches', () => {
  const folder = (id: string): Place => ({ id, kind: 'folder', path: '/w/site', hostId: null })
  const places = [folder('folder:mon'), folder('folder:e2e'), wt('/w/site'), wt('/w/app')]
  const chat = (worktreeId: string, workspaceKind: string, path: string) => ({ worktreeId, workspaceKind, path, hostId: null })
  assert.equal(placeOf(chat('folder:e2e', 'folder-workspace', '/w/site'), places)?.id, 'folder:e2e')
  // A folder workspace Orca no longer lists is not matched by its folder, even when a sibling is.
  assert.equal(placeOf(chat('folder:gone', 'folder-workspace', '/w/site/'), places), undefined)
  // A Git worktree listed under another id matches the only worktree at its path, never a folder there.
  assert.equal(placeOf(chat('repo::/w/site', 'git', '/w/site/'), places)?.id, 'identity:/w/site')
  // Two workspaces it could be: neither is picked, but the chat still counts as listed.
  const twice = [...places, { ...wt('/w/app'), id: 'other' }]
  assert.equal(placeOf(chat('repo::/w/app', 'git', '/w/app'), twice), undefined)
  assert.ok(listed(chat('repo::/w/app', 'git', '/w/app'), twice))
  assert.ok(!listed(chat('folder:gone', 'folder-workspace', '/w/site'), places))
  // A folder-type project's worktree is listed as `folder` under a non-folder id: still found by path.
  const plain: Place = { id: 'identity:plain', kind: 'folder', path: '/w/plain', hostId: null }
  assert.equal(placeOf(chat('repo-plain::/w/plain', 'git', '/w/plain'), [plain])?.id, 'identity:plain')
  // A folder workspace never falls back to the folder-type project's own worktree at its folder.
  assert.equal(placeOf(chat('folder:x', 'folder-workspace', '/w/plain'), [plain]), undefined)
  assert.ok(!listed(chat('folder:x', 'folder-workspace', '/w/plain'), [plain]))
})
