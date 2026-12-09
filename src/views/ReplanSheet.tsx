import { useState } from 'react'
import { Field, Icon, Sheet, btnGhost, btnPrimary, inputBase } from '../components/ui'
import { db, setMeta } from '../db'
import { postponeEntry } from '../domain/actions'
import { addDays } from '../domain/dates'
import { FLOW, remainingMin, replan } from '../domain/flow'
import { isHHMM, sortBySchedule, timeOnDay } from '../domain/schedule'
import { formatMin, plural, timeOfDay } from '../lib/format'
import { useDayItems, useMeta, useNow } from '../lib/hooks'
import { useNav } from '../lib/nav'
import { useToast } from '../lib/toast'

/**
 * « On repart d'ici » : on ne regarde plus le temps perdu, seulement ce qui reste.
 * D'ici l'heure de fin, l'app dit ce qui rentre encore ; le reste se reporte d'un geste.
 */
export function ReplanSheet({ onClose }: { onClose: () => void }) {
  const { today } = useNav()
  const toast = useToast()
  const items = useDayItems(today, today)
  const now = useNow(30_000)
  const end = useMeta<string>(FLOW.dayEnd, '18:00')
  const [skip, setSkip] = useState<string[]>([])
  const [busy, setBusy] = useState(false)

  const open = sortBySchedule((items ?? []).filter((i) => i.status === 'todo'))
  const endMs = isHHMM(end) ? timeOnDay(today, end) : now
  const plan = replan(open, now, endMs)
  const past = endMs <= now
  // seules les tâches se reportent ; une routine reste dans la journée
  const movable = plan.over.filter((i) => i.kind === 'task' && !skip.includes(i.id))

  const move = async (target: string) => {
    if (busy) return
    setBusy(true)
    try {
      for (const i of movable) await postponeEntry(db, i.id, target, Date.now())
      toast({
        text: `${plural(movable.length, 'tâche reportée', 'tâches reportées')} ${target === 'reserve' ? 'en réserve' : 'à demain'}. On repart d'ici.`,
        duration: 3500,
      })
      onClose()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet
      title="On repart d'ici"
      onClose={onClose}
      footer={
        movable.length > 0 ? (
          <div className="flex gap-2">
            <button type="button" className={`${btnPrimary} flex-1`} disabled={busy} onClick={() => void move(addDays(today, 1))}>
              Reporter à demain
            </button>
            <button type="button" className={`${btnGhost} flex-1`} disabled={busy} onClick={() => void move('reserve')}>
              En réserve
            </button>
          </div>
        ) : (
          <button type="button" className={`${btnPrimary} w-full`} onClick={onClose}>
            C'est reparti
          </button>
        )
      }
    >
      <p className="mt-1 text-sm text-muted">Le temps perdu est perdu : ne regarde que ce qu'il reste à faire.</p>

      <Field label="Je travaille jusqu'à">
        <div className="flex items-center gap-3">
          <input
            type="time"
            value={isHHMM(end) ? end : ''}
            onChange={(e) => e.target.value && void setMeta(db, FLOW.dayEnd, e.target.value)}
            className={`${inputBase} w-auto`}
          />
          <span className="text-sm text-muted">
            {past ? 'Cette heure est déjà passée.' : `il te reste ${formatMin(plan.freeMin)} (il est ${timeOfDay(now)})`}
          </span>
        </div>
      </Field>

      {items && open.length === 0 && <p className="mt-5 text-sm text-muted">Il ne reste rien à faire aujourd'hui.</p>}

      {plan.fits.length > 0 && (
        <Field label={`Ça rentre · ${plan.fits.length} · ${formatMin(plan.usedMin)}`}>
          <ul className="divide-y divide-line rounded-2xl border border-line/70 bg-bg">
            {plan.fits.map((i) => (
              <li key={i.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                <Icon name="check" className="size-4 shrink-0 text-good" strokeWidth={3} />
                <span className="min-w-0 flex-1 break-words">{i.name}</span>
                <span className="shrink-0 text-xs text-muted tabular">{i.estimateMin ? formatMin(remainingMin(i, now)) : '15 min ?'}</span>
              </li>
            ))}
          </ul>
        </Field>
      )}

      {plan.over.length > 0 && (
        <Field label={`Ne rentre plus · ${plan.over.length}`}>
          <ul className="divide-y divide-line rounded-2xl border border-bad/40 bg-bad-soft">
            {plan.over.map((i) => {
              const routine = i.kind !== 'task'
              const checked = !routine && !skip.includes(i.id)
              return (
                <li key={i.id}>
                  <label className="flex items-center gap-2.5 px-3 py-2 text-sm">
                    <input
                      type="checkbox"
                      className="size-4 accent-[var(--accent)]"
                      disabled={routine}
                      checked={checked}
                      onChange={() => setSkip((s) => (s.includes(i.id) ? s.filter((x) => x !== i.id) : [...s, i.id]))}
                    />
                    <span className="min-w-0 flex-1 break-words">
                      {i.name}
                      {routine && <span className="text-xs text-muted"> · routine, elle reste aujourd'hui</span>}
                    </span>
                    <span className="shrink-0 text-xs text-muted tabular">{i.estimateMin ? formatMin(remainingMin(i, now)) : '15 min ?'}</span>
                  </label>
                </li>
              )
            })}
          </ul>
          <p className="mt-2 text-xs text-muted">Décoche ce que tu veux garder aujourd'hui malgré tout.</p>
        </Field>
      )}
    </Sheet>
  )
}
