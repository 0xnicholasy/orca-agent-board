// Invented projects and chats for the preview page and the plugin page images (`src/preview.ts`). Times are
// relative to load time, so the ages drawn in a screenshot look current.
import { cloudRow, type CloudSession } from './cloud'
import type { PsAgent, PsResult, PsWorktree, Repo } from './board'

const now = Date.now()
const minutes = (n: number) => now - n * 60_000

export const demoRepos: Repo[] = [
  { id: 'storefront', displayName: 'storefront', repoIcon: { type: 'emoji', emoji: '\u{1F6D2}' } },
  { id: 'mobile', displayName: 'mobile-app', repoIcon: { type: 'emoji', emoji: '\u{1F4F1}' } },
  { id: 'api', displayName: 'api-server', repoIcon: { type: 'emoji', emoji: '\u{26A1}' } },
  { id: 'docs', displayName: 'docs-site', repoIcon: { type: 'emoji', emoji: '\u{1F4DA}' } }
]

type Chat = {
  id: string
  title: string
  agent: 'claude' | 'codex'
  status: 'waiting' | 'failed' | 'working' | 'done'
  ago: number
  reply: string
  unread?: boolean
}

function agent(chat: Chat): PsAgent {
  return {
    orcaSessionId: chat.id,
    paneKey: `pane-${chat.id}`,
    state: chat.status === 'failed' ? 'done' : chat.status,
    agentType: chat.agent,
    conversationName: chat.title,
    lastAssistantMessage: chat.reply,
    stateStartedAt: minutes(chat.ago),
    mainAgent: chat.status === 'failed' ? { state: 'done', outcome: 'failure' } : null,
    activity: { listed: true, status: chat.status, unread: chat.unread ?? false }
  }
}

function workspace(repoId: string, repo: string, name: string, chats: Chat[]): PsWorktree {
  const path = `/projects/${repo}/${name}`
  return {
    worktreeId: `${repoId}::${path}`,
    workspaceKind: 'git',
    repoId,
    repo,
    path,
    displayName: name,
    branch: `refs/heads/${name}`,
    agents: chats.map(agent)
  }
}

export const demoPs: PsResult = {
  worktrees: [
    workspace('storefront', 'storefront', 'checkout-v2', [
      {
        id: 'payments',
        title: 'Move payments to the new checkout API',
        agent: 'claude',
        status: 'waiting',
        ago: 2,
        reply: 'Should I keep the old webhook handler running during the rollout?',
        unread: true
      },
      {
        id: 'orders-tests',
        title: 'Integration tests for the orders flow',
        agent: 'codex',
        status: 'working',
        ago: 4,
        reply: '12 of 18 tests written; the refund cases are next.'
      }
    ]),
    workspace('storefront', 'storefront', 'main', [
      {
        id: 'contrast',
        title: 'Fix dark mode contrast in the header',
        agent: 'claude',
        status: 'done',
        ago: 15,
        reply: 'Done: the header text now passes AA in both themes.',
        unread: true
      }
    ]),
    workspace('mobile', 'mobile-app', 'offline-sync', [
      {
        id: 'offline',
        title: 'Offline mode for the sync engine',
        agent: 'codex',
        status: 'waiting',
        ago: 8,
        reply: 'I need permission to run the database migration.',
        unread: true
      }
    ]),
    workspace('mobile', 'mobile-app', 'upgrade', [
      {
        id: 'upgrade',
        title: 'Upgrade the navigation library',
        agent: 'claude',
        status: 'failed',
        ago: 11,
        reply: 'The iOS build failed: two screens still use the removed stack API.',
        unread: true
      },
      {
        id: 'cold-start',
        title: 'Profile cold start on Android',
        agent: 'claude',
        status: 'done',
        ago: 70,
        reply: 'Cold start is down from 2.4 s to 1.6 s after lazy-loading the map.'
      }
    ]),
    workspace('api', 'api-server', 'rate-limit', [
      {
        id: 'rate-limit',
        title: 'Rate-limit the public search endpoint',
        agent: 'claude',
        status: 'working',
        ago: 1,
        reply: 'Adding a sliding-window limiter to the search middleware.'
      },
      {
        id: 'tracing',
        title: 'Request tracing with OpenTelemetry',
        agent: 'codex',
        status: 'done',
        ago: 25,
        reply: 'Traces now reach the collector; spans cover the DB and cache calls.',
        unread: true
      }
    ]),
    workspace('docs', 'docs-site', 'main', [
      {
        id: 'api-reference',
        title: 'Generate the API reference from the OpenAPI spec',
        agent: 'claude',
        status: 'working',
        ago: 6,
        reply: 'Rendering 42 endpoints; examples come from the test fixtures.'
      },
      {
        id: 'getting-started',
        title: 'Rewrite the getting started guide',
        agent: 'claude',
        status: 'done',
        ago: 180,
        reply: 'The guide is down to five steps, each with a copyable command.'
      }
    ])
  ]
}

const cloud = (own: Pick<CloudSession, 'key' | 'title' | 'project' | 'state' | 'reply'> & Partial<CloudSession>, ago: number): CloudSession => ({
  id: 'session_01DemoDemoDemo',
  projectId: 'demo',
  branch: 'main',
  since: Date.now() - ago * 60_000,
  createdAt: Date.now() - 90 * 60_000,
  checkedAt: Date.now() - 60_000,
  unread: false,
  ...own
})

/** Cloud sessions for the preview page and the screenshots. */
export const demoCloudRows = [
  cloudRow(cloud({ key: 'cloud:flaky', title: 'Fix the flaky checkout tests', project: 'storefront', state: 'working', reply: 'Two of the three tests race the payment webhook. I am making the test wait for the webhook event instead of a fixed second.' }, 24), '\u{1F6D2}', false),
  cloudRow(cloud({ key: 'cloud:bundle', title: 'Make the JavaScript bundle smaller', project: 'docs-site', state: 'needs-you', unread: true, reply: 'The syntax highlighter is 40% of the bundle. Drop the 30 languages the docs never use, or load each language when a page needs it?' }, 3), '\u{1F4DA}', false),
  cloudRow(cloud({ key: 'cloud:dead', title: 'Remove code nothing uses any more', project: 'api-server', state: 'unknown', reply: '', problem: 'Claude Code gave no answer.' }, 12), '\u{26A1}', false),
  cloudRow(cloud({ key: 'cloud:start', title: 'Compare the docs with the code', project: 'docs-site', state: 'not-started', id: null, unread: true, reply: '', goal: 'Compare the docs with the code', problem: 'Error: not signed in to claude.ai.' }, 1), '\u{1F4DA}', false)
]
