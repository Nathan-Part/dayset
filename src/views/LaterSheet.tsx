import { useState } from 'react'
import { Field, Icon, Sheet, btnSoft, inputClass } from '../components/ui'
import { db } from '../db'
import { addTask } from '../domain/actions'
import { FLOW, type LaterNote, addLater, markQuestion, removeLater } from '../domain/flow'
import { useMeta } from '../lib/hooks'
import { useNav } from '../lib/nav'
import { useToast } from '../lib/toast'

const pill = 'rounded-full px-3 py-1.5 text-xs font-semibold active:scale-95'

/**
 * Ce qui a été noté « pour plus tard » pendant une tâche : chaque ligne se range en tâche,
 * en question à poser, ou se jette. Les questions se posent ensuite une par une.
 */
export function LaterSheet({ onClose }: { onClose: () => void }) {
  const { today } = useNav()
  const toast = useToast()
  const all = useMeta<LaterNote[]>(FLOW.later, [])
  const [text, setText] = useState('')
  const notes = all.filter((n) => n.kind === 'note')
  const questions = all.filter((n) => n.kind === 'question')

  const toTask = async (n: LaterNote, plan: string) => {
    await addTask(db, { name: n.text, plan }, Date.now())
    await removeLater(db, n.id)
    toast({ text: plan === 'reserve' ? 'Ajoutée à la réserve' : "Ajoutée à aujourd'hui", duration: 2500 })
  }

  return (
    <Sheet title="Plus tard" onClose={onClose}>
      <form
        className="mt-2 flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault()
          await addLater(db, text, undefined, Date.now())
          setText('')
        }}
      >
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Noter une idée, une question…" className={inputClass} />
        <button type="submit" className={btnSoft} disabled={!text.trim()} aria-label="Noter">
          <Icon name="plus" className="size-4" />
        </button>
      </form>

      <Field label={notes.length ? `À ranger · ${notes.length}` : 'À ranger'}>
        {notes.length === 0 ? (
          <p className="text-sm text-muted">Rien à ranger. Pendant un chrono, « Plus tard » te permet de noter une pensée sans quitter ta tâche.</p>
        ) : (
          <ul className="space-y-2">
            {notes.map((n) => (
              <li key={n.id} className="rounded-2xl border border-line/70 bg-bg px-3 py-2.5">
                <div className="break-words text-[15px] font-medium leading-snug">{n.text}</div>
                {n.from && <div className="mt-0.5 text-xs text-muted">noté pendant « {n.from} »</div>}
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <button type="button" className={`${pill} bg-accent text-on-accent`} onClick={() => void toTask(n, today)}>
                    Tâche aujourd'hui
                  </button>
                  <button type="button" className={`${pill} bg-accent-soft text-accent`} onClick={() => void toTask(n, 'reserve')}>
                    Réserve
                  </button>
                  <button type="button" className={`${pill} bg-warn-soft text-warn`} onClick={() => void markQuestion(db, n.id)}>
                    Question à poser
                  </button>
                  <button
                    type="button"
                    aria-label={`Jeter ${n.text}`}
                    className="ml-auto rounded-full p-1.5 text-muted active:bg-surface"
                    onClick={() => void removeLater(db, n.id)}
                  >
                    <Icon name="trash" className="size-4" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Field>

      {questions.length > 0 && (
        <Field label={`Questions à poser · ${questions.length}`}>
          <p className="mb-2 text-xs text-muted">Une par une, et seulement les essentielles. Ça se fait partout, avec le téléphone.</p>
          <ul className="space-y-2">
            {questions.map((n, i) => (
              <li key={n.id} className={`flex items-start gap-2 rounded-2xl border px-3 py-2.5 ${i === 0 ? 'border-accent bg-accent-soft' : 'border-line/70 bg-bg'}`}>
                <div className="min-w-0 flex-1">
                  <div className="break-words text-[15px] font-medium leading-snug">{n.text}</div>
                  {n.from && <div className="mt-0.5 text-xs text-muted">pendant « {n.from} »</div>}
                </div>
                <button type="button" className={`${pill} shrink-0 bg-good text-on-accent`} onClick={() => void removeLater(db, n.id)}>
                  Posée
                </button>
              </li>
            ))}
          </ul>
        </Field>
      )}
    </Sheet>
  )
}
