/**
 * Script iniettato nella pagina di YouTube (mondo isolato: vede il DOM ma non
 * gli script di YouTube).
 *
 * - Quando parte un video nuovo lo mette subito in pausa, lo riporta all'inizio
 *   e avvisa l'interfaccia, che chiede "Vuoi registrare?".
 * - Durante la pubblicità non chiede nulla: aspetta che torni il contenuto.
 * - Riferisce lo stato del player (in riproduzione, pausa, pubblicità, fine).
 *
 * YouTube è una SPA: oltre agli eventi `yt-navigate-finish` controlliamo lo
 * stato ogni 400 ms, il che rende il meccanismo robusto ai cambi del sito.
 */
import { ipcRenderer } from 'electron'
// Solo tipi: il preload in sandbox deve restare un unico file senza altri moduli
import type { YtCommand, YtEvent } from './ipc-types'

/** Devono coincidere con IPC.ytFromPage, IPC.ytCommand, IPC.ytPitch e IPC.ytPitchProcessor in ipc-types.ts */
const IPC = {
  ytFromPage: 'yt:from-page',
  ytCommand: 'yt:command',
  ytPitch: 'yt:pitch',
  ytPitchProcessor: 'yt:pitch-processor'
} as const

/** Video per cui abbiamo già chiesto (non richiedere finché non lo si riapre) */
let handledId: string | null = null
/** true mentre aspettiamo la scelta dell'utente: il video deve restare fermo */
let holding = false
/** Ultimo videoId visto nell'indirizzo (null fuori dalle pagine video) */
let lastNavId: string | null = null
let lastHref = location.href
let lastReport = ''

const send = (ev: YtEvent) => ipcRenderer.send(IPC.ytFromPage, ev)

function currentVideoId(): string | null {
  try {
    const url = new URL(location.href)
    if (url.pathname === '/watch') return url.searchParams.get('v')
    const m = url.pathname.match(/^\/(?:shorts|live)\/([^/?#]+)/)
    return m ? m[1] : null
  } catch {
    return null
  }
}

function player(): HTMLElement | null {
  return document.querySelector<HTMLElement>('#movie_player') ?? document.querySelector<HTMLElement>('.html5-video-player')
}

function mainVideo(): HTMLVideoElement | null {
  return player()?.querySelector<HTMLVideoElement>('video.html5-main-video') ?? player()?.querySelector('video') ?? null
}

function isAd(): boolean {
  const p = player()
  return !!p && (p.classList.contains('ad-showing') || p.classList.contains('ad-interrupting'))
}

function videoTitle(): string {
  const h =
    document.querySelector('ytd-watch-metadata h1 yt-formatted-string') ??
    document.querySelector('ytd-watch-metadata h1') ??
    document.querySelector('h1.title')
  const fromPage = h?.textContent?.trim()
  if (fromPage) return fromPage
  return document.title
    .replace(/^\(\d+\)\s*/, '')
    .replace(/\s*-\s*YouTube\s*$/, '')
    .trim()
}

/** Blocca il video appena partito e chiede all'interfaccia cosa fare */
function intercept(video: HTMLVideoElement, id: string): void {
  handledId = id
  lastNavId = id
  holding = true
  video.pause()
  try {
    video.currentTime = 0
  } catch {
    /* alcuni stream non lo permettono */
  }
  send({ type: 'video-start', videoId: id, title: videoTitle(), duration: video.duration || 0 })
  // Nella SPA il titolo si aggiorna con un po' di ritardo: lo rimandiamo
  for (const ms of [900, 2500]) {
    setTimeout(() => {
      if (currentVideoId() === id) send({ type: 'meta', videoId: id, title: videoTitle() })
    }, ms)
  }
}

function report(): void {
  const v = mainVideo()
  const id = currentVideoId()
  const ev: YtEvent = {
    type: 'state',
    videoId: id,
    title: id ? videoTitle() : '',
    playing: !!v && !v.paused && !v.ended,
    ad: isAd(),
    ended: !!v?.ended,
    duration: v?.duration && Number.isFinite(v.duration) ? v.duration : 0
  }
  const key = JSON.stringify({ ...ev, duration: Math.round(ev.duration) })
  if (key !== lastReport) {
    lastReport = key
    send(ev)
  }
}

/** Cambio di pagina: se si riapre lo stesso video si chiederà di nuovo */
function onNavigate(): void {
  if (location.href === lastHref) return
  lastHref = location.href
  const id = currentVideoId()
  if (id !== lastNavId) {
    if (id !== null && id === handledId) handledId = null // video riaperto
    lastNavId = id
    if (id === null) holding = false
  }
}

/** Controllo centrale: chiamato a ogni "play" e periodicamente */
function check(): void {
  onNavigate()
  const v = mainVideo()
  const id = currentVideoId()
  if (v && id && !isAd()) {
    if (id !== handledId && !v.paused) {
      intercept(v, id)
    } else if (holding && id === handledId && !v.paused) {
      // YouTube ha fatto ripartire il video da solo mentre aspettiamo la risposta
      v.pause()
    }
  }
  report()
}

// Gli eventi dei media non risalgono il DOM: li ascoltiamo in fase di cattura
document.addEventListener(
  'play',
  (e) => {
    if (e.target === mainVideo()) check()
  },
  true
)
document.addEventListener('pause', (e) => e.target === mainVideo() && report(), true)
document.addEventListener(
  'ended',
  (e) => {
    const id = currentVideoId()
    if (e.target === mainVideo() && !isAd() && id && id === handledId) send({ type: 'ended', videoId: id })
    report()
  },
  true
)
window.addEventListener('yt-navigate-finish', () => check())
window.addEventListener('popstate', () => check())
setInterval(check, 400)

ipcRenderer.on(IPC.ytCommand, (_e, cmd: YtCommand) => {
  const v = mainVideo()
  switch (cmd) {
    case 'play':
      holding = false
      v?.play().catch(() => undefined)
      break
    case 'pause':
      v?.pause()
      break
    case 'hold':
      holding = true
      handledId = currentVideoId()
      v?.pause()
      break
    case 'restart':
      if (v) {
        try {
          v.currentTime = 0
        } catch {
          /* ignorato */
        }
      }
      break
    case 'release':
      holding = false
      break
    case 'forget':
      handledId = null
      break
  }
  report()
})

// ================================================================ tonalità
//
// L'audio del video passa da qui prima di uscire verso il mixer:
//   <video> → [cambia‑tonalità Rubber Band] → altoparlanti (mixer)
// A tonalità 0 il cambia‑tonalità è scollegato: audio originale, nessun ritardo.

let audioCtx: AudioContext | null = null
let shifter: AudioWorkletNode | null = null
let workletLoaded: Promise<void> | null = null
/** Un <video> si può collegare all'audio una volta sola: teniamo il collegamento */
const sources = new WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>()
let semitones = 0

async function loadWorklet(ctx: AudioContext): Promise<void> {
  workletLoaded ??= (async () => {
    const code: string = await ipcRenderer.invoke(IPC.ytPitchProcessor)
    if (!code) throw new Error('codice non disponibile')
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))
    await ctx.audioWorklet.addModule(url)
  })().catch((err) => {
    workletLoaded = null
    throw err
  })
  return workletLoaded
}

async function applyPitch(): Promise<void> {
  const v = mainVideo()
  if (!v) return
  // Mai toccato e tonalità originale: lasciamo YouTube com'è
  if (semitones === 0 && !sources.has(v)) return
  try {
    audioCtx ??= new AudioContext({ latencyHint: 'interactive' })
    if (audioCtx.state === 'suspended') await audioCtx.resume().catch(() => undefined)
    let src = sources.get(v)
    if (!src) {
      src = audioCtx.createMediaElementSource(v)
      sources.set(v, src)
    }
    if (semitones !== 0 && !shifter) {
      await loadWorklet(audioCtx)
      shifter = new AudioWorkletNode(audioCtx, 'rubberband-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        // Sempre stereo: con un video mono il cambia‑tonalità altrimenti si blocca
        channelCount: 2,
        channelCountMode: 'explicit',
        channelInterpretation: 'speakers'
      })
      shifter.onprocessorerror = () => {
        shifter = null
        // Il suono non deve sparire: si torna all'audio originale
        const vid = mainVideo()
        const s = vid ? sources.get(vid) : undefined
        if (s && audioCtx) {
          try {
            s.disconnect()
          } catch {
            /* ignorato */
          }
          s.connect(audioCtx.destination)
        }
        send({ type: 'pitch-error', message: 'cambia-tonalità fermato' })
      }
      shifter.port.postMessage(JSON.stringify(['quality', true]))
      shifter.connect(audioCtx.destination)
    }
    try {
      src.disconnect()
    } catch {
      /* non era collegato */
    }
    if (semitones === 0 || !shifter) {
      src.connect(audioCtx.destination)
    } else {
      shifter.port.postMessage(JSON.stringify(['pitch', Math.pow(2, semitones / 12)]))
      src.connect(shifter)
    }
  } catch (err) {
    // InvalidStateError = l'audio del video è già usato da YouTube ("Volume stabile")
    const e = err as Error
    send({ type: 'pitch-error', message: e?.name === 'InvalidStateError' ? 'volume-stabile' : e?.message || 'errore' })
  }
}

// --- Scritta grande sullo schermo (come il volume delle TV)
let osd: HTMLDivElement | null = null
let osdTimer: ReturnType<typeof setTimeout> | undefined

function showPitchOsd(): void {
  if (!osd) {
    osd = document.createElement('div')
    Object.assign(osd.style, {
      position: 'fixed',
      top: '7%',
      left: '50%',
      transform: 'translateX(-50%)',
      zIndex: '2147483647',
      pointerEvents: 'none',
      background: 'rgba(12, 16, 26, 0.88)',
      color: '#ffffff',
      border: '5px solid #ff2040',
      borderRadius: '32px',
      padding: '22px 52px',
      font: '900 64px Nunito, "Segoe UI", Arial, sans-serif',
      textAlign: 'center',
      boxShadow: '0 12px 40px rgba(0,0,0,.55)',
      transition: 'opacity .35s',
      opacity: '0'
    } satisfies Partial<CSSStyleDeclaration>)
  }
  // Nel video a tutto riquadro la scritta deve stare dentro il riquadro
  const host = document.fullscreenElement ?? document.body
  if (osd.parentElement !== host) host.appendChild(osd)
  const sign = semitones > 0 ? '+' : ''
  const steps = Array.from({ length: 13 }, (_, i) => (i - 6 === semitones ? '●' : i === 6 ? '│' : '·')).join(' ')
  osd.textContent = ''
  const title = document.createElement('div')
  title.textContent = semitones === 0 ? '🎵 Tono originale' : `🎵 Tono ${sign}${semitones} ${semitones > 0 ? '▲' : '▼'}`
  const scale = document.createElement('div')
  scale.textContent = steps
  Object.assign(scale.style, { font: '700 30px monospace', opacity: '0.85', marginTop: '6px', letterSpacing: '2px' })
  osd.append(title, scale)
  osd.style.opacity = '1'
  clearTimeout(osdTimer)
  osdTimer = setTimeout(() => {
    if (osd) osd.style.opacity = '0'
  }, 1800)
}

ipcRenderer.on(IPC.ytPitch, (_e, n: number) => {
  const changed = n !== semitones
  semitones = n
  applyPitch()
  if (changed && currentVideoId()) showPitchOsd()
})

// YouTube a volte sostituisce il <video>: ricolleghiamo la tonalità
let lastVideoEl: HTMLVideoElement | null = null
setInterval(() => {
  const v = mainVideo()
  if (v && v !== lastVideoEl) {
    lastVideoEl = v
    if (semitones !== 0) applyPitch()
  }
}, 1000)
