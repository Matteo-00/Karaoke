import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Loader2, Mic, MicOff, RotateCcw, Search, X } from 'lucide-react'
import type { VoiceStatus } from '../../electron/ipc-types'
import { Button } from './Button'
import { useBackHandler } from '../navigation/RemoteKeys'
import { focusDefault } from '../navigation/spatial'
import { pushOverlay } from '../lib/overlays'
import { studio } from '../lib/api'
import { VoiceEngine, pickVoiceDevices } from '../lib/voice'
import { onVoiceKey, voiceKeyIsDown } from '../lib/voiceKeys'

/**
 * waiting   = "Tieni premuto il tasto del microfono e parla"
 * listening = si sta registrando la voce
 * thinking  = Whisper sta trascrivendo
 */
type Phase = 'waiting' | 'listening' | 'thinking' | 'result' | 'error'

/**
 * Come si capisce che si è finito di parlare:
 * - key:   si lascia il tasto del microfono (keyup)
 * - audio: il microfono del telecomando torna muto (tasto lasciato)
 * - vad:   microfono sempre acceso: si aspetta una pausa dopo aver parlato
 */
type Mode = 'key' | 'audio' | 'vad'

/**
 * Come è stato aperto:
 * - key:    col tasto del microfono già premuto
 * - audio:  il microfono del telecomando si è acceso (tasto premuto, senza tasto)
 * - speech: qualcuno ha iniziato a parlare nel microfono del telecomando
 * - button: dal pulsante sullo schermo
 */
export type VoiceStart = 'key' | 'audio' | 'speech' | 'button'

const MAX_LISTEN_MS = 15_000
const WAIT_MS = 20_000
const TAP_MS = 450 // tasto lasciato prima di così = "clic", non "tieni premuto"
const RELEASE_SILENCE_MS = 300
const VAD_NO_SPEECH_MS = 6000
const VAD_SILENCE_MS = 1200
const VAD_MAX_MS = 10_000
const VAD_SPEECH_DB = -40
const VAD_SILENCE_DB = -52
/** Sotto questo volume medio non c'è stata voce */
const MIN_VOICE_DB = -58
const AUTO_CONFIRM_MS = 1500

interface Props {
  /** Titolo in alto, es. "Cerca con la voce" */
  title: string
  /** Suggerimento, es. "Dì il titolo della canzone" */
  hint: string
  /** Testo del pulsante di conferma, es. "Cerca" */
  confirmLabel: string
  /** Microfoni già aperti (dalla schermata YouTube); altrimenti li apre l'overlay */
  engine?: VoiceEngine
  start?: VoiceStart
  onResult: (text: string) => void
  onClose: () => void
}

/** Tieni premuto 🎤 → "Ti ascolto…" → lasci → "Sto capendo…" → "Ho capito: «…»" → cerca */
export function VoiceOverlay({ title, hint, confirmLabel, engine: shared, start = 'button', onResult, onClose }: Props) {
  const [phase, setPhase] = useState<Phase>(start === 'button' ? 'waiting' : 'listening')
  const [mode, setMode] = useState<Mode>('key')
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [level, setLevel] = useState(-100)
  const [model, setModel] = useState<VoiceStatus>({ state: 'idle' })
  const [attempt, setAttempt] = useState(0)
  /** Nessun microfono "a tasto" trovato: forse il ricevitore del telecomando non è collegato */
  const [noRemote, setNoRemote] = useState(false)
  const own = useRef<VoiceEngine | null>(null)
  const phaseRef = useRef(phase)
  phaseRef.current = phase
  /** Riprova partendo subito in ascolto (tasto premuto di nuovo) */
  const restartWith = useRef<VoiceStart>(start)
  const onResultRef = useRef(onResult)
  onResultRef.current = onResult

  useEffect(() => pushOverlay(), [])
  useBackHandler(() => {
    onClose()
  })

  useEffect(() => {
    studio.voice.status().then(setModel)
    return studio.voice.onStatus(setModel)
  }, [])

  // ------------------------------------------------ ascolto
  useEffect(() => {
    let alive = true
    let timer: number | undefined
    let eng: VoiceEngine | null = null
    let m: Mode = 'key'
    let listenStart = 0
    let keyDownAt = 0
    let keyReleased = false
    /** Tasto lasciato mentre i microfoni si stavano ancora aprendo */
    let releasedEarly = false
    // vad
    let spoke = false
    let lastLoud = 0
    const begin = restartWith.current
    restartWith.current = 'button'
    const openedAt = performance.now()

    const startListening = (how: Mode) => {
      if (!eng) return
      m = how
      setMode(how)
      listenStart = performance.now()
      spoke = false
      lastLoud = listenStart
      keyReleased = how !== 'key'
      finished = false
      eng.start(true)
      setPhase('listening')
    }

    let finished = false
    const finish = async () => {
      if (!eng || !alive || finished) return
      finished = true
      window.clearInterval(timer)
      const cap = eng.finish()
      if (cap.samples.length < 16_000 * 0.3 || cap.db < MIN_VOICE_DB) {
        setError(m === 'vad' ? 'Non ho sentito niente' : 'Non ho sentito niente: tieni premuto il tasto 🎤 mentre parli')
        setPhase('error')
        return
      }
      // Impariamo qual è il microfono del telecomando, per le prossime volte
      if (cap.gated && cap.label) {
        studio.settings.get().then((s) => {
          if (!s.voiceMicLabel) studio.settings.set({ voiceMicLabel: cap.label })
        })
      }
      setPhase('thinking')
      try {
        const t = await studio.voice.transcribe(cap.samples)
        if (!alive) return
        if (!t) {
          setError('Non ho capito bene')
          setPhase('error')
        } else {
          setText(t)
          setPhase('result')
        }
      } catch {
        if (!alive) return
        setError('La voce non è ancora pronta: serve internet la prima volta')
        setPhase('error')
      }
    }

    const offKey = onVoiceKey((dir) => {
      if (!alive) return
      if (!eng) {
        if (dir === 'up') releasedEarly = true
        return
      }
      const p = phaseRef.current
      if (dir === 'down') {
        keyDownAt = performance.now()
        if (p === 'waiting') startListening('key')
        return
      }
      // tasto lasciato
      if (p !== 'listening' || keyReleased) return
      keyReleased = true
      const held = performance.now() - (keyDownAt || listenStart)
      if (m === 'key' && held < TAP_MS) {
        // Un clic veloce: il telecomando forse manda il tasto solo all'inizio.
        // Si continua ad ascoltare finché il microfono parla, o fino a una pausa.
        m = eng.gatedActive() ? 'audio' : 'vad'
        setMode(m)
        return
      }
      finish()
    })

    const run = async () => {
      setText('')
      setError('')
      eng = shared && shared.isOpen ? shared : null
      if (!eng) {
        try {
          const s = await studio.settings.get()
          const devs = await pickVoiceDevices(s.voiceMicLabel, s.mixerLabelHint)
          if (!devs.length) throw new Error('Non trovo nessun microfono')
          own.current ??= new VoiceEngine()
          if (!own.current.isOpen) await own.current.open(devs)
          eng = own.current
        } catch (e) {
          if (!alive) return
          setError((e as Error).message || 'Non riesco ad aprire il microfono')
          setPhase('error')
          return
        }
      }
      if (!alive) return

      if (begin === 'key' || (begin === 'button' && voiceKeyIsDown())) {
        keyDownAt = performance.now()
        startListening('key')
        if (releasedEarly) {
          // Un clic veloce: si ascolta finché il microfono parla, o fino a una pausa
          keyReleased = true
          m = eng.gatedActive() ? 'audio' : 'vad'
          setMode(m)
        }
      } else if (begin === 'audio') startListening('audio')
      else if (begin === 'speech') startListening('vad')
      else setPhase('waiting')

      timer = window.setInterval(() => {
        if (!eng) return
        const now = performance.now()
        setLevel(eng.level)
        const p = phaseRef.current

        if (p === 'waiting') {
          // Il microfono del telecomando si è acceso: il tasto è premuto
          if (eng.gatedActiveFor(80)) return startListening('audio')
          // Si parte SOLO col tasto 🎤 (tasto o microfono del telecomando che si accende)
          if (now - openedAt > 6000 && !eng.hasGated()) setNoRemote(true)
          if (now - openedAt > WAIT_MS) {
            window.clearInterval(timer)
            onClose()
          }
          return
        }
        if (p !== 'listening' || !eng.isCapturing) return

        const elapsed = now - listenStart
        if (elapsed > MAX_LISTEN_MS) return void finish()
        if (m === 'key') {
          // Se il keyup si perde, ce ne accorgiamo dal microfono che torna muto
          if (elapsed > 1000 && eng.gatedSilentFor(800)) finish()
          return
        }
        if (m === 'audio') {
          if (eng.gatedSilentFor(RELEASE_SILENCE_MS)) finish()
          return
        }
        // vad
        if (eng.level > VAD_SPEECH_DB) {
          spoke = true
          lastLoud = now
        } else if (eng.level > VAD_SILENCE_DB && spoke) lastLoud = now
        if (elapsed > VAD_MAX_MS || (!spoke && elapsed > VAD_NO_SPEECH_MS) || (spoke && now - lastLoud > VAD_SILENCE_MS)) finish()
      }, 50)
    }
    run()
    return () => {
      alive = false
      offKey()
      window.clearInterval(timer)
      if (eng?.isCapturing) eng.finish()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, shared])

  useEffect(() => () => own.current?.close(), [])

  // Con il risultato o un errore: premere di nuovo il microfono = riprova subito
  useEffect(() => {
    if (phase !== 'result' && phase !== 'error') return
    return onVoiceKey((dir) => {
      if (dir !== 'down') return
      restartWith.current = 'key'
      setAttempt((a) => a + 1)
    })
  }, [phase])

  // Con il risultato: conferma automatica
  useEffect(() => {
    if (phase !== 'result') return
    const id = window.setTimeout(() => confirm(text), AUTO_CONFIRM_MS)
    return () => window.clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, text])

  const confirm = (t: string) => {
    studio.voice.remember(t).catch(() => undefined)
    onResultRef.current(t)
  }

  useEffect(() => {
    requestAnimationFrame(() => focusDefault())
  }, [phase])

  const ring = Math.min(1, Math.max(0, (level + 60) / 50))
  const retry = () => {
    restartWith.current = 'button'
    setAttempt((a) => a + 1)
  }

  return createPortal(
    <div data-nav-scope="" className="t-overlay anim-fade fixed inset-0 z-50 flex items-center justify-center">
      <div className="t-dialog anim-pop flex w-[60rem] max-w-[94vw] flex-col items-center gap-7 rounded-[2.25rem] border-2 px-12 py-11 text-center shadow-2xl">
        <h2 className="text-[2.6rem] font-black">{title}</h2>

        {phase === 'waiting' && (
          <>
            <div className="relative flex size-[13rem] items-center justify-center">
              <span className="anim-rec absolute inset-[1.5rem] rounded-full bg-rec/20" />
              <span className="t-surface relative flex size-[8rem] items-center justify-center rounded-full border-4 border-rec text-rec shadow-xl">
                <Mic className="size-[4.2rem]" strokeWidth={2.4} />
              </span>
            </div>
            <div className="text-[2.3rem] leading-tight font-black">
              Tieni premuto il tasto <Mic className="inline size-[2.2rem] align-[-0.2rem] text-rec" strokeWidth={2.8} /> e parla vicino al telecomando
            </div>
            <div className="t-muted text-[1.6rem] font-bold">Lascialo quando hai finito. {hint}</div>
            {noRemote && (
              <div className="text-[1.5rem] font-bold text-amber-300">
                Non sento il microfono del telecomando: controlla che il ricevitore USB sia collegato
              </div>
            )}
            <Button variant="neutral" icon={<X />} autoFocusNav onClick={onClose}>
              Annulla
            </Button>
          </>
        )}

        {phase === 'listening' && (
          <>
            <div className="relative flex size-[13rem] items-center justify-center">
              <span
                className="absolute inset-0 rounded-full bg-rec/25 transition-transform duration-100"
                style={{ transform: `scale(${0.7 + ring * 0.5})` }}
              />
              <span className="anim-rec absolute inset-[2.2rem] rounded-full bg-rec/30" />
              <span className="relative flex size-[8rem] items-center justify-center rounded-full bg-rec text-white shadow-xl">
                <Mic className="size-[4.2rem]" strokeWidth={2.4} />
              </span>
            </div>
            <div className="text-[2.2rem] font-black">Ti ascolto…</div>
            <div className="t-muted text-[1.6rem] font-bold">
              {mode === 'vad' ? `Parla adesso. ${hint}` : 'Parla e lascia il tasto quando hai finito'}
            </div>
            <Button variant="neutral" icon={<X />} autoFocusNav onClick={onClose}>
              Annulla
            </Button>
          </>
        )}

        {phase === 'thinking' && (
          <>
            <Loader2 className="t-accent-ink size-[7rem] animate-spin" />
            <div className="text-[2.2rem] font-black">Sto capendo…</div>
            {model.state === 'loading' && (
              <div className="t-muted text-[1.5rem] font-bold">Preparo la voce per la prima volta: {model.progress}%</div>
            )}
          </>
        )}

        {phase === 'result' && (
          <>
            <div className="t-muted text-[1.7rem] font-bold">Ho capito:</div>
            <div className="t-surface max-w-full rounded-[1.4rem] border-2 px-8 py-5 text-[2.6rem] leading-tight font-black">«{text}»</div>
            <div className="flex gap-5">
              <Button variant="success" icon={<Search />} autoFocusNav onClick={() => confirm(text)}>
                {confirmLabel}
              </Button>
              <Button variant="neutral" icon={<RotateCcw />} onClick={retry}>
                Riprova
              </Button>
            </div>
            <div className="t-muted text-[1.4rem] font-bold">Sbagliato? Tieni premuto di nuovo il tasto 🎤 e ripeti</div>
          </>
        )}

        {phase === 'error' && (
          <>
            <MicOff className="t-muted size-[6rem]" />
            <div className="text-[2.2rem] font-black">{error}</div>
            <div className="flex gap-5">
              <Button variant="accent" icon={<RotateCcw />} autoFocusNav onClick={retry}>
                Riprova
              </Button>
              <Button variant="neutral" icon={<X />} onClick={onClose}>
                Annulla
              </Button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body
  )
}
