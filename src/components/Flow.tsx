import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useRef, useState } from 'react'
import { db, getMeta, setMeta } from '../db'
import { pauseTimer } from '../domain/actions'
import { addDays } from '../domain/dates'
import {
  type CountdownMap,
  type Detour,
  EXTRA_MIN,
  FLOW,
  type NowFlow,
  type Waiting,
  blockEntry,
  clearWaiting,
  countedOf,
  detourLeftSec,
  endDetour,
  dueWaiting,
  emptyFlow,
  extendCountdown,
  getFlow,
  moveToEnd,
  pickEntry,
  pickNow,
  targetSec,
} from '../domain/flow'
import { loadItem } from '../domain/queries'
import { type DayItem, computeDayStats } from '../domain/stats'
import { formatMin, plural, timeOfDay } from '../lib/format'
import { useDayItems, useMeta, useNow, useRunningItems } from '../lib/hooks'
import { useItemActions } from '../lib/itemActions'
import { useNav } from '../lib/nav'
import { UNLOCK_EVENTS, keepScreenOn, startAlarm, stopAlarm, unlockSound } from '../lib/sound'
import { useStartTimer } from '../lib/timerStart'
import { PlaceIcon } from './pickers'
import { Icon, btnGhost, btnPrimary, btnSoft } from './ui'

/** Boîte de décision au-dessus de tout : on ne la ferme qu'en choisissant. */
function Decision({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-[57] flex items-end justify-center" role="alertdialog" aria-modal="true" aria-label={label}>
      <div className="anim-fade absolute inset-0 bg-black/55" />
      <div className="anim-sheet relative w-full max-w-md rounded-t-3xl bg-surface px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-5 shadow-2xl">
        {children}
      </div>
    </div>
  )
}

/**
 * Veille sur les chronos : fin du compte à rebours, fin d'un détour, rappel d'une tâche en attente.
 * Chaque fois, une sonnerie (si le son est activé) et une décision à prendre.
 */
export function FlowWatcher() {
  const { today, setFocus } = useNav()
  const running = useRunningItems()
  const now = useNow(1000)
  const countdowns = useMeta<CountdownMap>(FLOW.countdown, {})
  const waiting = useMeta<Waiting>(FLOW.waiting, {})
  const detour = useMeta<Detour | null>(FLOW.detour, null)
  const soundOn = useMeta<boolean>(FLOW.sound, true)
  const actions = useItemActions()
  const [deferring, setDeferring] = useState<DayItem | null>(null)

  // le son n'est permis qu'après un toucher : on le « réveille » à chaque toucher
  useEffect(() => {
    for (const ev of UNLOCK_EVENTS) window.addEventListener(ev, unlockSound, { passive: true, capture: true })
    return () => {
      for (const ev of UNLOCK_EVENTS) window.removeEventListener(ev, unlockSound, { capture: true })
    }
  }, [])

  /* ---- compte à rebours à zéro ---- */
  const over = (running ?? [])
    .map(({ item }) => {
      const c = countedOf(item, now)
      const cd = countdowns[c.key]
      const target = targetSec(cd, c.estimateMin)
      return target !== undefined && c.spentSec >= target ? { item, c, cd, target } : null
    })
    .find((x) => x !== null)

  /* ---- détour ---- */
  // 5 minutes passées : le chrono de la tâche repart tout seul, et on le signale
  const [detourBack, setDetourBack] = useState<string | null>(null)
  const detourOver = !!detour && detourLeftSec(detour, now) <= 0
  useEffect(() => {
    if (!detourOver) return
    void (async () => {
      const id = await endDetour(db, Date.now())
      const item = id ? await loadItem(db, id) : null
      if (item) setDetourBack(item.name)
    })()
  }, [detourOver])

  /* ---- tâches en attente arrivées à leur rappel ---- */
  const [waitBack, setWaitBack] = useState<DayItem | null>(null)
  const startTimerFor = useStartTimer()
  const handling = useRef(new Set<string>())
  const due = dueWaiting(waiting, now).join(',')
  useEffect(() => {
    if (!due) return
    for (const id of due.split(',')) {
      if (handling.current.has(id)) continue
      handling.current.add(id)
      void (async () => {
        const item = await loadItem(db, id)
        if (item && item.status === 'todo' && item.date === today) {
          await pickEntry(db, today, id)
          setWaitBack(item)
        } else await clearWaiting(db, id)
        handling.current.delete(id)
      })()
    }
  }, [due, today])

  // l'alarme sonne sans arrêt tant qu'une décision attend ; elle se tait dès que tu choisis
  const ringing = soundOn && (!!over || !!detourBack || !!waitBack)
  useEffect(() => {
    if (!ringing) return
    startAlarm()
    return stopAlarm
  }, [ringing])

  // écran allumé tant qu'un chrono tourne ou qu'un détour est en cours, pour que l'alarme puisse sonner
  const awake = soundOn && ((running?.length ?? 0) > 0 || !!detour)
  useEffect(() => {
    void keepScreenOn(awake)
    if (!awake) return
    // le téléphone rend la main en passant en arrière-plan : on la redemande au retour
    const again = () => document.visibilityState === 'visible' && void keepScreenOn(true)
    document.addEventListener('visibilitychange', again)
    return () => {
      document.removeEventListener('visibilitychange', again)
      void keepScreenOn(false)
    }
  }, [awake])

  if (deferring) {
    const item = deferring
    const done = () => {
      setDeferring(null)
      setFocus(null)
    }
    return (
      <Decision label="Reporter le reste">
        <h2 className="text-lg font-semibold">Reporter le reste</h2>
        <p className="mt-1 text-sm text-muted">
          « {item.name} » est en pause. Si elle est trop grosse, découpe-la en étapes avant de la reprendre.
        </p>
        <div className="mt-4 space-y-2">
          <button
            type="button"
            className={`${btnPrimary} w-full py-3`}
            onClick={async () => {
              await moveToEnd(db, item.id)
              done()
            }}
          >
            Plus tard aujourd'hui
          </button>
          {item.kind === 'task' && (
            <div className="flex gap-2">
              <button
                type="button"
                className={`${btnSoft} flex-1 py-3`}
                onClick={async () => {
                  await actions.postpone(item, addDays(today, 1))
                  done()
                }}
              >
                Demain
              </button>
              <button
                type="button"
                className={`${btnSoft} flex-1 py-3`}
                onClick={async () => {
                  await actions.postpone(item, 'reserve')
                  done()
                }}
              >
                Réserve
              </button>
            </div>
          )}
        </div>
      </Decision>
    )
  }

  if (over) {
    const { item, c, cd } = over
    const isStep = !!c.step
    return (
      <Decision label="Temps écoulé">
        <div className="flex items-center gap-2 text-bad">
          <Icon name="bell" className="size-5" />
          <h2 className="text-lg font-semibold">Temps écoulé</h2>
        </div>
        <p className="mt-1 text-sm text-muted">
          <span className="font-semibold text-ink">« {c.name} »</span>
          {c.estimateMin ? ` · prévu ${formatMin(c.estimateMin)}` : ' · tranche de 15 min'}
          {cd?.extraUsed ? ' · déjà prolongé' : ''}
        </p>
        <div className="mt-4 space-y-2">
          <button
            type="button"
            className={`${btnPrimary} w-full py-3`}
            onClick={async () => {
              if (c.step) {
                const finished = await actions.toggleStep({ entryId: item.id, kind: item.kind, parentName: item.name }, c.step)
                if (finished) setFocus(null)
              } else {
                await actions.complete(item)
                setFocus(null)
              }
            }}
          >
            <Icon name="check" className="size-4" strokeWidth={3} />
            {isStep ? "Étape finie" : 'Fini'}
          </button>
          {!cd?.extraUsed && (
            <button type="button" className={`${btnSoft} w-full py-3`} onClick={() => void extendCountdown(db, c.key, c.spentSec, Date.now())}>
              Encore {EXTRA_MIN} min (une seule fois)
            </button>
          )}
          <button
            type="button"
            className={`${btnGhost} w-full py-3`}
            onClick={async () => {
              await pauseTimer(db, Date.now(), item.id)
              setDeferring(item)
            }}
          >
            Je reporte le reste
          </button>
        </div>
      </Decision>
    )
  }

  if (waitBack) {
    const item = waitBack
    return (
      <Decision label="Fin de l'attente">
        <div className="flex items-center gap-2 text-bad">
          <Icon name="bell" className="size-5" />
          <h2 className="text-lg font-semibold">Fin de l'attente</h2>
        </div>
        <p className="mt-1 text-sm text-muted">
          Reprends <span className="font-semibold text-ink">« {item.name} »</span> : elle est revenue en haut de ta journée.
        </p>
        <div className="mt-4 space-y-2">
          <button
            type="button"
            className={`${btnPrimary} w-full py-3`}
            onClick={() => {
              setWaitBack(null)
              void startTimerFor(item.id, { onStarted: () => setFocus(item.id) })
            }}
          >
            <Icon name="play" fill className="size-4" />
            Je m'y remets
          </button>
          <button type="button" className={`${btnGhost} w-full py-3`} onClick={() => setWaitBack(null)}>
            Juste après ma tâche en cours
          </button>
        </div>
      </Decision>
    )
  }

  if (detourBack) {
    return (
      <Decision label="Détour terminé">
        <div className="flex items-center gap-2 text-bad">
          <Icon name="bell" className="size-5" />
          <h2 className="text-lg font-semibold">Détour terminé</h2>
        </div>
        <p className="mt-1 text-sm text-muted">
          Les 5 minutes sont passées : le chrono de <span className="font-semibold text-ink">« {detourBack} »</span> est reparti. Si ça
          t'intrigue encore, note-le pour plus tard.
        </p>
        <button type="button" className={`${btnPrimary} mt-4 w-full py-3`} onClick={() => setDetourBack(null)}>
          Je reviens à ma tâche
        </button>
      </Decision>
    )
  }

  return null
}

/** À la première ouverture de la journée : la règle du jour, et ce que la journée représente. */
export function MorningScreen() {
  const { today } = useNav()
  const seen = useLiveQuery(async () => ({ day: await getMeta<string | null>(db, FLOW.morning, null) }), [])
  const items = useDayItems(today, today)
  const now = useNow(60_000)
  const open = items?.filter((i) => i.status === 'todo') ?? []
  if (!seen || !items || seen.day === today) return null
  const s = computeDayStats(items, now)
  return (
    <div className="anim-fade fixed inset-0 z-[52] flex flex-col justify-center bg-bg px-7" role="dialog" aria-modal="true" aria-label="Début de journée">
      <div className="mx-auto w-full max-w-sm">
        <div className="text-xs font-semibold uppercase tracking-wide text-accent">Début de journée</div>
        <h1 className="mt-2 text-4xl font-bold leading-tight tracking-tight">Tu n'as pas le temps.</h1>
        {open.length === 0 && <p className="mt-5 text-lg text-muted">Rien de prévu pour l'instant : fais ta liste, et fixe un temps à chaque tâche.</p>}
        <p className={`mt-5 text-lg ${open.length === 0 ? 'hidden' : ''}`}>
          {plural(open.length, 'chose à faire', 'choses à faire')}
          {s.remainingMin > 0 && (
            <>
              {' · '}
              <span className="font-semibold">{formatMin(s.remainingMin)}</span> prévues
            </>
          )}
        </p>
        {s.remainingMin > 0 && (
          <p className="mt-1 text-muted">
            En enchaînant sans pause, tu finis vers <span className="font-semibold text-ink">{timeOfDay(now + s.remainingMin * 60_000)}</span>.
          </p>
        )}
        {s.noEstimate > 0 && <p className="mt-1 text-sm text-warn">{plural(s.noEstimate, 'tâche sans durée', 'tâches sans durée')} : fixe-leur un temps.</p>}
        <button type="button" className={`${btnPrimary} mt-8 w-full py-3.5 text-base`} onClick={() => void setMeta(db, FLOW.morning, today)}>
          C'est parti
        </button>
      </div>
    </div>
  )
}

/** État du bandeau « Maintenant » pour la liste du jour : tâche proposée, bloquées, en attente. */
export function useNowFlow(open: DayItem[], now: number) {
  const { today } = useNav()
  const flow = useLiveQuery(() => getFlow(db, today), [today]) ?? emptyFlow(today)
  const waiting = useMeta<Waiting>(FLOW.waiting, {})
  const choice = pickNow(open, flow, waiting, now)
  /** Petite mention sur la ligne de la tâche. */
  const flagOf = (item: DayItem): string | undefined => {
    const w = waiting[item.id]
    if (w && w.until > now) return `en attente · rappel ${timeOfDay(w.until)}`
    if (flow.cut === item.id) return 'coupée · à reprendre'
    if (flow.blocked.includes(item.id)) return 'bloquée'
    return undefined
  }
  return { flow, waiting, choice, flagOf }
}

/** Bandeau en tête de liste : la tâche à faire maintenant, sans cacher le reste de la journée. */
export function NowBanner({
  open,
  flow,
  choice,
  picking,
  setPicking,
}: {
  open: DayItem[]
  flow: NowFlow
  choice: ReturnType<typeof pickNow>
  picking: boolean
  setPicking: (p: boolean) => void
}) {
  const { today } = useNav()
  const actions = useItemActions()
  const busy = open.some((i) => i.runningSince !== undefined)
  const item = choice.item

  if (picking) {
    return (
      <div className="mt-3 flex items-center gap-3 rounded-2xl bg-accent px-4 py-3 text-on-accent">
        <span className="flex-1 text-sm font-semibold">Touche la tâche que tu veux faire maintenant</span>
        <button type="button" className="rounded-xl bg-on-accent/20 px-3 py-1.5 text-sm font-medium" onClick={() => setPicking(false)}>
          Annuler
        </button>
      </div>
    )
  }

  if (!item) {
    if (!choice.stuck || busy) return null
    return (
      <div className="mt-3 rounded-2xl border border-line bg-surface px-4 py-3">
        <div className="text-sm font-semibold">Tout le reste est bloqué ou en attente</div>
        <div className="mt-2 flex gap-2">
          <button type="button" className={`${btnSoft} flex-1`} onClick={() => void setMeta(db, FLOW.now, { ...flow, blocked: [] })}>
            Débloquer tout
          </button>
          <button type="button" className={`${btnGhost} flex-1`} onClick={() => setPicking(true)}>
            Choisir
          </button>
        </div>
      </div>
    )
  }

  // un chrono tourne déjà : on annonce seulement la suite, pour enchaîner sans réfléchir
  if (busy) {
    return (
      <div className="mt-3 flex items-center gap-2 rounded-2xl border border-line bg-surface px-4 py-2.5 text-sm">
        <span className="text-xs font-semibold uppercase tracking-wide text-muted">Ensuite</span>
        <span className="min-w-0 flex-1 truncate font-medium">{item.name}</span>
        {item.estimateMin ? <span className="shrink-0 text-xs text-muted">{formatMin(item.estimateMin)}</span> : null}
      </div>
    )
  }

  const cut = choice.reason === 'cut'
  return (
    <div className={`mt-3 rounded-2xl px-4 py-3.5 shadow-sm ${cut ? 'bg-warn-soft' : 'bg-accent-soft'}`}>
      <div className={`text-xs font-semibold uppercase tracking-wide ${cut ? 'text-warn' : 'text-accent'}`}>
        {cut ? 'À reprendre · tâche coupée' : 'Maintenant'}
      </div>
      <div className="mt-1 flex items-center gap-1.5">
        <span className="min-w-0 break-words text-lg font-semibold leading-snug">{item.name}</span>
        <PlaceIcon onSite={item.onSite} />
      </div>
      <div className="mt-0.5 text-sm text-muted">
        {item.time ? `${item.time} · ` : ''}
        {item.estimateMin ? formatMin(item.estimateMin) : 'durée ? · 15 min pour commencer'}
        {item.spentSec > 0 ? ` · déjà ${formatMin(Math.max(1, Math.round(item.spentSec / 60)))}` : ''}
      </div>
      <div className="mt-3 flex gap-2">
        <button type="button" className={`${btnPrimary} flex-1 py-3`} onClick={() => void actions.timer(item)}>
          <Icon name="play" fill className="size-4" />
          {item.spentSec > 0 ? 'Reprendre' : 'Démarrer'}
        </button>
        <button type="button" className={`${btnGhost} px-3`} onClick={() => void blockEntry(db, today, item.id)}>
          Bloqué
        </button>
        <button type="button" className={`${btnGhost} px-3`} onClick={() => setPicking(true)}>
          Changer
        </button>
      </div>
    </div>
  )
}
