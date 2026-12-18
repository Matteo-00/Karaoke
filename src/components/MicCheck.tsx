import { useEffect, useState } from 'react'
import { studio } from '../lib/api'
import { VoiceEngine, allInputDevices } from '../lib/voice'

type Row = { label: string; level: number; silent: boolean; gated: boolean }

/**
 * Prova dei microfoni: mostra in tempo reale il volume di ogni microfono del
 * PC. Serve a capire qual è quello del telecomando e come si comporta
 * (muto quando il tasto 🎤 non è premuto, oppure sempre acceso).
 */
export function MicCheck() {
  const [rows, setRows] = useState<Row[]>([])
  const [error, setError] = useState('')

  useEffect(() => {
    const eng = new VoiceEngine()
    let timer: number | undefined
    let alive = true
    ;(async () => {
      try {
        const s = await studio.settings.get()
        const devs = await allInputDevices(s.mixerLabelHint)
        await eng.open(devs)
        if (!alive) return eng.close()
        timer = window.setInterval(() => setRows(eng.info()), 150)
      } catch (e) {
        setError((e as Error).message)
      }
    })()
    return () => {
      alive = false
      window.clearInterval(timer)
      eng.close()
    }
  }, [])

  if (error) return <div className="t-muted text-[1.4rem] font-bold">{error}</div>
  if (!rows.length) return <div className="t-muted text-[1.4rem] font-bold">Apro i microfoni…</div>

  return (
    <div className="flex w-full flex-col gap-2">
      {rows.map((r) => {
        const pct = Math.min(100, Math.max(0, ((r.level + 80) / 80) * 100))
        return (
          <div key={r.label} className="t-surface flex items-center gap-4 rounded-[1rem] border-2 px-4 py-2">
            <div className="w-[26rem] truncate text-[1.35rem] font-extrabold">{r.label || 'Microfono'}</div>
            <div className="h-[1.2rem] flex-1 overflow-hidden rounded-full bg-black/30">
              <div
                className={`h-full rounded-full transition-[width] duration-100 ${r.level > -30 ? 'bg-rec' : r.level > -55 ? 'bg-ok' : 'bg-white/30'}`}
                style={{ width: `${pct}%` }}
              />
            </div>
            <div className="w-[7rem] text-right font-mono text-[1.35rem] font-bold">{r.silent ? 'muto' : `${Math.round(r.level)} dB`}</div>
            <div className="t-muted w-[9rem] text-[1.2rem] font-bold">{r.gated ? 'a tasto' : 'sempre acceso'}</div>
          </div>
        )
      })}
    </div>
  )
}
