import { DAY_START_HOUR } from './dates'
import type { DayKey } from './types'

/*
 * Emploi du temps : une tâche peut avoir une heure de début (« HH:MM ») et, avec sa durée estimée,
 * une heure de fin. « De 16:00 à 17:00 » = début 16:00 + durée 1 h : la fin n'est jamais stockée à part,
 * elle se déduit de la durée (une seule source, pas de désaccord possible).
 *
 * La journée va de 5 h du matin à 5 h le lendemain : « 01:00 » se range après « 23:00 ».
 */

const DAY_START_MIN = DAY_START_HOUR * 60

/** Écart toléré entre l'horaire prévu et l'horaire réel avant de le signaler (en minutes). */
export const SCHEDULE_TOLERANCE_MIN = 5

export function isHHMM(v: string | undefined): v is string {
  return !!v && /^\d{2}:\d{2}$/.test(v)
}

/** « 16:30 » → 990 (minutes depuis minuit). */
export function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}

/** Minutes depuis le début de la journée (5 h) : sert à ranger « 01:00 » après « 23:00 ». */
export function dayMinute(hhmm: string): number {
  return (minutesOf(hhmm) - DAY_START_MIN + 1440) % 1440
}

/** 990 → « 16:30 » (modulo 24 h). */
export function hhmmOf(minutes: number): string {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

export function addMinutes(hhmm: string, minutes: number): string {
  return hhmmOf(minutesOf(hhmm) + minutes)
}

/**
 * Durée entre deux heures de la même journée (5 h → 5 h), en minutes.
 * Null si la fin n'est pas après le début : « 16:00 → 15:00 » est une erreur, « 23:00 → 01:00 » fait 2 h.
 */
export function durationBetween(start: string, end: string): number | null {
  if (!isHHMM(start) || !isHHMM(end)) return null
  const d = dayMinute(end) - dayMinute(start)
  return d > 0 ? d : null
}

/** Heure de fin prévue : début + durée, s'il y a les deux. */
export function slotEnd(time: string | undefined, estimateMin: number | undefined): string | undefined {
  if (!isHHMM(time) || !estimateMin || estimateMin <= 0) return undefined
  return addMinutes(time, estimateMin)
}

/** « 16:00–17:00 », ou « 16:00 » sans durée. */
export function slotLabel(time: string, estimateMin?: number): string {
  const end = slotEnd(time, estimateMin)
  return end ? `${time}–${end}` : time
}

/** Instant (ms) d'une heure d'une journée ; avant 5 h, c'est la nuit qui suit. */
export function timeOnDay(day: DayKey, hhmm: string): number {
  const [y, mo, d] = day.split('-').map(Number)
  const [h, m] = hhmm.split(':').map(Number)
  return new Date(y, mo - 1, d + (h < DAY_START_HOUR ? 1 : 0), h, m).getTime()
}

/** Créneau prévu en instants : début, et fin s'il y a une durée. */
export function slotMs(day: DayKey, time: string, estimateMin?: number): { startAt: number; endAt?: number } {
  const startAt = timeOnDay(day, time)
  return { startAt, endAt: estimateMin && estimateMin > 0 ? startAt + estimateMin * 60_000 : undefined }
}

type Sortable = { id: string; position: number; time?: string }

/**
 * Ordre d'une liste du jour : d'abord les éléments avec une heure, de la plus tôt à la plus tard,
 * puis les autres dans l'ordre choisi (une tâche ajoutée arrive en tête de ceux-là).
 */
export function sortBySchedule<T extends Sortable>(items: T[]): T[] {
  return items.slice().sort((a, b) => {
    const ta = isHHMM(a.time)
    const tb = isHHMM(b.time)
    if (ta !== tb) return ta ? -1 : 1
    if (ta && tb) {
      const d = dayMinute(a.time!) - dayMinute(b.time!)
      if (d !== 0) return d
    }
    return a.position - b.position || a.id.localeCompare(b.id)
  })
}

export type SlotState = 'upcoming' | 'now' | 'late'

/**
 * Où en est un élément à faire par rapport à son créneau :
 * « late » quand il aurait déjà dû être fini (la fin est passée, ou le début s'il n'a pas de durée),
 * « now » pendant son créneau, « upcoming » avant. Rien pour un élément fait ou sans heure.
 * Purement visuel : le bilan du jour n'en tient pas compte.
 */
/** Durée du créneau d'un élément : celle réglée par « de… à… » sur une tâche découpée, sinon sa durée. */
export function slotLen(item: { estimateMin?: number; slotMin?: number }): number | undefined {
  return item.slotMin ?? item.estimateMin
}

export function slotState(
  item: { status: string; date: DayKey; time?: string; estimateMin?: number; slotMin?: number },
  nowMs: number,
): SlotState | undefined {
  if (item.status !== 'todo' || !isHHMM(item.time)) return undefined
  const { startAt, endAt } = slotMs(item.date, item.time, slotLen(item))
  if (nowMs > (endAt ?? startAt)) return 'late'
  if (nowMs >= startAt) return 'now'
  return 'upcoming'
}

/**
 * Élément fait sans respecter son créneau : l'horaire prévu à afficher (« 15:00–16:00 »), sinon null.
 * On compare le premier début et la dernière fin réellement enregistrés à l'horaire prévu,
 * avec une marge de quelques minutes. Sans heures enregistrées, on ne peut rien dire : null.
 */
export function missedSlot(item: {
  status: string
  date: DayKey
  time?: string
  estimateMin?: number
  slotMin?: number
  segments: { start: number; end?: number }[]
}): string | null {
  if (item.status !== 'done' || !isHHMM(item.time)) return null
  const closed = item.segments.filter((s): s is { start: number; end: number } => s.end !== undefined)
  if (closed.length === 0) return null
  const realStart = Math.min(...closed.map((s) => s.start))
  const realEnd = Math.max(...closed.map((s) => s.end))
  const { startAt, endAt } = slotMs(item.date, item.time, slotLen(item))
  const tol = SCHEDULE_TOLERANCE_MIN * 60_000
  const off = Math.abs(realStart - startAt) > tol || (endAt !== undefined && Math.abs(realEnd - endAt) > tol)
  return off ? slotLabel(item.time, slotLen(item)) : null
}

/** Heure proposée par défaut pour un nouveau créneau : l'heure pleine qui suit (aujourd'hui), sinon 9 h. */
export function defaultSlotStart(day: DayKey, today: DayKey, nowMs: number): string {
  if (day !== today) return '09:00'
  const d = new Date(nowMs)
  const next = Math.min(23, d.getHours() + 1)
  return `${String(next).padStart(2, '0')}:00`
}
