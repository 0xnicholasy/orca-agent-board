// Selecting a chat's tab, over a stand-in for the client of the running Orca.
import { assert, test } from 'orca/testing'
import { clientPath, defaultRevealChat, isNativeChat } from './chat-tab'

const chat = { sessionId: 'b', worktreeId: 'ws' }

/** An Orca that shows the workspace after `shownAfter` looks, then puts tab a back `restores` times. */
function fakeOrca({ shownAfter = 0, restores = 0, refusal = '' } = {}) {
  const state = { active: 'agent-session:a', reveals: 0, looks: 0 }
  const call = async (method: string, params?: unknown): Promise<{ result?: unknown }> => {
    if (method === 'window.list') {
      return { result: { windows: [{ view: { activeWorkspace: { workspaceKey: state.looks++ < shownAfter ? 'other' : 'ws' } } }] } }
    }
    if (method === 'session.tabs.listAll') {
      if (restores > 0) {
        restores--
        state.active = 'agent-session:a'
      }
      return { result: { snapshots: [{ worktree: 'ws', activeTabId: state.active }] } }
    }
    assert.equal(method, 'agentSession.reveal')
    if (refusal) return { result: { ok: false, refusal: { message: refusal } } }
    assert.ok(state.looks > shownAfter, 'a tab selected before the workspace shows is lost')
    state.reveals++
    state.active = `agent-session:${(params as { sessionId: string }).sessionId}`
    return { result: { ok: true } }
  }
  return { state, reveal: defaultRevealChat(() => ({ call })) }
}

test("a chat's tab is selected once its workspace shows, and again when Orca puts the last tab back", async () => {
  const { state, reveal } = fakeOrca({ shownAfter: 3, restores: 1 })
  await (await reveal(chat, () => true)).settled
  assert.equal(state.active, 'agent-session:b')
  assert.equal(state.reveals, 2)
})

test('a chat Orca refuses, or keeps moving away from, is reported', async () => {
  await assert.rejects(fakeOrca({ refusal: 'This chat is no longer on this host.' }).reveal(chat, () => true), /no longer on this host/)
  const { settled } = await fakeOrca({ restores: 99 }).reveal(chat, () => true)
  await assert.rejects(settled, /went back to another tab/)
})

test('nothing is selected for a click a newer one replaced', async () => {
  const { state, reveal } = fakeOrca()
  await reveal(chat, () => false)
  assert.equal(state.reveals, 0)
})

test('the client is found inside the running Orca, and only native chats use it', () => {
  assert.equal(clientPath('win32', 'C:\\Orca\\Orca.exe'), 'C:\\Orca\\resources/app.asar.unpacked/out/cli/runtime/client.js')
  assert.equal(clientPath('darwin', '/x', '/Y/Resources'), '/Y/Resources/app.asar.unpacked/out/cli/runtime/client.js')
  assert.ok(isNativeChat('structured-agent-session-b:leaf'))
  assert.ok(!isNativeChat('tab:leaf'))
})
