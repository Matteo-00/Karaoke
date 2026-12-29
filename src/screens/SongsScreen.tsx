import { useMemo, useState } from 'react'
import { History, Music2, Play, Trash2 } from 'lucide-react'
import { ScreenHeader } from '../components/ScreenHeader'
import { Dialog } from '../components/Dialog'
import { Button } from '../components/Button'
import { useBackHandler } from '../navigation/RemoteKeys'
import { cleanSongTitle, songsCount } from '../lib/text'
import { listSungSongs, removeSung, savedPitch, type SungSong } from '../lib/songHistory'

/** "oggi alle 21:30", "ieri alle 18:05", "3 giorni fa", "12 nov" */
function whenText(ms: number): string {
  const d = new Date(ms)
  const now = new Date()
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diffDays = Math.round((day(now) - day(d)) / 86_400_000)
  const hm = d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })
  if (diffDays <= 0) return `oggi alle ${hm}`
  if (diffDays === 1) return `ieri alle ${hm}`
  if (diffDays < 7) return `${diffDays} giorni fa`
  return d.toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' })
}

/**
 * «Canzoni cantate»: tutte le canzoni cantate su YouTube, dall'ultima alla
 * prima, ognuna una volta sola. OK su una canzone = la riapre su YouTube.
 */
export function SongsScreen({ onHome, onOpenSong }: { onHome: () => void; onOpenSong: (videoId: string) => void }) {
  const [version, setVersion] = useState(0)
  const songs = useMemo(() => listSungSongs(), [version])
  const [removing, setRemoving] = useState<SungSong | null>(null)

  useBackHandler(() => {
    if (removing) return
    onHome()
  })

  return (
    <div className="anim-screen relative z-10 flex h-full flex-col">
      <ScreenHeader title="Canzoni cantate" icon={<History className="t-accent-ink size-[2.4rem]" strokeWidth={2.6} />} onHome={onHome} />

      <div className="flex min-h-0 flex-1 flex-col gap-4 px-[3rem] pt-[1.5rem] pb-[1.2rem]">
        <div className="t-muted text-[1.5rem] font-bold">
          {songs.length > 0
            ? `${songsCount(songs.length)} · in cima l'ultima cantata · premi OK per ricantarla`
            : ''}
        </div>

        <div className="-mx-6 min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-6 pt-2 pb-6">
          {songs.length > 0 ? (
            <div className="flex flex-col gap-3">
              {songs.map((s, i) => {
                const pitch = savedPitch(s.videoId)
                return (
                  <div key={s.videoId} className="flex items-stretch gap-3">
                    <button
                      type="button"
                      data-nav=""
                      data-autofocus={i === 0 ? '' : undefined}
                      onClick={() => onOpenSong(s.videoId)}
                      className="t-surface flex min-h-[6.2rem] min-w-0 flex-1 items-center gap-5 rounded-[1.3rem] border-2 px-5 text-left"
                    >
                      <span className="t-btn-neutral flex size-[3.8rem] shrink-0 items-center justify-center rounded-full">
                        {i === 0 ? <Play className="size-[1.9rem] translate-x-[0.1rem] fill-current" /> : <Music2 className="size-[1.9rem]" />}
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col gap-1">
                        <span className="truncate text-[1.8rem] leading-tight font-black">{cleanSongTitle(s.title) || s.title}</span>
                        <span className="t-muted truncate text-[1.3rem] font-bold">
                          Ultima volta {whenText(s.lastAt)} · {s.count === 1 ? 'cantata 1 volta' : `cantata ${s.count} volte`}
                        </span>
                      </span>
                      {pitch !== 0 && (
                        <span className="flex shrink-0 flex-col items-center rounded-[1rem] bg-[#7c5cff] px-4 py-1 leading-none text-white">
                          <span className="text-[0.95rem] font-bold opacity-85">TONO</span>
                          <span className="text-[1.7rem] font-black">{`${pitch > 0 ? '+' : ''}${pitch}`}</span>
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      data-nav=""
                      data-nav-compact=""
                      onClick={() => setRemoving(s)}
                      aria-label="Togli dalla lista"
                      className="t-btn-neutral flex w-[5.5rem] shrink-0 items-center justify-center rounded-[1.3rem] border-2"
                    >
                      <Trash2 className="size-[2rem]" />
                    </button>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="flex flex-col items-center gap-5 pt-16 text-center">
              <History className="t-muted size-[6rem]" />
              <div className="text-[2.2rem] font-black">Qui compariranno le canzoni cantate</div>
              <div className="t-muted max-w-[52rem] text-[1.6rem] font-bold">
                Ogni canzone cantata su YouTube viene aggiunta da sola, una volta sola, con in cima l'ultima.
              </div>
              <Button variant="accent" icon={<Play />} autoFocusNav onClick={onHome}>
                Torna alla Home
              </Button>
            </div>
          )}
        </div>
      </div>

      {removing && (
        <Dialog
          title="Togliere dalla lista?"
          icon={<Trash2 />}
          onClose={() => setRemoving(null)}
          actions={
            <>
              <Button variant="neutral" autoFocusNav onClick={() => setRemoving(null)}>
                No
              </Button>
              <Button
                variant="danger"
                icon={<Trash2 />}
                onClick={() => {
                  removeSung(removing.videoId)
                  setRemoving(null)
                  setVersion((v) => v + 1)
                }}
              >
                Sì, togli
              </Button>
            </>
          }
        >
          <div className="text-[1.7rem] font-bold">
            «{cleanSongTitle(removing.title) || removing.title}» non comparirà più nelle canzoni cantate. Su YouTube resta, la puoi sempre ricercare.
          </div>
        </Dialog>
      )}
    </div>
  )
}
