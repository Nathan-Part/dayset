import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { AppDB, getMeta } from '../db'
import { addTask, createRoutine, pauseTimer, startTimer, taskEntryId } from './actions'
import { findInvalidRow } from './validate'
import {
  type CountdownMap,
  FLOW,
  addLater,
  armed,
  blockEntry,
  countedOf,
  dueWaiting,
  endDetour,
  startDetour,
  emptyFlow,
  extendCountdown,
  getFlow,
  getLater,
  markCut,
  markQuestion,
  onTimerStarted,
  pickEntry,
  pickNow,
  removeLater,
  replan,
  setIntent,
  setWaiting,
  targetSec,
  tidyOrder,
} from './flow'
import { loadDayItems, loadItem } from './queries'
import { sortBySchedule } from './schedule'

let db: AppDB
beforeEach(() => {
  db = new AppDB(`flow-${Math.random().toString(36).slice(2)}`)
})

const MON = '2026-11-16'
const at = (h = 9, m = 0, s = 0) => new Date(2026, 10, 16, h, m, s).getTime()
const open = async () => sortBySchedule((await loadDayItems(db, MON, MON)).filter((i) => i.status === 'todo'))

describe('compte à rebours', () => {
  it("sonne à la durée prévue, puis accorde 10 min une seule fois", async () => {
    const id = await addTask(db, { name: 'Dentiste', estimateMin: 20, plan: MON }, at())
    const entry = taskEntryId(id, MON)
    await startTimer(db, entry, at())
    await onTimerStarted(db, entry, at())
    // il reste du temps : rien n'est enregistré, la durée prévue fait foi
    expect(await getMeta<CountdownMap>(db, FLOW.countdown, {})).toEqual({})
    const item = (await loadItem(db, entry))!
    const c = countedOf(item, at(9, 20))
    expect(c.spentSec).toBe(1200)
    expect(targetSec(undefined, c.estimateMin)).toBe(1200)

    await extendCountdown(db, c.key, c.spentSec, at(9, 20))
    const cd = (await getMeta<CountdownMap>(db, FLOW.countdown, {}))[c.key]
    expect(cd).toMatchObject({ until: 1800, extraUsed: true })
    expect(targetSec(cd, 20)).toBe(1800)
  })

  it('sans durée : une tranche de 15 min à chaque lancement', async () => {
    const id = await addTask(db, { name: 'Comprendre le PDF', plan: MON }, at())
    const entry = taskEntryId(id, MON)
    await startTimer(db, entry, at())
    await onTimerStarted(db, entry, at())
    let cd = (await getMeta<CountdownMap>(db, FLOW.countdown, {}))[entry]
    expect(cd.until).toBe(900)

    // pause avant la fin de la tranche, puis reprise : la tranche continue
    await pauseTimer(db, at(9, 5), entry)
    await startTimer(db, entry, at(9, 30))
    await onTimerStarted(db, entry, at(9, 30))
    cd = (await getMeta<CountdownMap>(db, FLOW.countdown, {}))[entry]
    expect(cd.until).toBe(900)

    // tranche dépassée puis reprise : 15 min de plus à partir du temps déjà passé
    await pauseTimer(db, at(9, 50), entry)
    await startTimer(db, entry, at(11))
    await onTimerStarted(db, entry, at(11))
    cd = (await getMeta<CountdownMap>(db, FLOW.countdown, {}))[entry]
    expect(cd.until).toBe(25 * 60 + 900)
  })

  it('durée dépassée puis reprise : 10 min, et la rallonge reste prise', () => {
    expect(armed({ until: 1800, extraUsed: true, day: MON }, 2000, 20, MON)).toEqual({ until: 2600, extraUsed: true, day: MON })
    expect(armed(undefined, 100, 20, MON)).toBeUndefined()
  })

  it("sur une tâche découpée, le compte à rebours est celui de l'étape", async () => {
    const id = await addTask(db, { name: 'Valise', plan: MON }, at())
    await db.subtasks.bulkAdd([
      { id: 's1', taskId: id, name: 'Sortir les affaires', estimateMin: 5, status: 'todo', position: 1000 },
      { id: 's2', taskId: id, name: 'Plier', estimateMin: 10, status: 'todo', position: 2000 },
    ])
    const entry = taskEntryId(id, MON)
    await startTimer(db, entry, at())
    const c = countedOf((await loadItem(db, entry))!, at(9, 6))
    expect(c).toMatchObject({ key: `${entry}|s1`, name: 'Sortir les affaires', estimateMin: 5, spentSec: 360 })
  })
})

describe('détour', () => {
  it("arrête le chrono de la tâche pendant le détour, puis le relance sur la même étape", async () => {
    const id = await addTask(db, { name: 'Valise', plan: MON }, at())
    await db.subtasks.bulkAdd([
      { id: 's1', taskId: id, name: 'Sortir', estimateMin: 5, status: 'todo', position: 1000 },
      { id: 's2', taskId: id, name: 'Plier', estimateMin: 10, status: 'todo', position: 2000 },
    ])
    const entry = taskEntryId(id, MON)
    await startTimer(db, entry, at(9), 's2')
    await startDetour(db, entry, at(9, 3))
    expect((await loadItem(db, entry))!.runningSince).toBeUndefined()
    expect(await getMeta(db, FLOW.detour, null)).toMatchObject({ entryId: entry, subtaskId: 's2' })

    expect(await endDetour(db, at(9, 8))).toBe(entry)
    expect(await getMeta(db, FLOW.detour, null)).toBeNull()
    const item = (await loadItem(db, entry))!
    expect(item.runningSubtaskId).toBe('s2')
    // les 5 minutes de détour ne sont pas comptées : 3 min avant, 2 min après
    expect(countedOf(item, at(9, 10)).spentSec).toBe(300)
  })

  it('une tâche finie pendant le détour ne repart pas', async () => {
    const entry = taskEntryId(await addTask(db, { name: 'A', estimateMin: 10, plan: MON }, at()), MON)
    await startTimer(db, entry, at(9))
    await startDetour(db, entry, at(9, 1))
    await db.entries.update(entry, { status: 'done' })
    expect(await endDetour(db, at(9, 6))).toBeUndefined()
    expect(await getMeta(db, FLOW.detour, null)).toBeNull()
  })
})

describe('tâche du moment', () => {
  it('suit la liste, passe les tâches bloquées et en attente, et remet en tête la tâche coupée', async () => {
    const a = taskEntryId(await addTask(db, { name: 'A', estimateMin: 10, plan: MON }, at(8, 0)), MON)
    const b = taskEntryId(await addTask(db, { name: 'B', estimateMin: 10, plan: MON }, at(8, 1)), MON)
    const c = taskEntryId(await addTask(db, { name: 'C', estimateMin: 10, plan: MON }, at(8, 2)), MON)
    const now = at(9)
    // une tâche ajoutée arrive en tête : l'ordre de la liste est C, B, A
    let list = await open()
    expect(list.map((i) => i.name)).toEqual(['C', 'B', 'A'])
    expect(pickNow(list, emptyFlow(MON), {}, now).item?.id).toBe(c)

    await blockEntry(db, MON, c)
    expect(pickNow(list, await getFlow(db, MON), {}, now).item?.id).toBe(b)

    await setWaiting(db, b, at(9, 40))
    const waiting = await getMeta(db, FLOW.waiting, {})
    expect(pickNow(list, await getFlow(db, MON), waiting, now).item?.id).toBe(a)
    expect(dueWaiting(waiting, at(9, 39))).toEqual([])
    expect(dueWaiting(waiting, at(9, 40))).toEqual([b])

    // tout est bloqué ou en attente
    await blockEntry(db, MON, a)
    expect(pickNow(list, await getFlow(db, MON), waiting, now)).toMatchObject({ item: undefined, stuck: true })

    // la tâche coupée passe devant tout, même un choix fait à la main
    await pickEntry(db, MON, a)
    await markCut(db, MON, c)
    expect(pickNow(list, await getFlow(db, MON), waiting, now)).toMatchObject({ reason: 'cut' })
    expect(pickNow(list, await getFlow(db, MON), waiting, now).item?.id).toBe(c)

    // relancer la tâche coupée : elle n'est plus coupée, et le bandeau annonce la suite
    await startTimer(db, c, now)
    await onTimerStarted(db, c, now)
    list = await open()
    const flow = await getFlow(db, MON)
    expect(flow.cut).toBeUndefined()
    expect(pickNow(list, flow, waiting, now)).toMatchObject({ reason: 'pick' })
    expect(pickNow(list, flow, waiting, now).item?.id).toBe(a)
  })

  it('un créneau à heure fixe déjà commencé passe avant le reste', async () => {
    await addTask(db, { name: 'Libre', estimateMin: 10, plan: MON }, at(8))
    await addTask(db, { name: 'Rendez-vous', estimateMin: 30, time: '10:00', plan: MON }, at(8))
    const list = await open()
    expect(pickNow(list, emptyFlow(MON), {}, at(9)).item?.name).toBe('Libre')
    expect(pickNow(list, emptyFlow(MON), {}, at(10, 5)).item?.name).toBe('Rendez-vous')
  })

  it("le bandeau d'un autre jour ne compte plus", async () => {
    await blockEntry(db, MON, 'x')
    expect((await getFlow(db, '2026-11-17')).blocked).toEqual([])
  })
})

describe('ranger et repartir', () => {
  it('routines, puis tâches de la plus courte à la plus longue, puis sans durée', async () => {
    await addTask(db, { name: 'Longue', estimateMin: 60, plan: MON }, at(8))
    await addTask(db, { name: 'Sans durée', plan: MON }, at(8))
    await addTask(db, { name: 'Courte', estimateMin: 5, plan: MON }, at(8))
    await createRoutine(db, { name: 'Routine', frequency: { type: 'daily' }, estimateMin: 30, startDate: MON }, at(8))
    const list = await open()
    const byId = new Map(list.map((i) => [i.id, i.name]))
    expect(tidyOrder(list).map((id) => byId.get(id))).toEqual(['Routine', 'Courte', 'Longue', 'Sans durée'])
  })

  it("dit ce qui rentre encore d'ici l'heure de fin", async () => {
    await addTask(db, { name: 'Grosse', estimateMin: 90, plan: MON }, at(8, 0))
    await addTask(db, { name: 'Moyenne', estimateMin: 40, plan: MON }, at(8, 1))
    await addTask(db, { name: 'Petite', estimateMin: 15, plan: MON }, at(8, 2))
    const list = await open()
    // 16 h → 17 h : 60 min ; la liste est Petite, Moyenne, Grosse
    const r = replan(list, at(16), at(17))
    expect(r.freeMin).toBe(60)
    expect(r.fits.map((i) => i.name)).toEqual(['Petite', 'Moyenne'])
    expect(r.over.map((i) => i.name)).toEqual(['Grosse'])
    expect(r.usedMin).toBe(55)
    // heure de fin passée : plus rien ne rentre
    expect(replan(list, at(18), at(17)).fits).toEqual([])
  })
})

describe('notes pour plus tard', () => {
  it('se notent, deviennent des questions, se retirent', async () => {
    await addLater(db, '  Demander le prix du billet ', 'Dentiste', at())
    await addLater(db, '   ', undefined, at())
    let notes = await getLater(db)
    expect(notes).toHaveLength(1)
    expect(notes[0]).toMatchObject({ text: 'Demander le prix du billet', from: 'Dentiste', kind: 'note' })
    await markQuestion(db, notes[0].id)
    notes = await getLater(db)
    expect(notes[0].kind).toBe('question')
    await removeLater(db, notes[0].id)
    expect(await getLater(db)).toEqual([])
  })

  it("l'intention s'enregistre et s'efface", async () => {
    await setIntent(db, 'e1', ' Ouvrir le PDF, page 1 ')
    expect(await getMeta(db, FLOW.intent, {})).toEqual({ e1: 'Ouvrir le PDF, page 1' })
    await setIntent(db, 'e1', '')
    expect(await getMeta(db, FLOW.intent, {})).toEqual({})
  })
})

describe('sauvegarde', () => {
  it('accepte ces réglages bien formés et refuse les abîmés', async () => {
    await addLater(db, 'Idée', undefined, at())
    await blockEntry(db, MON, 'e1')
    await setWaiting(db, 'e1', at(10))
    await extendCountdown(db, 'e1', 60, at())
    await setIntent(db, 'e1', 'plan')
    const meta = await db.meta.toArray()
    expect(findInvalidRow({ meta })).toBeNull()
    expect(findInvalidRow({ meta: [{ key: 'later', value: 'x' }] })).not.toBeNull()
    expect(findInvalidRow({ meta: [{ key: 'nowFlow', value: { day: MON, blocked: 'e1' } }] })).not.toBeNull()
    expect(findInvalidRow({ meta: [{ key: 'waiting', value: { e1: {} } }] })).not.toBeNull()
  })
})
