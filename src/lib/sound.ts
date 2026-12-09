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

/** À appeler sur un toucher : autorise les sonneries qui viendront plus tard. */
export function unlockSound() {
  const c = context()
  if (c && c.state !== 'running') void c.resume().catch(() => undefined)
}

function beep(c: Ctx, at: number, freq: number, dur: number) {
  const osc = c.createOscillator()
  const gain = c.createGain()
  osc.type = 'sine'
  osc.frequency.value = freq
  gain.gain.setValueAtTime(0.0001, at)
  gain.gain.exponentialRampToValueAtTime(0.5, at + 0.02)
  gain.gain.exponentialRampToValueAtTime(0.0001, at + dur)
  osc.connect(gain).connect(c.destination)
  osc.start(at)
  osc.stop(at + dur + 0.02)
}

/** « end » : le temps est écoulé (trois bips nets) ; « soft » : un rappel (deux notes montantes). */
export function playAlarm(kind: 'end' | 'soft' = 'end') {
  try {
    navigator.vibrate?.(kind === 'end' ? [250, 120, 250, 120, 400] : [200, 100, 200])
  } catch {
    // pas de vibreur : tant pis
  }
  const c = context()
  if (!c) return
  if (c.state !== 'running') void c.resume().catch(() => undefined)
  const t = c.currentTime + 0.05
  if (kind === 'end') {
    for (let i = 0; i < 3; i++) beep(c, t + i * 0.42, 880, 0.3)
    for (let i = 0; i < 3; i++) beep(c, t + 1.7 + i * 0.42, 880, 0.3)
  } else {
    beep(c, t, 660, 0.25)
    beep(c, t + 0.3, 990, 0.35)
  }
}
