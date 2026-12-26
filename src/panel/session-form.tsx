import { useEffect, useRef } from 'react'
import { LuArrowLeft, LuLightbulb } from 'react-icons/lu'
import { cloudWarning, sessionInText } from '../cloud'
import type { SessionPlace, SessionWhere } from '../protocol'
import { Button, Callout, IconButton, LoadingRows } from '../ui/controls'
import { MenuButton, MenuPage, MenuRadio } from '../ui/menu'
import { useStore } from '../ui/store'
import { blocked, checkPlace, IDEAS, loadOptions, placeOfDraft, setDraft, startDraft, whereOf } from './sessions'
import { store } from './state'
import { submitOnEnter, useEscape } from './keys'

const WHERE: { value: SessionWhere; label: string }[] = [
  { value: 'cloud', label: 'Cloud' },
  { value: 'new', label: 'New workspace' },
  { value: 'here', label: 'This workspace' }
]

const close = () => store.set({ composing: false })

export function SessionForm() {
  const { draft, options, checked, starting, formError, board } = useStore(store)
  const goal = useRef<HTMLTextAreaElement>(null)
  const place = options ? placeOfDraft(options, draft) : undefined
  useEscape(close)
  useEffect(() => {
    goal.current?.focus()
    // The page was closed and opened again on the form.
    if (store.get().options === null) void loadOptions()
  }, [])
  useEffect(() => {
    if (place) void checkPlace(place)
  }, [place?.id])

  const link = sessionInText(draft.goal) !== null
  const where = options && place ? whereOf(draft, place, options) : 'cloud'
  const found = checked && checked.workspaceId === place?.id ? checked.found : null
  const warning = !link && where === 'cloud' && found ? cloudWarning(found) : null
  const submit = () => {
    if (place) void startDraft(place, where)
  }
  return (
    <form
      className="panel"
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <header className="header page-bar">
        <IconButton icon={LuArrowLeft} label="Back" onClick={close} />
        <h2 className="page-title truncate">New session</h2>
        <MenuButton icon={LuLightbulb} label="Ideas">
          <MenuPage>
            {IDEAS.map((idea) => (
              <MenuRadio key={idea.name} checked={draft.goal === idea.goal} onSelect={() => setDraft({ goal: idea.goal, verify: idea.verify })}>
                {idea.name}
              </MenuRadio>
            ))}
          </MenuPage>
        </MenuButton>
      </header>
      <main className="scroll page">
        <textarea
          ref={goal}
          className="field goal"
          aria-label="Goal"
          placeholder="What should Claude get done? Or paste a claude.ai/code link to follow that session."
          rows={6}
          value={draft.goal}
          readOnly={starting}
          onChange={(event) => setDraft({ goal: event.target.value })}
          onKeyDown={submitOnEnter(submit)}
        />
        {options === null ? (
          formError ? null : <LoadingRows label="Loading your workspaces" rows={2} />
        ) : place ? (
          <>
            {link ? null : (
              <label className="form-row">
                <span>Done when</span>
                <input
                  className="field"
                  type="text"
                  placeholder={found?.verifySkill ? "The repo's verify skill passes" : 'npm test passes, /login loads'}
                  value={draft.verify}
                  readOnly={starting}
                  onChange={(event) => setDraft({ verify: event.target.value })}
                />
              </label>
            )}
            <label className="form-row">
              <span>{link ? 'Project' : 'Start from'}</span>
              <select className="field" value={place.id} disabled={starting} onChange={(event) => setDraft({ workspaceId: event.target.value })}>
                {projects(options.workspaces).map(([project, places]) => (
                  <optgroup key={project} label={project}>
                    {places.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name === project && item.branch ? `${project} (${item.branch})` : item.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
            {link ? null : (
              <div className="form-row">
                <span id="run-in">Run in</span>
                <div className="choices" role="radiogroup" aria-labelledby="run-in">
                  {WHERE.map(({ value, label }) => {
                    const reason = blocked(value, place, options)
                    return (
                      <label key={value} className="choice" data-tip={reason ?? undefined}>
                        <input type="radio" name="where" aria-label={label} checked={where === value} disabled={starting || reason !== null} onChange={() => setDraft({ where: value })} />
                        <span>{label}</span>
                      </label>
                    )
                  })}
                </div>
              </div>
            )}
          </>
        ) : (
          <Callout tone="warn">Add a project to Orca first.</Callout>
        )}
        {warning ? <Callout tone="warn">{warning}</Callout> : null}
        {formError ? <Callout tone="bad">{formError}</Callout> : null}
      </main>
      <footer className="footer form-footer">
        <Button type="submit" variant="primary" busy={starting} disabled={starting || !place || draft.goal.trim() === ''} tip={board?.mac === false ? 'Ctrl+Enter' : '⌘↩'}>
          {link ? 'Follow session' : where === 'cloud' ? 'Start in the cloud' : 'Start'}
        </Button>
      </footer>
    </form>
  )
}

function projects(places: readonly SessionPlace[]): [string, SessionPlace[]][] {
  const groups = new Map<string, SessionPlace[]>()
  for (const place of places) groups.set(place.project, [...(groups.get(place.project) ?? []), place])
  return [...groups].sort(([a], [b]) => a.localeCompare(b))
}
