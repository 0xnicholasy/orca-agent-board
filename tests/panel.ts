// Drives the built panel. Plain Node runs this file (`npm test`): Orca's own test runner cannot load a DOM.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildBoard, type Board } from '../src/board.ts'
import { NOW, ps, repos } from '../src/fixtures.ts'
import { mountPanel } from '../src/ui/panel-harness.ts'
import { shortAge } from '../src/ui/time.ts'

const board = buildBoard(ps, repos, NOW)

type Requests = Parameters<typeof mountPanel>[0]['requests']
type View = Awaited<ReturnType<typeof mountPanel>>

/** Mounts the panel, runs the test, and fails on anything the page logged as an error. */
async function withPanel(run: (view: View) => Promise<void>, { requests = {}, storage = {} }: { requests?: Requests; storage?: Record<string, unknown> } = {}) {
  const view = await mountPanel({ storage, requests: { 'board.get': () => board, ...requests } })
  try {
    await run(view)
    assert.deepEqual(view.problems, [])
  } finally {
    view.close()
  }
}

const asked = (view: View, name: string) => view.calls.filter((call) => call.name === name).map((call) => call.input)
const row = (view: View, key: string) => view.all('[data-row]').find((element) => element.dataset.row === key) ?? null
const current = (view: View) => view.all('.row.is-current').map((element) => element.dataset.row)
const openChat = async (view: View, key: string) => {
  row(view, key)!.querySelector<HTMLElement>('.row-main')!.click()
  await view.settle()
}
const status = (view: View) => view.press('Status', '[role=tab]')
const shortcuts = (view: View) => Object.fromEntries(view.all('[role=dialog] dl > div').map((item) => [item.querySelector('dt')!.textContent!, [...item.querySelectorAll('kbd')].map((key) => key.textContent)]))

test('lists each project with its chats and counts, and opens a chat', () =>
  withPanel(
    async (view) => {
      assert.deepEqual(view.sections(), ['🛠️dev-tools12', '🖥️webapp-frontend112', 'youtube2'])
      const needs = row(view, 'chat-needs')!
      assert.ok(needs.textContent!.includes('Needs you'))
      assert.ok(row(view, 'chat-working')!.textContent!.includes('dev'))
      assert.ok(row(view, 'chat-working')!.querySelector('[role=img][aria-label="Working"]'))
      assert.match(row(view, 'chat-working')!.querySelector('.row-age')!.textContent!, /^(now|\d+[mhdy])$/)
      assert.equal(view.find('.section-toggle', /webapp/)!.dataset.tip, '1 failed, 1 working, 1 new')

      await openChat(view, 'chat-working')
      assert.deepEqual(asked(view, 'board.open'), [{ worktreeId: 'repo-web::/w/frontend/stickleback', workspaceKind: 'git', path: '/w/frontend/stickleback', hostId: null, key: 'chat-working', since: NOW - 60_000 }])
      assert.deepEqual(current(view), ['chat-working'])
    },
    { requests: { 'board.open': () => ({ opened: true }) } }
  ))

test('the Status tab groups every chat by status and keeps Cleared folded', () =>
  withPanel(async (view) => {
    await status(view)
    assert.deepEqual(view.sections(), ['Needs you1', 'Failed1', 'Working1', 'Done2', 'Cleared1'])
    assert.equal(row(view, 'chat-hidden'), null)
    assert.ok(row(view, 'chat-working')!.textContent!.includes('🖥️ webapp-frontend'))
    await view.press(/^Cleared/)
    assert.ok(row(view, 'chat-hidden'))
    // The worker reads the tab from the plugin's storage on each shortcut press.
    assert.equal(await view.saved('groupBy'), 'status')
  }))

test('search filters chats and hides empty sections', () =>
  withPanel(async (view) => {
    await view.type('Search chats', 'youtube')
    assert.deepEqual(view.sections(), ['youtube2'])
    await view.type('Search chats', 'nothing like this')
    assert.ok(view.text().includes('No chats match'))
    await view.press('Clear search', '.empty button')
    assert.equal(view.sections().length, 3)
  }))

test('a failed load shows the reason instead of endless loading rows, and offers another try', () => {
  let broken = true
  return withPanel(
    async (view) => {
      assert.ok(view.find('[role=alert]', /orca CLI not found/), view.text())
      assert.equal(view.all('.loading').length, 0)
      broken = false
      await view.press('Try again')
      assert.equal(view.all('[role=alert]').length, 0)
      assert.equal(view.sections().length, 3)
    },
    {
      requests: {
        'board.get': () => {
          if (broken) throw new Error('orca CLI not found')
          return board
        }
      }
    }
  )
})

test('says when Orca left chats out', async () => {
  await withPanel(async (view) => assert.ok(view.text().includes('cut its workspace list short')), { requests: { 'board.get': () => ({ ...board, truncated: true }) } })
  await withPanel(async (view) => assert.ok(view.text().includes('Chats on ssh:box are not shown')), { requests: { 'board.get': () => ({ ...board, missingHosts: ['ssh:box'] }) } })
})

test('the project filter narrows the board and is remembered; its hints are the jump shortcuts', () =>
  withPanel(async (view) => {
    await view.press('Filter by project')
    assert.deepEqual(view.menuItems(), ['All projects', '🛠️ dev-tools⌥⌘1', '🖥️ webapp-frontend⌥⌘2', 'youtube⌥⌘3'])
    await view.press(/^youtube/, '[role^=menuitem]')
    assert.deepEqual(view.sections(), ['youtube2'])
    assert.equal((await view.saved('panel.view'))?.project, 'youtube')
    await view.press('Show all projects')
    assert.equal(view.sections().length, 3)
    // The jump keys go to statuses on the Status tab.
    await status(view)
    await view.press('Filter by project')
    assert.deepEqual(view.menuItems(), ['All projects', '🛠️ dev-tools', '🖥️ webapp-frontend', 'youtube'])
  }))

test('a remembered project that has no chats any more shows every project', () => withPanel(async (view) => assert.equal(view.sections().length, 3), { storage: { 'panel.view': { project: 'gone-project' } } }))

test('a shortcut marks its chat, moves a one-project view and unfolds the section', async () => {
  await withPanel(
    async (view) => {
      await view.send('board.focus', { key: 'chat-working', project: 'webapp-frontend' })
      assert.deepEqual(view.sections(), ['🖥️webapp-frontend112'])
      assert.deepEqual(current(view), ['chat-working'])
    },
    { storage: { 'panel.view': { project: 'youtube' } } }
  )
  await withPanel(
    async (view) => {
      assert.equal(row(view, 'chat-working'), null)
      await view.send('board.focus', { key: 'chat-working', project: 'webapp-frontend', group: 'working' })
      assert.deepEqual(current(view), ['chat-working'])
    },
    { storage: { groupBy: 'status', 'panel.view': { collapsed: { working: true } } } }
  )
})

test('the marked row follows the worker, and a folded section carries the mark', () =>
  withPanel(
    async (view) => {
      assert.deepEqual(current(view), ['chat-working'])
      await view.press(/webapp-frontend/, '.section-toggle')
      assert.equal(view.all('.section-header.is-current').length, 1)
      // The person moved in Orca to a workspace whose showing chat is unknown: nothing stays marked.
      await view.send('board.changed', { ...board, updatedAt: board.updatedAt + 1, current: null })
      assert.equal(view.all('.is-current').length, 0)
      // A board older than the one drawn changes nothing.
      await view.send('board.changed', { ...board, current: 'chat-needs' })
      assert.equal(view.all('.is-current').length, 0)
    },
    { requests: { 'board.get': () => ({ ...board, current: 'chat-working' }) } }
  ))

test('long sections stop at a few chats, but never hide the one Orca shows', async () => {
  const [group] = board.groups.filter((entry) => entry.id === 'done')
  const rows = Array.from({ length: 9 }, (_, i) => ({ ...group!.rows[0]!, key: `chat-${i}`, title: `Chat ${i}` }))
  const long: Board = { ...board, groups: [{ ...group!, rows }], current: 'chat-7' }
  await withPanel(
    async (view) => {
      assert.deepEqual(view.rows(), ['chat-0', 'chat-1', 'chat-2', 'chat-3', 'chat-7'])
      await view.press('Show 4 more')
      assert.equal(view.rows().length, 9)
      await view.press('Show less')
      assert.equal(view.rows().length, 5)
    },
    { requests: { 'board.get': () => long } }
  )
})

test('a finished project can be closed, and closed projects shown again', () =>
  withPanel(
    async (view) => {
      // Only youtube is all done, so it is the only section with a close button.
      assert.deepEqual(view.all('.section [aria-label^="Close "]').map((button) => button.getAttribute('aria-label')), ['Close youtube'])
      await view.press('Close youtube')
      assert.deepEqual(asked(view, 'board.dismiss'), [{ projects: ['youtube'] }])
      await view.press('Show 1 closed project')
      assert.equal(asked(view, 'board.restore').length, 1)
      assert.equal(view.find('button', /^Show \d+ closed/), null)
    },
    {
      requests: {
        'board.dismiss': () => ({ ...board, updatedAt: board.updatedAt + 1, closed: ['youtube'] }),
        'board.restore': () => ({ ...board, updatedAt: board.updatedAt + 2, closed: [] })
      }
    }
  ))

test('several finished projects can be closed at once', () => {
  const done = { ...board, groups: board.groups.map((group) => ({ ...group, rows: group.rows.filter((entry) => entry.group === 'done' || entry.group === 'cleared') })) }
  return withPanel(
    async (view) => {
      await view.press('Close 2 finished')
      assert.deepEqual(asked(view, 'board.dismiss'), [{ projects: ['youtube', 'dev-tools'] }])
      assert.ok(view.text().includes('Every project is closed'))
    },
    { requests: { 'board.get': () => done, 'board.dismiss': () => ({ ...board, groups: [], updatedAt: board.updatedAt + 1, closed: ['youtube', 'dev-tools'] }) } }
  )
})

test('a search that shows only finished chats of a busy project offers no close button', () =>
  withPanel(async (view) => {
    await view.type('Search chats', 'Cleared from activity')
    assert.deepEqual(view.rows(), ['chat-hidden'])
    assert.equal(view.all('[aria-label^="Close "]').length, 0)
  }))

test('the shortcuts are written for the platform Orca runs on and follow the tab', async () => {
  for (const [mac, nextChat, project, panel] of [
    [true, '⇧⌘U', '⌥⌘1…3', '⇧⌘J'],
    [false, 'Ctrl+Shift+U', 'Ctrl+Alt+1…3', 'Ctrl+Shift+J']
  ] as const) {
    await withPanel(
      async (view) => {
        await view.press('Keyboard shortcuts')
        const keys = shortcuts(view)
        assert.deepEqual(keys['Next chat that needs you'], [nextChat])
        assert.deepEqual(keys['Go to project 1–3'], [project])
        assert.deepEqual(keys['Show this panel'], [panel])
        await view.key('Escape')
        assert.equal(view.all('[role=dialog]').length, 0)
        assert.equal(view.document.activeElement?.getAttribute('aria-label'), 'Keyboard shortcuts')
      },
      { requests: { 'board.get': () => ({ ...board, mac }) } }
    )
  }
  await withPanel(async (view) => {
    await status(view)
    await view.press('Keyboard shortcuts')
    const keys = shortcuts(view)
    assert.deepEqual(keys['Previous / next status'], ['⌥⌘[', '⌥⌘]'])
    assert.deepEqual(keys['Go to Needs you, Failed, Working, Done, Cleared'], ['⌥⌘1…5'])
    assert.deepEqual(keys['Previous / next chat in status'], ['⌥⌘,', '⌥⌘.'])
    assert.equal(keys['Go to project 1–3'], undefined)
  })
})

test('a click into a workspace with other chats says Orca may show another tab, and the next click clears it', () =>
  withPanel(
    async (view) => {
      await openChat(view, 'chat-done-new')
      assert.ok(view.text().includes('Its workspace has 2 chats. If Orca shows another one, pick "Research YouTube Shorts trends" in the chat tabs.'), view.text())
      await openChat(view, 'chat-working')
      assert.equal(view.all('.callout').length, 0)
    },
    { requests: { 'board.open': (input) => (input.key === 'chat-done-new' ? { opened: true, others: 1 } : { opened: true }) } }
  ))

test('a chat that could not be opened says why until dismissed', () =>
  withPanel(
    async (view) => {
      await openChat(view, 'chat-working')
      assert.ok(view.find('[role=alert]', /The workspace is gone/))
      assert.deepEqual(current(view), [])
      await view.press('Dismiss')
      assert.equal(view.all('[role=alert]').length, 0)
    },
    { requests: { 'board.open': () => ({ opened: false, reason: 'The workspace is gone.' }) } }
  ))

test('ages stay one short token so they never wrap; an unknown time shows none', () => {
  const ages = [5_000, 47 * 60_000, 3 * 3_600_000, 50 * 3_600_000, 800 * 86_400_000, -1_000].map((past) => shortAge(NOW - past, NOW))
  assert.deepEqual(ages, ['now', '47m', '3h', '2d', '2y', 'now'])
  assert.equal(shortAge(0, NOW), '')
})
