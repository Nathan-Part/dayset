import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { AppDB } from '../db'
import {
  addSubtask,
  addTask,
  deleteSubtask,
  completeEntry,
  createRoutine,
  planTask,
  scheduleTask,
  taskEntryId,
  updateRoutine,
  addSession,
} from './actions'
import { loadDayItems } from './queries'
import { runRollover } from './rollover'
import {
  defaultSlotStart,
  durationBetween,
  missedSlot,
  slotEnd,
  slotLabel,
  slotLen,
  slotState,
  sortBySchedule,
} from './schedule'
import { findInvalidRow } from './validate'

let db: AppDB
let n = 0
beforeEach(() => {
  db = new AppDB(`schedule-${n++}-${Math.random().toString(36).slice(2)}`)
})

const at = (day: string, h = 9, m = 0) => {
  const [y, mo, d] = day.split('-').map(Number)
  return new Date(y, mo - 1, d, h, m).getTime()
}
const MON = '2026-11-09'
const TUE = '2026-11-10'

describe('créneaux : calculs', () => {
  it('de 16:00 à 17:00, ça fait 1 h', () => {
    expect(durationBetween('16:00', '17:00')).toBe(60)
    expect(durationBetween('09:15', '10:45')).toBe(90)
  })
  it('la journée va jusqu\'à 5 h : 23:00 → 01:00 fait 2 h, mais une fin avant le début est refusée', () => {
    expect(durationBetween('23:00', '01:00')).toBe(120)
    expect(durationBetween('16:00', '15:00')).toBeNull()
    expect(durationBetween('16:00', '16:00')).toBeNull()
    expect(durationBetween('16:00', '')).toBeNull()
  })
  it('la fin se déduit du début et de la durée', () => {
    expect(slotEnd('16:00', 60)).toBe('17:00')
    expect(slotEnd('23:30', 60)).toBe('00:30')
    expect(slotEnd('16:00', undefined)).toBeUndefined()
    expect(slotLabel('16:00', 60)).toBe('16:00–17:00')
    expect(slotLabel('16:00')).toBe('16:00')
  })
  it('heure proposée : l\'heure pleine suivante aujourd\'hui, 9 h un autre jour', () => {
    expect(defaultSlotStart(MON, MON, at(MON, 14, 20))).toBe('15:00')
    expect(defaultSlotStart(TUE, MON, at(MON, 14, 20))).toBe('09:00')
  })
})

describe('ordre de la liste', () => {
  const item = (id: string, position: number, time?: string) => ({ id, position, time })
  it('les heures d\'abord, de la plus tôt à la plus tard, puis le reste dans l\'ordre choisi', () => {
    const sorted = sortBySchedule([
      item('libre-2', 2000),
      item('13h', 500, '13:00'),
      item('libre-1', -1000),
      item('12h', 9000, '12:00'),
      item('nuit', 0, '01:00'),
      item('soir', 0, '23:00'),
    ])
    expect(sorted.map((i) => i.id)).toEqual(['12h', '13h', 'soir', 'nuit', 'libre-1', 'libre-2'])
  })

  it('une tâche ajoutée arrive en tête de celles sans heure, sous celles avec une heure', async () => {
    await runRollover(db, at(MON))
    await addTask(db, { name: 'ancienne', plan: MON }, at(MON))
    await addTask(db, { name: 'à 12 h', plan: MON, time: '12:00' }, at(MON))
    await addTask(db, { name: 'à 10 h', plan: MON, time: '10:00' }, at(MON))
    await addTask(db, { name: 'nouvelle', plan: MON }, at(MON))
    const names = sortBySchedule(await loadDayItems(db, MON, MON)).map((i) => i.name)
    expect(names).toEqual(['à 10 h', 'à 12 h', 'nouvelle', 'ancienne'])
  })

  it('une tâche ajoutée passe aussi avant les routines, même celles d\'un jour à venir', async () => {
    await createRoutine(db, { name: 'Sport', frequency: { type: 'daily' }, startDate: MON }, at(MON))
    await runRollover(db, at(MON))
    await addTask(db, { name: 'demain', plan: TUE }, at(MON))
    expect((await loadDayItems(db, TUE, MON)).map((i) => i.name)).toEqual(['demain', 'Sport'])
    await addTask(db, { name: 'aujourd\'hui', plan: MON }, at(MON))
    expect((await loadDayItems(db, MON, MON)).map((i) => i.name)).toEqual(['aujourd\'hui', 'Sport'])
  })

  it('une tâche de la réserve planifiée sur un jour arrive aussi en tête', async () => {
    await runRollover(db, at(MON))
    await addTask(db, { name: 'déjà là', plan: MON }, at(MON))
    const r = await addTask(db, { name: 'de la réserve', plan: 'reserve' }, at(MON))
    await planTask(db, r, MON, at(MON))
    expect((await loadDayItems(db, MON, MON)).map((i) => i.name)).toEqual(['de la réserve', 'déjà là'])
  })
})

describe('retard', () => {
  const base = { status: 'todo', date: MON }
  it('rouge une fois la fin passée ; pendant le créneau, c\'est « maintenant »', () => {
    const it16 = { ...base, time: '16:00', estimateMin: 60 }
    expect(slotState(it16, at(MON, 15, 59))).toBe('upcoming')
    expect(slotState(it16, at(MON, 16, 30))).toBe('now')
    expect(slotState(it16, at(MON, 17, 1))).toBe('late')
  })
  it('sans durée : en retard dès l\'heure passée', () => {
    expect(slotState({ ...base, time: '12:00' }, at(MON, 12, 1))).toBe('late')
    expect(slotState({ ...base, time: '12:00' }, at(MON, 11, 59))).toBe('upcoming')
  })
  it('jamais pour une tâche faite ou sans heure', () => {
    expect(slotState({ ...base, status: 'done', time: '12:00' }, at(MON, 14))).toBeUndefined()
    expect(slotState({ ...base }, at(MON, 14))).toBeUndefined()
  })
  it('une heure de nuit (avant 5 h) appartient à la fin de la journée', () => {
    expect(slotState({ ...base, time: '01:00' }, at(MON, 23))).toBe('upcoming')
  })
})

describe('horaire prévu ou réel, dans le bilan', () => {
  const done = (time: string | undefined, estimateMin: number | undefined, start: [number, number], end: [number, number]) => ({
    status: 'done',
    date: MON,
    time,
    estimateMin,
    segments: [{ start: at(MON, ...start), end: at(MON, ...end) }],
  })
  it('fait de 15 h à 17 h au lieu de 15 h à 16 h : on rappelle l\'horaire prévu', () => {
    expect(missedSlot(done('15:00', 60, [15, 0], [17, 0]))).toBe('15:00–16:00')
  })
  it('horaire respecté (à 5 minutes près) : rien à signaler', () => {
    expect(missedSlot(done('15:00', 60, [15, 3], [16, 4]))).toBeNull()
  })
  it('seulement une heure de début : on compare le début', () => {
    expect(missedSlot(done('15:00', undefined, [15, 0], [18, 0]))).toBeNull()
    expect(missedSlot(done('15:00', undefined, [15, 30], [16, 0]))).toBe('15:00')
  })
  it('sans heure prévue ou sans heures enregistrées : rien', () => {
    expect(missedSlot(done(undefined, 60, [15, 0], [17, 0]))).toBeNull()
    expect(missedSlot({ status: 'done', date: MON, time: '15:00', estimateMin: 60, segments: [] })).toBeNull()
  })
  it('plusieurs passages de chrono : du premier début à la dernière fin', () => {
    const item = {
      status: 'done',
      date: MON,
      time: '15:00',
      estimateMin: 60,
      segments: [
        { start: at(MON, 15, 0), end: at(MON, 15, 20) },
        { start: at(MON, 15, 40), end: at(MON, 16, 0) },
      ],
    }
    expect(missedSlot(item)).toBeNull()
  })
})

describe('emploi du temps : placer une tâche existante', () => {
  it('une tâche de la réserve est planifiée ce jour-là, à cette heure, avec la durée du créneau', async () => {
    await runRollover(db, at(MON))
    const id = await addTask(db, { name: 'Rapport', plan: 'reserve' }, at(MON))
    await scheduleTask(db, id, { day: TUE, time: '16:00', estimateMin: 60 }, at(MON))
    const [item] = await loadDayItems(db, TUE, MON)
    expect(item).toMatchObject({ taskId: id, time: '16:00', estimateMin: 60 })
  })

  it('sans heure de fin, la durée existante est gardée', async () => {
    await runRollover(db, at(MON))
    const id = await addTask(db, { name: 'Rapport', plan: MON, estimateMin: 30 }, at(MON))
    await scheduleTask(db, id, { day: MON, time: '16:00' }, at(MON))
    const [item] = await loadDayItems(db, MON, MON)
    expect(item).toMatchObject({ time: '16:00', estimateMin: 30 })
  })

  it('une fin retirée retire la durée', async () => {
    await runRollover(db, at(MON))
    const id = await addTask(db, { name: 'Rapport', plan: MON, estimateMin: 30 }, at(MON))
    await scheduleTask(db, id, { day: MON, time: '16:00', estimateMin: null }, at(MON))
    expect((await db.tasks.get(id))!.estimateMin).toBeUndefined()
  })

  it('une tâche prévue un autre jour change de jour', async () => {
    await runRollover(db, at(MON))
    const id = await addTask(db, { name: 'Rapport', plan: MON }, at(MON))
    await scheduleTask(db, id, { day: TUE, time: '10:00' }, at(MON))
    // aujourd'hui garde la trace « reportée », comme pour tout report
    expect((await loadDayItems(db, MON, MON)).map((i) => i.status)).toEqual(['postponed'])
    expect((await loadDayItems(db, TUE, MON))[0]).toMatchObject({ taskId: id, time: '10:00' })
  })

  it('une tâche découpée garde la somme de ses étapes comme durée', async () => {
    await runRollover(db, at(MON))
    const id = await addTask(db, { name: 'Ménage', plan: MON }, at(MON))
    await addSubtask(db, id, { name: 'cuisine', estimateMin: 20 })
    await addSubtask(db, id, { name: 'salon', estimateMin: 25 })
    await scheduleTask(db, id, { day: MON, time: '10:00', estimateMin: 120 }, at(MON))
    // la durée reste la somme des étapes ; « de 10:00 à 12:00 » devient la durée du créneau
    expect((await db.tasks.get(id))!).toMatchObject({ time: '10:00', estimateMin: 45, slotMin: 120 })
    const [item] = await loadDayItems(db, MON, MON)
    expect(item).toMatchObject({ estimateMin: 45, slotMin: 120 })
    expect(slotLabel(item.time!, slotLen(item))).toBe('10:00–12:00')
    // à 11:00 on est encore dans le créneau, à 12:30 il est dépassé
    expect(slotState(item, at(MON, 11))).toBe('now')
    expect(slotState(item, at(MON, 12, 30))).toBe('late')
  })

  it('tâche découpée : une fin effacée retire la durée du créneau, la somme des étapes reprend', async () => {
    await runRollover(db, at(MON))
    const id = await addTask(db, { name: 'Ménage', plan: MON }, at(MON))
    await addSubtask(db, id, { name: 'cuisine', estimateMin: 20 })
    await scheduleTask(db, id, { day: MON, time: '10:00', estimateMin: 90 }, at(MON))
    await scheduleTask(db, id, { day: MON, time: '10:00', estimateMin: null }, at(MON))
    const t = (await db.tasks.get(id))!
    expect(t.slotMin).toBeUndefined()
    expect(slotLen(t)).toBe(20)
  })

  it('supprimer la dernière étape : le créneau devient la durée de la tâche', async () => {
    await runRollover(db, at(MON))
    const id = await addTask(db, { name: 'Ménage', plan: MON }, at(MON))
    await addSubtask(db, id, { name: 'cuisine', estimateMin: 20 })
    await scheduleTask(db, id, { day: MON, time: '10:00', estimateMin: 60 }, at(MON))
    const sub = (await db.subtasks.where('taskId').equals(id).first())!
    await deleteSubtask(db, sub.id, at(MON))
    const t = (await db.tasks.get(id))!
    expect(t.estimateMin).toBe(60)
    expect(t.slotMin).toBeUndefined()
  })

  it('routine aux étapes chronométrées : son créneau se règle à part et se fige à la clôture', async () => {
    const rid = await createRoutine(
      db,
      { name: 'Matin', time: '07:00', slotMin: 60, steps: [{ id: 'a', name: 'douche', estimateMin: 15 }], frequency: { type: 'daily' }, startDate: MON },
      at(MON),
    )
    await runRollover(db, at(MON))
    const [occ] = await loadDayItems(db, MON, MON)
    expect(occ).toMatchObject({ estimateMin: 15, slotMin: 60 })
    await addSession(db, occ.id, { durationSec: 3600, startAt: at(MON, 7), endAt: at(MON, 8) }, 'quick')
    await completeEntry(db, occ.id, at(MON, 8))
    await updateRoutine(db, rid, { slotMin: 30 }, at(TUE))
    const [done] = await loadDayItems(db, MON, TUE)
    expect(done.slotMin).toBe(60)
    expect(missedSlot(done)).toBeNull()
  })
})

describe('l\'heure prévue reste celle du jour même', () => {
  it('changer l\'heure d\'une routine ne réécrit pas les jours déjà faits', async () => {
    const rid = await createRoutine(db, { name: 'Sport', time: '07:00', estimateMin: 30, frequency: { type: 'daily' }, startDate: MON }, at(MON))
    await runRollover(db, at(MON))
    const [occ] = await loadDayItems(db, MON, MON)
    await addSession(db, occ.id, { durationSec: 3600, startAt: at(MON, 8), endAt: at(MON, 9) }, 'quick')
    await completeEntry(db, occ.id, at(MON, 9))
    await updateRoutine(db, rid, { time: '18:00' }, at(TUE))
    const [past] = await loadDayItems(db, MON, TUE)
    expect(past.time).toBe('07:00')
    expect(missedSlot(past)).toBe('07:00–07:30')
  })

  it('une tâche faite sans heure prévue n\'en reçoit pas après coup', async () => {
    await runRollover(db, at(MON))
    const id = await addTask(db, { name: 'A', plan: MON }, at(MON))
    await completeEntry(db, taskEntryId(id, MON), at(MON, 10))
    await db.tasks.update(id, { time: '15:00' })
    const [item] = await loadDayItems(db, MON, MON)
    expect(item.time).toBeUndefined()
  })

  it('les sauvegardes acceptent l\'heure figée, vide ou au format HH:MM', () => {
    const entry = (timeSnapshot: unknown) => ({ id: 'e', kind: 'task', taskId: 't', date: MON, status: 'done', position: 1, timeSnapshot })
    expect(findInvalidRow({ entries: [entry(null), entry('15:00')] })).toBeNull()
    expect(findInvalidRow({ entries: [entry('15h')] })).toContain('timeSnapshot')
  })
})
