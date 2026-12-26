import { useCallback, useEffect, useRef } from 'react'
import { LuArrowLeft, LuExternalLink, LuMonitorDown, LuRefreshCw } from 'react-icons/lu'
import { STATUS_LABELS, type BoardRow } from '../board'
import type { CloudView } from '../cloud'
import { Button, Callout, IconButton } from '../ui/controls'
import { useStore } from '../ui/store'
import { fullDate, shortAge, useNow } from '../ui/time'
import { submitOnEnter, useEscape } from './keys'
import { bring, checkNow, editAgain, openOnWeb, remove, seen, sendReply, setReply, showTerminal } from './sessions'
import { store } from './state'
import { StatusIcon, TONE } from './status'

/** "now" and "3m" read as "just now" and "3m ago". */
const ago = (at: number, now: number) => (shortAge(at, now) === 'now' ? 'just now' : `${shortAge(at, now)} ago`)

/** One cloud session: what Claude last said, and what the person can do about it. */
export function CloudDetail({ row, cloud }: { row: BoardRow; cloud: CloudView }) {
  const { actions, replies } = useStore(store)
  const now = useNow()
  const heading = useRef<HTMLHeadingElement>(null)
  const { key } = row
  const leave = useCallback(() => {
    store.set({ detail: null })
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-row="${CSS.escape(key)}"] [data-nav]`)?.focus({ preventScroll: true }))
  }, [key])
  useEscape(leave)
  useEffect(() => heading.current?.focus({ preventScroll: true }), [key])
  // What arrives while the session is open is read at once.
  useEffect(() => {
    if (row.unread) seen(key)
  }, [key, row.unread])

  const { busy, error } = actions[key] ?? {}
  const { id, state, problem } = cloud
  const text = replies[key] ?? ''
  return (
    <div className="panel">
      <header className="header page-bar">
        <IconButton icon={LuArrowLeft} label="Back" onClick={leave} />
        <span className="page-place truncate">{row.emoji ? `${row.emoji} ${row.project}` : row.project}</span>
        {id ? <IconButton icon={LuRefreshCw} label="Check now" busy={cloud.checking} onClick={() => void checkNow(key)} /> : null}
        <IconButton icon={LuExternalLink} label="Open on claude.ai" onClick={() => openOnWeb(id)} />
      </header>
      <main className="scroll page">
        <h2 ref={heading} tabIndex={-1} className="cloud-title">
          {row.title}
        </h2>
        <p className="cloud-facts">
          <span className={`with-icon tone-${TONE[row.group]}`}>
            <StatusIcon status={row.group} />
            {state === 'starting' ? 'Starting' : STATUS_LABELS[row.group]}
          </span>
          {cloud.branch ? <span>{`from ${cloud.branch}`}</span> : null}
          {cloud.checkedAt ? <span data-tip={fullDate(cloud.checkedAt)}>{`checked ${ago(cloud.checkedAt, now)}`}</span> : null}
        </p>
        {problem ? (
          <Callout tone={state === 'not-started' ? 'bad' : 'warn'} action={<Remedy row={row} cloud={cloud} />}>
            {problem}
          </Callout>
        ) : null}
        {cloud.reply ? <p className="cloud-reply">{cloud.reply}</p> : null}
        {error ? <Callout tone="bad">{error}</Callout> : null}
        <div className="cloud-actions">
          {cloud.canBring ? (
            <Button icon={LuMonitorDown} busy={busy === 'bring'} disabled={busy !== undefined} tip="Continue this session in a new workspace" onClick={() => void bring(key)}>
              Bring to this computer
            </Button>
          ) : null}
          <Button variant="ghost" disabled={busy !== undefined} tip={id ? 'The session keeps running in the cloud' : undefined} onClick={() => void remove(key)}>
            Remove from list
          </Button>
        </div>
      </main>
      {id && state === 'needs-you' ? (
        <div className="reply">
          <Button variant="primary" icon={LuExternalLink} className="grow" onClick={() => openOnWeb(id)}>
            Answer on claude.ai
          </Button>
        </div>
      ) : id ? (
        <form
          className="reply"
          onSubmit={(event) => {
            event.preventDefault()
            void sendReply(key)
          }}
        >
          <textarea
            className="field"
            aria-label="Reply"
            placeholder="Message Claude"
            rows={1}
            value={text}
            readOnly={busy === 'reply'}
            onChange={(event) => setReply(key, event.target.value)}
            onKeyDown={submitOnEnter(() => void sendReply(key))}
          />
          <Button type="submit" variant="primary" busy={busy === 'reply'} disabled={busy !== undefined || text.trim() === ''}>
            Send
          </Button>
        </form>
      ) : null}
    </div>
  )
}

function Remedy({ row, cloud }: { row: BoardRow; cloud: CloudView }) {
  if (cloud.state === 'asks') {
    return (
      <Button className="slim" onClick={() => void showTerminal(row.key)}>
        Show terminal
      </Button>
    )
  }
  if (cloud.state === 'not-started' && cloud.goal) {
    return (
      <Button className="slim" onClick={() => void editAgain(row)}>
        Edit and try again
      </Button>
    )
  }
  return cloud.id ? null : (
    <Button className="slim" onClick={() => openOnWeb(null)}>
      Open claude.ai
    </Button>
  )
}
