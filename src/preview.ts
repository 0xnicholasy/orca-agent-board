// The panel in a plain browser page on invented data: `npm run preview`, then open the page it names.
// `?scenario=` picks one below, `?theme=` light, dark or dusk.
import { buildBoard, type Board } from './board'
import { demoPs, demoRepos } from './demo'
import { createFrameMock } from './ui/frame-mock'
import { applyTheme } from './ui/preview-themes'

const DEMO: Board = { ...buildBoard(demoPs, demoRepos, Date.now()), mac: true, current: 'rate-limit' }
const NONE: Board = { groups: [], total: 0, updatedAt: Date.now(), mac: true }

/** Only the finished chats, so every project can be closed. */
const DONE: Board = { ...DEMO, groups: DEMO.groups.filter((group) => group.id === 'done'), closed: ['landing-page'] }

const view = (saved: Record<string, unknown>) => ({ 'panel.view': saved })

const SCENARIOS: Record<string, { get: () => unknown; storage?: Record<string, unknown> }> = {
  projects: { get: () => DEMO },
  status: { get: () => DEMO, storage: { groupBy: 'status' } },
  one: { get: () => DEMO, storage: view({ project: 'storefront' }) },
  folded: { get: () => DEMO, storage: view({ collapsed: { 'project:storefront': true, 'project:api-server': true } }) },
  done: { get: () => DONE },
  'no-match': { get: () => DEMO, storage: view({ query: 'nothing like this' }) },
  empty: { get: () => NONE },
  closed: { get: () => ({ ...NONE, closed: ['storefront', 'docs-site'] }) },
  partial: { get: () => ({ ...DEMO, truncated: true }) },
  error: {
    get: () => {
      throw new Error("Could not find Orca's command-line tool (orca).")
    }
  },
  loading: { get: () => new Promise(() => {}) }
}

const params = new URLSearchParams(location.search)
const scenario = SCENARIOS[params.get('scenario') ?? 'projects'] ?? SCENARIOS.projects!
applyTheme(params.get('theme') ?? 'dark')

let updatedAt = Date.now()
const mock = createFrameMock({
  storage: { ...scenario.storage },
  requests: {
    'board.get': scenario.get,
    'board.open': ({ key }) => ({ opened: true, ...(key === 'payments' ? { others: 1 } : {}) }),
    'board.dismiss': ({ projects }) => ({ ...DEMO, updatedAt: ++updatedAt, groups: DONE.groups.map((group) => ({ ...group, rows: group.rows.filter((row) => !projects.includes(row.project)) })), closed: projects }),
    'board.restore': () => ({ ...DONE, updatedAt: ++updatedAt, closed: [] })
  }
})
Object.assign(window, { orca: mock.orca, mock })
