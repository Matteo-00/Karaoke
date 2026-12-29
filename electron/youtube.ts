/**
 * YouTube dentro l'app: un WebContentsView con il sito completo di YouTube,
 * posizionato sopra l'area centrale della schermata "YouTube – Canta".
 *
 * Il view è nativo e sta sempre sopra all'interfaccia React: quando si apre un
 * dialog o il conto alla rovescia lo nascondiamo e l'interfaccia mostra al suo
 * posto un'immagine dell'ultimo fotogramma.
 */
import { BrowserWindow, WebContentsView, ipcMain, session } from 'electron'
import { IPC, type ViewBounds, type YtCommand, type YtEvent } from './ipc-types'
import { YOUTUBE_POINTER_CSS } from './cursor'
// Cambia‑tonalità (Rubber Band in WebAssembly), caricato nella pagina di YouTube
import pitchProcessorCode from './assets/rubberband-processor.js?raw'

interface Options {
  window: () => BrowserWindow | null
  preload: string
  url: () => string
  zoom: () => number
  /** Tasti che avviano la ricerca vocale */
  voiceKeys: () => string[]
  /** true = la finestra dell'app deve restare a schermo intero */
  keepFullscreen: () => boolean
  log: (...args: unknown[]) => void
}

/** Domini in cui YouTube può navigare dentro il view */
const ALLOWED_HOSTS = [
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'consent.youtube.com',
  'accounts.google.com',
  'consent.google.com',
  '127.0.0.1',
  'localhost'
]

function isAllowed(url: string): boolean {
  try {
    const host = new URL(url).hostname
    return ALLOWED_HOSTS.some((h) => host === h || host.endsWith('.' + h))
  } catch {
    return false
  }
}

/** User agent di un normale Chrome: senza "Electron" YouTube funziona come nel browser */
function chromeUserAgent(): string {
  const os =
    process.platform === 'win32'
      ? 'Windows NT 10.0; Win64; x64'
      : process.platform === 'darwin'
        ? 'Macintosh; Intel Mac OS X 10_15_7'
        : 'X11; Linux x86_64'
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`
}

export function setupYouTube(opts: Options): { applyZoom: () => void } {
  let view: WebContentsView | null = null
  let loaded = false
  /** Il video di YouTube è a tutto riquadro (dentro la cornice dell'app) */
  let videoFullscreen = false

  const sendToUi = (ev: YtEvent) => {
    const win = opts.window()
    if (win && !win.isDestroyed()) win.webContents.send(IPC.ytEvent, ev)
  }

  function ensureView(): WebContentsView {
    if (view) return view
    const ses = session.fromPartition('persist:youtube')
    ses.setUserAgent(chromeUserAgent())
    // YouTube non deve chiedere microfono o notifiche; lo schermo intero del
    // video sì: il video riempie il riquadro di YouTube e la cornice resta
    ses.setPermissionRequestHandler((_wc, permission, callback) => callback(permission === 'fullscreen'))
    // La regola di sicurezza (CSP) di YouTube vieta di caricare script esterni
    // nella pagina: serve togliere il blocco per il cambia‑tonalità, che
    // gira dentro la pagina e lavora sull'audio del video.
    ses.webRequest.onHeadersReceived({ urls: ['https://*.youtube.com/*'] }, (details, callback) => {
      const headers = { ...details.responseHeaders }
      for (const k of Object.keys(headers)) {
        const l = k.toLowerCase()
        if (l === 'content-security-policy' || l === 'content-security-policy-report-only') delete headers[k]
      }
      callback({ responseHeaders: headers })
    })

    view = new WebContentsView({
      webPreferences: {
        preload: opts.preload,
        partition: 'persist:youtube',
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false
      }
    })
    view.setBackgroundColor('#000000')
    const wc = view.webContents

    // Mai finestre nuove: i link si aprono nello stesso view (se sono di YouTube)
    wc.setWindowOpenHandler(({ url }) => {
      if (isAllowed(url)) wc.loadURL(url)
      return { action: 'deny' }
    })
    wc.on('will-navigate', (event, url) => {
      if (!isAllowed(url)) event.preventDefault()
    })

    // Zoom per la TV (va riapplicato a ogni caricamento)
    wc.on('dom-ready', () => wc.setZoomFactor(opts.zoom()))

    // Puntatore grande (punto rosso) anche dentro YouTube, a ogni pagina
    wc.on('dom-ready', () => {
      wc.insertCSS(YOUTUBE_POINTER_CSS).catch(() => undefined)
    })

    // Video a tutto riquadro: la vista resta dov'è (la cornice dell'app non
    // sparisce) e la finestra dell'app resta comunque a schermo intero
    wc.on('enter-html-full-screen', () => {
      videoFullscreen = true
    })
    wc.on('leave-html-full-screen', () => {
      videoFullscreen = false
      setTimeout(() => {
        const win = opts.window()
        if (win && !win.isDestroyed() && opts.keepFullscreen() && !win.isFullScreen()) win.setFullScreen(true)
      }, 50)
    })

    // Tasti del telecomando mentre si è dentro YouTube:
    // Indietro e Home li gestisce l'app, il resto (frecce, scrittura) va a YouTube
    wc.on('before-input-event', (event, input) => {
      const isVoice = opts.voiceKeys().includes(input.key) || opts.voiceKeys().includes(input.code)
      if (input.type === 'keyUp') {
        if (isVoice) {
          event.preventDefault()
          sendToUi({ type: 'key', key: 'voiceUp' })
        }
        return
      }
      if (input.type !== 'keyDown') return
      // PAGE ▲ / ▼ del telecomando: tonalità della base (solo con un video aperto)
      if ((input.key === 'PageUp' || input.key === 'PageDown') && /\/watch|\/shorts\/|\/live\//.test(wc.getURL())) {
        event.preventDefault()
        sendToUi({ type: 'key', key: input.key === 'PageUp' ? 'pitchUp' : 'pitchDown' })
        return
      }
      if (input.key === 'Escape' || input.key === 'BrowserBack' || input.key === 'GoBack') {
        event.preventDefault()
        // Prima si esce dal video a tutto riquadro, poi si torna indietro
        if (videoFullscreen) exitVideoFullscreen()
        else sendToUi({ type: 'key', key: 'back' })
      } else if (isVoice) {
        event.preventDefault()
        // Niente blocchi "tasto ancora giù": il keyup può arrivare alla
        // finestra dell'app invece che qui (YouTube si nasconde mentre si parla)
        if (input.isAutoRepeat) return
        sendToUi({ type: 'key', key: 'voice' })
      } else if (input.key === 'MediaStop') {
        event.preventDefault()
        sendToUi({ type: 'key', key: 'stop' })
      } else if (input.key === 'BrowserHome') {
        event.preventDefault()
        sendToUi({ type: 'key', key: 'home' })
      }
    })

    wc.on('focus', () => sendToUi({ type: 'focus', youtube: true }))
    wc.on('blur', () => sendToUi({ type: 'focus', youtube: false }))

    wc.on('render-process-gone', (_e, details) => {
      opts.log('YouTube terminato:', details.reason)
      if (details.reason !== 'clean-exit') wc.reload()
    })

    opts.window()?.contentView.addChildView(view)
    view.setVisible(false)
    return view
  }

  // Eventi dallo script di preload di YouTube → interfaccia (solo dal nostro view)
  ipcMain.on(IPC.ytFromPage, (event, payload: YtEvent) => {
    if (view && event.sender === view.webContents) sendToUi(payload)
  })

  ipcMain.handle(IPC.ytShow, (_e, bounds: ViewBounds) => {
    const v = ensureView()
    v.setBounds(roundBounds(bounds))
    v.setVisible(true)
    if (!loaded) {
      loaded = true
      v.webContents.loadURL(opts.url())
    }
    v.webContents.focus()
  })

  ipcMain.handle(IPC.ytBounds, (_e, bounds: ViewBounds) => {
    view?.setBounds(roundBounds(bounds))
  })

  ipcMain.handle(IPC.ytHide, async (_e, snapshot: boolean) => {
    if (!view) return null
    let image: string | null = null
    if (snapshot && view.getVisible() && loaded) {
      try {
        const img = await view.webContents.capturePage()
        if (!img.isEmpty()) image = 'data:image/jpeg;base64,' + img.toJPEG(75).toString('base64')
      } catch (err) {
        opts.log('foto di YouTube non riuscita:', err)
      }
    }
    view.setVisible(false)
    opts.window()?.webContents.focus()
    return image
  })

  /** Esce dal video a tutto riquadro (se c'è) */
  function exitVideoFullscreen(): void {
    view?.webContents.executeJavaScript('document.fullscreenElement && document.exitFullscreen()', true).catch(() => undefined)
  }

  /** Video a tutto riquadro e ritorno: serve un "gesto" dell'utente, quindi lo facciamo da qui */
  function toggleVideoFullscreen(): void {
    if (!view) return
    if (videoFullscreen) return exitVideoFullscreen()
    view.webContents
      .executeJavaScript(
        `(() => {
          const btn = document.querySelector('#movie_player .ytp-fullscreen-button, .html5-video-player .ytp-fullscreen-button')
          if (btn) { btn.click(); return true }
          const p = document.querySelector('#movie_player, .html5-video-player') || document.querySelector('video')
          if (p && p.requestFullscreen) { p.requestFullscreen(); return true }
          return false
        })()`,
        true
      )
      .catch(() => undefined)
  }

  ipcMain.handle(IPC.ytSetPitch, (_e, semitones: number) => {
    const n = Math.max(-6, Math.min(6, Math.round(Number(semitones) || 0)))
    view?.webContents.send(IPC.ytPitch, n)
  })
  ipcMain.handle(IPC.ytPitchProcessor, (e) => {
    // Solo alla pagina di YouTube dentro la nostra vista
    if (!view || e.sender !== view.webContents) return ''
    return pitchProcessorCode
  })

  ipcMain.handle(IPC.ytCommand, (_e, cmd: YtCommand) => {
    if (cmd === 'fullscreen') return toggleVideoFullscreen()
    view?.webContents.send(IPC.ytCommand, cmd)
  })

  ipcMain.handle(IPC.ytSearch, (_e, text: string) => {
    const v = ensureView()
    const base = new URL(opts.url())
    loaded = true
    v.webContents.loadURL(`${base.origin}/results?search_query=${encodeURIComponent(text.trim())}`)
  })

  ipcMain.handle(IPC.ytOpenVideo, (_e, videoId: string) => {
    if (typeof videoId !== 'string' || !/^[\w-]{6,20}$/.test(videoId)) return
    const v = ensureView()
    const base = new URL(opts.url())
    loaded = true
    v.webContents.loadURL(`${base.origin}/watch?v=${videoId}`)
  })

  ipcMain.handle(IPC.ytGoBack, () => {
    const history = view?.webContents.navigationHistory
    if (history?.canGoBack()) {
      history.goBack()
      return true
    }
    return false
  })

  return {
    /** Riapplica lo zoom (cambiato dalle impostazioni) */
    applyZoom: () => view?.webContents.setZoomFactor(opts.zoom())
  }
}

function roundBounds(b: ViewBounds): ViewBounds {
  return {
    x: Math.round(b.x),
    y: Math.round(b.y),
    width: Math.max(0, Math.round(b.width)),
    height: Math.max(0, Math.round(b.height))
  }
}
