/**
 * Sonnerie de fin de temps, fabriquée par le téléphone lui-même (aucun fichier son).
 * Sur iPhone, le son n'est autorisé qu'après un premier toucher : on « réveille » la sortie audio
 * à chaque toucher, et la sonnerie marche ensuite tant que l'app est ouverte à l'écran.
 */

type Ctx = AudioContext

let ctx: Ctx | null = null

function context(): Ctx | null {
  if (ctx) return ctx
  const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!AC) return null
  try {
    ctx = new AC()
  } catch {
    ctx = null
  }
  return ctx
}

/**
 * À appeler sur un toucher : autorise les sonneries qui viendront plus tard.
 * Sur iPhone, seule la fin d'un toucher compte (pas son début), et il faut jouer un son, même muet,
 * pendant ce toucher. On demande aussi un son de type « lecture » pour passer outre le mode silencieux.
 */
export function unlockSound() {
  try {
    const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession
    if (session && session.type !== 'playback') session.type = 'playback'
  } catch {
    // ancien Safari : le mode silencieux coupera le son
  }
  const c = context()
  if (!c) return
  if (c.state !== 'running') void c.resume().catch(() => undefined)
  try {
    const src = c.createBufferSource()
    src.buffer = c.createBuffer(1, 1, 22050)
    src.connect(c.destination)
    src.start(0)
  } catch {
    // rien à faire
  }
}

/** Gestes qui autorisent le son sur tous les téléphones (le début d'un toucher ne suffit pas sur iPhone). */
export const UNLOCK_EVENTS = ['touchend', 'pointerup', 'click', 'keydown'] as const

/** Un bip : onde carrée, bien plus perçante qu'un son doux, au volume maximum. */
function beep(c: Ctx, at: number, freq: number, dur: number, vol = 0.9) {
  const osc = c.createOscillator()
  const gain = c.createGain()
  osc.type = 'square'
  osc.frequency.value = freq
  gain.gain.setValueAtTime(0.0001, at)
  gain.gain.exponentialRampToValueAtTime(vol, at + 0.01)
  gain.gain.setValueAtTime(vol, at + dur - 0.02)
  gain.gain.exponentialRampToValueAtTime(0.0001, at + dur)
  osc.connect(gain).connect(c.destination)
  osc.start(at)
  osc.stop(at + dur + 0.02)
}

/** Un motif d'alarme d'environ 1 s : quatre bips rapides sur deux notes aiguës, comme un réveil. */
function alarmPattern(c: Ctx) {
  const t = c.currentTime + 0.03
  for (let i = 0; i < 4; i++) beep(c, t + i * 0.2, i % 2 ? 2000 : 2600, 0.13)
}

const PERIOD_MS = 1100
let loop: ReturnType<typeof setInterval> | null = null

function ringOnce() {
  try {
    navigator.vibrate?.([300, 100, 300, 100, 300])
  } catch {
    // pas de vibreur : tant pis
  }
  const c = context()
  if (!c) return
  if (c.state !== 'running') void c.resume().catch(() => undefined)
  alarmPattern(c)
}

/** L'alarme sonne sans s'arrêter, jusqu'à `stopAlarm()` (c'est-à-dire jusqu'à ce que tu agisses). */
export function startAlarm() {
  if (loop) return
  ringOnce()
  loop = setInterval(ringOnce, PERIOD_MS)
}

export function stopAlarm() {
  if (loop) clearInterval(loop)
  loop = null
  try {
    navigator.vibrate?.(0)
  } catch {
    // rien à faire
  }
}

/** Pour essayer le son : l'alarme pendant 3 secondes. */
export function testAlarm() {
  startAlarm()
  setTimeout(stopAlarm, 3000)
}

/**
 * Garder l'écran allumé tant qu'un chrono tourne : écran éteint, le téléphone coupe l'app
 * et l'alarme ne pourrait pas sonner.
 */
let wakeLock: { release: () => Promise<void> } | null = null
export async function keepScreenOn(on: boolean) {
  const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } }
  try {
    if (on && !wakeLock && nav.wakeLock && document.visibilityState === 'visible') wakeLock = await nav.wakeLock.request('screen')
    if (!on && wakeLock) {
      const w = wakeLock
      wakeLock = null
      await w.release()
    }
  } catch {
    wakeLock = null
  }
}
