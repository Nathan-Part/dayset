import { type ReactNode, createContext, useCallback, useContext, useState } from 'react'
import { Icon, btnGhost, btnPrimary, btnSoft } from '../components/ui'
import { db } from '../db'
import { startTimer } from '../domain/actions'
import { onTimerStarted } from '../domain/flow'
import { loadItem } from '../domain/queries'

export interface StartOptions {
  /** Étape (sous-tâche ou étape de routine) à chronométrer. */
  subtaskId?: string
  /** Appelé une fois le chrono lancé (ouvrir l'écran focus, fermer une fiche…). */
  onStarted?: () => void
}

type Start = (entryId: string, opts?: StartOptions) => Promise<void>

interface Ask extends StartOptions {
  entryId: string
  name: string
  others: string[]
}

const TimerStartContext = createContext<Start>(async () => {})

/**
 * Lancer un chrono pendant qu'une autre tâche tourne : on demande si c'est en même temps
 * (les deux continuent, chacune avec ses vraies heures) ou à la place (l'autre se met en pause).
 */
export const useStartTimer = () => useContext(TimerStartContext)

export function TimerStartProvider({ children }: { children: ReactNode }) {
  const [ask, setAsk] = useState<Ask | null>(null)

  const start = useCallback<Start>(async (entryId, opts = {}) => {
    const running = await db.sessions.where('running').equals(1).toArray()
    const others = running.filter((s) => s.entryId !== entryId)
    if (others.length === 0) {
      await startTimer(db, entryId, Date.now(), opts.subtaskId)
      await onTimerStarted(db, entryId, Date.now())
      opts.onStarted?.()
      return
    }
    const names: string[] = []
    for (const s of others) {
      const it = await loadItem(db, s.entryId)
      if (it) names.push(it.name)
    }
    const target = await loadItem(db, entryId)
    const step = target?.subtasks.find((x) => x.id === opts.subtaskId)
    setAsk({ entryId, ...opts, name: step ? step.name : (target?.name ?? 'cette tâche'), others: names })
  }, [])

  const go = async (alongside: boolean) => {
    if (!ask) return
    setAsk(null)
    await startTimer(db, ask.entryId, Date.now(), ask.subtaskId, { alongside })
    await onTimerStarted(db, ask.entryId, Date.now())
    ask.onStarted?.()
  }

  const othersLabel = ask ? (ask.others.length === 1 ? `«\u00a0${ask.others[0]}\u00a0»` : `${ask.others.length} tâches`) : ''

  return (
    <TimerStartContext.Provider value={start}>
      {children}
      {ask && (
        <div className="fixed inset-0 z-[55] flex items-end justify-center" role="dialog" aria-modal="true" aria-label="Un chrono tourne déjà">
          <div className="anim-fade absolute inset-0 bg-black/45" onClick={() => setAsk(null)} />
          <div className="anim-sheet relative w-full max-w-md rounded-t-3xl bg-surface px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-5 shadow-2xl">
            <h2 className="text-lg font-semibold">Un chrono tourne déjà</h2>
            <p className="mt-1 text-sm text-muted">
              {othersLabel} {ask.others.length === 1 ? 'est' : 'sont'} en cours. Comment lancer{' '}
              <span className="font-semibold text-ink">{`«\u00a0${ask.name}\u00a0»`}</span> ?
            </p>
            <div className="mt-4 space-y-2">
              <button type="button" className={`${btnPrimary} w-full py-3`} onClick={() => void go(true)}>
                <Icon name="play" fill className="size-4" />
                En même temps
              </button>
              <button type="button" className={`${btnSoft} w-full py-3`} onClick={() => void go(false)}>
                <Icon name="pause" className="size-4" />
                Mettre {othersLabel} en pause
              </button>
              <button type="button" className={`${btnGhost} w-full`} onClick={() => setAsk(null)}>
                Annuler
              </button>
            </div>
            <p className="mt-3 text-xs text-muted">
              En même temps : chaque tâche garde ses vraies heures, et le bilan montre les heures en commun.
            </p>
          </div>
        </div>
      )}
    </TimerStartContext.Provider>
  )
}
