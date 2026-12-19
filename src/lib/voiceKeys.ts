/**
 * Tasto del microfono del telecomando: un piccolo "canale" di eventi.
 *
 * Il tasto può arrivare in due modi:
 * - dalla finestra dell'app (keydown/keyup normali);
 * - da YouTube (la vista nativa li inoltra come eventi 'voice' / 'voiceUp').
 * Tutti e due finiscono qui, così chi ascolta non deve sapere da dove arrivano.
 */

/** Tasti standard che avviano la voce (oltre a quello scelto nelle impostazioni) */
export const STANDARD_VOICE_KEYS = ['BrowserSearch', 'LaunchAssistant', 'MicrophoneToggle', 'F24']

let custom = ''
export function setCustomVoiceKey(key: string): void {
  custom = key
}

export function isVoiceKey(e: { key: string; code: string }): boolean {
  const keys = custom ? [...STANDARD_VOICE_KEYS, custom] : STANDARD_VOICE_KEYS
  return keys.includes(e.key) || keys.includes(e.code)
}

type Dir = 'down' | 'up'
const listeners = new Set<(dir: Dir) => void>()
let down = false
let lastDown = 0

/** Annuncia che il tasto del microfono è stato premuto o lasciato */
export function emitVoiceKey(dir: Dir): void {
  const now = performance.now()
  if (dir === 'down') {
    // Ripetizioni del tasto tenuto premuto: arrivano fitte, si ignorano.
    // Se invece il "lasciato" si è perso, la pressione successiva vale lo stesso.
    const repeat = down && now - lastDown < 1000
    lastDown = now
    if (repeat) return
  }
  down = dir === 'down'
  for (const l of [...listeners]) l(dir)
}

export function onVoiceKey(cb: (dir: Dir) => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export const voiceKeyIsDown = () => down

let installed = false
/** Ascolta il tasto sulla finestra dell'app (una volta sola) */
export function installVoiceKeyListener(): void {
  if (installed) return
  installed = true
  window.addEventListener(
    'keydown',
    (e) => {
      if (!isVoiceKey(e)) return
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) emitVoiceKey('down')
    },
    true
  )
  window.addEventListener(
    'keyup',
    (e) => {
      if (!isVoiceKey(e)) return
      e.preventDefault()
      e.stopPropagation()
      emitVoiceKey('up')
    },
    true
  )
  // Se la finestra perde il focus col tasto giù, il keyup non arriva più qui
  window.addEventListener('blur', () => {
    if (down) emitVoiceKey('up')
  })
}
