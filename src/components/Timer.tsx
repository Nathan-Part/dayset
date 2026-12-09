import { useLiveQuery } from 'dexie-react-hooks'
import { useState } from 'react'
import { db, getMeta, setMeta } from '../db'
import { pauseTimer } from '../domain/actions'
import {
  type CountdownMap,
  DETOUR_MIN,
  type Detour,
  FLOW,
  type Intents,
  type LaterNote,
  SLICE_UNKNOWN_MIN,
  addLater,
  countedOf,
  detourLeftSec,
  endDetour,
  startDetour,
  markCut,
  setIntent,
  setWaiting,
  targetSec,
} from '../domain/flow'
import { loadItem } from '../domain/queries'
import { type DayItem, currentStep, liveSpentSec, liveStepSec } from '../domain/stats'
import { formatClock, formatMin } from '../lib/format'
import { useMeta, useNow, useRunningItems } from '../lib/hooks'
import { useItemActions } from '../lib/itemActions'
import { useNav } from '../lib/nav'
import { useStartTimer } from '../lib/timerStart'
import { useToast } from '../lib/toast'
import { Chip, Icon, type IconName, Sheet, btnGhost, btnPrimary, inputClass } from './ui'

const LONG_SEC = 3600
const SNOOZE_KEY = 'longTaskSnooze'

/** Clé de l'alerte « plus d'une heure » : la tâche (sur tous ses jours) ou le passage de routine. */
const alertKey = (item: DayItem) => item.taskId ?? item.id

/** Temps total sur une tâche sans durée prévue, tous jours confondus. */
function longTaskSec(item: DayItem, now: number): number | undefined {
  if (item.estimateMin) return undefined
  return liveSpentSec(item, now) + (item.otherDaysSec ?? 0)
}

/** L'alerte est-elle à montrer ? Elle est masquée jusqu'au temps choisi avec « Me le rappeler dans… ». */
function useLongTaskAlert(item: DayItem | undefined, now: number) {
  const snooze = useLiveQuery(() => getMeta<Record<string, number>>(db, SNOOZE_KEY, {}), [])
  if (!item || snooze === undefined) return { show: false, total: 0 }
  const total = longTaskSec(item, now)
  if (total === undefined || total < LONG_SEC) return { show: false, total: total ?? 0 }
  return { show: total >= (snooze[alertKey(item)] ?? 0), total }
}

/** Plus d'une heure sur une tâche sans durée : on invite à changer de tâche ou à s'arrêter. */
function LongTaskAlert({ item, total }: { item: DayItem; total: number }) {
  const remind = async (min: number) => {
    const all = await getMeta<Record<string, number>>(db, SNOOZE_KEY, {})
    await setMeta(db, SNOOZE_KEY, { ...all, [alertKey(item)]: total + min * 60 })
  }
  return (
    <div className="mt-5 w-full max-w-xs rounded-2xl bg-bad-soft px-4 py-3 text-center">
      <p className="text-sm font-semibold text-bad">Change de tâche ou arrête-toi pour mieux gérer ton temps !</p>
      <div className="mt-2 text-xs text-muted">Me le rappeler dans</div>
      <div className="mt-1.5 flex justify-center gap-1.5">
        {[15, 30, 60].map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => void remind(m)}
            className="rounded-full bg-surface px-3 py-1 text-xs font-semibold text-ink active:scale-95"
          >
            {formatMin(m)}
          </button>
        ))}
      </div>
    </div>
  )
}

/** Hauteur d'une ligne du mini-lecteur (rem), pour décaler le bouton + et le bas de page. */
export const PLAYER_ROW_REM = 3.25

/** Barre visible sur tous les onglets tant qu'un chrono tourne : une ligne par tâche en cours. */
export function MiniPlayer() {
  const running = useRunningItems()
  const now = useNow(1000)
  const detour = useMeta<Detour | null>(FLOW.detour, null)
  if (!running?.length && !detour) return null
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+4.25rem)] z-30 flex justify-center px-3">
      <div className="flex w-full max-w-md flex-col gap-1">
        {detour && <DetourRow detour={detour} now={now} />}
        {(running ?? []).map(({ item }) => (
          <MiniRow key={item.id} item={item} now={now} together={(running?.length ?? 0) > 1} />
        ))}
      </div>
    </div>
  )
}

/** Pendant un détour, le chrono de la tâche est arrêté : cette ligne montre les minutes qui restent. */
function DetourRow({ detour, now }: { detour: Detour; now: number }) {
  const { setFocus } = useNav()
  return (
    <div className="pointer-events-auto flex w-full items-center gap-3 rounded-2xl bg-warn px-3 py-2 text-surface shadow-lg">
      <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => setFocus(detour.entryId)}>
        <Icon name="detour" className="size-4 shrink-0" />
        <span className="truncate text-sm font-semibold">Détour · tâche en pause</span>
      </button>
      <span className="text-lg font-semibold tabular">{formatClock(Math.max(0, detourLeftSec(detour, now)))}</span>
      <button
        type="button"
        onClick={() => void endDetour(db, Date.now())}
        className="rounded-full bg-surface/25 px-3 py-1.5 text-xs font-semibold active:scale-95"
      >
        Je reviens
      </button>
    </div>
  )
}

function MiniRow({ item, now, together }: { item: DayItem; now: number; together: boolean }) {
  const { setFocus } = useNav()
  const alert = useLongTaskAlert(item, now)
  // sur une tâche ou une routine découpée, le chrono affiché est celui de l'étape en cours
  const step = item.runningSubtaskId ? item.subtasks.find((x) => x.id === item.runningSubtaskId) : undefined
  const spent = step ? liveStepSec(item, step.id, now) : liveSpentSec(item, now)
  const est = step ? step.estimateMin : item.estimateMin
  // compte à rebours : le temps qu'il reste, pas le temps passé
  const countdowns = useMeta<CountdownMap>(FLOW.countdown, {})
  const intents = useMeta<Intents>(FLOW.intent, {})
  const target = targetSec(countdowns[countedOf(item, now).key], est)
  const left = target !== undefined ? target - spent : undefined
  const intent = step ? undefined : intents[item.id]
  return (
    <div className="pointer-events-auto flex w-full items-center gap-3 rounded-2xl bg-accent px-3 py-2 text-on-accent shadow-lg">
      <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setFocus(item.id)}>
        <div className="truncate text-sm font-semibold">{step ? step.name : item.name}</div>
        {alert.show ? (
          <div className="mt-0.5 w-fit max-w-full truncate rounded-md bg-bad px-1.5 text-xs font-semibold text-on-accent">
            Plus d'1 h : change de tâche ou arrête-toi !
          </div>
        ) : (
          <div className="truncate text-xs opacity-80">
            {intent ? intent : step ? `Étape de « ${item.name} »` : together ? 'En même temps' : left !== undefined ? 'Temps restant' : 'Chrono en cours'}
            {est ? ` · prévu ${formatMin(est)}` : ''}
          </div>
        )}
      </button>
      <span className="text-lg font-semibold tabular">
        {left === undefined ? formatClock(spent) : left >= 0 ? formatClock(left) : `+${formatClock(-left)}`}
      </span>
      <button
        type="button"
        aria-label={`Mettre en pause ${item.name}`}
        onClick={() => void pauseTimer(db, Date.now(), item.id)}
        className="flex size-9 items-center justify-center rounded-full bg-on-accent/20 active:scale-90"
      >
        <Icon name="pause" className="size-4" />
      </button>
    </div>
  )
}

/** Écran focus : chrono plein écran sur la tâche en cours (E8). */
export function FocusScreen({ entryId, onClose }: { entryId: string; onClose: () => void }) {
  const item = useLiveQuery(() => loadItem(db, entryId), [entryId])
  const note = useLiveQuery(async () => {
    const e = await db.entries.get(entryId)
    if (e?.taskId) return (await db.tasks.get(e.taskId))?.note
    if (e?.routineId) return (await db.routines.get(e.routineId))?.note
  }, [entryId])
  const now = useNow(1000)
  const { complete, toggleStep } = useItemActions()
  const { setFocus } = useNav()
  const startTimerFor = useStartTimer()
  const alert = useLongTaskAlert(item ?? undefined, now)
  // les autres tâches chronométrées en même temps
  const others = (useRunningItems() ?? []).filter((r) => r.item.id !== entryId)
  const { today, setSheet } = useNav()
  const toast = useToast()
  const countdowns = useMeta<CountdownMap>(FLOW.countdown, {})
  const intents = useMeta<Intents>(FLOW.intent, {})
  const detour = useMeta<Detour | null>(FLOW.detour, null)
  const later = useMeta<LaterNote[]>(FLOW.later, [])
  const [panel, setPanel] = useState<'later' | 'wait' | null>(null)
  const [laterText, setLaterText] = useState('')

  if (!item) return null
  const subtasks = item.subtasks
  const running = item.runningSince !== undefined
  // découpée : le grand chrono est celui de l'étape (en cours, ou la prochaine à faire), pas le total
  const currentSub = currentStep(item)
  const totalSpent = liveSpentSec(item, now)
  const spent = currentSub ? liveStepSec(item, currentSub.id, now) : totalSpent
  const estMin = currentSub ? currentSub.estimateMin : item.estimateMin
  // compte à rebours : la durée prévue, ou la tranche accordée (15 min sans durée, 10 min de rallonge)
  const est = targetSec(countdowns[countedOf(item, now).key], estMin)
  const over = est !== undefined && spent > est
  const ratio = est ? Math.min(1, spent / est) : 0
  const extended = !!estMin && est !== undefined && est > estMin * 60
  const onDetour = !!detour && detour.entryId === item.id
  const pendingNotes = later.filter((n) => n.kind === 'note').length

  return (
    <div role="dialog" aria-modal="true" aria-label="Chrono" className="anim-fade fixed inset-0 z-50 flex flex-col bg-bg px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-[max(1rem,env(safe-area-inset-top))]">
      <div className="flex items-center justify-between">
        <button type="button" onClick={onClose} aria-label="Réduire" className="-ml-2 rounded-full p-2 text-muted active:bg-surface">
          <Icon name="down" className="size-6" />
        </button>
        <span className="text-xs font-semibold uppercase tracking-wide text-muted">
          {running ? 'En cours' : 'En pause'}
        </span>
        <span className="size-10" />
      </div>

      <div className="flex flex-1 flex-col items-center justify-center overflow-y-auto py-4 text-center">
        {currentSub ? (
          <>
            <div className="max-w-xs text-sm text-muted">
              {item.name}
              {item.kind === 'routine' ? ' · routine' : ''}
            </div>
            <div className="mt-2 text-xs font-semibold uppercase tracking-wide text-accent">
              {running ? 'Étape en cours' : 'Prochaine étape'} · {subtasks.indexOf(currentSub) + 1}/{subtasks.length}
            </div>
            <div className="mt-1 max-w-xs text-xl font-semibold">{currentSub.name}</div>
          </>
        ) : (
          <>
            <div className="max-w-xs text-xl font-semibold">{item.name}</div>
            {item.kind === 'routine' && <div className="mt-1 text-sm text-muted">routine</div>}
            {/* le plan, en une ligne : il reste sous les yeux tant que le chrono tourne */}
            <input
              key={intents[item.id] ?? ''}
              defaultValue={intents[item.id] ?? ''}
              onBlur={(e) => void setIntent(db, item.id, e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
              enterKeyHint="done"
              aria-label="Ce que je fais exactement"
              placeholder={estMin ? 'Je fais quoi exactement ? (facultatif)' : 'Quelle est la première étape ?'}
              className="mt-3 w-full max-w-xs rounded-xl border border-dashed border-line bg-transparent px-3 py-2 text-center text-sm text-accent outline-none placeholder:text-muted focus:border-accent"
            />
          </>
        )}
        <div className={`mt-8 text-7xl font-light tabular tracking-tight ${over ? 'text-bad' : ''}`}>
          {est === undefined ? formatClock(spent) : over ? `+${formatClock(spent - est)}` : formatClock(est - spent)}
        </div>
        {est !== undefined ? (
          <>
            <div className={`mt-3 text-sm ${over ? 'font-semibold text-bad' : 'text-muted'}`}>
              {over ? 'Temps écoulé' : 'Temps restant'} · passé {formatClock(spent)}
              {estMin ? ` · prévu ${formatMin(estMin)}` : ` · tranche de ${SLICE_UNKNOWN_MIN} min`}
              {extended ? ' · prolongé' : ''}
            </div>
            <div className="mt-4 h-2 w-64 overflow-hidden rounded-full bg-line">
              <div
                className={`h-full rounded-full ${over ? 'bg-bad' : 'bg-accent'}`}
                style={{ width: `${(over ? 1 : ratio) * 100}%` }}
              />
            </div>
          </>
        ) : (
          <div className="mt-3 text-sm text-warn">
            {currentSub ? 'Pas de durée pour cette étape' : 'Pas de durée'} : le chrono partira pour {SLICE_UNKNOWN_MIN} min
          </div>
        )}
        {onDetour && detour && (
          <div className="mt-5 flex w-full max-w-xs items-center gap-3 rounded-2xl bg-warn-soft px-4 py-3 text-left text-warn">
            <Icon name="detour" className="size-5 shrink-0" />
            <span className="flex-1 text-sm font-semibold tabular">Détour · reste {formatClock(Math.max(0, detourLeftSec(detour, now)))}</span>
            <button type="button" className="rounded-xl bg-surface px-3 py-1.5 text-sm font-semibold text-ink" onClick={() => void endDetour(db, Date.now())}>
              Je reviens
            </button>
          </div>
        )}
        {alert.show && <LongTaskAlert item={item} total={alert.total} />}
        {(subtasks.length > 0 || !!item.otherDaysSec) && (
          <div className="mt-3 text-xs text-muted tabular">
            Total {item.kind === 'routine' ? 'routine' : 'tâche'} : {formatClock(totalSpent + (item.otherDaysSec ?? 0))}
            {item.estimateMin ? ` / ${formatMin(item.estimateMin)}` : ''}
            {item.otherDaysSec ? ` · dont ${formatMin(Math.round(item.otherDaysSec / 60))} les autres jours` : ''}
          </div>
        )}
        {subtasks.length > 0 && (
          <div className="mt-8 w-full max-w-xs text-left">
            <ul className="divide-y divide-line rounded-2xl border border-line bg-surface">
              {subtasks.map((st) => {
                const stSpent = liveStepSec(item, st.id, now)
                const stOver = !!st.estimateMin && stSpent > st.estimateMin * 60
                const isCurrent = currentSub?.id === st.id
                return (
                  <li key={st.id} className="flex items-center gap-2.5 px-3 py-2 text-sm">
                    <button
                      type="button"
                      aria-label={st.status === 'done' ? 'Décocher' : 'Cocher'}
                      onClick={async () => {
                        // étape cochée : le chrono se met en pause, tu relances la suivante quand tu es prêt
                        const finished = await toggleStep({ entryId: item.id, kind: item.kind, parentName: item.name }, st)
                        if (finished) onClose()
                      }}
                      className={`flex size-6 shrink-0 items-center justify-center rounded-full border-2 ${
                        st.status === 'done' ? 'border-good bg-good text-on-accent' : 'border-line text-transparent'
                      }`}
                    >
                      <Icon name="check" className="size-3" strokeWidth={3} />
                    </button>
                    <button
                      type="button"
                      disabled={st.status === 'done' || item.status !== 'todo'}
                      onClick={() => void startTimerFor(entryId, { subtaskId: st.id })}
                      className={`min-w-0 flex-1 break-words text-left leading-snug ${st.status === 'done' ? 'text-muted line-through' : ''} ${
                        isCurrent ? 'font-semibold text-accent' : ''
                      }`}
                    >
                      {st.name}
                    </button>
                    <span className={`text-xs tabular ${stOver ? 'font-semibold text-bad' : 'text-muted'}`}>
                      {stSpent > 0 ? formatClock(stSpent) : ''}
                      {stSpent > 0 && st.estimateMin ? ' / ' : ''}
                      {st.estimateMin ? formatMin(st.estimateMin) : ''}
                    </span>
                  </li>
                )
              })}
            </ul>
          </div>
        )}
        {note && <p className="mt-6 max-w-xs whitespace-pre-wrap text-sm text-muted">{note}</p>}
        {others.length > 0 && (
          <div className="mt-6 w-full max-w-xs">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted">Aussi en cours</div>
            <ul className="mt-1.5 space-y-1.5">
              {others.map(({ item: o }) => (
                <li key={o.id}>
                  <button
                    type="button"
                    onClick={() => setFocus(o.id)}
                    className="flex w-full items-center gap-2 rounded-xl bg-accent-soft px-3 py-2 text-left text-sm text-accent"
                  >
                    <span className="min-w-0 flex-1 truncate font-medium">{o.name}</span>
                    <span className="font-semibold tabular">{formatClock(liveSpentSec(o, now))}</span>
                    <Icon name="right" className="size-4 shrink-0" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <div className="mx-auto mb-3 grid w-full max-w-sm grid-cols-4 gap-2">
        <Tool icon="pencil" label={pendingNotes ? `Plus tard · ${pendingNotes}` : 'Plus tard'} onClick={() => setPanel('later')} />
        <Tool
          icon="detour"
          label={`Détour ${DETOUR_MIN} min`}
          disabled={!running || onDetour}
          onClick={() => void startDetour(db, item.id, Date.now())}
        />
        <Tool icon="hourglass" label="En attente" disabled={item.status !== 'todo'} onClick={() => setPanel('wait')} />
        <Tool
          icon="hand"
          label="Je suis coupé"
          disabled={!running}
          onClick={async () => {
            // le chrono s'arrête, et la tâche reste en tête de liste jusqu'à sa reprise
            await pauseTimer(db, Date.now(), item.id)
            await markCut(db, today, item.id)
            toast({ text: 'Tâche gardée en haut : reprends-la dès que tu peux.', duration: 3500 })
            onClose()
          }}
        />
      </div>

      {panel === 'later' && (
        <Sheet title="Plus tard" onClose={() => setPanel(null)}>
          <p className="mt-1 text-sm text-muted">Une ligne, juste assez pour comprendre. Tu rangeras ça après la tâche.</p>
          <form
            className="mt-3 flex gap-2"
            onSubmit={async (e) => {
              e.preventDefault()
              if (!laterText.trim()) return
              await addLater(db, laterText, item.name, Date.now())
              setLaterText('')
              setPanel(null)
              toast({ text: 'Noté. Retour à ta tâche.', duration: 2000 })
            }}
          >
            <input
              autoFocus
              value={laterText}
              onChange={(e) => setLaterText(e.target.value)}
              placeholder="Une idée, une question, une envie…"
              enterKeyHint="done"
              className={inputClass}
            />
            <button type="submit" className={btnPrimary} disabled={!laterText.trim()}>
              Noter
            </button>
          </form>
        </Sheet>
      )}

      {panel === 'wait' && (
        <Sheet title="En attente" onClose={() => setPanel(null)}>
          <p className="mt-1 text-sm text-muted">
            Machine lancée, message envoyé, résultat attendu : le chrono se met en pause et tu passes à autre chose. Au rappel, la tâche
            revient en haut.
          </p>
          <div className="mt-4 text-xs font-semibold uppercase tracking-wide text-muted">Me le rappeler dans</div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {[10, 20, 40, 60, 120].map((m) => (
              <Chip
                key={m}
                onClick={async () => {
                  const t = Date.now()
                  await pauseTimer(db, t, item.id)
                  await setWaiting(db, item.id, t + m * 60_000)
                  toast({ text: `En attente : rappel dans ${formatMin(m)}.`, duration: 3000 })
                  setPanel(null)
                  onClose()
                }}
              >
                {formatMin(m)}
              </Chip>
            ))}
          </div>
        </Sheet>
      )}

      <div className="mx-auto flex w-full max-w-sm gap-3">
        <button
          type="button"
          className={`${btnGhost} flex-1 py-3.5 text-base`}
          onClick={() => void (running ? pauseTimer(db, Date.now(), item.id) : startTimerFor(item.id))}
        >
          <Icon name={running ? 'pause' : 'play'} fill={!running} className="size-5" />
          {running ? 'Pause' : currentSub && !(currentSub.spentSec ?? 0) ? 'Lancer' : 'Reprendre'}
        </button>
        <button
          type="button"
          className={`${btnPrimary} flex-1 whitespace-nowrap px-2 py-3.5 text-base`}
          onClick={async () => {
            // découpée : « Terminer » finit seulement l'étape en cours, et le chrono se met en pause
            if (currentSub && currentSub.status === 'todo') {
              const finished = await toggleStep({ entryId: item.id, kind: item.kind, parentName: item.name }, currentSub)
              if (finished) onClose()
              return
            }
            await complete(item)
            onClose()
            // tâche chronométrée finie : c'est le moment de ranger ce qui a été noté pour plus tard
            if (pendingNotes > 0 && item.hasSessions) setSheet({ type: 'later' })
          }}
        >
          <Icon name="check" className="size-5" strokeWidth={3} />
          {currentSub ? "Finir l'étape" : 'Terminer'}
        </button>
      </div>
    </div>
  )
}

function Tool({ icon, label, onClick, disabled }: { icon: IconName; label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex flex-col items-center gap-1 rounded-2xl border border-line bg-surface px-1 py-2.5 text-[11px] font-medium leading-tight text-ink transition active:scale-95 disabled:opacity-40"
    >
      <Icon name={icon} className="size-5 text-accent" />
      {label}
    </button>
  )
}
