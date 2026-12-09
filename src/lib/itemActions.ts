import { useCallback } from 'react'
import { db } from '../db'
import {
  completeEntry,
  deleteRoutine,
  completeTask,
  restoreRoutine,
  snapshotRoutine,
  deleteTask,
  restoreTask,
  snapshotTask,
  pauseTimer,
  postponeEntry,
  reopenEntry,
  skipEntry,
  undeleteTask,
  unskipEntry,
  taskEntryId,
  toggleRoutineStep,
  toggleSubtask,
} from '../domain/actions'
import { todayOf } from '../domain/dates'
import { completionFeedback } from '../domain/insights'
import { type DayItem, liveSpentSec } from '../domain/stats'
import type { Task } from '../domain/types'
import { dayShort } from './format'
import { useNav } from './nav'
import { useStartTimer } from './timerStart'
import { useToast } from './toast'

/** Gestes communs sur une ligne : cocher, lancer le chrono, ouvrir la fiche. */
export function useItemActions() {
  const toast = useToast()
  const { setSheet, setFocus } = useNav()
  const startTimerFor = useStartTimer()

  const complete = useCallback(
    async (item: DayItem) => {
      const nowMs = Date.now()
      const today = todayOf(nowMs)
      const realSec = liveSpentSec(item, nowMs)
      await completeEntry(db, item.id, nowMs)
      // étapes restantes cochées avec la tâche entière : elles ont été faites en même temps
      const pendingSteps = item.kind === 'task' ? item.subtasks.filter((st) => st.status === 'todo' && st.id !== item.runningSubtaskId) : []
      if (item.hasSessions && pendingSteps.length === 0) {
        // retour immédiat : temps réel face à l'estimation
        const msg = completionFeedback(realSec, item.estimateMin)
        if (msg) toast({ text: msg, duration: 4500 })
        return
      }
      // Cochée sans chrono : on demande de quand à quand (RG-65)
      const entryId = item.kind === 'task' && item.date > today ? taskEntryId(item.taskId!, today) : item.id
      setSheet({
        type: 'timeEntry',
        entryId,
        name: item.name,
        estimateMin: item.estimateMin,
        day: item.date > today ? today : item.date,
        plannedTime: item.time,
        plannedMin: item.slotMin,
      })
    },
    [toast, setSheet],
  )

  /** Termine une tâche depuis sa fiche (planifiée ou en réserve). */
  const completeTaskById = useCallback(
    async (task: Task, hasSessions: boolean, spentSec = 0) => {
      const nowMs = Date.now()
      const today = todayOf(nowMs)
      await completeTask(db, task.id, nowMs)
      if (hasSessions) {
        const msg = completionFeedback(spentSec, task.estimateMin)
        if (msg) toast({ text: msg, duration: 4500 })
        return
      }
      setSheet({
        type: 'timeEntry',
        entryId: taskEntryId(task.id, today),
        name: task.name,
        estimateMin: task.estimateMin,
        day: today,
        plannedTime: task.time,
        plannedMin: task.slotMin,
      })
    },
    [toast, setSheet],
  )

  const toggle = useCallback(
    async (item: DayItem) => {
      if (item.status === 'done') await reopenEntry(db, item.id, Date.now())
      else await complete(item)
    },
    [complete],
  )

  const timer = useCallback(
    async (item: DayItem) => {
      if (item.runningSince !== undefined) {
        // seul ce chrono-là s'arrête : une autre tâche lancée en même temps continue
        await pauseTimer(db, Date.now(), item.id)
      } else {
        await startTimerFor(item.id, { onStarted: () => setFocus(item.id) })
      }
    },
    [setFocus, startTimerFor],
  )

  const open = useCallback(
    (item: DayItem) => {
      if (item.kind === 'task' && item.taskId) {
        setSheet({ type: 'task', taskId: item.taskId, entryId: item.virtual ? undefined : item.id })
      } else {
        setSheet({ type: 'occurrence', entryId: item.id })
      }
    },
    [setSheet],
  )

  const postpone = useCallback(
    async (item: DayItem, target: string) => {
      try {
        await postponeEntry(db, item.id, target, Date.now())
        toast({ text: target === 'reserve' ? 'Renvoyée en réserve' : `Reportée au ${dayShort(target)}`, duration: 2500 })
      } catch (e) {
        toast({ text: e instanceof Error ? e.message : 'Action impossible', duration: 3500 })
      }
    },
    [toast],
  )

  const skip = useCallback(
    async (item: DayItem) => {
      await skipEntry(db, item.id, Date.now())
      toast({
        text: 'Occurrence sautée',
        actionLabel: 'Annuler',
        onAction: () => void unskipEntry(db, item.id, Date.now()),
      })
    },
    [toast],
  )

  const remove = useCallback(
    async (item: DayItem) => {
      if (item.kind === 'routine' && item.routineId) {
        const snap = await snapshotRoutine(db, item.routineId)
        await deleteRoutine(db, item.routineId)
        if (snap) toast({ text: 'Routine supprimée', actionLabel: 'Annuler', onAction: () => void restoreRoutine(db, snap) })
        return
      }
      if (!item.taskId) return
      const snap = await snapshotTask(db, item.taskId)
      await deleteTask(db, item.taskId, Date.now())
      if (snap) toast({ text: 'Tâche supprimée', actionLabel: 'Annuler', onAction: () => void restoreTask(db, snap) })
    },
    [toast],
  )

  const recover = useCallback(
    async (item: DayItem) => {
      if (item.status === 'skipped') await unskipEntry(db, item.id, Date.now())
      else if (item.status === 'deleted' && item.taskId) await undeleteTask(db, item.taskId, Date.now())
      else return
      toast({ text: 'Récupérée', duration: 2500 })
    },
    [toast],
  )

  /**
   * Coche ou décoche une étape (sous-tâche ou étape de routine).
   * Cochée sans avoir été chronométrée : on demande de quelle heure à quelle heure, comme pour une tâche.
   * Retourne true si la tâche ou l'occurrence vient d'être terminée.
   */
  const toggleStep = useCallback(
    async (
      target: { entryId?: string; kind: 'task' | 'routine'; parentName: string },
      step: { id: string; name: string; estimateMin?: number; status: 'todo' | 'done' },
    ) => {
      const nowMs = Date.now()
      const today = todayOf(nowMs)
      const checking = step.status === 'todo'
      const finished =
        target.kind === 'routine' && target.entryId
          ? await toggleRoutineStep(db, target.entryId, step.id, nowMs)
          : await toggleSubtask(db, step.id, nowMs)
      if (!checking || !target.entryId) return finished
      const entry = await db.entries.get(target.entryId)
      if (!entry || entry.date > today) return finished
      // une étape de routine revient chaque jour : on ne regarde que le temps de cette occurrence
      const timed =
        target.kind === 'routine'
          ? await db.sessions.where('entryId').equals(entry.id).filter((s) => s.subtaskId === step.id).count()
          : await db.sessions.filter((s) => s.subtaskId === step.id).count()
      if (timed === 0) {
        setSheet({
          type: 'timeEntry',
          entryId: entry.id,
          name: step.name,
          estimateMin: step.estimateMin,
          day: entry.date,
          subtaskId: step.id,
          parentName: target.parentName,
        })
      }
      return finished
    },
    [setSheet],
  )

  return { complete, completeTaskById, toggle, timer, open, postpone, skip, remove, recover, toggleStep }
}
