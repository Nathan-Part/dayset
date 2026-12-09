import { type AppDB, newId } from '../db'
import { addDays, diffDays, todayOf } from './dates'
import { isPaused, isRoutineScheduledOn } from './routines'
import type { Category, DayKey, Entry, Frequency, Pause, Routine, RoutineStep, Session, Task } from './types'

/* ------------------------------------------------------------------ */
/* Identifiants déterministes : empêchent les doublons (RG-100/101)    */
/* ------------------------------------------------------------------ */

export const taskEntryId = (taskId: string, date: DayKey) => `t:${taskId}:${date}`
export const routineEntryId = (routineId: string, scheduledDate: DayKey, date: DayKey) =>
  `r:${routineId}:${scheduledDate}:${date}`

export function parseRoutineEntryId(id: string) {
  const [kind, routineId, scheduledDate, date] = id.split(':')
  if (kind !== 'r' || !routineId || !scheduledDate || !date) return null
  return { routineId, scheduledDate, date }
}

type Named = { name: string; estimateMin?: number; categoryId?: string; time?: string; slotMin?: number }

function snap(src?: Named) {
  return src
    ? {
        nameSnapshot: src.name,
        estimateMinSnapshot: src.estimateMin,
        categoryIdSnapshot: src.categoryId,
        timeSnapshot: src.time ?? null,
        slotMinSnapshot: src.slotMin ?? null,
      }
    : {}
}

/** Toutes les opérations multi-enregistrements passent par une transaction (RG-102). */
function tx<T>(d: AppDB, fn: () => Promise<T>): Promise<T> {
  return d.transaction('rw', d.tables, fn)
}

/* ------------------------------------------------------------------ */
/* Briques internes                                                    */
/* ------------------------------------------------------------------ */

async function nextPosition(d: AppDB, date: DayKey): Promise<number> {
  const entries = await d.entries.where('date').equals(date).toArray()
  return entries.reduce((m, e) => Math.max(m, e.position), 0) + 1000
}

/**
 * Place en tête de liste : une tâche qui arrive sur un jour passe avant tout ce qui n'a pas d'heure.
 * Les routines comptent aussi, même celles d'un jour à venir pas encore créées (elles prendront leur place habituelle).
 */
async function topPosition(d: AppDB, date: DayKey): Promise<number> {
  const entries = await d.entries.where('date').equals(date).toArray()
  const routines = await d.routines.toArray()
  const all = [...entries.map((e) => e.position), ...routines.map((r) => r.position)]
  return all.length ? Math.min(...all) - 1000 : 1000
}

/** Crée (ou rouvre) le passage d'une tâche sur un jour. */
async function ensureTaskEntry(d: AppDB, task: Task, date: DayKey): Promise<Entry> {
  const id = taskEntryId(task.id, date)
  const existing = await d.entries.get(id)
  if (existing) {
    if (existing.status !== 'todo') {
      await d.entries.update(id, {
        status: 'todo',
        movedTo: undefined,
        closedAt: undefined,
        doneAt: undefined,
      })
    }
    return (await d.entries.get(id))!
  }
  const entry: Entry = {
    id,
    kind: 'task',
    taskId: task.id,
    date,
    status: 'todo',
    position: await topPosition(d, date),
    unplanned: task.isUnplanned || undefined,
  }
  await d.entries.add(entry)
  return entry
}

/** Matérialise l'occurrence (virtuelle) d'une routine pour un jour. */
export async function ensureRoutineEntry(d: AppDB, routineId: string, date: DayKey): Promise<Entry | undefined> {
  const id = routineEntryId(routineId, date, date)
  const existing = await d.entries.get(id)
  if (existing) return existing
  const r = await d.routines.get(routineId)
  if (!r) return undefined
  const entry: Entry = {
    id,
    kind: 'routine',
    routineId,
    date,
    scheduledDate: date,
    status: 'todo',
    position: r.position,
  }
  await d.entries.add(entry)
  return entry
}

async function closeSession(d: AppDB, s: Session, nowMs: number) {
  const durationSec = Math.max(0, Math.round((nowMs - (s.startAt ?? nowMs)) / 1000))
  await d.sessions.update(s.id, { endAt: nowMs, durationSec, running: 0 })
}

/** Chronos en cours. Plusieurs tâches peuvent tourner en même temps, mais au plus un chrono par passage. */
function runningSessions(d: AppDB): Promise<Session[]> {
  return d.sessions.where('running').equals(1).toArray()
}

async function closeWhere(d: AppDB, nowMs: number, keep: (s: Session) => boolean) {
  for (const s of await runningSessions(d)) if (keep(s)) await closeSession(d, s, nowMs)
}

async function hasSessions(d: AppDB, entryId: string) {
  return (await d.sessions.where('entryId').equals(entryId).count()) > 0
}

/* ------------------------------------------------------------------ */
/* Tâches ponctuelles                                                  */
/* ------------------------------------------------------------------ */

export interface NewTask {
  name: string
  estimateMin?: number
  categoryId?: string
  dueDate?: DayKey
  time?: string
  /** Durée du créneau, pour une tâche créée avec des étapes. */
  slotMin?: number
  note?: string
  onSite?: boolean
  /** Jour prévu, ou « reserve » (RG-11). */
  plan: DayKey | 'reserve'
}

export function addTask(d: AppDB, input: NewTask, nowMs: number): Promise<string> {
  return tx(d, async () => {
    const today = todayOf(nowMs)
    const task: Task = {
      id: newId(),
      name: input.name.trim(),
      categoryId: input.categoryId,
      estimateMin: input.estimateMin,
      dueDate: input.dueDate,
      time: input.time || undefined,
      slotMin: input.time ? input.slotMin : undefined,
      note: input.note?.trim() || undefined,
      onSite: input.onSite || undefined,
      status: 'todo',
      needsReview: false,
      isUnplanned: false,
      createdAt: nowMs,
    }
    if (input.plan === 'reserve') task.reserveSince = today
    await d.tasks.add(task)
    if (input.plan !== 'reserve') await ensureTaskEntry(d, task, input.plan)
    return task.id
  })
}

export type TaskChanges = Partial<
  Pick<Task, 'name' | 'categoryId' | 'estimateMin' | 'dueDate' | 'note' | 'time' | 'onSite' | 'slotMin'>
>

export async function updateTask(d: AppDB, taskId: string, changes: TaskChanges) {
  await d.tasks.update(taskId, changes)
}

/**
 * Emploi du temps : place une tâche existante sur un jour, à une heure.
 * `estimateMin` (durée déduite de « de… à… ») remplace la durée ; `null` la retire ; absent, elle est gardée.
 * Une tâche découpée garde toujours la somme de ses étapes.
 */
export function scheduleTask(
  d: AppDB,
  taskId: string,
  input: { day: DayKey; time: string; estimateMin?: number | null },
  nowMs: number,
): Promise<void> {
  return tx(d, async () => {
    const task = await d.tasks.get(taskId)
    if (!task || task.status !== 'todo') return
    const open = await d.entries.where('[taskId+status]').equals([taskId, 'todo']).first()
    if (open?.date !== input.day) await planTask(d, taskId, input.day, nowMs)
    const hasSteps = (await d.subtasks.where('taskId').equals(taskId).count()) > 0
    // tâche découpée : sa durée reste la somme des étapes, « de… à… » règle seulement la durée du créneau
    const length = input.estimateMin === undefined ? {} : hasSteps ? { slotMin: input.estimateMin ?? undefined } : { estimateMin: input.estimateMin ?? undefined, slotMin: undefined }
    await d.tasks.update(taskId, { time: input.time, ...length })
  })
}

/** Enregistre après coup une tâche non prévue déjà faite (RG-17). */
export function addUnplanned(
  d: AppDB,
  input: { name: string; durationMin: number; categoryId?: string; startAt?: number; endAt?: number; day?: DayKey },
  nowMs: number,
): Promise<string> {
  return tx(d, async () => {
    // avec des heures précises, l'imprévu est rangé sur le jour où il a eu lieu
    const today = input.day ?? todayOf(input.startAt ?? nowMs)
    const task: Task = {
      id: newId(),
      name: input.name.trim(),
      categoryId: input.categoryId,
      status: 'done',
      needsReview: false,
      isUnplanned: true,
      doneDate: today,
      createdAt: nowMs,
      doneAt: nowMs,
    }
    await d.tasks.add(task)
    const entryId = taskEntryId(task.id, today)
    await d.entries.add({
      id: entryId,
      kind: 'task',
      taskId: task.id,
      date: today,
      status: 'done',
      position: await nextPosition(d, today),
      unplanned: true,
      doneAt: nowMs,
      closedAt: nowMs,
      ...snap(task),
    })
    if (input.durationMin > 0) {
      await d.sessions.add({
        id: newId(),
        entryId,
        date: today,
        startAt: input.startAt,
        endAt: input.endAt,
        durationSec: Math.round(input.durationMin * 60),
        source: 'manual',
        running: 0,
      })
    }
    return task.id
  })
}

/**
 * Termine un passage. Une tâche cochée est « faite aujourd'hui », d'où qu'on la coche (RG-14).
 */
export function completeEntry(d: AppDB, entryId: string, nowMs: number): Promise<void> {
  return tx(d, async () => {
    const today = todayOf(nowMs)
    const entry = await d.entries.get(entryId)
    if (!entry || entry.status !== 'todo') return

    await closeWhere(d, nowMs, (s) => s.entryId === entryId) // RG-64 : seul le chrono de ce passage s'arrête

    if (entry.kind === 'routine') {
      const r = await d.routines.get(entry.routineId!)
      await d.entries.update(entry.id, {
        status: 'done',
        doneAt: nowMs,
        closedAt: nowMs,
        ...snap(r),
        ...(r?.steps?.length ? { stepsDone: r.steps.map((x) => x.id) } : {}),
      })
      return
    }

    const task = await d.tasks.get(entry.taskId!)
    if (!task) return
    let target = entry
    if (entry.date > today) {
      // prévue un jour futur : le jour réel est aujourd'hui, sans trace sur le jour futur
      await d.entries.delete(entry.id)
      target = await ensureTaskEntry(d, task, today)
    }
    await d.entries.update(target.id, {
      status: 'done',
      doneAt: nowMs,
      closedAt: nowMs,
      movedTo: undefined,
      ...snap(task),
    })
    // le jour « fait » est celui du passage : un chrono resté ouvert après le changement de jour
    // garde la tâche sur sa journée de départ
    await d.tasks.update(task.id, {
      status: 'done',
      doneDate: target.date,
      doneAt: nowMs,
      needsReview: false,
      reserveSince: undefined,
    })
    await d.subtasks
      .where('taskId')
      .equals(task.id)
      .filter((s) => s.status === 'todo')
      .modify({ status: 'done', doneDate: target.date, doneAt: nowMs, withTask: true })
  })
}

/** Coche une tâche, qu'elle soit planifiée ou en réserve. */
export function completeTask(d: AppDB, taskId: string, nowMs: number): Promise<void> {
  return tx(d, async () => {
    const task = await d.tasks.get(taskId)
    if (!task || task.status !== 'todo') return
    const open = await d.entries.where('[taskId+status]').equals([taskId, 'todo']).first()
    const entry = open ?? (await ensureTaskEntry(d, task, todayOf(nowMs)))
    await completeEntry(d, entry.id, nowMs)
  })
}

/** Rouvre un passage terminé (RG-15). */
export function reopenEntry(d: AppDB, entryId: string, nowMs: number): Promise<void> {
  return tx(d, async () => {
    const today = todayOf(nowMs)
    const e = await d.entries.get(entryId)
    if (!e || e.status !== 'done') return
    // le temps saisi à la main (« de… à… », durée) est retiré : il sera redemandé à la prochaine validation.
    // Le temps du chrono, lui, est du vrai travail : on le garde.
    await d.sessions
      .where('entryId')
      .equals(e.id)
      .filter((s) => s.source !== 'timer')
      .delete()
    if (e.kind === 'routine') {
      const r = await d.routines.get(e.routineId!)
      await d.entries.update(e.id, {
        status: e.date >= today ? 'todo' : r?.optional ? 'skipped' : 'not_done',
        doneAt: undefined,
        closedAt: e.date >= today ? undefined : nowMs,
      })
      return
    }
    const task = await d.tasks.get(e.taskId!)
    if (!task) return
    // ancienne trace d'un « fait » (tâche rouverte depuis, ou refaite un autre jour) :
    // on corrige seulement l'historique de ce jour-là, la tâche elle-même ne change pas
    if (task.status !== 'done' || task.doneDate !== e.date) {
      await d.entries.update(e.id, { status: 'not_done', doneAt: undefined, closedAt: nowMs })
      return
    }
    // les étapes cochées seulement parce que la tâche entière l'était redeviennent à faire
    await d.subtasks
      .where('taskId')
      .equals(task.id)
      .filter((s) => !!s.withTask)
      .modify({ status: 'todo', doneDate: undefined, doneAt: undefined, withTask: undefined })
    if (e.date === today) {
      await d.entries.update(e.id, { status: 'todo', doneAt: undefined, closedAt: undefined })
      await d.tasks.update(task.id, { status: 'todo', doneDate: undefined, doneAt: undefined })
    } else {
      // rouverte plus tard : retour en réserve, l'historique du jour d'origine est conservé
      await d.tasks.update(task.id, {
        status: 'todo',
        doneDate: undefined,
        doneAt: undefined,
        reserveSince: today,
        needsReview: false,
      })
    }
  })
}

/** Correction d'un jour passé : « fait ce jour-là » (RG-83). */
export function markDoneOnDay(d: AppDB, entryId: string, nowMs: number): Promise<void> {
  return tx(d, async () => {
    const e = await d.entries.get(entryId)
    if (!e || (e.status !== 'not_done' && e.status !== 'todo')) return
    if (e.kind === 'routine') {
      const r = await d.routines.get(e.routineId!)
      await d.entries.update(e.id, {
        status: 'done',
        doneAt: nowMs,
        closedAt: nowMs,
        ...snap(r),
        ...(r?.steps?.length ? { stepsDone: r.steps.map((x) => x.id) } : {}),
      })
      return
    }
    const task = await d.tasks.get(e.taskId!)
    // une tâche déjà faite (un autre jour) ou supprimée ne se « refait » pas dans le passé
    if (!task || task.status !== 'todo') return
    // la tâche n'est plus à faire : on retire ses passages ouverts
    const open = await d.entries.where('[taskId+status]').equals([task.id, 'todo']).toArray()
    for (const o of open) {
      if (o.id === e.id) continue
      // le temps déjà passé sur un passage ouvert n'est pas perdu : il suit la tâche sur le jour où elle est faite
      await closeWhere(d, nowMs, (s) => s.entryId === o.id)
      await d.sessions.where('entryId').equals(o.id).modify({ entryId: e.id, date: e.date })
      await d.entries.delete(o.id)
    }
    await d.entries.update(e.id, { status: 'done', doneAt: nowMs, closedAt: nowMs, ...snap(task) })
    await d.subtasks
      .where('taskId')
      .equals(task.id)
      .filter((s) => s.status === 'todo')
      .modify({ status: 'done', doneDate: e.date, doneAt: nowMs, withTask: true })
    await d.tasks.update(task.id, {
      status: 'done',
      doneDate: e.date,
      doneAt: nowMs,
      needsReview: false,
      reserveSince: undefined,
    })
  })
}

/** Décale un instant d'un nombre de jours en gardant la même heure locale. */
function shiftDays(ms: number, days: number): number {
  const d = new Date(ms)
  d.setDate(d.getDate() + days)
  return d.getTime()
}

/**
 * Tâche faite, notée sur le mauvais jour : on la déplace (avec ses heures) sur un autre jour passé ou aujourd'hui.
 * Retourne l'identifiant du passage sur le nouveau jour.
 */
export function moveDoneTask(d: AppDB, entryId: string, target: DayKey, nowMs: number): Promise<string | undefined> {
  return tx(d, async () => {
    const today = todayOf(nowMs)
    const e = await d.entries.get(entryId)
    if (!e || e.kind !== 'task' || e.status !== 'done' || target > today) return undefined
    if (target === e.date) return e.id
    const task = await d.tasks.get(e.taskId!)
    if (!task) return undefined
    const shift = diffDays(target, e.date)
    const newId_ = taskEntryId(task.id, target)
    const existing = await d.entries.get(newId_)
    // ancienne trace d'un « fait » (tâche rouverte ou refaite depuis) : elle ne se déplace pas
    if (task.status !== 'done' || task.doneDate !== e.date) return undefined
    const moved = {
      status: 'done' as const,
      movedTo: undefined,
      unplanned: e.unplanned,
      doneAt: e.doneAt,
      closedAt: e.closedAt,
      nameSnapshot: e.nameSnapshot,
      estimateMinSnapshot: e.estimateMinSnapshot,
      categoryIdSnapshot: e.categoryIdSnapshot,
      timeSnapshot: e.timeSnapshot,
      slotMinSnapshot: e.slotMinSnapshot,
    }
    if (existing) await d.entries.update(newId_, moved)
    else await d.entries.add({ id: newId_, kind: 'task', taskId: task.id, date: target, position: await nextPosition(d, target), ...moved })
    const sessions = await d.sessions.where('entryId').equals(e.id).toArray()
    for (const s of sessions) {
      await d.sessions.update(s.id, {
        entryId: newId_,
        date: target,
        startAt: s.startAt !== undefined ? shiftDays(s.startAt, shift) : undefined,
        endAt: s.endAt !== undefined ? shiftDays(s.endAt, shift) : undefined,
      })
    }
    await d.entries.delete(e.id)
    await d.subtasks
      .where('taskId')
      .equals(task.id)
      .filter((st) => st.status === 'done' && st.doneDate === e.date)
      .modify({ doneDate: target })
    await d.tasks.update(task.id, { doneDate: target })
    return newId_
  })
}

/**
 * Report manuel d'un passage (RG-13 pour les tâches, RG-35 pour les routines).
 */
export function postponeEntry(
  d: AppDB,
  entryId: string,
  target: DayKey | 'reserve',
  nowMs: number,
): Promise<void> {
  return tx(d, async () => {
    const today = todayOf(nowMs)
    const entry = await d.entries.get(entryId)
    if (!entry || entry.status !== 'todo') return
    if (target !== 'reserve' && target < today) throw new Error('Impossible de planifier dans le passé')
    if (target === entry.date) return

    if (entry.kind === 'task') {
      const task = await d.tasks.get(entry.taskId!)
      if (!task || task.status !== 'todo') return
      if (entry.date > today) {
        // simple changement de date, sans trace sur le jour futur
        await d.entries.delete(entry.id)
        await d.entries
          .where('taskId')
          .equals(task.id)
          .filter((e) => e.status === 'postponed' && e.movedTo === entry.date)
          .modify({ movedTo: target })
      } else {
        await d.entries.update(entry.id, {
          status: 'postponed',
          movedTo: target,
          closedAt: nowMs,
          ...snap(task),
        })
      }
      if (target === 'reserve') {
        await d.tasks.update(task.id, { reserveSince: today, needsReview: false })
      } else {
        await ensureTaskEntry(d, task, target)
        await d.tasks.update(task.id, { reserveSince: undefined, needsReview: false })
      }
      return
    }

    // routine : on ne va jamais en réserve, et jamais vers un jour qui a déjà son occurrence
    if (target === 'reserve') throw new Error('Une routine ne va pas en réserve')
    const routine = await d.routines.get(entry.routineId!)
    if (!routine) return
    const pauses = await d.pauses.toArray()
    const occupied =
      (await d.entries
        .where('routineId')
        .equals(routine.id)
        .filter((e) => e.date === target && e.status !== 'postponed')
        .count()) > 0 ||
      (isRoutineScheduledOn(routine, target) && !isPaused(pauses, routine.id, target))
    if (occupied) throw new Error('Cette routine a déjà une occurrence ce jour-là')

    await d.entries.update(entry.id, { status: 'postponed', movedTo: target, closedAt: nowMs, ...snap(routine) })
    const scheduledDate = entry.scheduledDate ?? entry.date
    const id = routineEntryId(routine.id, scheduledDate, target)
    const existing = await d.entries.get(id)
    if (existing) {
      await d.entries.update(id, { status: 'todo', movedTo: undefined, closedAt: undefined })
    } else {
      await d.entries.add({
        id,
        kind: 'routine',
        routineId: routine.id,
        date: target,
        scheduledDate,
        status: 'todo',
        position: routine.position,
      })
    }
  })
}

/** Replanifie une tâche (en réserve ou déjà planifiée) sur un jour, ou la renvoie en réserve. */
export function planTask(d: AppDB, taskId: string, target: DayKey | 'reserve', nowMs: number): Promise<void> {
  return tx(d, async () => {
    const today = todayOf(nowMs)
    const open = await d.entries.where('[taskId+status]').equals([taskId, 'todo']).first()
    if (open) return postponeEntry(d, open.id, target, nowMs)
    const task = await d.tasks.get(taskId)
    if (!task || task.status !== 'todo') return
    if (target === 'reserve') {
      await d.tasks.update(taskId, { needsReview: false, reserveSince: task.reserveSince ?? today })
      return
    }
    if (target < today) throw new Error('Impossible de planifier dans le passé')
    await ensureTaskEntry(d, task, target)
    await d.tasks.update(taskId, { needsReview: false, reserveSince: undefined })
  })
}

/** Saute une occurrence de routine (RG-36). */
export function skipEntry(d: AppDB, entryId: string, nowMs: number): Promise<void> {
  return tx(d, async () => {
    let entry = await d.entries.get(entryId)
    if (!entry) {
      const p = parseRoutineEntryId(entryId)
      if (p) entry = await ensureRoutineEntry(d, p.routineId, p.date)
    }
    if (!entry || entry.kind !== 'routine' || entry.status !== 'todo') return
    const r = await d.routines.get(entry.routineId!)
    await d.entries.update(entry.id, { status: 'skipped', closedAt: nowMs, ...snap(r) })
  })
}

/** Annule le saut d'une occurrence : à faire si le jour n'est pas passé, sinon « non faite ». */
export function unskipEntry(d: AppDB, entryId: string, nowMs: number): Promise<void> {
  return tx(d, async () => {
    const e = await d.entries.get(entryId)
    if (!e || e.status !== 'skipped') return
    const today = todayOf(nowMs)
    await d.entries.update(e.id, e.date >= today ? { status: 'todo', closedAt: undefined } : { status: 'not_done', closedAt: nowMs })
  })
}

export interface TaskSnapshot {
  task: Task
  entries: Entry[]
  sessions: Session[]
  subtasks: import('./types').Subtask[]
}

/** Copie complète d'une tâche, pour pouvoir annuler sa suppression. */
export async function snapshotTask(d: AppDB, taskId: string): Promise<TaskSnapshot | null> {
  const task = await d.tasks.get(taskId)
  if (!task) return null
  const entries = await d.entries.where('taskId').equals(taskId).toArray()
  const sessions = entries.length ? await d.sessions.where('entryId').anyOf(entries.map((e) => e.id)).toArray() : []
  const subtasks = await d.subtasks.where('taskId').equals(taskId).toArray()
  return { task, entries, sessions, subtasks }
}

export function restoreTask(d: AppDB, snap: TaskSnapshot): Promise<void> {
  return tx(d, async () => {
    await d.tasks.put(snap.task)
    await d.entries.bulkPut(snap.entries)
    await d.sessions.bulkPut(snap.sessions.map((s) => ({ ...s, running: 0 as const })))
    await d.subtasks.bulkPut(snap.subtasks)
  })
}

/** Récupère une tâche supprimée dont l'historique avait été gardé : elle revient à faire. */
export function undeleteTask(d: AppDB, taskId: string, nowMs: number): Promise<void> {
  return tx(d, async () => {
    const today = todayOf(nowMs)
    const task = await d.tasks.get(taskId)
    if (!task || task.status !== 'deleted') return
    const deleted = (await d.entries.where('taskId').equals(taskId).toArray())
      .filter((e) => e.status === 'deleted')
      .sort((a, b) => b.date.localeCompare(a.date))
    const current = deleted.find((e) => e.date >= today)
    for (const e of deleted) {
      if (e === current) await d.entries.update(e.id, { status: 'todo', closedAt: undefined })
      else await d.entries.update(e.id, { status: 'not_done' })
    }
    await d.tasks.update(taskId, {
      status: 'todo',
      deletedAt: undefined,
      needsReview: false,
      reserveSince: current ? undefined : today,
    })
  })
}

/** Supprime une tâche et tout ce qui la concerne (passages, temps, étapes). Annulable via snapshotTask/restoreTask. */
export function deleteTask(d: AppDB, taskId: string, nowMs: number): Promise<void> {
  return tx(d, async () => {
    const entries = await d.entries.where('taskId').equals(taskId).toArray()
    await closeWhere(d, nowMs, (s) => entries.some((e) => e.id === s.entryId))
    if (entries.length) await d.sessions.where('entryId').anyOf(entries.map((e) => e.id)).delete()
    await d.entries.where('taskId').equals(taskId).delete()
    await d.subtasks.where('taskId').equals(taskId).delete()
    await d.tasks.delete(taskId)
  })
}

/* ------------------------------------------------------------------ */
/* Ordre manuel                                                        */
/* ------------------------------------------------------------------ */

export function reorderDay(d: AppDB, date: DayKey, orderedIds: string[]): Promise<void> {
  return tx(d, async () => {
    let pos = 1000
    for (const id of orderedIds) {
      let e = await d.entries.get(id)
      if (!e) {
        const p = parseRoutineEntryId(id)
        if (p) e = await ensureRoutineEntry(d, p.routineId, p.date)
      }
      if (!e || e.date !== date) continue
      await d.entries.update(e.id, { position: pos })
      // une routine garde d'un jour à l'autre la place donnée en dernier (RG-41)
      if (e.kind === 'routine' && e.status === 'todo') await d.routines.update(e.routineId!, { position: pos })
      pos += 1000
    }
  })
}

/** Ordre manuel des tâches de la réserve. */
export function reorderReserve(d: AppDB, orderedTaskIds: string[]): Promise<void> {
  return tx(d, async () => {
    let pos = 1000
    for (const id of orderedTaskIds) {
      await d.tasks.update(id, { reservePosition: pos })
      pos += 1000
    }
  })
}

/* ------------------------------------------------------------------ */
/* Chrono et temps réel                                                */
/* ------------------------------------------------------------------ */

/**
 * Lance le chrono. Par défaut, les autres chronos se mettent en pause (RG-61) ;
 * avec `alongside`, ils continuent : deux tâches faites en même temps gardent chacune leurs vraies heures.
 * Sur une tâche découpée, le chrono porte sur une sous-tâche : la première à faire par défaut (RG-53).
 * Sur un même passage, il n'y a jamais qu'un chrono : passer à une autre étape arrête la précédente.
 */
export function startTimer(
  d: AppDB,
  entryId: string,
  nowMs: number,
  subtaskId?: string,
  opts: { alongside?: boolean } = {},
): Promise<void> {
  return tx(d, async () => {
    const e = await d.entries.get(entryId)
    if (!e || e.status !== 'todo') return
    let sub = subtaskId
    if (!sub && e.taskId) {
      const subs = (await d.subtasks.where('taskId').equals(e.taskId).toArray())
        .filter((s) => s.status === 'todo')
        .sort((a, b) => a.position - b.position)
      sub = subs[0]?.id
    }
    if (!sub && e.routineId) {
      // routine découpée : la première étape pas encore cochée
      const r = await d.routines.get(e.routineId)
      const done = new Set(e.stepsDone ?? [])
      sub = r?.steps?.find((x) => !done.has(x.id))?.id
    }
    const running = await runningSessions(d)
    if (running.some((s) => s.entryId === entryId && s.subtaskId === sub)) return
    for (const s of running) {
      if (s.entryId === entryId || !opts.alongside) await closeSession(d, s, nowMs)
    }
    await d.sessions.add({
      id: newId(),
      entryId,
      subtaskId: sub,
      date: e.date,
      startAt: nowMs,
      durationSec: 0,
      source: 'timer',
      running: 1,
    })
  })
}

/** Met en pause le chrono d'un passage, ou tous les chronos sans passage indiqué : la session se termine (RG-62). */
export function pauseTimer(d: AppDB, nowMs: number, entryId?: string): Promise<void> {
  return tx(d, async () => {
    await closeWhere(d, nowMs, (s) => entryId === undefined || s.entryId === entryId)
  })
}

/** Chrono oublié : on l'arrête à l'heure indiquée (RG-67). Sans session indiquée : tous les chronos en cours. */
export function stopTimerAt(d: AppDB, endMs: number, sessionId?: string): Promise<void> {
  return tx(d, async () => {
    for (const s of await runningSessions(d)) {
      if (sessionId === undefined || s.id === sessionId) await closeSession(d, s, Math.max(s.startAt ?? endMs, endMs))
    }
  })
}

export function addSession(
  d: AppDB,
  entryId: string,
  input: { durationSec: number; startAt?: number; endAt?: number; subtaskId?: string },
  source: 'manual' | 'quick',
): Promise<void> {
  return tx(d, async () => {
    const e = await d.entries.get(entryId)
    if (!e) return
    await d.sessions.add({
      id: newId(),
      entryId,
      subtaskId: input.subtaskId,
      date: e.date,
      startAt: input.startAt,
      endAt: input.endAt,
      durationSec: Math.max(0, Math.round(input.durationSec)),
      source,
      running: 0,
    })
  })
}

/**
 * Rattrapage unique : des tâches rouvertes avant la correction gardaient le temps saisi en les cochant.
 * On retire ce temps (saisi à la main avec des heures) des tâches encore à faire.
 */
export function cleanupReopenedTimes(d: AppDB): Promise<void> {
  return tx(d, async () => {
    if (await d.meta.get('fixReopenedTimes')) return
    const todo = new Set((await d.entries.where('status').equals('todo').toArray()).map((e) => e.id))
    await d.sessions
      .filter((s) => s.source !== 'timer' && s.running === 0 && s.startAt !== undefined && todo.has(s.entryId))
      .delete()
    await d.meta.put({ key: 'fixReopenedTimes', value: true })
  })
}

/**
 * Rattrapage unique : avant que l'app ne demande les heures de chaque étape, une tâche découpée pouvait
 * être finie avec une seule étape horodatée. Les autres étapes faites reçoivent le même créneau
 * (« faites en même temps »), sans durée pour ne pas compter le temps deux fois.
 */
export function backfillStepTimes(d: AppDB): Promise<void> {
  return tx(d, async () => {
    if (await d.meta.get('fixStepTimes')) return
    const done = (await d.entries.where('status').equals('done').toArray()).filter((e) => e.taskId)
    for (const e of done) {
      const subs = (await d.subtasks.where('taskId').equals(e.taskId!).toArray()).filter((x) => x.status === 'done')
      if (subs.length < 2) continue
      const sessions = await d.sessions.where('entryId').equals(e.id).toArray()
      const stepIds = new Set(subs.map((x) => x.id))
      const timed = sessions
        .filter((x) => x.subtaskId && stepIds.has(x.subtaskId) && x.startAt !== undefined && x.running === 0)
        .sort((a, b) => (b.endAt ?? 0) - (a.endAt ?? 0))
      if (timed.length === 0) continue
      const ref = timed[0]
      const has = new Set(sessions.map((x) => x.subtaskId))
      for (const st of subs) {
        if (has.has(st.id)) continue
        await d.sessions.add({
          id: newId(),
          entryId: e.id,
          subtaskId: st.id,
          date: e.date,
          startAt: ref.startAt,
          endAt: ref.endAt ?? ref.startAt! + ref.durationSec * 1000,
          durationSec: 0,
          source: 'quick',
          running: 0,
        })
      }
    }
    await d.meta.put({ key: 'fixStepTimes', value: true })
  })
}

export async function updateSession(d: AppDB, id: string, changes: Partial<Pick<Session, 'durationSec' | 'startAt' | 'endAt'>>) {
  await d.sessions.update(id, changes)
}

export async function deleteSession(d: AppDB, id: string) {
  await d.sessions.delete(id)
}

/* ------------------------------------------------------------------ */
/* Sous-tâches (RG-50 à RG-55)                                         */
/* ------------------------------------------------------------------ */

/** La durée d'une tâche découpée est la somme de celles de ses sous-tâches (RG-52). */
async function syncTaskEstimate(d: AppDB, taskId: string) {
  const subs = await d.subtasks.where('taskId').equals(taskId).toArray()
  if (subs.length === 0) return
  const withEstimate = subs.filter((s) => s.estimateMin)
  await d.tasks.update(taskId, {
    estimateMin: withEstimate.length ? withEstimate.reduce((n, s) => n + (s.estimateMin ?? 0), 0) : undefined,
  })
}

export function addSubtask(
  d: AppDB,
  taskId: string,
  input: { name: string; estimateMin?: number },
  nowMs = Date.now(),
): Promise<string> {
  return tx(d, async () => {
    const subs = await d.subtasks.where('taskId').equals(taskId).toArray()
    const id = newId()
    await d.subtasks.add({
      id,
      taskId,
      name: input.name.trim(),
      estimateMin: input.estimateMin,
      status: 'todo',
      position: subs.reduce((m, s) => Math.max(m, s.position), 0) + 1000,
    })
    await syncTaskEstimate(d, taskId)
    // une sous-tâche ajoutée à une tâche faite la rouvre
    const task = await d.tasks.get(taskId)
    if (task?.status === 'done') {
      // les étapes déjà faites le restent : seule la nouvelle est à faire
      await d.subtasks
        .where('taskId')
        .equals(taskId)
        .filter((s) => !!s.withTask)
        .modify({ withTask: undefined })
      const done = (await d.entries.where('taskId').equals(taskId).toArray()).find((e) => e.status === 'done' && e.date === task.doneDate)
      if (done) await reopenEntry(d, done.id, nowMs)
    }
    return id
  })
}

export function updateSubtask(d: AppDB, id: string, changes: { name?: string; estimateMin?: number }): Promise<void> {
  return tx(d, async () => {
    const sub = await d.subtasks.get(id)
    if (!sub) return
    await d.subtasks.update(id, changes)
    await syncTaskEstimate(d, sub.taskId)
  })
}

/** Ordre des étapes d'une tâche. */
export function reorderSubtasks(d: AppDB, orderedIds: string[]): Promise<void> {
  return tx(d, async () => {
    let pos = 1000
    for (const id of orderedIds) {
      await d.subtasks.update(id, { position: pos })
      pos += 1000
    }
  })
}

/** Le temps déjà passé sur une sous-tâche supprimée reste compté sur la tâche. */
export function deleteSubtask(d: AppDB, id: string, nowMs: number): Promise<void> {
  return tx(d, async () => {
    const sub = await d.subtasks.get(id)
    if (!sub) return
    await closeWhere(d, nowMs, (s) => s.subtaskId === id)
    await d.subtasks.delete(id)
    const left = await d.subtasks.where('taskId').equals(sub.taskId).count()
    if (left > 0) await syncTaskEstimate(d, sub.taskId)
    else {
      // plus d'étapes : la durée du créneau redevient la durée de la tâche
      const t = await d.tasks.get(sub.taskId)
      if (t?.slotMin !== undefined) await d.tasks.update(t.id, { estimateMin: t.slotMin, slotMin: undefined })
    }
  })
}

/**
 * Coche ou décoche une sous-tâche. La dernière cochée termine la tâche (RG-54).
 * Retourne true si la tâche vient d'être terminée.
 */
export function toggleSubtask(d: AppDB, id: string, nowMs: number): Promise<boolean> {
  return tx(d, async () => {
    const today = todayOf(nowMs)
    const sub = await d.subtasks.get(id)
    if (!sub) return false
    if (sub.status === 'todo') {
      await closeWhere(d, nowMs, (s) => s.subtaskId === id)
      await d.subtasks.update(id, { status: 'done', doneDate: today, doneAt: nowMs })
      const subs = await d.subtasks.where('taskId').equals(sub.taskId).toArray()
      if (subs.every((s) => s.status === 'done')) {
        const task = await d.tasks.get(sub.taskId)
        if (task?.status === 'todo') {
          await completeTask(d, sub.taskId, nowMs)
          return true
        }
      }
      return false
    }
    await d.subtasks.update(id, { status: 'todo', doneDate: undefined, doneAt: undefined, withTask: undefined })
    const task = await d.tasks.get(sub.taskId)
    if (task?.status === 'done') {
      // seule cette étape redevient à faire : les autres restent faites
      await d.subtasks
        .where('taskId')
        .equals(sub.taskId)
        .filter((s) => !!s.withTask)
        .modify({ withTask: undefined })
      const done = (await d.entries.where('taskId').equals(sub.taskId).toArray()).find((e) => e.status === 'done' && e.date === task.doneDate)
      if (done) await reopenEntry(d, done.id, nowMs)
    }
    return false
  })
}

/**
 * Coche ou décoche une étape d'une occurrence de routine. La dernière cochée termine l'occurrence.
 * Retourne true si l'occurrence vient d'être terminée.
 */
export function toggleRoutineStep(d: AppDB, entryId: string, stepId: string, nowMs: number): Promise<boolean> {
  return tx(d, async () => {
    let e = await d.entries.get(entryId)
    if (!e) {
      const p = parseRoutineEntryId(entryId)
      if (p) e = await ensureRoutineEntry(d, p.routineId, p.date)
    }
    if (!e || e.kind !== 'routine') return false
    const r = await d.routines.get(e.routineId!)
    const steps = r?.steps ?? []
    const done = new Set((e.stepsDone ?? []).filter((id) => steps.some((x) => x.id === id)))
    if (!done.has(stepId)) {
      if (e.status !== 'todo') return false
      const entryId = e.id
      await closeWhere(d, nowMs, (s) => s.entryId === entryId && s.subtaskId === stepId)
      done.add(stepId)
      await d.entries.update(e.id, { stepsDone: [...done] })
      if (steps.length > 0 && steps.every((x) => done.has(x.id))) {
        await completeEntry(d, e.id, nowMs)
        return true
      }
      return false
    }
    done.delete(stepId)
    await d.entries.update(e.id, { stepsDone: [...done] })
    if (e.status === 'done') await reopenEntry(d, e.id, nowMs)
    return false
  })
}

/** Coche une étape d'un passage, qu'il s'agisse d'une sous-tâche de tâche ou d'une étape de routine. */
export async function toggleItemStep(
  d: AppDB,
  item: { id: string; kind: 'task' | 'routine' },
  stepId: string,
  nowMs: number,
): Promise<boolean> {
  return item.kind === 'routine' ? toggleRoutineStep(d, item.id, stepId, nowMs) : toggleSubtask(d, stepId, nowMs)
}

/* ------------------------------------------------------------------ */
/* Routines                                                            */
/* ------------------------------------------------------------------ */

export interface RoutineInput {
  name: string
  frequency: Frequency
  startDate?: DayKey
  endDate?: DayKey
  estimateMin?: number
  categoryId?: string
  note?: string
  time?: string
  slotMin?: number
  optional?: boolean
  onSite?: boolean
  steps?: RoutineStep[]
}

/** Étapes nettoyées ; avec des durées, celle de la routine en est la somme (comme pour une tâche). */
function normalizeSteps<T extends { steps?: RoutineStep[]; estimateMin?: number }>(input: T): T {
  if (!('steps' in input)) return input
  const steps = (input.steps ?? [])
    .map((x) => ({ ...x, name: x.name.trim() }))
    .filter((x) => x.name.length > 0)
  const withEstimate = steps.filter((x) => x.estimateMin)
  return {
    ...input,
    steps: steps.length ? steps : undefined,
    ...(withEstimate.length ? { estimateMin: withEstimate.reduce((n, x) => n + (x.estimateMin ?? 0), 0) } : {}),
  }
}

/**
 * Génère les occurrences des routines pour les jours de `from` à `to`.
 * Les jours passés (absence) reçoivent directement l'issue « non faite ».
 * Une occurrence n'est créée que s'il n'existe aucun passage pour (routine, date d'origine).
 */
export async function generateOccurrences(
  d: AppDB,
  from: DayKey,
  to: DayKey,
  today: DayKey,
  nowMs: number,
): Promise<void> {
  const routines = await d.routines.toArray()
  const pauses = await d.pauses.toArray()
  for (let day = from; day <= to; day = addDays(day, 1)) {
    for (const r of routines) {
      if (!isRoutineScheduledOn(r, day) || isPaused(pauses, r.id, day)) continue
      const already = await d.entries.where('[routineId+scheduledDate]').equals([r.id, day]).count()
      if (already > 0) continue
      const past = day < today
      await d.entries.add({
        id: routineEntryId(r.id, day, day),
        kind: 'routine',
        routineId: r.id,
        date: day,
        scheduledDate: day,
        // facultative : un jour manqué reste neutre
        status: past ? (r.optional ? 'skipped' : 'not_done') : 'todo',
        position: r.position,
        ...(past ? { closedAt: nowMs, ...snap(r) } : {}),
      })
    }
  }
}

export function createRoutine(d: AppDB, raw: RoutineInput, nowMs: number): Promise<string> {
  const input = normalizeSteps(raw)
  return tx(d, async () => {
    const today = todayOf(nowMs)
    const all = await d.routines.toArray()
    const routine: Routine = {
      id: newId(),
      name: input.name.trim(),
      categoryId: input.categoryId,
      estimateMin: input.estimateMin,
      time: input.time || undefined,
      slotMin: input.time ? input.slotMin : undefined,
      note: input.note?.trim() || undefined,
      optional: input.optional || undefined,
      onSite: input.onSite || undefined,
      steps: input.steps,
      frequency: input.frequency,
      startDate: input.startDate ?? today,
      endDate: input.endDate,
      position: all.reduce((m, r) => Math.max(m, r.position), 0) + 1000,
      createdAt: nowMs,
    }
    await d.routines.add(routine)
    await generateOccurrences(d, today, today, today, nowMs)
    return routine.id
  })
}

export type RoutineChanges = Partial<
  Pick<Routine, 'name' | 'categoryId' | 'estimateMin' | 'note' | 'frequency' | 'endDate' | 'time' | 'optional' | 'onSite' | 'steps' | 'slotMin'>
>

/** Une modification s'applique à partir d'aujourd'hui ; le passé ne change jamais (RG-38). */
export function updateRoutine(d: AppDB, id: string, raw: RoutineChanges, nowMs: number): Promise<void> {
  const changes = normalizeSteps(raw)
  return tx(d, async () => {
    const today = todayOf(nowMs)
    await d.routines.update(id, changes)
    const r = await d.routines.get(id)
    if (!r) return
    const stale = await d.entries
      .where('routineId')
      .equals(id)
      .filter((e) => e.status === 'todo' && e.date >= today && e.scheduledDate === e.date)
      .toArray()
    for (const e of stale) {
      if (!isRoutineScheduledOn(r, e.date) && !(await hasSessions(d, e.id))) await d.entries.delete(e.id)
    }
    await generateOccurrences(d, today, today, today, nowMs)
  })
}

export interface RoutineSnapshot {
  routine: Routine
  entries: Entry[]
  sessions: Session[]
  pauses: Pause[]
}

/** Copie complète d'une routine (occurrences, temps, pauses), pour annuler une suppression. */
export async function snapshotRoutine(d: AppDB, id: string): Promise<RoutineSnapshot | null> {
  const routine = await d.routines.get(id)
  if (!routine) return null
  const entries = await d.entries.where('routineId').equals(id).toArray()
  const sessions = entries.length ? await d.sessions.where('entryId').anyOf(entries.map((e) => e.id)).toArray() : []
  const pauses = await d.pauses.where('routineId').equals(id).toArray()
  return { routine, entries, sessions, pauses }
}

export function restoreRoutine(d: AppDB, snap: RoutineSnapshot): Promise<void> {
  return tx(d, async () => {
    await d.routines.put(snap.routine)
    await d.entries.bulkPut(snap.entries)
    await d.sessions.bulkPut(snap.sessions.map((s) => ({ ...s, running: 0 as const })))
    await d.pauses.bulkPut(snap.pauses)
  })
}

/** Supprime définitivement une routine et tout son historique. */
export function deleteRoutine(d: AppDB, id: string): Promise<void> {
  return tx(d, async () => {
    const entries = await d.entries.where('routineId').equals(id).toArray()
    if (entries.length) await d.sessions.where('entryId').anyOf(entries.map((e) => e.id)).delete()
    await d.entries.where('routineId').equals(id).delete()
    await d.pauses.where('routineId').equals(id).delete()
    await d.routines.delete(id)
  })
}

/** Réactive une routine archivée : elle revient à partir d'aujourd'hui. */
export function unarchiveRoutine(d: AppDB, id: string, nowMs: number): Promise<void> {
  return tx(d, async () => {
    const today = todayOf(nowMs)
    await d.routines.update(id, { archivedAt: undefined, endDate: undefined })
    await generateOccurrences(d, today, today, today, nowMs)
  })
}

/**
 * Ordre des routines. Il sert d'ordre par défaut pour leurs occurrences ;
 * on l'applique aussi aux occurrences encore à faire à partir d'aujourd'hui.
 */
export function reorderRoutines(d: AppDB, orderedIds: string[], nowMs: number): Promise<void> {
  return tx(d, async () => {
    const today = todayOf(nowMs)
    let pos = 1000
    for (const id of orderedIds) {
      await d.routines.update(id, { position: pos })
      await d.entries
        .where('routineId')
        .equals(id)
        .filter((e) => e.status === 'todo' && e.date >= today)
        .modify({ position: pos })
      pos += 1000
    }
  })
}

/** Archive la routine : plus aucune occurrence, historique conservé (RG-39). */
export function archiveRoutine(d: AppDB, id: string, nowMs: number): Promise<void> {
  return tx(d, async () => {
    const today = todayOf(nowMs)
    await d.routines.update(id, { archivedAt: nowMs, endDate: addDays(today, -1) })
    const open = await d.entries
      .where('routineId')
      .equals(id)
      .filter((e) => e.date >= today && (e.status === 'todo' || e.status === 'skipped' || e.status === 'postponed'))
      .toArray()
    for (const e of open) if (!(await hasSessions(d, e.id))) await d.entries.delete(e.id)
  })
}

/** Pause d'une routine, ou de toutes (RG-37). */
export function pauseRoutines(
  d: AppDB,
  input: { routineId?: string; fromDate: DayKey; toDate?: DayKey },
  nowMs: number,
): Promise<void> {
  return tx(d, async () => {
    const today = todayOf(nowMs)
    const pause: Pause = { id: newId(), origin: 'manual', ...input }
    await d.pauses.add(pause)
    const open = await d.entries
      .filter(
        (e) =>
          e.kind === 'routine' &&
          e.status === 'todo' &&
          e.date >= pause.fromDate &&
          e.date >= today &&
          (pause.toDate === undefined || e.date <= pause.toDate) &&
          (pause.routineId === undefined || e.routineId === pause.routineId) &&
          e.scheduledDate === e.date,
      )
      .toArray()
    for (const e of open) if (!(await hasSessions(d, e.id))) await d.entries.delete(e.id)
  })
}

/** Reprise : les occurrences redeviennent normales dès aujourd'hui. */
export function endPause(d: AppDB, pauseId: string, nowMs: number): Promise<void> {
  return tx(d, async () => {
    const today = todayOf(nowMs)
    const p = await d.pauses.get(pauseId)
    if (!p) return
    if (p.fromDate >= today) await d.pauses.delete(pauseId)
    else await d.pauses.update(pauseId, { toDate: addDays(today, -1) })
    await generateOccurrences(d, today, today, today, nowMs)
  })
}

/* ------------------------------------------------------------------ */
/* Catégories                                                          */
/* ------------------------------------------------------------------ */

export async function saveCategory(d: AppDB, cat: Pick<Category, 'name' | 'color'> & { id?: string }) {
  if (cat.id) {
    await d.categories.update(cat.id, { name: cat.name.trim(), color: cat.color })
    return cat.id
  }
  const all = await d.categories.toArray()
  const id = newId()
  await d.categories.add({
    id,
    name: cat.name.trim(),
    color: cat.color,
    position: all.reduce((m, c) => Math.max(m, c.position), 0) + 1,
  })
  return id
}

/** Une catégorie supprimée est archivée : elle reste affichée sur les éléments passés (RG-93). */
export async function archiveCategory(d: AppDB, id: string, nowMs: number) {
  await d.categories.update(id, { archivedAt: nowMs })
}
