// Starting sessions and acting on the cloud ones: what the panel does when the person presses.
import type { PluginRequestOutput } from 'orca'
import type { BoardRow } from '../board'
import { cloudUrl, sessionInText, type Preflight } from '../cloud'
import type { SessionPlace, SessionWhere } from '../protocol'
import { message } from '../ui/store'
import { refresh, store } from './state'

/** Starting a session or a workspace can take a while: a project's setup script runs first. */
const SLOW = { timeoutMs: 120_000 }

export type Draft = { goal: string; verify: string; workspaceId: string; where: SessionWhere }
export type SessionOptions = PluginRequestOutput<'session.options'>
/** What was found for the workspace chosen; null while it is being read or could not be. */
export type Checked = { workspaceId: string; found: Preflight | null }

/** Goals worth handing over as a whole: each names a result and how to prove it. */
export const IDEAS: { name: string; goal: string; verify: string }[] = [
  { name: 'Flaky tests', goal: 'Find the tests that only fail now and then, fix the cause of each one, and open a PR.', verify: 'each fixed test passes 20 times in a row' },
  { name: 'Dead code', goal: 'Find code that nothing uses any more, remove it, and open a PR.', verify: 'the build and every test still pass' },
  { name: 'Slow CI', goal: 'Make CI faster without dropping a check, and open a PR.', verify: 'the PR shows the time before and after' },
  { name: 'Bundle size', goal: 'Make the JavaScript bundle smaller without changing what people see, and open a PR.', verify: 'the PR shows the size before and after, and the pages still work' },
  { name: 'Outdated docs', goal: 'Compare the docs with the code, correct what is out of date, and open a PR.', verify: 'the PR names the code behind each correction' }
]

export const setDraft = (patch: Partial<Draft>) => store.set(({ draft }) => ({ draft: { ...draft, ...patch }, formError: null }))

/** The workspace chosen, else the one Orca shows, else the first one. */
export function placeOfDraft({ workspaces, focused }: SessionOptions, { workspaceId }: Draft): SessionPlace | undefined {
  return workspaces.find((place) => place.id === workspaceId) ?? workspaces.find((place) => place.id === focused) ?? workspaces[0]
}

/** Why a session cannot run there from this workspace, or null when it can. */
export function blocked(where: SessionWhere, place: SessionPlace, { cloudUnavailable }: SessionOptions): string | null {
  if (where === 'cloud') return cloudUnavailable ?? (place.local ? null : 'A cloud session starts from a workspace on this computer.')
  return where === 'new' && !(place.git && place.projectId) ? 'A new workspace needs a Git project.' : null
}

/** Where the draft would run: the person's choice, or the first place that works. */
export function whereOf(draft: Draft, place: SessionPlace, options: SessionOptions): SessionWhere {
  return blocked(draft.where, place, options) === null ? draft.where : ((['cloud', 'new', 'here'] as const).find((where) => blocked(where, place, options) === null) ?? 'here')
}

export async function openForm(): Promise<void> {
  store.set({ composing: true, detail: null, formError: null, options: null, checked: null })
  await loadOptions()
}

export async function loadOptions(): Promise<void> {
  try {
    store.set({ options: await orca.plugin.request('session.options', {}) })
  } catch (reason) {
    store.set({ formError: `Could not list your workspaces: ${message(reason)}` })
  }
}

/** Looks at what the cloud would miss from this workspace. Only a warning depends on it. */
export async function checkPlace(place: SessionPlace): Promise<void> {
  if (store.get().checked?.workspaceId === place.id) return
  store.set({ checked: { workspaceId: place.id, found: null } })
  if (!place.local) return
  try {
    const found = await orca.plugin.request('session.preflight', { workspaceId: place.id })
    if (store.get().checked?.workspaceId === place.id) store.set({ checked: { workspaceId: place.id, found } })
  } catch (reason) {
    console.warn(`Could not check ${place.name}: ${message(reason)}`)
  }
}

export async function startDraft(place: SessionPlace, where: SessionWhere): Promise<void> {
  const { draft, starting } = store.get()
  if (starting || draft.goal.trim() === '') return
  store.set({ starting: true, formError: null })
  try {
    const { key } = await orca.plugin.request('session.start', { goal: draft.goal, verify: draft.verify, workspaceId: place.id, where }, SLOW)
    store.set({
      starting: false,
      composing: false,
      draft: { ...draft, goal: '', verify: '' },
      // A followed session opens; a new one shows in the list, and says there how its start goes.
      detail: sessionInText(draft.goal) ? key : null,
      notice: key === null ? `Claude is starting in ${where === 'new' ? `a new ${place.project} workspace` : place.name}. Its chat shows up here in a moment.` : null
    })
    void refresh()
  } catch (reason) {
    store.set({ starting: false, formError: message(reason) })
  }
}

/** A failed start's goal goes back into the form. */
export async function editAgain(row: BoardRow): Promise<void> {
  setDraft({ goal: row.cloud?.goal ?? '', verify: '' })
  await openForm()
}

// ---- One cloud session

/** What the panel is doing for a session, or why the last try failed. */
export type CloudAction = { busy?: 'reply' | 'bring' | 'terminal'; error?: string }

const setAction = (key: string, action: CloudAction) => store.set(({ actions }) => ({ actions: { ...actions, [key]: action } }))

export function openCloud(row: BoardRow): void {
  store.set({ detail: row.key, current: row.key, composing: false, note: null, actionError: null })
  seen(row.key)
}

export function seen(key: string): void {
  orca.plugin.request('cloud.seen', { key }).catch((reason: unknown) => console.warn(`Could not mark the session as read: ${message(reason)}`))
}

async function act(key: string, busy: NonNullable<CloudAction['busy']>, run: () => Promise<unknown>): Promise<boolean> {
  if (store.get().actions[key]?.busy) return false
  setAction(key, { busy })
  try {
    await run()
    setAction(key, {})
    return true
  } catch (reason) {
    setAction(key, { error: message(reason) })
    return false
  }
}

export const setReply = (key: string, text: string) => store.set(({ replies }) => ({ replies: { ...replies, [key]: text } }))

export async function sendReply(key: string): Promise<void> {
  const text = store.get().replies[key] ?? ''
  if (text.trim() === '') return
  // The text stays until Claude Code confirms it.
  if (await act(key, 'reply', () => orca.plugin.request('cloud.reply', { key, text }, SLOW))) setReply(key, '')
}

export const bring = (key: string) => act(key, 'bring', () => orca.plugin.request('cloud.bring', { key }, SLOW))
export const showTerminal = (key: string) => act(key, 'terminal', () => orca.plugin.request('cloud.terminal', { key }))

export async function checkNow(key: string): Promise<void> {
  try {
    await orca.plugin.request('cloud.check', { key }, SLOW)
  } catch (reason) {
    setAction(key, { error: `Could not check the session: ${message(reason)}` })
  }
}

export async function remove(key: string): Promise<void> {
  if (await act(key, 'terminal', () => orca.plugin.request('cloud.remove', { key }))) {
    store.set(({ replies: { [key]: _, ...replies } }) => ({ detail: null, replies }))
    void refresh()
  }
}

export function openOnWeb(id: string | null): void {
  orca.shell?.openExternal(cloudUrl(id)).catch((reason: unknown) => store.set({ actionError: `Could not open claude.ai: ${message(reason)}` }))
}
