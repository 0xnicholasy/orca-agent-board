// Starts Claude sessions, in the cloud or on this computer, and follows the cloud ones. The worker
// lays `rows()` over the board; everything here answers a press in the panel or its own timer.
import type { PluginRequestInput, PluginRequestOutput } from 'orca'
import type { OrcaWorkerApi } from 'orca/worker'
import type { BoardRow } from './board'
import {
  afterCheck,
  afterMiss,
  checkArgs,
  clip,
  cloudRow,
  isSessionId,
  launchState,
  MAX_GOAL,
  MAX_SESSIONS,
  nextCheckAt,
  offersMore,
  parseSessions,
  promptOf,
  readCheck,
  readGitStatus,
  readTranscript,
  sessionInText,
  titleOfGoal,
  UNNAMED,
  type CloudSession,
  type Preflight
} from './cloud'
import type { CloudSystem, RunResult } from './cloud-system'
import type { SessionPlace } from './protocol'

export const SESSIONS_KEY = 'cloud.sessions'
/** The panel asks for the board every 5 seconds while it shows; after this long it counts as hidden. */
const VISIBLE_MS = 20_000
/** How often the terminal that creates a session is read, and until when. */
const WATCH_MS = 1_500
const WATCH_SLOW_MS = 5_000
const SLOW_START_MS = 60_000
const WATCH_LIMIT_MS = 30 * 60_000

type Options = {
  orca: OrcaWorkerApi
  system: CloudSystem
  clock: () => number
  /** The sessions changed: the worker redraws the board. */
  changed: () => void
  emojiOf: (project: string) => string
  /** The person opened this session in the panel. */
  opened: (key: string) => void
}

const isLocal = (hostId: string | null) => hostId === null || hostId === 'local'
const VERIFY_SKILL = '.claude/skills/verify/SKILL.md'
const LOOK_FIRST = 'Look for it on claude.ai before you start it again.'

export function createCloud({ orca, system, clock, changed, emojiOf, opened }: Options) {
  let sessions: CloudSession[] = []
  let loaded = false
  let checking: string | null = null
  const extraTools = new Set<string>()
  let panelAskedAt = Number.NEGATIVE_INFINITY
  let timer: ReturnType<typeof setTimeout> | null = null

  /** For what may fail without stopping anything: the log says so. */
  const logged = (what: string) => (error: Error) => orca.log(`${what}: ${error.message}`)
  const get = (key: string) => sessions.find((session) => session.key === key)
  function need(key: string): CloudSession {
    const session = get(key)
    if (!session) throw new Error('This session is no longer on the list.')
    return session
  }

  // Saves run one after another, so an older list never lands on top of a newer one.
  let saving: Promise<void> = Promise.resolve()
  function put(next: CloudSession[]): Promise<void> {
    sessions = next
    changed()
    schedule()
    const value = JSON.parse(JSON.stringify(sessions))
    saving = saving.then(async () => void (await orca.host.call('storage.set', { key: SESSIONS_KEY, value }))).catch(logged('saving cloud sessions failed'))
    return saving
  }
  function patch(key: string, change: (session: CloudSession) => CloudSession): void {
    const before = get(key)
    if (!before) return
    const after = change(before)
    void put(sessions.map((session) => (session.key === key ? after : session)))
    if (after.state === before.state) return
    orca.log(`cloud: ${after.id ?? 'new session'} ${before.state} -> ${after.state}${after.problem ? ` (${after.problem})` : ''}`)
    if (after.state === 'needs-you' || after.state === 'asks') notify(after)
  }
  /** The person is only called when a session cannot go on without them. */
  function notify({ title, state, reply }: CloudSession): void {
    const body = state === 'asks' ? 'Claude Code has a question in the terminal that starts this session.' : reply || 'Claude is waiting for your answer.'
    orca.host.call('notifications.show', { title: clip(title, 80), body: clip(body, 200) }).catch(logged('notification failed'))
  }

  async function load(): Promise<void> {
    const { value } = await orca.host.call('storage.get', { key: SESSIONS_KEY })
    sessions = parseSessions(value)
    loaded = true
    if (sessions.length === 0) return
    changed()
    schedule()
    for (const session of sessions) if (session.state === 'starting' || session.state === 'asks') void watch(session.key)
  }
  let loading = load().catch(logged('cloud sessions unavailable'))
  /** Without the saved list, adding to it would overwrite it. */
  async function ready(): Promise<void> {
    await loading
    if (!loaded) await (loading = load())
  }

  // ---- Workspaces and what the cloud would miss

  async function workspaces(): Promise<SessionPlace[]> {
    const { workspaces: list } = await orca.host.call('workspace.list')
    return list.map((w) => ({
      id: w.id,
      name: w.name,
      project: w.project || w.name,
      projectId: w.projectId ?? null,
      path: w.path,
      branch: w.branch?.replace(/^refs\/heads\//, '') || null,
      hostId: w.hostId,
      git: w.kind === 'worktree',
      local: isLocal(w.hostId)
    }))
  }
  async function workspace(id: string): Promise<SessionPlace> {
    const found = (await workspaces()).find((w) => w.id === id)
    if (!found) throw new Error('Orca no longer lists this workspace.')
    return found
  }
  async function options(): Promise<PluginRequestOutput<'session.options'>> {
    const [list, focused, cloudUnavailable] = await Promise.all([workspaces(), orca.host.call('workspace.readContext').catch(() => null), system.unavailable()])
    return { workspaces: list, focused: focused?.workspaceId ?? null, cloudUnavailable }
  }
  async function preflight({ workspaceId }: { workspaceId: string }): Promise<Preflight> {
    const { path, local } = await workspace(workspaceId)
    if (!local) throw new Error('This workspace is on another computer.')
    const [status, remotes, verifySkill] = await Promise.all([
      system.git(path, ['status', '--porcelain=v2', '--branch']),
      system.git(path, ['remote']),
      system.exists(`${path}/${VERIFY_SKILL}`)
    ])
    return { git: status.error === null, ...readGitStatus(status.stdout), remote: remotes.stdout.trim() !== '', verifySkill }
  }

  // ---- Starting

  async function start({ goal, verify, workspaceId, where }: PluginRequestInput<'session.start'>): Promise<PluginRequestOutput<'session.start'>> {
    const link = sessionInText(goal)
    if (link) return add(link, workspaceId)
    if (!goal.trim()) throw new Error('Say what Claude should get done.')
    const place = await workspace(workspaceId)
    const verifySkill = place.local && !verify.trim() && (await system.exists(`${place.path}/${VERIFY_SKILL}`))
    const prompt = promptOf(goal, verify, verifySkill)
    if (prompt.length > MAX_GOAL) throw new Error(`The goal is too long: ${prompt.length} of ${MAX_GOAL} characters.`)
    if (where === 'here') {
      await orca.host.call('agent.launch', { workspaceId, agent: 'claude', prompt })
      return { key: null }
    }
    if (where === 'new') {
      if (!place.projectId || !place.git) throw new Error('A new workspace needs a Git project.')
      await orca.host.call('workspace.create', { projectId: place.projectId, ...(place.hostId ? { hostId: place.hostId } : {}), agent: 'claude', prompt })
      return { key: null }
    }
    return startInCloud(goal.trim(), prompt, place)
  }

  async function startInCloud(goal: string, prompt: string, place: SessionPlace): Promise<{ key: string }> {
    const unavailable = await system.unavailable()
    if (unavailable) throw new Error(unavailable)
    if (!place.local) throw new Error('A cloud session starts from a workspace on this computer.')
    await ready()
    const title = titleOfGoal(goal)
    const session = record({ title, goal, state: 'starting' }, place)
    // Saved first: if Orca closes now, the board still says that a session may exist.
    await put(withNew(session))
    try {
      const command = await system.startCommand(prompt)
      const { terminalId } = await orca.host.call('terminal.create', { workspaceId: place.id, title: clip(`Cloud: ${title}`, 60), command })
      patch(session.key, (now) => ({ ...now, terminalId }))
    } catch (error) {
      void put(sessions.filter(({ key }) => key !== session.key))
      throw error
    }
    void watch(session.key)
    return { key: session.key }
  }

  /** Makes room for a new session by dropping the oldest finished one; a full list refuses. */
  function withNew(session: CloudSession): CloudSession[] {
    if (sessions.length < MAX_SESSIONS) return [session, ...sessions]
    const oldest = sessions.findLast(({ state, unread }) => state === 'done' && !unread)
    if (!oldest) throw new Error(`The board follows ${MAX_SESSIONS} cloud sessions at most. Remove one first.`)
    return [session, ...sessions.filter(({ key }) => key !== oldest.key)]
  }

  function record(own: Pick<CloudSession, 'title' | 'state'> & Partial<CloudSession>, place: SessionPlace): CloudSession {
    const now = clock()
    return {
      key: `cloud:${crypto.randomUUID()}`,
      id: null,
      project: place.project,
      projectId: place.local && place.git ? place.projectId : null,
      branch: place.branch,
      since: now,
      createdAt: now,
      unread: false,
      reply: '',
      ...own
    }
  }

  /** Reads the terminal until Claude Code has created the session, ended, or needs the person. */
  async function watch(key: string): Promise<void> {
    const from = clock()
    const lost = (why: string) => patch(key, ({ terminalId: _, ...session }) => ({ ...session, state: 'unknown', since: clock(), problem: why }))
    let misses = 0
    for (;;) {
      const session = get(key)
      if (!session || (session.state !== 'starting' && session.state !== 'asks')) return
      const { terminalId } = session
      if (!terminalId) return lost(`Orca closed while this session was starting. ${LOOK_FIRST}`)
      const read = await orca.host.call('terminal.read', { terminalId, maxLines: 200 }).catch(logged('reading the terminal failed'))
      if (!read) {
        if (++misses >= 3) return lost(`Its terminal closed before Claude Code gave the session's address. ${LOOK_FIRST}`)
        await system.wait(WATCH_MS)
        continue
      }
      misses = 0
      const now = clock()
      const seen = launchState(read.lines)
      if (seen.kind === 'created') {
        patch(key, ({ goal: _, terminalId: __, problem: ___, ...rest }) => ({ ...rest, id: seen.id, state: 'working', since: now }))
        // The session runs in the cloud from here; its terminal has nothing more to show.
        await orca.host.call('terminal.close', { terminalId }).catch(logged('closing the terminal failed'))
        return
      }
      if (seen.kind === 'ended') {
        if (seen.clean) return lost(`Claude Code ended without giving the session's address. ${LOOK_FIRST}`)
        patch(key, (current) => ({ ...current, state: 'not-started', since: now, unread: true, problem: seen.says || 'Claude Code ended without starting a session.' }))
        return
      }
      if (now - from >= WATCH_LIMIT_MS) return lost(`Claude Code did not finish starting this session. ${LOOK_FIRST}`)
      const waits = seen.kind === 'asks' || now - from >= SLOW_START_MS
      if (waits && session.state === 'starting') {
        const problem = seen.kind === 'asks' ? 'Claude Code has a question in its terminal.' : 'This is taking longer than usual. Look at its terminal.'
        patch(key, (current) => ({ ...current, state: 'asks', since: now, problem }))
      }
      await system.wait(waits ? WATCH_SLOW_MS : WATCH_MS)
    }
  }

  async function add(id: string, workspaceId: string): Promise<{ key: string }> {
    await ready()
    const known = sessions.find((session) => session.id === id)
    if (known) return { key: known.key }
    // Its branch is not known here, only the project the person chose for it.
    const session = record({ title: UNNAMED, state: 'unknown', id, branch: null }, await workspace(workspaceId))
    await put(withNew(session))
    void check(session.key)
    return { key: session.key }
  }

  // ---- Following

  const visible = () => clock() - panelAskedAt < VISIBLE_MS

  /** One timer, for the session due first. */
  function schedule(): void {
    if (timer) clearTimeout(timer)
    timer = null
    if (checking) return
    const due = sessions
      .flatMap((session) => {
        const at = nextCheckAt(session, visible())
        return at === null ? [] : [{ key: session.key, at }]
      })
      .sort((a, b) => a.at - b.at)[0]
    if (!due) return
    timer = setTimeout(() => void check(due.key), Math.max(0, due.at - clock()))
    ;(timer as { unref?: () => void }).unref?.()
  }

  // One Claude Code process at a time, however many sessions there are.
  let line: Promise<void> = Promise.resolve()
  function check(key: string): Promise<void> {
    line = line.then(() => checkNow(key))
    return line
  }
  async function checkNow(key: string): Promise<void> {
    const id = get(key)?.id
    if (!id) return
    checking = key
    changed()
    try {
      const ask = async () => readCheck((await system.claude(checkArgs(id, [...extraTools]), undefined, offersMore)).stdout, id)
      let answer = await ask()
      // A newer Claude Code can offer a tool this version does not know: from now on, deny it by name.
      if (answer.kind === 'extra-tools') {
        for (const name of answer.names) extraTools.add(name)
        answer = await ask()
      }
      const read = answer
      patch(key, (session) =>
        read.kind === 'transcript'
          ? afterCheck(session, readTranscript(read.text), clock())
          : afterMiss(session, read.kind === 'refused' ? read.why : 'This Claude Code offers tools a check may not have, so nothing was read.', clock())
      )
    } catch (error) {
      patch(key, (session) => afterMiss(session, (error as Error).message, clock()))
    } finally {
      checking = null
      changed()
      schedule()
    }
  }

  async function reply({ key, text }: { key: string; text: string }): Promise<{ sent: true }> {
    const { id, state } = need(key)
    if (!isSessionId(id)) throw new Error('This session has no address yet.')
    // The CLI accepts a message now, but it does not reach Claude while the question is open.
    if (state === 'needs-you') throw new Error('Claude is waiting for an answer to its question. Answer it on claude.ai, then check again.')
    const message = text.trim()
    if (!message) throw new Error('Write a message first.')
    const at = clock()
    const result = await system.claude(['-p', '--cloud', id, '--output-format', 'json'], message)
    const answer = answerOf(result)
    if (result.error?.timedOut) throw new Error('Claude Code did not confirm the message. Look at the session on claude.ai before you send it again.')
    if (result.error || answer?.ok !== true) throw new Error(whyFailed(result, answer))
    patch(key, ({ problem: _, misses: __, ...session }) => ({ ...session, state: 'working', since: clock(), unread: false, sent: { text: clip(message, 200), at } }))
    return { sent: true }
  }

  // ---- Bringing it here

  async function bring({ key }: { key: string }): Promise<{ workspaceId: string }> {
    const { id, projectId, title } = need(key)
    if (!isSessionId(id)) throw new Error('This session has no address yet.')
    if (!projectId) throw new Error('The board does not know which project on this computer this session belongs to.')
    const command = await system.teleportCommand(id)
    const { workspaceId } = await orca.host.call('workspace.create', { projectId, hostId: 'local', open: true })
    const { terminalId } = await orca.host.call('terminal.create', { workspaceId, title: clip(title, 60), command })
    await orca.host.call('terminal.focus', { terminalId }).catch(logged('focusing the terminal failed'))
    return { workspaceId }
  }

  async function terminal({ key }: { key: string }): Promise<{ focused: boolean }> {
    const { terminalId } = need(key)
    if (!terminalId) throw new Error('This session has no terminal any more.')
    return { focused: (await orca.host.call('terminal.focus', { terminalId })).focused }
  }

  const ok = { ok: true } as const
  orca.panels.handle('session.options', options)
  orca.panels.handle('session.preflight', preflight)
  orca.panels.handle('session.start', start)
  orca.panels.handle('cloud.reply', reply)
  orca.panels.handle('cloud.check', async ({ key }) => {
    need(key)
    await check(key)
    return ok
  })
  orca.panels.handle('cloud.bring', bring)
  orca.panels.handle('cloud.terminal', terminal)
  orca.panels.handle('cloud.seen', ({ key }) => {
    opened(key)
    if (get(key)?.unread) patch(key, (session) => ({ ...session, unread: false }))
    return ok
  })
  orca.panels.handle('cloud.remove', async ({ key }) => {
    await put(sessions.filter((session) => session.key !== key))
    return ok
  })

  return {
    ready: () => loading,
    rows: (): BoardRow[] => sessions.map((session) => cloudRow(session, emojiOf(session.project), checking === session.key)),
    /** The panel asked for the board, so it shows: checks may run at their full pace. */
    panelAsked(): void {
      const was = visible()
      panelAskedAt = clock()
      if (!was) schedule()
    }
  }
}

type Answer = { ok?: boolean; error?: string; message?: string; result?: string }

function answerOf({ stdout }: RunResult): Answer | null {
  try {
    return JSON.parse(stdout) as Answer | null
  } catch {
    return null
  }
}

function whyFailed({ stdout, stderr, error }: RunResult, answer: Answer | null): string {
  const said = [answer?.error, answer?.message, answer?.result].find((part) => typeof part === 'string' && part.trim() !== '')
  return clip(said || stderr || (answer ? '' : stdout) || error?.message || 'Claude Code did not take the message.', 300)
}
