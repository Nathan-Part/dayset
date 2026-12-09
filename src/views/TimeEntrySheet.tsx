import { useState } from 'react'
import { TimeRangeInput, rangeToMs } from '../components/pickers'
import { Icon, Sheet, btnGhost, btnPrimary, btnSoft } from '../components/ui'
import { db } from '../db'
import { addSession } from '../domain/actions'
import type { DayKey } from '../domain/types'
import { slotEnd, slotLabel } from '../domain/schedule'
import { formatMin, formatSec, timeOfDay } from '../lib/format'
import { useToast } from '../lib/toast'

/**
 * Tâche cochée sans chrono : « de quand à quand l'as-tu faite ? »
 * Le temps enregistré nourrit la frise, le résumé du jour et les statistiques.
 */
export function TimeEntrySheet({
  entryId,
  name,
  estimateMin,
  day,
  subtaskId,
  parentName,
  plannedTime,
  plannedMin,
  onClose,
}: {
  entryId: string
  name: string
  estimateMin?: number
  day: DayKey
  subtaskId?: string
  parentName?: string
  plannedTime?: string
  plannedMin?: number
  onClose: () => void
}) {
  const toast = useToast()
  const now = Date.now()
  const [end, setEnd] = useState(timeOfDay(now))
  const [start, setStart] = useState(timeOfDay(now - (estimateMin ?? 30) * 60_000))
  const range = rangeToMs(day, start, end)

  const save = async (r: { startAt: number; endAt: number } | null, durationSec?: number) => {
    if (r) await addSession(db, entryId, { durationSec: (r.endAt - r.startAt) / 1000, ...r, subtaskId }, 'quick')
    else if (durationSec) await addSession(db, entryId, { durationSec, subtaskId }, 'quick')
    toast({ text: 'Temps enregistré', duration: 2000 })
    onClose()
  }

  return (
    <Sheet title={subtaskId ? 'Étape terminée !' : "Bravo, c'est fait !"} onClose={onClose}>
      {subtaskId && parentName && (
        <div className="mt-1 inline-flex max-w-full items-center gap-1.5 rounded-full bg-accent-soft px-2.5 py-1 text-xs font-medium text-accent">
          <Icon name="list" className="size-3.5 shrink-0" />
          <span className="truncate">Étape de « {parentName} »</span>
        </div>
      )}
      <p className="mt-2 text-sm text-muted">
        Quand as-tu fait <span className="font-semibold text-ink">{name}</span> ? Ça sert à ta frise, au résumé du jour et à mieux
        estimer la prochaine fois.
      </p>
      {plannedTime && !subtaskId && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl bg-accent-soft px-3 py-2 text-sm text-accent">
          <Icon name="clock" className="size-4 shrink-0" />
          <span className="flex-1">
            Prévu <span className="font-semibold tabular">{slotLabel(plannedTime, plannedMin ?? estimateMin)}</span>
          </span>
          <button
            type="button"
            className="font-semibold underline underline-offset-2"
            onClick={() => {
              setStart(plannedTime)
              const plannedEnd = slotEnd(plannedTime, plannedMin ?? estimateMin)
              if (plannedEnd) setEnd(plannedEnd)
            }}
          >
            À l'heure prévue
          </button>
        </div>
      )}
      <div className="mt-4">
        <TimeRangeInput start={start} end={end} onChange={(a, b) => (setStart(a), setEnd(b))} />
      </div>
      {plannedTime && !subtaskId && (
        <p className="mt-2 text-xs text-muted">Indique les vraies heures : si elles diffèrent du prévu, le bilan le montrera.</p>
      )}
      <div className="mt-4 space-y-2">
        <button type="button" className={`${btnPrimary} w-full`} disabled={!range} onClick={() => void save(range)}>
          Enregistrer{range ? ` (${formatSec((range.endAt - range.startAt) / 1000)})` : ''}
        </button>
        {estimateMin ? (
          <button type="button" className={`${btnSoft} w-full`} onClick={() => void save(null, estimateMin * 60)}>
            Juste la durée prévue ({formatMin(estimateMin)}), sans heure
          </button>
        ) : null}
        <button type="button" className={`${btnGhost} w-full`} onClick={onClose}>
          Passer
        </button>
      </div>
    </Sheet>
  )
}
