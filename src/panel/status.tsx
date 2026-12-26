// How a chat's status looks: one icon and one colour each, the same on rows, headers and counts.
import type { IconType } from 'react-icons'
import { LuCheck, LuCircleCheck, LuCircleDashed, LuCircleX, LuMessageCircleQuestion } from 'react-icons/lu'
import { ALL_STATUSES, STATUS_LABELS, type GroupId, type ProjectGroup } from '../board'
import { Spinner, UnreadDot, type Tone } from '../ui/controls'

export const TONE: Record<GroupId, Tone> = { 'needs-you': 'question', failed: 'bad', working: 'working', unknown: 'warn', done: 'muted', cleared: 'muted' }
const ICON: Record<Exclude<GroupId, 'working'>, IconType> = { 'needs-you': LuMessageCircleQuestion, failed: LuCircleX, unknown: LuCircleDashed, done: LuCircleCheck, cleared: LuCheck }

/** `label` names the status for a screen reader; leave it out beside the status in words. */
export function StatusIcon({ status, unread = false, label }: { status: GroupId; unread?: boolean; label?: string }) {
  const Icon = status === 'working' ? null : ICON[status]
  // A finished chat is green only while its reply is unread, so what is new stands out.
  const tone = status === 'done' && unread ? 'ok' : TONE[status]
  return (
    <span className={`status-icon tone-${tone}`} {...(label ? { role: 'img', 'aria-label': label } : {})}>
      {Icon ? <Icon aria-hidden="true" /> : <Spinner />}
    </span>
  )
}

/** "1 failed, 2 working, 3 done": a project's chats per status, most urgent first. */
export function countsLine(group: ProjectGroup): string {
  const parts = ALL_STATUSES.filter((id) => (group.counts[id] ?? 0) > 0).map((id) => `${group.counts[id]} ${STATUS_LABELS[id].toLowerCase()}`)
  if (group.unread > 0) parts.push(`${group.unread} new`)
  return parts.join(', ')
}

/** A project's header counts: what is waiting, broken, running or unknown by its icon, new replies, then every chat. */
export function Counts({ group }: { group: ProjectGroup }) {
  return (
    <>
      {(['needs-you', 'failed', 'working', 'unknown'] as const).map((id) =>
        group.counts[id] ? (
          <span key={id} className="with-icon">
            <StatusIcon status={id} label={STATUS_LABELS[id]} />
            {group.counts[id]}
          </span>
        ) : null
      )}
      {group.unread > 0 ? <UnreadDot label={`${group.unread} new`} /> : null}
      <span className="total">{group.rows.length}</span>
    </>
  )
}
