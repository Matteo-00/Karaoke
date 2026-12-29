# 🎤 Studio Karaoke

App desktop per Windows 11 che permette di cantare sulle basi di YouTube e registrare voce + base direttamente dal mixer, usando **solo il telecomando**.

> Stato: **fasi 1–8 completate**: cestino con pulizia automatica, impostazioni nascoste, ricerca vocale e dettatura. In più: YouTube con "Vuoi registrare?", registrazione dal mixer, salvataggio in MP3 con nome e cartella, recupero dopo un crash, "Le mie registrazioni" con cartelle, filtri e player.

Tema **Ardesia**, con il pulsante in Home per passare da notte a giorno:

| Notte | Giorno |
|---|---|
| ![](docs/screenshots/1-home.png) | ![](docs/screenshots/1-home-giorno.png) |

Gli altri temi (palco, corallo, cielo, salvia, vinile) sono in `docs/screenshots/temi/` e si scelgono con l'impostazione `tema`.

## Comandi

Servono **Node.js 22** o più recente.

```bash
npm install
```

```bash
npm run dev            # avvia l'app a schermo intero (F12 = strumenti sviluppatore)
```

```bash
npm run dev:finestra   # avvia in una finestra 1366×768, comoda per lo sviluppo
```

```bash
npm run build          # controllo dei tipi + build di produzione in out/
```

```bash
npm run dist:win       # crea l'installer NSIS per Windows x64 in release/
```

### Provare senza internet: il "finto YouTube"

`dev/finto-youtube` è una pagina che imita il player di YouTube (stesso markup, pubblicità finta, navigazione da SPA). Serve ffmpeg per generare il video di prova.

```bash
npm run finto-youtube        # in un terminale
```

```bash
npm run dev:finto-youtube    # in un altro: l'app usa il finto YouTube
```

L'installer va creato su Windows (o con Wine). In sviluppo, per chiudere l'app usa **Esci → Chiudi l'app**, oppure Alt+F4.

## Struttura del progetto

```
electron/
  main.ts          finestra a schermo intero senza bordi, kiosk, istanza singola,
                   avvio automatico, riavvio dopo un crash, IPC, spegnimento del PC
  preload.ts       API sicura esposta all'interfaccia (window.studio)
  ipc-types.ts     contratto IPC tipizzato condiviso
  settings.ts      impostazioni persistenti (electron-store)
  youtube.ts       vista di YouTube (WebContentsView), zoom, tasti, foto per i dialog
  youtube-preload.ts  dentro YouTube: ferma il video al play, rileva pubblicità
  library.ts       archivio: library.json, cartelle, registrazioni temporanee, eliminate
  audio-convert.ts ffmpeg WebM → MP3, lettura della durata
src/
  App.tsx          gestione delle schermate
  screens/         Home, schermate in arrivo
  components/      Button, Dialog, Toast, Clock, ExitButton, AppLogo,
                   ScreenHeader, StatusBanner
  navigation/      navigazione spaziale con le frecce e tasti del telecomando
  hooks/           useAudioDevices (rilevamento del mixer USB)
  lib/api.ts       accesso all'API (con versione finta per l'anteprima nel browser)
  styles/          tema scuro, focus giallo, animazioni
docs/screenshots/  anteprime delle schermate
```

### Flusso YouTube

1. Si sceglie una canzone su YouTube (con l'air mouse) e parte il video.
2. L'app lo ferma subito, lo riporta all'inizio e chiede **"Vuoi registrare?"**.
3. **Sì, registra** → conto alla rovescia 5-4-3-2-1-VAI! → il video riparte da capo.
4. **Solo ascolto** → il video riparte e per quel video non chiede più (finché non lo si riapre).
5. Durante la pubblicità non chiede nulla: aspetta che inizi la canzone.
6. Indietro torna alla pagina precedente di YouTube; se non c'è, alla Home.

| Vuoi registrare? | Conto alla rovescia |
|---|---|
| ![](docs/screenshots/fase2/2-vuoi-registrare.png) | ![](docs/screenshots/fase2/3-conto-alla-rovescia.png) |

### Registrazione e salvataggio

- Al "VAI!" la registrazione parte ~200 ms prima del video, così l'inizio della base non si taglia.
- Si registra l'ingresso del mixer (voce + base) senza cancellazione dell'eco, riduzione del rumore o guadagno automatico; niente monitoraggio dalle casse.
- Video in pausa o pubblicità → registrazione in pausa; riprende da sola.
- Fine canzone o **STOP** → nome già pronto (es. "Volare – 23-11-2026") → cartella → MP3 192 kbps stereo 48 kHz.
- La registrazione viene scritta su disco ogni secondo: dopo un crash, al riavvio l'app propone di recuperarla.
- Cambiando canzone o uscendo durante la registrazione, l'app chiede "Vuoi salvare?".

Su disco (di default `Documenti\Studio Karaoke\`):

```
Registrazioni\Generale\*.mp3
Registrazioni\<cartelle>\*.mp3
Eliminate\*.mp3          ← recuperabili per 14 giorni
.temp\                   ← registrazioni in corso
library.json             ← indice, ricostruito dal disco a ogni avvio
```

| Registrazione | Le mie registrazioni |
|---|---|
| ![](docs/screenshots/fase3-5/01-registrazione.png) | ![](docs/screenshots/fase3-5/06-tutte.png) |
| ![](docs/screenshots/fase3-5/03-nome.png) | ![](docs/screenshots/fase3-5/10-player.png) |

### Dove sono i file

Le canzoni sono normali file MP3 sul disco del mini PC, in `Documenti\Studio Karaoke\Registrazioni\<cartella>\`. Si possono aprire, copiare o salvare come qualsiasi altro file, anche con Esplora risorse.

### Condividere le canzoni

In "Le mie registrazioni": **Seleziona** → scegli le canzoni → **Condividi** (oppure **Condividi** sulla singola canzone).

- **Sul telefono, senza fili.** Sulla TV compare un QR code: si inquadra con la fotocamera del telefono, collegato allo stesso Wi‑Fi del mini PC, e si tocca «Scarica». Il link vale 20 minuti e smette di funzionare quando si chiude la finestra. La prima volta Windows chiede il permesso del firewall: scegli **Reti private** e premi **Consenti**.
- **Su una chiavetta USB.** Si inserisce la chiavetta e l'app la vede da sola: le canzoni vanno nella cartella `Studio Karaoke`, divise per cartella. Le canzoni già copiate non vengono duplicate.
- **Telefono via cavo (per te, non per il papà).** Collega il telefono Android, scegli «Trasferimento file» sul telefono e trascina i file dalla cartella sopra in Esplora risorse. Con un iPhone usa il QR code, è più semplice.

### Da dove esce l'audio

```
YouTube / player ─► uscita audio di Windows = mixer USB ─► canale USB IN del mixer ─► casse
microfoni ───────────────────────────────────────────────► mixer ─► casse
mixer (main mix: voce + base) ─► ingresso USB di Windows ─► registrazione
```

- Il mini PC non ha bisogno di un altoparlante proprio: il suono deve uscire dalle **casse del mixer**, e il volume si regola sul **mixer**.
- La TV mostra solo l'immagine; il suo volume può restare a zero. Se il suono esce dalla TV, l'uscita di Windows è finita sull'HDMI: va rimessa su "USB Audio CODEC" (vedi la configurazione di Windows qui sotto). In quel caso la base non arriverebbe al mixer e nella registrazione ci sarebbe solo la voce.
- Il riascolto da "Le mie registrazioni" esce dalle stesse casse.

### Ricerca vocale e dettatura

Funziona come il telecomando di una Smart TV: **si tiene premuto il tasto 🎤 del telecomando, si parla, si lascia il tasto** e parte la ricerca.

- Si parla **nel telecomando**, non nel PC e non nei microfoni del mixer.
- Tenendo premuto il tasto compare «Ti ascolto…»; lasciandolo «Sto capendo…» → «Ho capito: «vasco rossi albachiara»» → dopo un attimo la ricerca parte da sola. Se ha capito male basta tenere premuto di nuovo il tasto e ripetere.
- Il pulsante **🎤 Cerca con la voce** sullo schermo apre la stessa finestra: «Tieni premuto il tasto del telecomando e parla».
- Nella tastiera a schermo (nome della canzone, rinomina, ricerca, nuove cartelle) tenere premuto 🎤 detta il testo.
- Niente più richieste a vuoto: l'app ascolta solo mentre il tasto è premuto. Il microfono del telecomando a riposo è muto, quindi TV e rumori della stanza non fanno partire niente.
- L'app riconosce il tasto in due modi, così va bene con qualsiasi telecomando: dal tasto stesso (se il telecomando lo invia) oppure dal microfono del telecomando che "si accende" e "si spegne". La prima volta riconosce da sola qual è il microfono del telecomando e se lo ricorda.
- Riconoscimento in italiano con Whisper:
  - **Voce online (consigliata, gratis)**: con una chiave gratuita di Groq (console.groq.com → API Keys, nessuna carta) la voce va a `whisper-large-v3`, il modello più preciso, e torna in meno di un secondo. Impostazioni → Voce → **Incolla chiave** (copia prima la chiave). Senza internet si usa da sola la voce nel PC;
  - **Precisa** (predefinita): `whisper-small`, ~500 MB, capisce bene cantanti e titoli;
  - **Veloce**: `whisper-base`, ~140 MB.
  Il modello si scarica **una volta sola** da internet pochi secondi dopo il primo avvio, poi funziona anche offline. A Whisper diamo come suggerimento un elenco di cantanti italiani e le ultime ricerche fatte: così scrive giusti i nomi («Vasco Rossi», non «vasa nossi»). Lo stato è in Impostazioni → Voce.
- Se il telecomando invia un tasto particolare per il microfono: Impostazioni → Voce → **Imposta tasto** e premilo.

### Canzoni cantate

Terzo riquadro della Home: lo **storico** di tutto quello che il babbo ha cantato su YouTube.

- In cima l'ultima cantata; ogni canzone compare **una volta sola** (se la ricanta torna in cima e il conteggio sale: «cantata 8 volte»).
- Conta come cantata dopo **30 secondi** di ascolto (pubblicità escluse) o se la si registra.
- **OK** su una canzone = si apre subito su YouTube, già con la **tonalità** usata l'ultima volta (badge viola «TONO −2»).
- Il cestino accanto la toglie dalla lista (con conferma); su YouTube resta.

### Tonalità della base

Come in vanBasco: la base di YouTube si può **alzare o abbassare di tono** (mezzi toni, da −6 a +6) senza cambiarne la velocità, mentre la canzone suona.

- Nella barra in basso: **−**, **TONO** (premuto torna all'originale) e **+**.
- Dal telecomando: **PAGE ▲ / PAGE ▼** con un video aperto.
- A ogni cambio compare sul video una scritta grande («🎵 Tono +2 ▲») con la scala da −6 a +6.
- L'app si ricorda la tonalità **di ogni canzone**: riaprendola riparte già regolata.
- Il suono del video passa dal PC prima di andare al mixer: il cambio di tono lo fa l'app (Rubber Band Library, la stessa usata nei programmi di musica professionali), il mixer riceve la base già trasposta e la registrazione la salva così. A tono «orig.» l'audio non viene toccato.
- Entro ±3–4 mezzi toni il risultato è pulito; oltre la base suona un po' "metallica". Le manopole del mixer (bassi, medi, alti, effetti) restano da usare come sempre: il PC non le vede.
- Se compare «togli Volume stabile»: nel player di YouTube ⚙ → **Volume stabile** → disattivato.

### Video grande

Il pulsante **⛶ Video grande** in alto (o il pulsante schermo intero del player di YouTube con l'air mouse) allarga il video a tutto il riquadro di YouTube: la cornice dell'app, con la barra di registrazione, resta sempre visibile. **Indietro** sul telecomando torna alla pagina normale.

### Impostazioni nascoste

In Home **tieni premuto 3 secondi il logo in alto a sinistra** (OK del telecomando o air mouse: un cerchio si riempie). Sulla tastiera: Ctrl+Shift+S. Nessun PIN.

Contengono: microfono di registrazione con prova del livello, controllo dell'uscita audio, voce, qualità MP3, conto alla rovescia e bip, grandezza di YouTube, nome dell'app, tema, avvio automatico, giorni di conservazione delle eliminate, cartella dei dati, tester dei tasti, versione e registro.

### Registrazioni eliminate

Restano recuperabili per 14 giorni (configurabile). Su ogni canzone: **Ripristina**, **Ascolta**, **Elimina per sempre** (doppia conferma); in alto **Svuota tutto** (doppia conferma). La pulizia automatica gira all'avvio e ogni 6 ore e annota tutto nel registro. Per provarla con una data simulata: `STUDIO_TRASH_NOW=2026-12-15 npm run dev`.

### Telecomando

| Tasto | Azione |
|---|---|
| Frecce | spostano il focus (bordo giallo) |
| OK / Invio | conferma |
| Indietro (Esc, BrowserBack, Backspace) | chiude il dialog o torna indietro |
| Home (BrowserHome) | torna alla Home |
| Air mouse | passando sopra un pulsante gli dà il focus |

Ogni dialog intrappola il focus e parte dalla scelta più sicura (es. "Annulla").

## Configurazione di Windows (una volta sola)

1. **Login automatico.** Premi Win+R e scrivi `netplwiz`. Togli la spunta da "Per utilizzare questo computer è necessario che l'utente immetta il nome e la password", poi conferma con la password. Se l'opzione non c'è: Impostazioni → Account → Opzioni di accesso → disattiva "Per una maggiore sicurezza, consenti l'accesso a Windows Hello…".
2. **Notifiche.** Impostazioni → Sistema → Notifiche: disattiva le notifiche e attiva "Non disturbare". Disattiva anche i suggerimenti in Impostazioni → Personalizzazione → Start.
3. **Audio sul mixer.** Impostazioni → Sistema → Audio:
   - in *Output* scegli **USB Audio CODEC** (il mixer Alto Live 802);
   - in *Input* scegli **USB Audio CODEC**;
   - nelle proprietà dell'ingresso imposta il formato **2 canali, 48000 Hz** e disattiva i "Miglioramenti audio".
4. **Avvio automatico.** Dopo l'installazione l'app si avvia da sola a ogni accensione: puoi disattivarlo dalle impostazioni. L'app toglie anche l'attesa di ~10 secondi che Windows mette prima dei programmi di avvio. Attenzione: dalla **sospensione** Windows non riapre i programmi: il tasto di accensione deve **spegnere** (Pannello di controllo → Opzioni risparmio energia → Specifica comportamento pulsanti di alimentazione → Arresta il sistema).
5. **Risparmio energetico.** Impostazioni → Sistema → Alimentazione: schermo e sospensione impostati su "Mai" mentre il PC è collegato alla corrente.

## Fasi di sviluppo

- [x] 1. Scheletro: Electron + React + TypeScript, schermo intero, Home, pulsante Esci, frecce, toast e dialog
- [x] 2. YouTube nel `WebContentsView` con zoom, barre e intercettazione del play
- [x] 3. Registrazione: VU meter, conto alla rovescia, MediaRecorder, pubblicità
- [x] 4. Salvataggio: tastiera a schermo, selettore cartelle, MP3, recupero dei file temporanei
- [x] 5. Le mie registrazioni: cartelle, filtri, player
- [x] 6. Registrazioni eliminate (14 giorni)
- [x] 7. Impostazioni, tester dei tasti, avvio automatico
- [x] 8. Ricerca vocale, copia su chiavetta USB
- [ ] 9. Installer e guida finale
