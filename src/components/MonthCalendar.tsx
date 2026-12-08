import { useLiveQuery } from 'dexie-react-hooks'
import { useState } from 'react'
import { db } from '../db'
import { type DayKey, addDays, startOfWeek } from '../domain/dates'
import { loadScheduleCounts } from '../domain/queries'
import { dayNumber, monthTitle } from '../lib/format'
import { Icon } from './ui'

const LETTERS = ['L', 'M', 'M', 'J', 'V', 'S', 'D']

const firstOfMonth = (k: DayKey) => `${k.slice(0, 7)}-01`
function shiftMonth(first: DayKey, n: number): DayKey {
  const [y, m] = first.split('-').map(Number)
  const d = new Date(y, m - 1 + n, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`
}

/**
 * Calendrier d'un mois (lundi → dimanche). Un point sous un jour = des tâches à heure fixe ce jour-là.
 * Les jours passés ne se choisissent pas : on planifie à partir d'aujourd'hui.
 */
export function MonthCalendar({
  selected,
  today,
  onSelect,
}: {
  selected: DayKey
  today: DayKey
  onSelect: (d: DayKey) => void
}) {
  const [month, setMonth] = useState(firstOfMonth(selected))
  const gridStart = startOfWeek(month)
  const nextMonth = shiftMonth(month, 1)
  const gridEnd = addDays(startOfWeek(addDays(nextMonth, -1)), 6)
  const days: DayKey[] = []
  for (let d = gridStart; d <= gridEnd; d = addDays(d, 1)) days.push(d)
  const counts = useLiveQuery(() => loadScheduleCounts(db, gridStart, gridEnd, today), [gridStart, gridEnd, today]) ?? {}
  const canGoBack = month > firstOfMonth(today)

  return (
    <div className="rounded-2xl border border-line/70 bg-bg/60 p-3">
      <div className="flex items-center justify-between">
        <button
          type="button"
          aria-label="Mois précédent"
          disabled={!canGoBack}
          onClick={() => setMonth(shiftMonth(month, -1))}
          className="rounded-full p-1.5 text-muted active:bg-surface disabled:opacity-30"
        >
          <Icon name="left" className="size-5" />
        </button>
        <span className="text-sm font-semibold">{monthTitle(month)}</span>
        <button
          type="button"
          aria-label="Mois suivant"
          onClick={() => setMonth(nextMonth)}
          className="rounded-full p-1.5 text-muted active:bg-surface"
        >
          <Icon name="right" className="size-5" />
        </button>
      </div>
      <div className="mt-1 grid grid-cols-7 text-center text-[11px] font-medium text-muted">
        {LETTERS.map((l, i) => (
          <span key={i} className="py-1">
            {l}
          </span>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-y-1">
        {days.map((day) => {
          const inMonth = day >= month && day < nextMonth
          const past = day < today
          const isSel = day === selected
          const isToday = day === today
          const n = counts[day] ?? 0
          return (
            <button
              key={day}
              type="button"
              disabled={past}
              onClick={() => onSelect(day)}
              aria-label={`${day}${n ? ` — ${n} à heure fixe` : ''}`}
              aria-pressed={isSel}
              className={`mx-auto flex size-10 flex-col items-center justify-center rounded-full text-sm transition active:scale-90 disabled:opacity-30 ${
                isSel
                  ? 'bg-accent font-semibold text-on-accent'
                  : isToday
                    ? 'font-semibold text-accent ring-2 ring-accent'
                    : inMonth
                      ? 'text-ink'
                      : 'text-muted'
              }`}
            >
              <span className="leading-none">{dayNumber(day)}</span>
              <span className={`mt-0.5 size-1 rounded-full ${n ? (isSel ? 'bg-on-accent' : 'bg-accent') : 'bg-transparent'}`} />
            </button>
          )
        })}
      </div>
    </div>
  )
}
