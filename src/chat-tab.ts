// Selects one native chat's tab in Orca. The plugin host API can show a workspace but not pick one of
// its chat tabs, and no CLI command does either, so this asks Orca the way its own CLI does: through
// the client module that ships with the CLI, which finds and signs in to the running app by itself.
// `agentSession.reveal`, `window.list` and `session.tabs.listAll` are not documented calls. When Orca drops or changes them
// this rejects, and the caller falls back to showing the workspace.
import { createRequire } from 'node:module'

/**
 * Makes a chat's tab the active one in the workspace that was just opened. Does nothing when `wanted`
 * says no by the time Orca is ready for it. Rejects, saying why, when Orca did not select the tab.
 * `settled` goes on in the background: it keeps the tab selected while Orca may still put another
 * one back, and rejects when that fails.
 */
export type RevealChat = (chat: { sessionId: string; worktreeId: string }, wanted: () => boolean) => Promise<{ settled: Promise<void> }>

type Windows = { windows?: { view?: { activeWorkspace?: { workspaceKey?: string } | null } }[] }
type Tabs = { snapshots?: { worktree?: string; activeTabId?: string | null }[] }
type Revealed = { ok?: boolean; refusal?: { message?: string } }
export type RuntimeClient = { call(method: string, params?: unknown): Promise<{ result?: unknown }> }
type ClientModule = {
  RuntimeClient: new (userDataPath: undefined, timeoutMs: number, pairingCode: null, environment: null) => RuntimeClient
}

const CALL_TIMEOUT_MS = 5_000
/** Orca usually shows a workspace 0.2 to 0.6 seconds after it answers the call that opens it. */
const SHOWN_TIMEOUT_MS = 3_000
const SHOWN_POLL_MS = 25
/** How long after the tab is selected Orca may still put the workspace's last tab back. */
const SETTLE_MS = 800
const SETTLE_POLL_MS = 50
const CLIENT = 'app.asar.unpacked/out/cli/runtime/client.js'

/** Pane keys of native chats; a terminal agent's pane key starts with its tab id instead. */
export const isNativeChat = (paneKey: string | null | undefined): boolean => paneKey?.startsWith('structured-agent-session-') === true

/** Where the running Orca keeps its CLI's client module. */
export function clientPath(platform: string, execPath: string, resourcesPath?: string): string {
  if (resourcesPath) return `${resourcesPath}/${CLIENT}`
  if (platform === 'darwin') return `/Applications/Orca.app/Contents/Resources/${CLIENT}`
  return `${execPath.replace(/[^\\/]*$/, '')}resources/${CLIENT}`
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export function loadClient(): RuntimeClient {
  const file = clientPath(process.platform, process.execPath, process.resourcesPath)
  const { RuntimeClient } = createRequire(file)(file) as ClientModule
  // The nulls keep it on this computer's Orca, whatever the environment variables name.
  return new RuntimeClient(undefined, CALL_TIMEOUT_MS, null, null)
}

export function defaultRevealChat(load: () => RuntimeClient = loadClient): RevealChat {
  let loaded: RuntimeClient | null = null
  return async ({ sessionId, worktreeId }, wanted) => {
    const client = (loaded ??= load())
    const activeTab = async () => {
      const { snapshots } = ((await client.call('session.tabs.listAll', null)).result ?? {}) as Tabs
      return snapshots?.find((snapshot) => snapshot.worktree === worktreeId)?.activeTabId ?? null
    }
    const select = async () => {
      const answer = (await client.call('agentSession.reveal', { sessionId })).result as Revealed | undefined
      if (answer?.ok !== true) throw new Error(answer?.refusal?.message ?? 'Orca did not select the chat.')
    }

    // Orca restores the workspace's last tab when it comes on screen, a moment after `workspace.open`
    // answers. A tab selected before that is lost, so wait until a window shows the workspace.
    const deadline = Date.now() + SHOWN_TIMEOUT_MS
    for (;;) {
      const { windows = [] } = ((await client.call('window.list')).result ?? {}) as Windows
      if (!wanted()) return { settled: Promise.resolve() }
      if (windows.some((window) => window.view?.activeWorkspace?.workspaceKey === worktreeId)) break
      if (Date.now() >= deadline) throw new Error('Orca did not show the workspace in time.')
      await wait(SHOWN_POLL_MS)
    }
    await select()
    return { settled: keep() }

    // The restore can still land after that, so watch for it and select again. A person who picks
    // another tab of this workspace in this moment is pulled back too, so do it at most twice.
    async function keep(): Promise<void> {
      const tab = `agent-session:${sessionId}`
      const end = Date.now() + SETTLE_MS
      for (let retries = 2; Date.now() < end; ) {
        await wait(SETTLE_POLL_MS)
        const active = await activeTab()
        if (!wanted()) return
        if (active === null || active === tab) continue
        if (retries-- === 0) throw new Error('Orca went back to another tab.')
        await select()
      }
    }
  }
}
