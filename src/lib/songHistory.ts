/**
 * Storico delle canzoni cantate.
 *
 * - Una canzone (un video di YouTube) compare UNA volta sola.
 * - Quando la si ricanta torna in cima, con il conteggio aumentato.
 * - Conta come "cantata" dopo almeno 30 secondi di ascolto (o se la si registra).
 *
 * Resta salvato sul PC (memoria dell'app), anche spegnendo.
 */

export interface SungSong {
  videoId: string
  /** Titolo del video di YouTube */
  title: string
  /** Ultima volta che è stata cantata (ms) */
  lastAt: number
  /** Quante volte è stata cantata */
  count: number
}

const KEY = 'studio-canzoni-cantate'
const MAX = 500

function read(): SungSong[] {
  try {
    const raw = localStorage.getItem(KEY)
    const list = raw ? (JSON.parse(raw) as SungSong[]) : []
    return Array.isArray(list) ? list.filter((s) => s && typeof s.videoId === 'string') : []
  } catch {
    return []
  }
}

function write(list: SungSong[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX)))
  } catch {
    /* memoria piena: non importante */
  }
}

/** Dall'ultima cantata alla prima */
export function listSungSongs(): SungSong[] {
  return read().sort((a, b) => b.lastAt - a.lastAt)
}

/** Segna una canzone come cantata adesso (senza doppioni) */
export function markSung(videoId: string, title: string): void {
  if (!videoId) return
  const list = read()
  const old = list.find((s) => s.videoId === videoId)
  const rest = list.filter((s) => s.videoId !== videoId)
  const entry: SungSong = {
    videoId,
    title: title.trim() || old?.title || 'Canzone',
    lastAt: Date.now(),
    count: (old?.count ?? 0) + 1
  }
  write([entry, ...rest.sort((a, b) => b.lastAt - a.lastAt)])
}

/** Aggiorna il titolo (YouTube a volte lo manda dopo) senza contarla di nuovo */
export function updateSungTitle(videoId: string, title: string): void {
  if (!videoId || !title.trim()) return
  const list = read()
  const s = list.find((x) => x.videoId === videoId)
  if (!s || s.title === title) return
  s.title = title
  write(list)
}

export function removeSung(videoId: string): void {
  write(read().filter((s) => s.videoId !== videoId))
}

export function sungCount(): number {
  return read().length
}

/** Tonalità usata l'ultima volta per questa canzone (0 = originale) */
export function savedPitch(videoId: string): number {
  try {
    return Number(localStorage.getItem(`studio-tono:${videoId}`) ?? 0) || 0
  } catch {
    return 0
  }
}
