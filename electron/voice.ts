/**
 * Riconoscimento vocale in locale con Whisper (transformers.js + onnxruntime).
 *
 * Il modello si scarica UNA volta sola da internet al primo avvio e resta nella
 * cartella dell'app: poi funziona anche senza internet, gratis e senza account.
 *
 * - «Precisa» (predefinita): whisper-small, ~500 MB, capisce bene nomi e titoli.
 * - «Veloce»: whisper-base, ~140 MB, più rapida ma sbaglia di più.
 *
 * Per riconoscere bene cantanti e titoli diamo a Whisper un "suggerimento"
 * (prompt) con nomi di cantanti italiani e le ultime ricerche fatte: è il modo
 * standard per insegnargli come si scrivono i nomi propri.
 *
 * VOCE ONLINE (facoltativa, gratis): con una chiave di Groq la voce va al
 * modello più grande di Whisper (large-v3), molto più preciso e velocissimo.
 * Se internet manca o il servizio non risponde, si usa quello nel PC.
 */
import { app } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { VoiceModel, VoiceStatus } from './ipc-types'

const MODELS: Record<VoiceModel, string> = {
  precisa: 'onnx-community/whisper-small',
  veloce: 'onnx-community/whisper-base'
}

/** Cantanti che il babbo potrebbe cercare: aiutano Whisper a scrivere bene i nomi */
const ARTISTS = [
  'Vasco Rossi',
  'Lucio Battisti',
  'Adriano Celentano',
  'Gianni Morandi',
  'Lucio Dalla',
  'Renato Zero',
  'Claudio Baglioni',
  'Mina',
  'Domenico Modugno',
  'Al Bano',
  'Massimo Ranieri',
  'Toto Cutugno',
  'Riccardo Cocciante',
  'Umberto Tozzi',
  'Eros Ramazzotti',
  'Laura Pausini',
  'Zucchero',
  'Ligabue',
  'Pooh',
  'Fiorella Mannoia',
  'Antonello Venditti',
  'Francesco De Gregori',
  'Fabrizio De André',
  'Franco Battiato',
  'Edoardo Bennato',
  'Max Pezzali',
  'Tiziano Ferro',
  'Marco Mengoni',
  'Andrea Bocelli',
  'Nek',
  'Raf',
  'Ricchi e Poveri',
  'Pupo',
  'Little Tony',
  'Nicola Di Bari',
  'Ornella Vanoni',
  'Patty Pravo',
  'Loredana Bertè',
  'Mia Martini',
  'Gigi D\'Alessio',
  'Rino Gaetano',
  'Fred Bongusto',
  'Peppino di Capri',
  'Julio Iglesias',
  'Frank Sinatra',
  'Elvis Presley'
]

type Loaded = {
  model: {
    generate(args: Record<string, unknown>): Promise<{ tolist(): (number | bigint)[][] }>
  }
  processor: ((audio: Float32Array) => Promise<{ input_features: unknown }>) & {
    tokenizer: {
      convert_tokens_to_ids(t: string): number
      encode(text: string, opts?: { add_special_tokens?: boolean }): number[]
      decode(ids: number[], opts?: { skip_special_tokens?: boolean }): string
    }
  }
  name: VoiceModel
}

let loading: Promise<Loaded> | null = null
let loadingFor: VoiceModel | null = null
let status: VoiceStatus = { state: 'idle' }
let notify: (s: VoiceStatus) => void = () => {}
let wanted: () => VoiceModel = () => 'precisa'
let onlineKey: () => string = () => ''

export function onVoiceStatus(cb: (s: VoiceStatus) => void): void {
  notify = cb
}
export const voiceStatus = () => status

/** Quale modello usare (letto dalle impostazioni a ogni caricamento) */
export function setVoiceModelSource(fn: () => VoiceModel): void {
  wanted = fn
}

/** Chiave del servizio online (vuota = solo nel PC) */
export function setOnlineKeySource(fn: () => string): void {
  onlineKey = fn
}

function setStatus(s: VoiceStatus) {
  status = s
  notify(s)
}

// ---------------------------------------------------------------- ricerche recenti
const historyFile = () => join(app.getPath('userData'), 'voce-ricerche.json')
let history: string[] | null = null

function readHistory(): string[] {
  if (history) return history
  try {
    history = existsSync(historyFile()) ? (JSON.parse(readFileSync(historyFile(), 'utf8')) as string[]) : []
  } catch {
    history = []
  }
  return history
}

/** Ricorda una ricerca confermata: la prossima volta Whisper la riconosce meglio */
export function rememberPhrase(text: string): void {
  const t = text.trim()
  if (!t || t.length > 80) return
  const list = readHistory().filter((x) => x.toLowerCase() !== t.toLowerCase())
  list.unshift(t)
  history = list.slice(0, 20)
  try {
    writeFileSync(historyFile(), JSON.stringify(history))
  } catch {
    /* non importante */
  }
}

function promptText(): string {
  // Prima le ricerche recenti (più probabili), poi i cantanti; Whisper usa al
  // massimo ~220 token di suggerimento, teniamoci larghi.
  const recent = readHistory().slice(0, 10)
  return `Ricerca karaoke su YouTube, per esempio «Volare karaoke», «Albachiara Vasco Rossi karaoke». ${[...recent, ...ARTISTS].join(', ')}.`
}

// ---------------------------------------------------------------- voce online (Groq)
const GROQ_URL = 'https://api.groq.com/openai/v1'

/** Controlla che la chiave funzioni */
export async function checkOnlineKey(key: string): Promise<{ ok: boolean; message: string }> {
  try {
    const res = await fetch(`${GROQ_URL}/models`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(8000)
    })
    if (res.ok) return { ok: true, message: 'ok' }
    if (res.status === 401) return { ok: false, message: 'La chiave non è valida: copiala di nuovo da Groq' }
    return { ok: false, message: `Groq non risponde bene (errore ${res.status}): riprova più tardi` }
  } catch {
    return { ok: false, message: 'Non riesco a raggiungere Groq: controlla internet' }
  }
}

/** Audio 16 kHz → file WAV (16 bit, mono) */
function toWav(samples: Float32Array, rate = 16_000): Buffer {
  const data = Buffer.alloc(samples.length * 2)
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]))
    data.writeInt16LE(Math.round(v * 32767), i * 2)
  }
  const h = Buffer.alloc(44)
  h.write('RIFF', 0)
  h.writeUInt32LE(36 + data.length, 4)
  h.write('WAVE', 8)
  h.write('fmt ', 12)
  h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20) // PCM
  h.writeUInt16LE(1, 22) // mono
  h.writeUInt32LE(rate, 24)
  h.writeUInt32LE(rate * 2, 28)
  h.writeUInt16LE(2, 32)
  h.writeUInt16LE(16, 34)
  h.write('data', 36)
  h.writeUInt32LE(data.length, 40)
  return Buffer.concat([h, data])
}

/** Trascrive con Whisper large-v3 su Groq; null se non disponibile */
async function transcribeOnline(samples: Float32Array, key: string, log: (...a: unknown[]) => void): Promise<string | null> {
  try {
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(toWav(samples))], { type: 'audio/wav' }), 'voce.wav')
    form.append('model', 'whisper-large-v3')
    form.append('language', 'it')
    form.append('temperature', '0')
    form.append('response_format', 'json')
    // Groq accetta un suggerimento di al massimo ~224 token: lo accorciamo
    const prompt = promptText()
    form.append('prompt', prompt.length > 450 ? prompt.slice(0, prompt.lastIndexOf(',', 450)) + '.' : prompt)
    const res = await fetch(`${GROQ_URL}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}` },
      body: form,
      signal: AbortSignal.timeout(8000)
    })
    if (!res.ok) {
      log(`voce online non disponibile (errore ${res.status}): uso quella nel PC`)
      return null
    }
    const json = (await res.json()) as { text?: string }
    return json.text ?? ''
  } catch (err) {
    log('voce online non raggiungibile, uso quella nel PC:', err as Error)
    return null
  }
}

/** Ripulisce il testo: virgolette, punteggiatura finale, parole che Whisper storpia */
function tidy(raw: string): string {
  return raw
    .trim()
    .replace(/^["'«“]+|["'»”.!?,;:]+$/g, '')
    .replace(/\b[ck]ar[ai]?o[ck]+h?[ei]\b/gi, 'karaoke')
    .trim()
}

// ---------------------------------------------------------------- modello
function load(log: (...a: unknown[]) => void): Promise<Loaded> {
  const name = wanted()
  if (loading && loadingFor === name) return loading
  loadingFor = name
  loading = (async () => {
    setStatus({ state: 'loading', progress: 0 })
    const { AutoProcessor, WhisperForConditionalGeneration, env } = await import('@huggingface/transformers')
    env.cacheDir = join(app.getPath('userData'), 'modelli')
    const files = new Map<string, number>()
    const progress_callback = (p: { status: string; file?: string; progress?: number }) => {
      if (p.status === 'progress' && p.file) {
        files.set(p.file, p.progress ?? 0)
        const avg = [...files.values()].reduce((a, b) => a + b, 0) / files.size
        setStatus({ state: 'loading', progress: Math.round(avg) })
      }
    }
    const id = MODELS[name]
    const processor = (await AutoProcessor.from_pretrained(id, { progress_callback })) as unknown as Loaded['processor']
    const model = (await WhisperForConditionalGeneration.from_pretrained(id, {
      device: 'cpu',
      // Encoder a piena precisione (la quantizzazione lo peggiora molto),
      // decoder a 8 bit: buon compromesso tra precisione e velocità
      dtype: { encoder_model: 'fp32', decoder_model_merged: 'q8' },
      progress_callback
    })) as unknown as Loaded['model']
    const loaded: Loaded = { model, processor, name }
    // Una prova a vuoto: la prima trascrizione vera sarà già veloce
    await runWhisper(loaded, new Float32Array(16_000), false).catch(() => '')
    setStatus({ state: 'ready' })
    log(`riconoscimento vocale pronto (${name})`)
    return loaded
  })().catch((err: Error) => {
    loading = null
    loadingFor = null
    setStatus({ state: 'error', message: 'Serve internet la prima volta per scaricare la voce' })
    log('riconoscimento vocale non disponibile:', err.message)
    throw err
  })
  return loading
}

/** Prepara il modello in sottofondo (così la prima ricerca è veloce) */
export function warmUpVoice(log: (...a: unknown[]) => void): void {
  // Con la voce online il modello nel PC serve solo se internet manca:
  // lo carichiamo solo in quel caso
  if (process.env.STUDIO_FAKE_STT || onlineKey()) {
    setStatus({ state: 'ready' })
    return
  }
  load(log).catch(() => undefined)
}

/** Le impostazioni hanno cambiato il modello: lo ricarichiamo */
export function reloadVoice(log: (...a: unknown[]) => void): void {
  loading = null
  loadingFor = null
  warmUpVoice(log)
}

async function runWhisper(m: Loaded, samples: Float32Array, withPrompt: boolean): Promise<string> {
  const tok = m.processor.tokenizer
  const id = (t: string) => tok.convert_tokens_to_ids(t)
  const prefix = [id('<|startoftranscript|>'), id('<|it|>'), id('<|transcribe|>'), id('<|notimestamps|>')]
  let init = prefix
  if (withPrompt) {
    const prompt = tok.encode(' ' + promptText(), { add_special_tokens: false }).slice(-200)
    init = [id('<|startofprev|>'), ...prompt, ...prefix]
  }
  const inputs = await m.processor(samples)
  const out = await m.model.generate({
    inputs: inputs.input_features,
    decoder_input_ids: init,
    max_new_tokens: 48
  })
  const ids = out.tolist()[0].map(Number)
  // L'uscita comprende anche il suggerimento: teniamo solo la parte nuova
  return tok.decode(ids.slice(init.length), { skip_special_tokens: true })
}

/** Frasi che Whisper "inventa" sul silenzio */
const HALLUCINATIONS = [
  /sottotitoli (creati|a cura|e revisione)/i,
  /grazie (a tutti )?per (la visione|l'ascolto|aver guardato)/i,
  /iscriviti al canale/i,
  /amara\.org/i,
  /^ricerca karaoke su youtube/i,
  /^\W*$/
]

/** Trascrive audio mono a 16 kHz in italiano */
export async function transcribe(samples: Float32Array, log: (...a: unknown[]) => void): Promise<string> {
  // Per le prove senza modello: STUDIO_FAKE_STT="testo"
  if (process.env.STUDIO_FAKE_STT) return process.env.STUDIO_FAKE_STT
  const started = Date.now()

  const key = onlineKey()
  if (key) {
    const online = await transcribeOnline(samples, key, log)
    if (online !== null) {
      const text = tidy(online)
      log(`voce trascritta online in ${Date.now() - started} ms: «${text}»`)
      return HALLUCINATIONS.some((h) => h.test(text)) ? '' : text
    }
  }

  const m = await load(log)
  let text = tidy(await runWhisper(m, samples, true))
  // Se Whisper ripete il suggerimento invece di trascrivere, riproviamo senza
  if (text.length > 60 && text.split(',').length > 4) {
    log('la voce ha ripetuto il suggerimento: riprovo senza')
    text = tidy(await runWhisper(m, samples, false))
  }
  log(`voce trascritta in ${Date.now() - started} ms (${m.name}): «${text}»`)
  return HALLUCINATIONS.some((h) => h.test(text)) ? '' : text
}
