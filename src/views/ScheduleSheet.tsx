import { useLiveQuery } from 'dexie-react-hooks'
import { useRef, useState } from 'react'
import { MonthCalendar } from '../components/MonthCalendar'
import { PlaceIcon } from '../components/pickers'
import { Chip, Icon, Sheet, btnGhost, btnPrimary, inputBase, inputClass } from '../components/ui'
import { db } from '../db'
import { addTask, scheduleTask, updateRoutine, updateTask } from '../domain/actions'
import { loadSchedulePicks } from '../domain/queries'
import {
  addMinutes,
  defaultSlotStart,
  durationBetween,
  isHHMM,
  slotEnd,
  slotLabel,
  slotLen,
  slotState,
  sortBySchedule,
} from '../domain/schedule'
import type { DayItem } from '../domain/stats'
import type { DayKey } from '../domain/types'
import { dayLabel, dayShort, dayTitle, formatMin } from '../lib/format'
import { useDayItems, useNow } from '../lib/hooks'
import { useNav } from '../lib/nav'
import { useToast } from '../lib/toast'

const QUICK = [30, 60, 90, 120]
const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').trim()

/** Une proposition de la liste : une tâche à faire, ou une routine prévue ce jour-là. */
interface Pick {
  kind: 'task' | 'routine'
  id: string
  name: string
  onSite: boolean
  time?: string
  estimateMin?: number
  /** Durée du créneau réglée à part (découpée). */
  slotMin?: number
  /** Découpée : sa durée est la somme de ses étapes. */
  hasSteps: boolean
  /** Jour prévu ; absent = en réserve. */
  day?: DayKey
  needsReview?: boolean
  createdAt: number
}

/** Où en est une proposition, vue depuis le jour choisi. */
function pickInfo(p: Pick, day: DayKey, today: DayKey): string {
  if (!p.day) return p.needsReview ? 'à replanifier' : 'en réserve'
  const when = p.kind === 'routine' ? 'routine' : p.day === day ? 'ce jour-là' : dayLabel(p.day, today).toLowerCase()
  return p.time ? `${when} · ${slotLabel(p.time, slotLen(p))}` : when
}

/** Ordre : tout ce qui est prévu ce jour-là (sans heure d'abord), puis la réserve, puis les autres jours. */
function pickRank(p: Pick, day: DayKey): number {
  if (p.day === day) return p.time ? 1 : 0
  if (!p.day) return 2
  return 3
}

/**
 * Emploi du temps : un calendrier (aujourd'hui par défaut), et pour le jour choisi
 * « de telle heure à telle heure, telle tâche ». La tâche est prise dans la liste ou écrite librement.
 */
export function ScheduleSheet({ onClose }: { onClose: () => void }) {
  const { today } = useNav()
  const toast = useToast()
  const now = useNow(30_000)
  const [day, setDay] = useState<DayKey>(today)
  const items = useDayItems(day, today)
  const picks = useLiveQuery(() => loadSchedulePicks(db), [])
  const [start, setStart] = useState(() => defaultSlotStart(today, today, Date.now()))
  const [startTouched, setStartTouched] = useState(false)
  const [end, setEnd] = useState('')
  const [text, setText] = useState('')
  const [selected, setSelected] = useState<Pick | null>(null)
  const [busy, setBusy] = useState(false)
  const formRef = useRef<HTMLDivElement>(null)

  // une tâche découpée garde la durée de ses étapes : la fin règle seulement la durée du créneau
  const effectiveEnd = end
  const duration = isHHMM(start) && effectiveEnd ? durationBetween(start, effectiveEnd) : null
  const badEnd = !!end && duration === null
  const name = selected ? selected.name : text.trim()
  const valid = isHHMM(start) && !badEnd && name.length > 0
  const editing = !!selected && selected.day === day && !!selected.time

  const pickDay = (d: DayKey) => {
    setDay(d)
    if (!startTouched) setStart(defaultSlotStart(d, today, Date.now()))
  }

  const changeStart = (v: string) => {
    setStartTouched(true)
    // la durée est gardée : la fin suit le début
    if (isHHMM(start) && isHHMM(v) && end) {
      const d = durationBetween(start, end)
      if (d) setEnd(addMinutes(v, d))
    }
    setStart(v)
  }

  const choose = (p: Pick) => {
    setSelected(p)
    setText('')
    const time = p.day === day && p.time ? p.time : start
    if (time !== start) {
      setStart(time)
      setStartTouched(true)
    }
    // la durée déjà connue de la tâche s'affiche comme heure de fin (modifiable)
    setEnd(slotEnd(time, slotLen(p)) ?? '')
  }

  const editSlot = (item: DayItem) => {
    const p = allPicks.find((x) => x.id === (item.kind === 'routine' ? item.routineId : item.taskId))
    if (!p) return
    choose(p)
    formRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }

  const reset = (nextStart: string) => {
    setSelected(null)
    setText('')
    setStart(nextStart)
    setEnd('')
  }

  async function submit() {
    if (!valid || busy) return
    setBusy(true)
    try {
      const nowMs = Date.now()
      // une fin indiquée donne la durée ; pas de fin = pas de durée (sauf tâche découpée)
      const estimateMin = duration ?? null
      if (selected?.kind === 'routine') {
        // l'heure d'une routine vaut pour tous ses jours
        await updateRoutine(
          db,
          selected.id,
          selected.hasSteps ? { time: start, slotMin: estimateMin ?? undefined } : { time: start, estimateMin: estimateMin ?? undefined, slotMin: undefined },
          nowMs,
        )
      } else if (selected) await scheduleTask(db, selected.id, { day, time: start, estimateMin }, nowMs)
      else await addTask(db, { name: text, plan: day, time: start, estimateMin: estimateMin ?? undefined }, nowMs)
      toast({
        text: `${name} · ${dayLabel(day, today).toLowerCase()} ${slotLabel(start, duration ?? undefined)}`,
        duration: 3000,
      })
      // le créneau suivant commence où celui-ci finit (un autre jour reprend l'heure par défaut)
      reset(duration && effectiveEnd ? effectiveEnd : start)
      setStartTouched(false)
    } finally {
      setBusy(false)
    }
  }

  const timed = sortBySchedule((items ?? []).filter((i) => isHHMM(i.time) && (i.status === 'todo' || i.status === 'done')))

  const taskPicks: Pick[] = (picks?.todo ?? []).map(({ task, day: d, hasSteps }) => ({
    kind: 'task',
    id: task.id,
    name: task.name,
    onSite: !!task.onSite,
    time: task.time,
    estimateMin: task.estimateMin,
    slotMin: task.slotMin,
    hasSteps,
    day: d,
    needsReview: task.needsReview,
    createdAt: task.createdAt,
  }))
  // les routines prévues ce jour-là (y compris les jours à venir)
  const routinePicks: Pick[] = []
  for (const i of items ?? []) {
    if (i.kind !== 'routine' || !i.routineId || i.status !== 'todo' || routinePicks.some((p) => p.id === i.routineId)) continue
    routinePicks.push({
      kind: 'routine',
      id: i.routineId,
      name: i.name,
      onSite: !!i.onSite,
      time: i.time,
      estimateMin: i.estimateMin,
      slotMin: i.slotMin,
      // routine : la durée n'est imposée que si ses étapes ont des durées
      hasSteps: i.subtasks.some((st) => st.estimateMin),
      day,
      createdAt: 0,
    })
  }
  const allPicks = [...taskPicks, ...routinePicks]

  const needle = norm(text)
  const sorted = allPicks
    .filter((p) => !selected || p.id !== selected.id)
    .filter((p) => !needle || norm(p.name).includes(needle))
    .sort((a, b) => {
      const r = pickRank(a, day) - pickRank(b, day)
      if (r) return r
      if (a.time && b.time) return a.time.localeCompare(b.time)
      if (a.kind !== b.kind) return a.kind === 'task' ? -1 : 1
      if (a.needsReview !== b.needsReview) return a.needsReview ? -1 : 1
      if (a.day && b.day && a.day !== b.day) return a.day.localeCompare(b.day)
      return b.createdAt - a.createdAt
    })
  // tout ce qui est prévu ce jour-là est toujours proposé ; le reste, quelques-unes
  const ofDay = sorted.filter((p) => p.day === day)
  const others = sorted.filter((p) => p.day !== day)
  const todoPicks = [...ofDay, ...others.slice(0, needle ? 8 : 5)]
  const namePicks = needle
    ? (picks?.doneNames ?? []).filter((n) => norm(n).includes(needle) && norm(n) !== needle).slice(0, 3)
    : []

  return (
    <Sheet
      title="Emploi du temps"
      onClose={onClose}
      footer={
        <div className="flex gap-2">
          {selected && (
            <button type="button" className={btnGhost} onClick={() => reset(start)}>
              Annuler
            </button>
          )}
          <button type="button" className={`${btnPrimary} flex-1`} disabled={!valid || busy} onClick={() => void submit()}>
            {editing ? 'Enregistrer l\'horaire' : selected || !text.trim() ? 'Ajouter au planning' : `Créer « ${text.trim()} » et planifier`}
          </button>
        </div>
      }
    >
      <div className="mt-2">
        <MonthCalendar selected={day} today={today} onSelect={pickDay} />
      </div>

      <div ref={formRef} className="mt-4 scroll-mt-2">
        <h3 className="text-base font-semibold">
          {dayTitle(day)}
          {day === today && <span className="ml-2 text-sm font-normal text-muted">aujourd'hui</span>}
        </h3>

        <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
          <span>De</span>
          <input
            type="time"
            value={start}
            onChange={(e) => changeStart(e.target.value)}
            aria-label="Heure de début"
            className={`${inputBase} w-auto`}
          />
          <span>à</span>
          <input
            type="time"
            value={effectiveEnd}
            onChange={(e) => setEnd(e.target.value)}
            aria-label="Heure de fin (facultative)"
            className={`${inputBase} w-auto disabled:opacity-50 ${badEnd ? 'border-bad' : ''}`}
          />
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {QUICK.map((m) => (
              <Chip key={m} active={duration === m} onClick={() => isHHMM(start) && setEnd(addMinutes(start, m))} className="px-3 py-1 text-xs">
                {formatMin(m)}
              </Chip>
            ))}
          {end && (
            <button type="button" className="px-1 text-xs text-muted underline" onClick={() => setEnd('')}>
              Sans heure de fin
            </button>
          )}
        </div>
        <p className={`mt-1.5 text-xs ${badEnd ? 'text-bad' : 'text-muted'}`}>
          {badEnd
            ? 'La fin doit être après le début.'
            : duration
              ? `Durée : ${formatMin(duration)}${selected?.hasSteps && selected.estimateMin && selected.estimateMin !== duration ? ` · étapes : ${formatMin(selected.estimateMin)}` : ''}`
              : 'Sans heure de fin, la tâche n\'a pas de durée.'}
        </p>

        <div className="mt-4">
          {selected ? (
            <div className="flex items-center gap-2 rounded-xl border border-accent bg-accent-soft px-3 py-2.5 text-accent">
              {selected.kind === 'routine' ? <Icon name="repeat" className="size-4 shrink-0" /> : <PlaceIcon onSite={selected.onSite} />}
              <span className="min-w-0 flex-1">
                <span className="block break-words text-[15px] font-semibold leading-snug">{selected.name}</span>
                <span className="block text-xs opacity-80">
                  {pickInfo(selected, day, today)}
                  {selected.kind === 'routine' && ' · l\'heure vaut pour tous ses jours'}
                </span>
              </span>
              <button type="button" aria-label="Choisir une autre tâche" onClick={() => setSelected(null)} className="rounded-full p-1">
                <Icon name="x" className="size-4" />
              </button>
            </div>
          ) : (
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void submit()}
              placeholder="Quelle tâche ? Choisis ou écris"
              enterKeyHint="done"
              aria-label="Tâche"
              className={`${inputClass} py-3`}
            />
          )}
        </div>

        {!selected && (todoPicks.length > 0 || namePicks.length > 0) && (
          <ul className="mt-2 divide-y divide-line overflow-hidden rounded-2xl border border-line/70">
            {todoPicks.map((p) => (
              <li key={`${p.kind}:${p.id}`}>
                <button type="button" onClick={() => choose(p)} className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left active:bg-bg">
                  {p.kind === 'routine' ? <Icon name="repeat" className="size-4 shrink-0 text-muted" /> : <PlaceIcon onSite={p.onSite} />}
                  <span className="min-w-0 flex-1 truncate text-[15px]">{p.name}</span>
                  <span className={`shrink-0 text-xs ${p.needsReview && !p.day ? 'text-warn' : 'text-muted'}`}>{pickInfo(p, day, today)}</span>
                </button>
              </li>
            ))}
            {namePicks.map((n) => (
              <li key={`done:${n}`}>
                <button type="button" onClick={() => setText(n)} className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left active:bg-bg">
                  <Icon name="plus" className="size-3.5 shrink-0 text-muted" />
                  <span className="min-w-0 flex-1 truncate text-[15px]">{n}</span>
                  <span className="shrink-0 text-xs text-muted">déjà faite · nouvelle</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {!selected && text.trim() && todoPicks.length === 0 && (
          <p className="mt-2 px-1 text-xs text-muted">Nouvelle tâche : elle sera créée pour ce jour-là.</p>
        )}
      </div>

      <section className="mt-6">
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">
          À heure fixe · {day === today ? "aujourd'hui" : dayShort(day)}
        </h3>
        {timed.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-line px-4 py-5 text-center text-sm text-muted">Rien à heure fixe ce jour-là.</p>
        ) : (
          <ul className="space-y-1.5">
            {timed.map((i) => {
              const late = day === today && slotState(i, now) === 'late'
              const done = i.status === 'done'
              const editable = !done && !!(i.kind === 'routine' ? i.routineId : i.taskId)
              const ownId = i.kind === 'routine' ? i.routineId : i.taskId
              return (
                <li
                  key={i.id}
                  className={`flex items-center gap-2 rounded-xl border px-3 py-2 ${
                    late ? 'border-bad bg-bad-soft' : selected?.id === ownId ? 'border-accent bg-accent-soft' : 'border-line/70 bg-surface'
                  }`}
                >
                  <button
                    type="button"
                    disabled={!editable}
                    onClick={() => editSlot(i)}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left disabled:opacity-100"
                  >
                    <span className={`w-[5.5rem] shrink-0 text-xs font-semibold tabular ${late ? 'text-bad' : 'text-accent'}`}>
                      {slotLabel(i.time!, slotLen(i))}
                    </span>
                    <span className={`min-w-0 flex-1 break-words text-sm leading-snug ${done ? 'text-muted line-through' : late ? 'text-bad' : ''}`}>
                      {i.name}
                      {i.kind === 'routine' && <Icon name="repeat" className="ml-1 inline size-3.5 text-muted" />}
                      {late && <span className="ml-1 text-xs font-semibold">· en retard</span>}
                    </span>
                    {done && <Icon name="check" className="size-4 shrink-0 text-good" strokeWidth={3} />}
                  </button>
                  {editable && (
                    <button
                      type="button"
                      aria-label={`Retirer l'heure de ${i.name}`}
                      onClick={() => {
                        if (i.kind === 'routine') void updateRoutine(db, i.routineId!, { time: undefined }, Date.now())
                        else void updateTask(db, i.taskId!, { time: undefined })
                        if (selected?.id === ownId) reset(start)
                      }}
                      className="-mr-1 rounded-full p-1.5 text-muted active:bg-bg"
                    >
                      <Icon name="x" className="size-4" />
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
        )}
        {timed.some((i) => i.status === 'todo') && (
          <p className="mt-2 px-1 text-xs text-muted">Touche une tâche pour changer son heure ; ✕ lui retire son heure (elle reste prévue ce jour-là).</p>
        )}
      </section>
    </Sheet>
  )
}
