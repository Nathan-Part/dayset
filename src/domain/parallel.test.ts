import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { AppDB } from '../db'
import { addSubtask, addTask, completeEntry, deleteTask, pauseTimer, startTimer, stopTimerAt, taskEntryId } from './actions'
import { mergeSpans, parallelTime } from './insights'
import { loadDayItems } from './queries'
import { runRollover } from './rollover'

let db: AppDB
let n = 0
beforeEach(() => {
  db = new AppDB(`parallele-${n++}-${Math.random().toString(36).slice(2)}`)
})

const MON = '2026-11-09'
const at = (h: number, m = 0) => new Date(2026, 10, 9, h, m).getTime()
const min = (x: number) => x * 60_000

async function twoTasks() {
  await runRollover(db, at(8))
  const a = await addTask(db, { name: 'A', plan: MON }, at(8))
  const b = await addTask(db, { name: 'B', plan: MON }, at(8))
  return { a: taskEntryId(a, MON), b: taskEntryId(b, MON), taskA: a, taskB: b }
}
const running = () => db.sessions.where('running').equals(1).toArray()

describe('deux chronos en même temps', () => {
  it('« en même temps » : le premier chrono continue', async () => {
    const { a, b } = await twoTasks()
    await startTimer(db, a, at(9))
    await startTimer(db, b, at(9, 30), undefined, { alongside: true })
    expect((await running()).map((s) => s.entryId).sort()).toEqual([a, b].sort())
    expect(await db.sessions.where('running').equals(0).count()).toBe(0)
  })

  it('sans « en même temps » : le premier se met en pause, comme avant', async () => {
    const { a, b } = await twoTasks()
    await startTimer(db, a, at(9))
    await startTimer(db, b, at(9, 30))
    expect((await running()).map((s) => s.entryId)).toEqual([b])
  })

  it('relancer un chrono déjà en cours ne crée pas de doublon', async () => {
    const { a, b } = await twoTasks()
    await startTimer(db, a, at(9))
    await startTimer(db, b, at(9, 10), undefined, { alongside: true })
    await startTimer(db, a, at(9, 20), undefined, { alongside: true })
    expect(await running()).toHaveLength(2)
    expect(await db.sessions.count()).toBe(2)
  })

  it('changer d’étape sur la même tâche arrête l’étape précédente, même « en même temps »', async () => {
    const { a, b, taskA } = await twoTasks()
    const s1 = await addSubtask(db, taskA, { name: 'un' })
    const s2 = await addSubtask(db, taskA, { name: 'deux' })
    await startTimer(db, b, at(9))
    await startTimer(db, a, at(9), s1, { alongside: true })
    await startTimer(db, a, at(9, 15), s2, { alongside: true })
    const now = await running()
    expect(now.map((s) => `${s.entryId}:${s.subtaskId ?? ''}`).sort()).toEqual([`${a}:${s2}`, `${b}:`].sort())
    const closed = await db.sessions.where('running').equals(0).toArray()
    expect(closed).toHaveLength(1)
    expect(closed[0]).toMatchObject({ entryId: a, subtaskId: s1, durationSec: 15 * 60 })
  })

  it('mettre une tâche en pause laisse l’autre tourner ; sans tâche indiquée, tout s’arrête', async () => {
    const { a, b } = await twoTasks()
    await startTimer(db, a, at(9))
    await startTimer(db, b, at(9), undefined, { alongside: true })
    await pauseTimer(db, at(9, 20), a)
    expect((await running()).map((s) => s.entryId)).toEqual([b])
    await startTimer(db, a, at(9, 30), undefined, { alongside: true })
    await pauseTimer(db, at(10))
    expect(await running()).toHaveLength(0)
  })

  it('cocher une tâche n’arrête que son chrono', async () => {
    const { a, b } = await twoTasks()
    await startTimer(db, a, at(9))
    await startTimer(db, b, at(9), undefined, { alongside: true })
    await completeEntry(db, a, at(10))
    expect((await running()).map((s) => s.entryId)).toEqual([b])
  })

  it('supprimer une tâche n’arrête que son chrono', async () => {
    const { a, b, taskA } = await twoTasks()
    await startTimer(db, a, at(9))
    await startTimer(db, b, at(9), undefined, { alongside: true })
    await deleteTask(db, taskA, at(10))
    expect((await running()).map((s) => s.entryId)).toEqual([b])
  })

  it('chrono oublié : on peut arrêter un seul des chronos à l’heure choisie', async () => {
    const { a, b } = await twoTasks()
    await startTimer(db, a, at(9))
    await startTimer(db, b, at(9), undefined, { alongside: true })
    const sa = (await running()).find((s) => s.entryId === a)!
    await stopTimerAt(db, at(9, 45), sa.id)
    expect((await running()).map((s) => s.entryId)).toEqual([b])
    expect(await db.sessions.get(sa.id)).toMatchObject({ durationSec: 45 * 60, endAt: at(9, 45) })
  })

  it('chaque tâche garde ses vraies heures, qui se chevauchent dans la journée', async () => {
    const { a, b } = await twoTasks()
    await startTimer(db, a, at(9))
    await startTimer(db, b, at(9, 30), undefined, { alongside: true })
    await pauseTimer(db, at(10), a)
    await pauseTimer(db, at(10, 30), b)
    const items = await loadDayItems(db, MON, MON)
    const ia = items.find((i) => i.id === a)!
    const ib = items.find((i) => i.id === b)!
    expect(ia.spentSec).toBe(60 * 60)
    expect(ib.spentSec).toBe(60 * 60)
    expect(ia.segments).toEqual([expect.objectContaining({ start: at(9), end: at(10) })])
    expect(ib.segments).toEqual([expect.objectContaining({ start: at(9, 30), end: at(10, 30) })])
  })
})

describe('temps passé sur plusieurs tâches à la fois', () => {
  it('deux tâches qui se chevauchent d’une demi-heure', () => {
    const r = parallelTime([
      [{ start: 0, end: min(60) }],
      [{ start: min(30), end: min(90) }],
    ])
    expect(r.sharedMs).toBe(min(30))
    // 60 + 60 min additionnées, mais 90 min à l'horloge
    expect(r.extraMs).toBe(min(30))
  })

  it('trois tâches en même temps : le temps commun compte une fois, l’excédent deux fois', () => {
    const r = parallelTime([
      [{ start: 0, end: min(60) }],
      [{ start: 0, end: min(60) }],
      [{ start: 0, end: min(60) }],
    ])
    expect(r.sharedMs).toBe(min(60))
    expect(r.extraMs).toBe(min(120))
  })

  it('sans chevauchement, rien de commun', () => {
    expect(parallelTime([[{ start: 0, end: min(30) }], [{ start: min(30), end: min(60) }]])).toEqual({ sharedMs: 0, extraMs: 0 })
    expect(parallelTime([])).toEqual({ sharedMs: 0, extraMs: 0 })
  })

  it('deux morceaux d’une même tâche qui se touchent ne comptent pas comme « en même temps »', () => {
    const r = parallelTime([[{ start: 0, end: min(40) }, { start: min(20), end: min(60) }]])
    expect(r.sharedMs).toBe(0)
    expect(mergeSpans([{ start: min(20), end: min(60) }, { start: 0, end: min(40) }])).toEqual([{ start: 0, end: min(60) }])
  })

  it('les intervalles vides sont ignorés', () => {
    expect(mergeSpans([{ start: 5, end: 5 }, { start: 9, end: 3 }])).toEqual([])
  })
})
