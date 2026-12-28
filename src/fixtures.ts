// Trimmed real shapes of `orca worktree ps --json` and `orca repo list --json` (Orca 1.4.300).
import type { PsResult, Repo } from './board'

export const NOW = 1_800_000_000_000

export const repos: Repo[] = [
  { id: 'repo-web', displayName: 'webapp-frontend', repoIcon: { type: 'emoji', emoji: '🖥️' } },
  { id: 'repo-tools', displayName: 'dev-tools', repoIcon: { type: 'emoji', emoji: '🛠️' } },
  { id: 'repo-plain', displayName: 'youtube', repoIcon: null }
]

export const ps: PsResult = {
  worktrees: [
    {
      worktreeId: 'repo-web::/w/frontend/stickleback',
      workspaceKind: 'git',
      repoId: 'repo-web',
      repo: 'webapp-frontend',
      path: '/w/frontend/stickleback',
      displayName: 'dev',
      branch: 'refs/heads/dev',
      agents: [
        {
          orcaSessionId: 'chat-working',
          paneKey: 'pane-working',
          state: 'working',
          agentType: 'claude',
          conversationName: 'Landing page redesign',
          prompt: "i'll take f",
          lastAssistantMessage: '**Building** variant F now.\nMore text',
          stateStartedAt: NOW - 60_000,
          activity: { listed: true, status: 'working', unread: false }
        },
        {
          orcaSessionId: 'chat-failed',
          paneKey: 'structured-agent-session-chat-failed:leaf-failed',
          state: 'done',
          agentType: 'claude',
          conversationName: 'Fix flaky checkout tests',
          mainAgent: { state: 'done', outcome: 'interruption' },
          stateStartedAt: NOW - 120_000,
          activity: { listed: true, status: 'failed', unread: true }
        }
      ]
    },
    {
      worktreeId: 'repo-tools::/w/dev-tools/sockeye',
      workspaceKind: 'git',
      repoId: 'repo-tools',
      repo: 'dev-tools',
      path: '/w/dev-tools/sockeye',
      displayName: 'dev-tools',
      branch: 'refs/heads/main',
      agents: [
        {
          orcaSessionId: 'chat-needs',
          state: 'waiting',
          agentType: 'codex',
          conversationName: null,
          prompt: '\n  Claude API request in dev-tools\nsecond line',
          stateStartedAt: NOW - 30_000,
          activity: { listed: true, status: 'waiting', unread: true }
        },
        {
          orcaSessionId: 'chat-hidden',
          state: 'done',
          conversationName: 'Cleared from activity',
          // The shape Orca's CLI gives a chat its desktop activity feed has no entry for: no status.
          activity: { listed: false }
        }
      ]
    },
    {
      worktreeId: 'folder:abc',
      workspaceKind: 'folder-workspace',
      repoId: 'repo-plain',
      repo: 'youtube',
      path: '/w/youtube',
      displayName: 'main',
      agents: [
        {
          orcaSessionId: 'chat-done-old',
          state: 'done',
          conversationName: 'Write video script outline',
          stateStartedAt: NOW - 3_600_000,
          activity: { listed: true, status: 'done', unread: false }
        },
        {
          orcaSessionId: 'chat-done-new',
          paneKey: 'pane-done-new',
          state: 'done',
          conversationName: 'Research YouTube Shorts trends',
          stateStartedAt: NOW - 600_000,
          activity: { listed: true, status: 'done', unread: false }
        }
      ]
    },
    {
      worktreeId: 'repo-web::/w/frontend/old',
      workspaceKind: 'git',
      repoId: 'repo-web',
      isArchived: true,
      path: '/w/frontend/old',
      agents: [{ orcaSessionId: 'chat-archived', state: 'working' }]
    }
  ]
}

export function cliJson<T>(result: T): string {
  return JSON.stringify({ id: 'x', ok: true, result })
}
