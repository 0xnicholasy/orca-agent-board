// The panel in a plain browser page on invented data: `npm run preview`, then open the page it names.
// `?scenario=` picks one below, `?theme=` light, dark or dusk.
import { buildBoard, groupRows, type Board } from './board'
import { demoCloudRows, demoPs, demoRepos } from './demo'
import { createFrameMock } from './ui/frame-mock'
import { applyTheme } from './ui/preview-themes'

const local = buildBoard(demoPs, demoRepos, Date.now())
const demoRows = [...local.groups.flatMap((group) => group.rows), ...demoCloudRows]
const DEMO: Board = { ...local, groups: groupRows(demoRows), total: demoRows.length, mac: true, current: 'payments' }
const NONE: Board = { groups: [], total: 0, updatedAt: Date.now(), mac: true }

/** Only the finished chats, so every project can be closed. */
const DONE: Board = { ...DEMO, groups: DEMO.groups.filter((group) => group.id === 'done'), closed: ['landing-page'] }

const view = (saved: Record<string, unknown>) => ({ 'panel.view': saved })
const page = (saved: Record<string, unknown>) => ({ 'panel.page': saved })
const GOAL = { goal: 'Find the tests that only fail now and then, fix the cause of each one, and open a PR.', verify: 'each fixed test passes 20 times in a row', workspaceId: '', where: 'cloud' }

const SCENARIOS: Record<string, { get: () => unknown; storage?: Record<string, unknown> }> = {
  projects: { get: () => DEMO },
  status: { get: () => DEMO, storage: { groupBy: 'status' } },
  one: { get: () => DEMO, storage: view({ project: 'storefront' }) },
  folded: { get: () => DEMO, storage: view({ collapsed: { 'project:storefront': true, 'project:api-server': true } }) },
  done: { get: () => DONE },
  'no-match': { get: () => DEMO, storage: view({ query: 'nothing like this' }) },
  new: { get: () => DEMO, storage: page({ composing: true }) },
  goal: { get: () => DEMO, storage: page({ composing: true, draft: GOAL }) },
  cloud: { get: () => DEMO, storage: page({ detail: 'cloud:bundle' }) },
  'cloud-unknown': { get: () => DEMO, storage: page({ detail: 'cloud:dead' }) },
  'cloud-failed': { get: () => DEMO, storage: page({ detail: 'cloud:start' }) },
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
    'board.restore': () => ({ ...DONE, updatedAt: ++updatedAt, closed: [] }),
    'session.options': () => ({
      workspaces: ['storefront', 'api-server', 'docs-site'].map((project) => ({ id: project, name: project, project, projectId: project, path: `/w/${project}`, branch: 'main', hostId: 'local', git: true, local: true })),
      focused: 'storefront',
      cloudUnavailable: null
    }),
    'session.preflight': () => ({ git: true, branch: 'main', remote: true, unpushed: 2, changed: 3, verifySkill: false }),
    'session.start': () => ({ key: null }),
    'cloud.reply': () => ({ sent: true }),
    'cloud.check': () => ({ ok: true }),
    'cloud.bring': () => ({ workspaceId: 'demo' }),
    'cloud.terminal': () => ({ focused: true }),
    'cloud.seen': () => ({ ok: true }),
    'cloud.remove': () => ({ ok: true })
  }
})
Object.assign(window, { orca: mock.orca, mock })
