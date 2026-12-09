import { type AppDB, getMeta, newId, setMeta } from '../db'
import { pauseTimer, startTimer } from './actions'
import { todayOf } from './dates'
import { loadItem } from './queries'
import { isHHMM, slotState } from './schedule'
import { type DayItem, currentStep, liveSpentSec, liveStepSec } from './stats'
import type { DayKey } from './types'

/*
 * « Ne pas perdre son temps » : compte à rebours, notes pour plus tard, tâche du moment,
 * détour, attente, rangement et recalage de la journée.
 * Tout l'état vit dans la table des réglages : rien ne change dans les tâches elles-mêmes.
 */

export const FLOW = {
  countdown: 'countdown',
  intent: 'intent',
  later: 'later',
  now: 'nowFlow',
  waiting: 'waiting',
  detour: 'detour',
  morning: 'morningSeen',
  dayEnd: 'dayEnd',
  sound: 'sound',
} as const

/** Tranche accordée à une tâche sans durée, à chaque lancement. */
export const SLICE_UNKNOWN_MIN = 15
/** « Encore 10 min », une seule fois ; c'est aussi la tranche d'une tâche reprise après son temps. */
export const EXTRA_MIN = 10
export const DETOUR_MIN = 5

/* ------------------------------------------------------------------ */
/* Compte à rebours                                                    */
/* ------------------------------------------------------------------ */

export interface Countdown {
  /** Temps passé (en secondes) auquel le compte à rebours arrive à zéro. */
  until: number
  /** « Encore 10 min » déjà pris. */
  extraUsed?: boolean
  day: DayKey
}
export type CountdownMap = Record<string, Countdown>

export const countdownKey = (entryId: string, stepId?: string) => (stepId ? `${entryId}|${stepId}` : entryId)

export interface Counted {
  key: string
  /** Nom de ce qui est chronométré : l'étape, sinon la tâche. */
  name: string
  step?: DayItem['subtasks'][number]
  spentSec: number
  estimateMin?: number
}

/** Ce sur quoi porte le chrono d'un élément : son étape en cours, sinon l'élément entier. */
export function countedOf(item: DayItem, nowMs: number): Counted {
  const step = currentStep(item)
  return step
    ? { key: countdownKey(item.id, step.id), name: step.name, step, spentSec: liveStepSec(item, step.id, nowMs), estimateMin: step.estimateMin }
    : { key: countdownKey(item.id), name: item.name, spentSec: liveSpentSec(item, nowMs), estimateMin: item.estimateMin }
}

/** Temps passé auquel le compte à rebours sonne ; rien tant qu'une tâche sans durée n'a pas été lancée. */
export function targetSec(c: Countdown | undefined, estimateMin: number | undefined): number | undefined {
  return c?.until ?? (estimateMin ? estimateMin * 60 : undefined)
}

/**
 * Au lancement du chrono : s'il reste du temps, rien ne change ; sinon une nouvelle tranche démarre
 * (15 min sans durée prévue, 10 min quand le temps prévu est déjà passé).
 */
export function armed(c: Countdown | undefined, spentSec: number, estimateMin: number | undefined, day: DayKey): Countdown | undefined {
  const target = targetSec(c, estimateMin)
  if (target !== undefined && spentSec < target) return c
  return { until: Math.round(spentSec) + (estimateMin ? EXTRA_MIN : SLICE_UNKNOWN_MIN) * 60, extraUsed: c?.extraUsed, day }
}

async function saveCountdown(d: AppDB, key: string, value: Countdown) {
  const all = await getMeta<CountdownMap>(d, FLOW.countdown, {})
  // on ne garde que le jour en cours : la liste ne grossit pas
  const kept = Object.fromEntries(Object.entries(all).filter(([, c]) => c.day === value.day))
  await setMeta(d, FLOW.countdown, { ...kept, [key]: value })
}

/** « Encore 10 min » : une seule fois par tâche (ou par étape). */
export async function extendCountdown(d: AppDB, key: string, spentSec: number, nowMs: number) {
  await saveCountdown(d, key, { until: Math.round(spentSec) + EXTRA_MIN * 60, extraUsed: true, day: todayOf(nowMs) })
}

/* ------------------------------------------------------------------ */
/* Tâche du moment                                                     */
/* ------------------------------------------------------------------ */

export interface NowFlow {
  day: DayKey
  /** Passages mis de côté avec « Bloqué ». */
  blocked: string[]
  /** Tâche choisie à la main pour le bandeau. */
  pick?: string
  /** Tâche coupée par une autre obligation : à reprendre dès que possible. */
  cut?: string
}

export const emptyFlow = (day: DayKey): NowFlow => ({ day, blocked: [] })

export async function getFlow(d: AppDB, day: DayKey): Promise<NowFlow> {
  const f = await getMeta<NowFlow | null>(d, FLOW.now, null)
  return f && f.day === day && Array.isArray(f.blocked) ? f : emptyFlow(day)
}

export async function updateFlow(d: AppDB, day: DayKey, change: (f: NowFlow) => NowFlow) {
  await setMeta(d, FLOW.now, change(await getFlow(d, day)))
}

export type Waiting = Record<string, { until: number }>

export interface NowChoice {
  item?: DayItem
  reason: 'cut' | 'pick' | 'next'
  /** Il reste des tâches, mais toutes sont bloquées ou en attente. */
  stuck: boolean
}

/**
 * La tâche à faire maintenant, parmi celles à faire (dans l'ordre de la liste) :
 * la tâche coupée, puis celle choisie à la main, puis un créneau à heure fixe déjà commencé,
 * puis la première de la liste. Les tâches bloquées, en attente ou déjà en cours sont passées.
 */
export function pickNow(open: DayItem[], flow: NowFlow, waiting: Waiting, nowMs: number): NowChoice {
  const free = open.filter((i) => i.runningSince === undefined && !(waiting[i.id] && waiting[i.id].until > nowMs))
  const cut = free.find((i) => i.id === flow.cut)
  if (cut) return { item: cut, reason: 'cut', stuck: false }
  const pick = free.find((i) => i.id === flow.pick)
  if (pick) return { item: pick, reason: 'pick', stuck: false }
  const ok = free.filter((i) => !flow.blocked.includes(i.id))
  const due = ok.find((i) => {
    const s = slotState(i, nowMs)
    return s === 'now' || s === 'late'
  })
  const item = due ?? ok.find((i) => !isHHMM(i.time)) ?? ok[0]
  return { item, reason: 'next', stuck: !item && open.some((i) => i.runningSince === undefined) }
}

/** « Bloqué » : la tâche est mise de côté pour aujourd'hui et le bandeau passe à la suivante. */
export function blockEntry(d: AppDB, day: DayKey, entryId: string) {
  return updateFlow(d, day, (f) => ({
    ...f,
    blocked: f.blocked.includes(entryId) ? f.blocked : [...f.blocked, entryId],
    pick: f.pick === entryId ? undefined : f.pick,
    cut: f.cut === entryId ? undefined : f.cut,
  }))
}

/** Choisir soi-même la tâche du bandeau (elle n'est alors plus bloquée ni en attente). */
export async function pickEntry(d: AppDB, day: DayKey, entryId: string) {
  await updateFlow(d, day, (f) => ({ ...f, pick: entryId, blocked: f.blocked.filter((id) => id !== entryId) }))
  await clearWaiting(d, entryId)
}

/** « Je suis coupé » : le chrono est déjà en pause, la tâche reste en tête jusqu'à sa reprise. */
export function markCut(d: AppDB, day: DayKey, entryId: string) {
  return updateFlow(d, day, (f) => ({ ...f, cut: entryId, blocked: f.blocked.filter((id) => id !== entryId) }))
}

/* ------------------------------------------------------------------ */
/* En attente                                                          */
/* ------------------------------------------------------------------ */

export async function setWaiting(d: AppDB, entryId: string, untilMs: number) {
  const all = await getMeta<Waiting>(d, FLOW.waiting, {})
  await setMeta(d, FLOW.waiting, { ...all, [entryId]: { until: untilMs } })
}

export async function clearWaiting(d: AppDB, entryId: string) {
  const all = await getMeta<Waiting>(d, FLOW.waiting, {})
  if (!(entryId in all)) return
  const { [entryId]: _gone, ...rest } = all
  await setMeta(d, FLOW.waiting, rest)
}

/** Attentes arrivées à leur rappel. */
export function dueWaiting(waiting: Waiting, nowMs: number): string[] {
  return Object.entries(waiting)
    .filter(([, w]) => w.until <= nowMs)
    .map(([id]) => id)
}

/* ------------------------------------------------------------------ */
/* Détour                                                              */
/* ------------------------------------------------------------------ */

export interface Detour {
  entryId: string
  /** Étape qui était chronométrée : c'est elle qui repart au retour. */
  subtaskId?: string
  startAt: number
}

export const detourLeftSec = (detour: Detour, nowMs: number) => DETOUR_MIN * 60 - (nowMs - detour.startAt) / 1000

/** Détour : le chrono de la tâche s'arrête, ces 5 minutes ne lui sont pas comptées. */
export async function startDetour(d: AppDB, entryId: string, nowMs: number) {
  const running = (await d.sessions.where('running').equals(1).toArray()).find((s) => s.entryId === entryId)
  if (!running) return
  await pauseTimer(d, nowMs, entryId)
  await setMeta(d, FLOW.detour, { entryId, subtaskId: running.subtaskId, startAt: nowMs } satisfies Detour)
}

/** Fin du détour (« Je reviens » ou 5 minutes passées) : le chrono de la tâche repart là où il était. */
export async function endDetour(d: AppDB, nowMs: number): Promise<string | undefined> {
  const detour = await getMeta<Detour | null>(d, FLOW.detour, null)
  if (!detour) return undefined
  const entry = await d.entries.get(detour.entryId)
  if (entry?.status !== 'todo') {
    await setMeta(d, FLOW.detour, null)
    return undefined
  }
  await startTimer(d, detour.entryId, nowMs, detour.subtaskId)
  await onTimerStarted(d, detour.entryId, nowMs)
  return detour.entryId
}

/* ------------------------------------------------------------------ */
/* Au lancement d'un chrono                                            */
/* ------------------------------------------------------------------ */

/**
 * À appeler juste après le lancement d'un chrono : arme le compte à rebours,
 * et la tâche n'est plus ni coupée, ni choisie, ni bloquée, ni en attente.
 */
export async function onTimerStarted(d: AppDB, entryId: string, nowMs: number) {
  const item = await loadItem(d, entryId)
  if (!item || item.runningSince === undefined) return
  const day = todayOf(nowMs)
  const counted = countedOf(item, nowMs)
  const all = await getMeta<CountdownMap>(d, FLOW.countdown, {})
  const before = all[counted.key]
  const next = armed(before, counted.spentSec, counted.estimateMin, day)
  if (next && next !== before) await saveCountdown(d, counted.key, next)
  await clearWaiting(d, entryId)
  const flow = await getFlow(d, day)
  if (flow.cut === entryId || flow.pick === entryId || flow.blocked.includes(entryId)) {
    await setMeta(d, FLOW.now, {
      ...flow,
      cut: flow.cut === entryId ? undefined : flow.cut,
      pick: flow.pick === entryId ? undefined : flow.pick,
      blocked: flow.blocked.filter((id) => id !== entryId),
    })
  }
  // relancer un chrono, quel qu'il soit, met fin au détour
  if (await getMeta<Detour | null>(d, FLOW.detour, null)) await setMeta(d, FLOW.detour, null)
}

/* ------------------------------------------------------------------ */
/* Intention : « je fais quoi exactement ? »                           */
/* ------------------------------------------------------------------ */

export type Intents = Record<string, string>

export async function setIntent(d: AppDB, entryId: string, text: string) {
  const all = await getMeta<Intents>(d, FLOW.intent, {})
  const { [entryId]: _old, ...rest } = all
  const t = text.trim()
  // on ne garde que les dernières : la liste ne grossit pas
  const kept = Object.entries(t ? { ...rest, [entryId]: t } : rest).slice(-60)
  await setMeta(d, FLOW.intent, Object.fromEntries(kept))
}

/* ------------------------------------------------------------------ */
/* Notes « Plus tard » et questions à poser                            */
/* ------------------------------------------------------------------ */

export interface LaterNote {
  id: string
  text: string
  at: number
  /** Tâche pendant laquelle la note a été prise. */
  from?: string
  kind: 'note' | 'question'
}

export const getLater = (d: AppDB) => getMeta<LaterNote[]>(d, FLOW.later, [])

export async function addLater(d: AppDB, text: string, from: string | undefined, nowMs: number) {
  const t = text.trim()
  if (!t) return
  await setMeta(d, FLOW.later, [...(await getLater(d)), { id: newId(), text: t, at: nowMs, from, kind: 'note' } satisfies LaterNote])
}

export async function removeLater(d: AppDB, id: string) {
  await setMeta(d, FLOW.later, (await getLater(d)).filter((n) => n.id !== id))
}

export async function markQuestion(d: AppDB, id: string) {
  await setMeta(d, FLOW.later, (await getLater(d)).map((n) => (n.id === id ? { ...n, kind: 'question' as const } : n)))
}

/* ------------------------------------------------------------------ */
/* Ranger la journée                                                   */
/* ------------------------------------------------------------------ */

/** Ordre conseillé des éléments sans heure : les routines d'abord, puis les tâches de la plus courte à la plus longue. */
export function tidyOrder(items: Pick<DayItem, 'id' | 'kind' | 'estimateMin'>[]): string[] {
  const routines = items.filter((i) => i.kind === 'routine')
  const tasks = items.filter((i) => i.kind !== 'routine')
  const timed = tasks.filter((i) => i.estimateMin).sort((a, b) => a.estimateMin! - b.estimateMin!)
  const unknown = tasks.filter((i) => !i.estimateMin)
  return [...routines, ...timed, ...unknown].map((i) => i.id)
}

/** Renvoie un passage en fin de liste (« plus tard aujourd'hui »). */
export async function moveToEnd(d: AppDB, entryId: string) {
  const e = await d.entries.get(entryId)
  if (!e) return
  const same = await d.entries.where('date').equals(e.date).toArray()
  await d.entries.update(entryId, { position: same.reduce((m, x) => Math.max(m, x.position), 0) + 1000 })
}

/* ------------------------------------------------------------------ */
/* « On repart d'ici »                                                 */
/* ------------------------------------------------------------------ */

/** Temps qu'il reste à passer sur un élément : sa durée moins le temps déjà passé (15 min sans durée). */
export function remainingMin(item: DayItem, nowMs: number): number {
  if (!item.estimateMin) return SLICE_UNKNOWN_MIN
  return Math.max(1, Math.ceil(item.estimateMin - liveSpentSec(item, nowMs) / 60))
}

export interface Replan {
  /** Minutes disponibles d'ici la fin de journée. */
  freeMin: number
  fits: DayItem[]
  over: DayItem[]
  /** Minutes occupées par ce qui rentre. */
  usedMin: number
}

/** Ce qui rentre encore d'ici l'heure de fin, dans l'ordre de la liste ; le reste est à reporter. */
export function replan(open: DayItem[], nowMs: number, endMs: number): Replan {
  const freeMin = Math.max(0, Math.floor((endMs - nowMs) / 60_000))
  const out: Replan = { freeMin, fits: [], over: [], usedMin: 0 }
  for (const item of open) {
    const need = remainingMin(item, nowMs)
    if (out.usedMin + need <= freeMin) {
      out.fits.push(item)
      out.usedMin += need
    } else out.over.push(item)
  }
  return out
}
