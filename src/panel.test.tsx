import { assert, mockHost, mount, test } from 'orca/testing'
import { buildBoard } from './board'
import { NOW, ps, repos } from './fixtures'
import * as panel from './panel'
import { tabNote } from './panel'

const board = buildBoard(ps, repos, NOW)

test('shows each group with chat titles and project names, and opens a row', async () => {
  const opened: unknown[] = []
  const host = mockHost({
    requests: {
      'board.get': () => board,
      'board.open': (input) => {
        opened.push(input)
        return { opened: true }
      }
    }
  })
  const view = await mount(panel, { host })
  // Project view (the default): one card per project, its chats inside, project named once.
  const section = (title: string) => view.find({ type: 'Collapsible', label: title })
  assert.ok(section('🛠️  dev-tools'), view.summary().join('\n'))
  assert.ok(section('🖥️  webapp-frontend'))
  assert.ok(view.find({ text: 'Landing page redesign' }))
  // The workspace under the title; the age sits on the title line, on the right, as in Orca's sidebar.
  assert.ok(view.find({ text: 'dev' }))
  assert.ok(view.find({ text: /^(now|\d+[mhd])$/ }))
  assert.ok(view.find({ type: 'Text', text: '● Needs you' }))

  // Status view: the phone app's grouping, with the project on each row.
  await view.select({ type: 'Tabs' }, 'status')
  for (const label of ['Needs you  1', 'Failed  1', 'Working  1', 'Done  2', 'Cleared  1']) assert.ok(section(label), label)
  // Cleared chats are folded away until opened.
  assert.equal(view.find({ text: 'Cleared from activity' }), null)
  assert.ok(view.find({ text: '🖥️ webapp-frontend · dev' }))

  await view.press({ type: 'ListItem', testId: 'chat-working' })
  assert.deepEqual(opened, [{ worktreeId: 'repo-web::/w/frontend/stickleback', workspaceKind: 'git', path: '/w/frontend/stickleback', hostId: null, key: 'chat-working', since: NOW - 60_000 }])
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('search filters rows and hides empty groups', async () => {
  const host = mockHost({ requests: { 'board.get': () => board } })
  const view = await mount(panel, { host })
  await view.type({ label: 'Search chats' }, 'youtube')
  assert.ok(view.find({ text: 'Research YouTube Shorts trends' }))
  assert.equal(view.find({ text: 'Landing page redesign' }), null)
  assert.equal(view.find({ type: 'Collapsible', label: '🖥️  webapp-frontend' }), null)
  await view.unmount()
})

test('a failed load shows the reason instead of an endless skeleton', async () => {
  const host = mockHost({
    requests: {
      'board.get': () => {
        throw new Error('orca CLI not found')
      }
    }
  })
  const view = await mount(panel, { host })
  try {
    assert.ok(view.find({ type: 'Callout', text: /orca CLI not found/ }), view.summary().join('\n'))
    assert.equal(view.find({ type: 'Skeleton' }), null)
  } finally {
    await view.unmount()
  }
})

test('warns when Orca cut the list short instead of silently dropping chats', async () => {
  const host = mockHost({ requests: { 'board.get': () => ({ ...board, truncated: true }) } })
  const view = await mount(panel, { host })
  try {
    assert.ok(view.find({ type: 'Callout', text: /cut its workspace list short/ }), view.summary().join('\n'))
  } finally {
    await view.unmount()
  }
})

test('the project picker narrows the board to one project and is remembered', async () => {
  const host = mockHost({ requests: { 'board.get': () => board } })
  const view = await mount(panel, { host })
  try {
    await view.select({ type: 'Select', label: 'Project' }, 'youtube')
    assert.ok(view.find({ text: 'Research YouTube Shorts trends' }), view.summary().join('\n'))
    assert.equal(view.find({ text: 'Landing page redesign' }), null)
    assert.equal(view.persisted.plugin.scope, 'youtube')
    await view.select({ type: 'Select', label: 'Project' }, '*')
    assert.ok(view.find({ text: 'Landing page redesign' }))
  } finally {
    await view.unmount()
  }
})

test('a remembered project that has no chats any more shows every project', async () => {
  const host = mockHost({ requests: { 'board.get': () => board } })
  const view = await mount(panel, { host, persisted: { plugin: { scope: 'gone-project' } } })
  try {
    assert.ok(view.find({ text: 'Landing page redesign' }), view.summary().join('\n'))
    assert.ok(view.find({ text: 'Research YouTube Shorts trends' }))
  } finally {
    await view.unmount()
  }
})

test('a shortcut that opens a chat marks its row and moves a one-project view to its project', async () => {
  const host = mockHost({ requests: { 'board.get': () => board } })
  const view = await mount(panel, { host, persisted: { plugin: { scope: 'youtube' } } })
  try {
    await view.post('board.focus', { key: 'chat-working', project: 'webapp-frontend' })
    assert.equal(view.persisted.plugin.scope, 'webapp-frontend')
    assert.equal(view.find({ testId: 'chat-working' })?.props.current, true, view.summary().join('\n'))
    assert.equal(view.find({ text: 'Research YouTube Shorts trends' }), null)
  } finally {
    await view.unmount()
  }
})

test('a finished project has a close button; closed projects can be shown again', async () => {
  const dismissed: unknown[] = []
  const closedBoard = { ...board, updatedAt: board.updatedAt + 1, closed: ['youtube'] }
  const host = mockHost({
    requests: {
      'board.get': () => board,
      'board.dismiss': (input) => {
        dismissed.push(input)
        return closedBoard
      },
      'board.restore': () => ({ ...board, updatedAt: board.updatedAt + 2, closed: [] })
    }
  })
  const view = await mount(panel, { host })
  try {
    // Only youtube is all done, so it is the only section with a close button.
    const closes = view.findAll({ type: 'IconButton', label: /^Close (?!\d+ done projects$)/ })
    assert.equal(closes.length, 1, view.summary().join('\n'))
    await view.press(closes[0]!)
    assert.deepEqual(dismissed, [{ projects: ['youtube'] }])
    await view.press({ type: 'Button', text: 'Hiding 1 closed project' })
    assert.equal(view.find({ type: 'Button', text: /^Hiding / }), null)
  } finally {
    await view.unmount()
  }
})

test('the project picker shows each project’s jump shortcut', async () => {
  const host = mockHost({ requests: { 'board.get': () => board } })
  const view = await mount(panel, { host })
  try {
    const picker = view.find({ type: 'Select', label: 'Project' })
    const labels = (picker?.props.options as { label: string }[]).map((option) => option.label)
    assert.deepEqual(labels, ['All projects', '🛠️  dev-tools   ⌥⌘1', '🖥️  webapp-frontend   ⌥⌘2', 'youtube   ⌥⌘3'])
  } finally {
    await view.unmount()
  }
})

test('a search that shows only finished chats of a busy project offers no close button', async () => {
  const host = mockHost({ requests: { 'board.get': () => board } })
  const view = await mount(panel, { host })
  try {
    // webapp-frontend has a working and a failed chat; this search leaves only the failed one,
    // and dev-tools only its finished chat.
    await view.type({ label: 'Search chats' }, 'Cleared from activity')
    assert.ok(view.find({ text: 'Cleared from activity' }), view.summary().join('\n'))
    assert.equal(view.find({ type: 'IconButton', label: /^Close (?!\d+ done projects$)/ }), null)
  } finally {
    await view.unmount()
  }
})

test('a Shortcuts section lists the keys, written for the platform Orca runs on', async () => {
  for (const [mac, nextChat, project] of [
    [true, '⇧⌘U', '⌥⌘1…3'],
    [false, 'Ctrl+Shift+U', 'Ctrl+Alt+1…3']
  ] as const) {
    const host = mockHost({ requests: { 'board.get': () => ({ ...board, mac }) } })
    const view = await mount(panel, { host })
    try {
      assert.ok(view.find({ type: 'Collapsible', label: 'Shortcuts' }), view.summary().join('\n'))
      const items = view.find({ type: 'KeyValue' })?.props.items as { label: string; value: string }[]
      const value = (label: string) => items.find((item) => item.label === label)?.value
      assert.equal(value('Next chat that needs you'), nextChat)
      assert.equal(value('Go to project 1–3'), project)
      assert.equal(value('Show this panel'), mac ? '⇧⌘J' : 'Ctrl+Shift+J')
    } finally {
      await view.unmount()
    }
  }
})

test('on the Status tab the shortcut hints switch to status groups, and the tab is stored for the worker', async () => {
  const host = mockHost({ requests: { 'board.get': () => board } })
  const view = await mount(panel, { host })
  try {
    await view.select({ type: 'Tabs' }, 'status')
    // The worker reads the tab from the plugin's storage on each shortcut press.
    assert.equal(host.data().storage.groupBy, 'status')
    const items = view.find({ type: 'KeyValue' })?.props.items as { label: string; value: string }[]
    const value = (label: string) => items.find((item) => item.label === label)?.value
    assert.equal(value('Previous / next status'), '⌥⌘[  ⌥⌘]', items.map((item) => item.label).join(' | '))
    assert.equal(value('Go to Needs you, Failed, Working, Done, Cleared'), '⌥⌘1…5')
    assert.equal(value('Previous / next chat in status'), '⌥⌘,  ⌥⌘.')
    assert.equal(value('Go to project 1–3'), undefined)
    // The picker's project keys belong to the Projects tab.
    const picker = view.find({ type: 'Select', label: 'Project' })
    const labels = (picker?.props.options as { label: string }[]).map((option) => option.label)
    assert.deepEqual(labels, ['All projects', '🛠️  dev-tools', '🖥️  webapp-frontend', 'youtube'])
  } finally {
    await view.unmount()
  }
})

test('a shortcut into a collapsed status group opens it', async () => {
  const host = mockHost({ requests: { 'board.get': () => board }, storage: { groupBy: 'status' } })
  const view = await mount(panel, { host, persisted: { plugin: { collapsed: { working: true } } } })
  try {
    assert.equal(view.find({ testId: 'chat-working' }), null, view.summary().join('\n'))
    await view.post('board.focus', { key: 'chat-working', project: 'webapp-frontend', group: 'working' })
    assert.equal(view.find({ testId: 'chat-working' })?.props.current, true, view.summary().join('\n'))
  } finally {
    await view.unmount()
  }
})

test('the marked row is the chat the worker says Orca shows, and moves when that changes', async () => {
  const host = mockHost({ requests: { 'board.get': () => ({ ...board, current: 'chat-working' }) } })
  const view = await mount(panel, { host })
  try {
    assert.equal(view.find({ testId: 'chat-working' })?.props.current, true, view.summary().join('\n'))
    // The person moved in Orca to a workspace whose showing chat is unknown: no row stays marked.
    await view.post('board.changed', { ...board, updatedAt: board.updatedAt + 1, current: null })
    assert.equal(view.find({ testId: 'chat-working' })?.props.current, false)
  } finally {
    await view.unmount()
  }
})

test("a click into a workspace with other chats says Orca may show another tab, and the next click clears it", async () => {
  const host = mockHost({
    requests: {
      'board.get': () => board,
      'board.open': (input) => ((input as { key?: string }).key === 'chat-done-new' ? { opened: true, others: 1 } : { opened: true })
    }
  })
  const view = await mount(panel, { host })
  await view.select({ type: 'Tabs' }, 'status')
  await view.press({ type: 'ListItem', testId: 'chat-done-new' })
  assert.ok(view.find({ type: 'Callout', text: tabNote('Research YouTube Shorts trends', 2) }), view.summary().join('\n'))
  await view.press({ type: 'ListItem', testId: 'chat-working' })
  assert.equal(view.find({ type: 'Callout' }), null)
  await view.unmount()
})
