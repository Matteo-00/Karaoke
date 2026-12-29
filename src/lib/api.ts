import type { StudioApi } from '../../electron/ipc-types'

declare global {
  interface Window {
    studio?: StudioApi
  }
}

/**
 * Versione "finta" dell'API, usata solo quando l'interfaccia viene aperta
 * in un normale browser (anteprima di sviluppo, screenshot).
 */
const browserMock: StudioApi = {
  async getInfo() {
    return { appName: 'Studio Karaoke', version: '0.1.0', isDev: true, platform: 'linux', theme: 'ardesia', countdownSeconds: 5, beep: false, trashDays: 14 }
  },
  async quitApp() {
    console.info('[anteprima] chiudi app')
  },
  async shutdownPc() {
    return { ok: false, message: 'Anteprima nel browser: il PC non viene spento' }
  },
  async setTheme() {},
  async mixerHint() {
    return 'USB Audio'
  },
  recorder: {
    async begin() {
      return 'anteprima'
    },
    async chunk() {},
    async finish() {},
    async orphans() {
      return []
    }
  },
  library: {
    async get() {
      return { recordings: [], folders: ['Generale'] }
    },
    async saveTemp() {
      throw new Error('Anteprima nel browser')
    },
    async discardTemp() {},
    async createFolder(name: string) {
      return name
    },
    async renameFolder(_a: string, b: string) {
      return b
    },
    async deleteFolder() {
      return 0
    },
    async rename() {},
    async move() {},
    async setFavorite() {},
    async remove() {},
    async restore() {},
    async purge() {},
    async emptyTrash() {
      return 0
    },
    async readAudio() {
      return new ArrayBuffer(0)
    },
    onChanged() {
      return () => {}
    }
  },
  voice: {
    async transcribe() {
      return ''
    },
    async status() {
      return { state: 'idle' as const }
    },
    async remember() {},
    async pasteOnlineKey() {
      return { ok: false, message: 'Solo nell\'app' }
    },
    async clearOnlineKey() {},
    onStatus() {
      return () => {}
    }
  },
  settings: {
    async get() {
      return {
        appName: 'Studio Karaoke', autoStart: true, mixerLabelHint: 'USB Audio CODEC', voiceMicLabel: '', theme: 'ardesia',
        youtubeUrl: 'https://www.youtube.com', youtubeZoom: 1.35, countdownSeconds: 5, beep: false, dataRoot: '',
        mp3Bitrate: 192, trashDays: 14, voiceKey: '', voiceAuto: true, voiceModel: 'precisa' as const, voiceOnlineKey: '', voiceMicChecked: true, voiceOnlineConfigured: false, version: '0.1.0', dataRootResolved: 'Documenti/Studio Karaoke'
      }
    },
    async set() {
      return (await browserMock.settings.get())
    },
    async openDataFolder() {},
    async chooseDataFolder() {
      return null
    },
    async restart() {},
    async logs() {
      return []
    }
  },
  share: {
    async startPhone() {
      throw new Error('Anteprima nel browser')
    },
    async stopPhone() {},
    onDownloaded() {
      return () => {}
    },
    async listUsb() {
      return []
    },
    async copyToUsb() {
      return 0
    }
  },
  youtube: {
    async show() {},
    async setBounds() {},
    async hide() {
      return null
    },
    async command() {},
    async goBack() {
      return false
    },
    async search() {},
    async setPitch() {},
    async openVideo() {},
    onEvent(cb) {
      // Anteprima nel browser: window.__ytEmit({...}) simula gli eventi di YouTube
      const w = window as unknown as { __ytEmit?: (e: Parameters<typeof cb>[0]) => void }
      w.__ytEmit = cb
      return () => {
        if (w.__ytEmit === cb) delete w.__ytEmit
      }
    }
  },
  async getRecordingCount() {
    const n = Number(new URLSearchParams(location.search).get('registrazioni') ?? 0)
    return Number.isFinite(n) ? n : 0
  }
}

export const studio: StudioApi = window.studio ?? browserMock
