/**
 * Cattura della voce per la ricerca vocale e la dettatura.
 *
 * Funziona come i telecomandi delle TV: **si tiene premuto il tasto del
 * microfono, si parla, si lascia il tasto** e parte la ricerca.
 *
 * Il microfono del telecomando manda audio SOLO mentre il tasto è premuto:
 * a tasto lasciato manda "silenzio digitale" (campioni a zero). Per questo
 * riconosciamo il tasto premuto in due modi, qualunque telecomando si usi:
 * - dal tasto stesso (keydown/keyup), se il telecomando lo invia;
 * - dall'audio: il microfono passa da silenzio digitale a segnale e viceversa.
 *
 * Se non si sa quale ingresso è il telecomando, si ascoltano tutti i
 * microfoni (tranne il mixer) e alla fine si usa quello che ha sentito di più.
 *
 * Produce audio mono a 16 kHz, il formato che serve a Whisper.
 */
import { findMixer } from '../hooks/useAudioDevices'

const TARGET_RATE = 16_000
const PREROLL_SEC = 0.6
/** Sotto questo picco il campione è "silenzio digitale" (tasto non premuto) */
const DIGITAL_SILENCE = 2e-4
/** Voce vicina al microfono (chi parla tenendo il telecomando in mano) */
const SPEECH_NEAR_DB = -30
/** Finestra per capire se un microfono "tace del tutto" quando è a riposo */
const GATE_WINDOW_MS = 4000

export interface VoiceDevice {
  deviceId: string
  label: string
  /** true se è un microfono separato dal mixer (es. quello del telecomando) */
  separate: boolean
}

function audioInputs(list: MediaDeviceInfo[]) {
  return list.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications')
}

/**
 * Microfoni da ascoltare per la voce: quello scelto nelle impostazioni;
 * altrimenti tutti tranne il mixer; altrimenti il mixer.
 */
/** Tutti i microfoni del PC (per la prova nelle impostazioni) */
export async function allInputDevices(mixerHint: string): Promise<VoiceDevice[]> {
  const inputs = audioInputs(await navigator.mediaDevices.enumerateDevices())
  const mixer = findMixer(inputs, mixerHint)
  return inputs.map((d) => ({ deviceId: d.deviceId, label: d.label, separate: d.deviceId !== mixer?.deviceId }))
}

export async function pickVoiceDevices(voiceLabel: string, mixerHint: string): Promise<VoiceDevice[]> {
  const inputs = audioInputs(await navigator.mediaDevices.enumerateDevices())
  if (!inputs.length) return []
  const mixer = findMixer(inputs, mixerHint)
  const chosen = voiceLabel ? inputs.find((d) => d.label === voiceLabel) : undefined
  if (chosen) return [{ deviceId: chosen.deviceId, label: chosen.label, separate: chosen.deviceId !== mixer?.deviceId }]
  const others = inputs.filter((d) => d.deviceId !== mixer?.deviceId)
  if (others.length) return others.map((d) => ({ deviceId: d.deviceId, label: d.label, separate: true }))
  const dev = mixer ?? inputs[0]
  return [{ deviceId: dev.deviceId, label: dev.label, separate: false }]
}

/** Un singolo microfono in ascolto */
class MicChannel {
  private stream: MediaStream | null = null
  private ctx: AudioContext | null = null
  private proc: ScriptProcessorNode | null = null
  private ring: Float32Array[] = []
  private ringLen = 0
  private capture: Float32Array[] | null = null
  /** Storia breve: [istante, silenzio digitale?] per capire se è "a tasto" */
  private history: [number, boolean][] = []
  rate = 48_000
  level = -100
  private lastLoud = 0
  /** Il microfono sta mandando segnale (non silenzio digitale) */
  active = false
  activeSince = 0
  silentSince = performance.now()
  /** Energia raccolta durante la cattura (per scegliere il microfono giusto) */
  captureEnergy = 0
  captureCount = 0
  /** Durante la cattura questo microfono ha mandato segnale */
  activeDuringCapture = false
  /** Da quando il volume è alto (voce): per i microfoni sempre accesi */
  loudSince = 0
  /** Da quando qualcuno parla vicino al microfono (volume forte) */
  speechSince = 0

  constructor(readonly device: VoiceDevice) {}

  async open(): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({
      // Audio "grezzo": niente filtri del sistema, rovinerebbero il
      // riconoscimento e nasconderebbero il silenzio digitale
      audio: {
        deviceId: { exact: this.device.deviceId },
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1
      }
    })
    this.ctx = new AudioContext()
    if (this.ctx.state === 'suspended') await this.ctx.resume().catch(() => undefined)
    this.rate = this.ctx.sampleRate
    const src = this.ctx.createMediaStreamSource(this.stream)
    this.proc = this.ctx.createScriptProcessor(2048, 1, 1)
    const silent = this.ctx.createGain()
    silent.gain.value = 0 // serve solo a far girare il processore: nessun suono esce
    src.connect(this.proc)
    this.proc.connect(silent).connect(this.ctx.destination)
    this.proc.onaudioprocess = (e) => this.onAudio(new Float32Array(e.inputBuffer.getChannelData(0)))
  }

  private onAudio(data: Float32Array) {
    const now = performance.now()
    let peak = 0
    let energy = 0
    for (let i = 0; i < data.length; i++) {
      const v = Math.abs(data[i])
      if (v > peak) peak = v
      energy += data[i] * data[i]
    }
    this.level = 20 * Math.log10(peak || 1e-6)
    const silentNow = peak < DIGITAL_SILENCE
    if (silentNow) {
      if (this.active) this.silentSince = now
      this.active = false
    } else {
      if (!this.active) this.activeSince = now
      this.active = true
    }
    this.history.push([now, silentNow])
    while (this.history.length && now - this.history[0][0] > GATE_WINDOW_MS) this.history.shift()

    if (this.level > -40) this.loudSince ||= now
    else this.loudSince = 0
    if (this.level > SPEECH_NEAR_DB) this.speechSince ||= now
    else if (now - this.lastLoud > 150) this.speechSince = 0
    if (this.level > SPEECH_NEAR_DB) this.lastLoud = now
    if (this.capture) {
      if (!silentNow) this.activeDuringCapture = true
      this.capture.push(data)
      this.captureEnergy += energy
      this.captureCount += data.length
    }
    this.ring.push(data)
    this.ringLen += data.length
    while (this.ringLen - this.ring[0].length > this.rate * PREROLL_SEC) this.ringLen -= this.ring.shift()!.length
  }

  /**
   * true se a riposo questo microfono manda silenzio digitale: è il
   * comportamento del microfono del telecomando (parla solo a tasto premuto).
   * Guardiamo il periodo PRIMA dell'ultima accensione.
   */
  isGated(): boolean {
    const until = this.active ? this.activeSince : performance.now()
    const before = this.history.filter(([t]) => t < until)
    if (before.length < 20) return false
    return before.filter(([, s]) => s).length / before.length > 0.85
  }

  start(preroll: boolean) {
    this.capture = preroll ? [...this.ring] : []
    this.captureEnergy = 0
    this.captureCount = 0
    this.activeDuringCapture = this.active
  }

  finish(): Float32Array {
    const chunks = this.capture ?? []
    this.capture = null
    const total = chunks.reduce((n, c) => n + c.length, 0)
    const all = new Float32Array(total)
    let o = 0
    for (const c of chunks) {
      all.set(c, o)
      o += c.length
    }
    return all
  }

  /** Volume medio della voce raccolta (dB) */
  captureDb(): number {
    const rms = Math.sqrt(this.captureEnergy / Math.max(1, this.captureCount))
    return 20 * Math.log10(rms || 1e-6)
  }

  close() {
    this.proc?.disconnect()
    this.stream?.getTracks().forEach((t) => t.stop())
    this.ctx?.close().catch(() => undefined)
    this.stream = null
    this.ctx = null
    this.proc = null
    this.capture = null
  }
}

export interface VoiceCapture {
  /** Audio mono 16 kHz pronto per Whisper */
  samples: Float32Array
  /** Volume medio (dB): sotto ~-55 non c'è voce */
  db: number
  /** Microfono che ha sentito meglio */
  label: string
  /** true se quel microfono è "a tasto" (il telecomando) */
  gated: boolean
  /** true se è un microfono separato dal mixer */
  separate: boolean
}

/** Tutti i microfoni da cui può arrivare la voce */
export class VoiceEngine {
  private channels: MicChannel[] = []
  private capturing = false

  async open(devices: VoiceDevice[]): Promise<void> {
    this.close()
    for (const d of devices) {
      const ch = new MicChannel(d)
      try {
        await ch.open()
        this.channels.push(ch)
      } catch {
        ch.close() // un microfono che non si apre non deve bloccare gli altri
      }
    }
    if (!this.channels.length) throw new Error('Non riesco ad aprire il microfono')
  }

  get isOpen() {
    return this.channels.length > 0
  }

  /** Livello più alto tra i microfoni (dB) */
  get level(): number {
    return Math.max(-100, ...this.channels.map((c) => c.level))
  }

  /** C'è almeno un microfono "a tasto" (telecomando) */
  hasGated(): boolean {
    return this.channels.some((c) => c.isGated() || (!c.active && performance.now() - c.silentSince > 1500))
  }

  /** Un microfono "a tasto" si è appena acceso da almeno `ms`: il tasto è premuto */
  gatedActiveFor(ms: number): boolean {
    const now = performance.now()
    return this.channels.some((c) => c.active && c.isGated() && now - c.activeSince >= ms)
  }

  /** I microfoni "a tasto" che hanno parlato sono tornati in silenzio da almeno `ms`: tasto lasciato */
  gatedSilentFor(ms: number): boolean {
    const now = performance.now()
    const gated = this.channels.filter((c) => c.isGated() && c.activeDuringCapture)
    return gated.length > 0 && gated.every((c) => !c.active && now - c.silentSince >= ms)
  }

  /** Un microfono sempre acceso (non "a tasto") sente qualcuno parlare da almeno `ms` */
  openMicSpeechFor(ms: number): boolean {
    const now = performance.now()
    return this.channels.some((c) => !c.isGated() && c.loudSince > 0 && now - c.loudSince >= ms)
  }

  /**
   * Un microfono sempre acceso (non "a tasto") sente parlare da vicino da
   * almeno `ms`: serve con i telecomandi che non mandano nessun tasto e il cui
   * microfono non tace a riposo. Se si conosce il microfono del telecomando
   * (`label`), si guarda solo quello.
   */
  speechNearFor(ms: number, label?: string): boolean {
    const now = performance.now()
    return this.channels.some(
      (c) => (!label || c.device.label === label) && !c.isGated() && c.speechSince > 0 && now - c.speechSince >= ms
    )
  }

  /** Stato di ogni microfono (per la schermata di prova nelle impostazioni) */
  info(): { label: string; level: number; silent: boolean; gated: boolean }[] {
    return this.channels.map((c) => ({ label: c.device.label, level: c.level, silent: !c.active, gated: c.isGated() }))
  }

  /** Qualche microfono "a tasto" sta mandando segnale */
  gatedActive(): boolean {
    return this.channels.some((c) => c.active && c.isGated())
  }

  get isCapturing() {
    return this.capturing
  }

  /** Inizia a raccogliere l'audio (con ~0,6 s di pre‑ascolto) */
  start(preroll = true): void {
    this.capturing = true
    for (const c of this.channels) c.start(preroll)
  }

  /** Smette di raccogliere e restituisce l'audio del microfono che ha sentito meglio */
  finish(): VoiceCapture {
    this.capturing = false
    let best: MicChannel | null = null
    let bestDb = -200
    let bestRaw: Float32Array = new Float32Array(0)
    // Se il microfono del telecomando ("a tasto") ha parlato, si usa lui:
    // un microfono sempre acceso potrebbe aver sentito più forte la TV
    const remotes = this.channels.filter((c) => c.isGated() && c.activeDuringCapture)
    const pool = remotes.length ? remotes : this.channels
    for (const c of this.channels) {
      const db = c.captureDb()
      const raw = c.finish()
      if (pool.includes(c) && db > bestDb) {
        best = c
        bestDb = db
        bestRaw = raw
      }
    }
    const samples = normalize(resample(bestRaw, best?.rate ?? 48_000, TARGET_RATE))
    return {
      samples,
      db: bestDb,
      label: best?.device.label ?? '',
      gated: !!best?.isGated(),
      separate: !!best?.device.separate
    }
  }

  close(): void {
    for (const c of this.channels) c.close()
    this.channels = []
    this.capturing = false
  }
}

/** Porta la voce a un volume costante (al massimo ×20) */
function normalize(x: Float32Array): Float32Array {
  let peak = 0
  for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]))
  if (peak < 1e-4) return x
  const gain = Math.min(20, 0.9 / peak)
  if (gain <= 1.05) return x
  const out = new Float32Array(x.length)
  for (let i = 0; i < x.length; i++) out[i] = x[i] * gain
  return out
}

/** Ricampionamento con un semplice filtro (media dei campioni) */
function resample(input: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return input
  const ratio = from / to
  const out = new Float32Array(Math.floor(input.length / ratio))
  for (let i = 0; i < out.length; i++) {
    const start = Math.floor(i * ratio)
    const end = Math.min(input.length, Math.floor((i + 1) * ratio))
    let sum = 0
    for (let j = start; j < end; j++) sum += input[j]
    out[i] = sum / Math.max(1, end - start)
  }
  return out
}
