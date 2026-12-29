# Archivio del registro su Backblaze B2: bucket, chiave e portale (#151, #156, #169)

**A cosa serve.** Ogni ora il portale copia su Backblaze il registro di chi ha fatto cosa e l'elenco degli accessi. I file sono cifrati e per 12 mesi nessuno li può cambiare o cancellare.

**I cinque passi.** 1) creare il bucket (la "cartella" su Backblaze); 2) creare la chiave con cui il portale ci scrive; 3) inserire i dati nel portale; 4) controllare che funzioni; 5) rileggere i file, quando serve.

**Quando.** Il passo 1 si può fare subito. I passi 3 e 4 solo **dopo il rilascio 0.2.0 con la migrazione 011**. Fai il passo 2 insieme al 3, così la chiave non resta in giro.

**Cosa non incollare mai in chat:** chiavi di Backblaze (`applicationKey`), il segreto di Keycloak, passphrase, la chiave principale di cifratura.

I nomi dei pulsanti di Backblaze possono essere un po' diversi da quelli scritti qui [DA VERIFICARE]. Se qualcosa non corrisponde, fermati e chiedi.

---

## Passo 1. Creare il bucket

- **Cosa fa:** crea uno spazio nuovo, usato solo per questo archivio.
- **Perché:** il blocco dei 12 mesi vale per tutto il bucket. Non usare quello dei backup.
- **Rischio:** **in modalità compliance i file non si possono cancellare prima di 12 mesi, da nessuno: né da te, né da Backblaze su tua richiesta.** Nel frattempo quello spazio si paga (i file sono piccoli, la spesa è minima). Non caricare niente a mano in questo bucket.

1. Entra su Backblaze dal browser > **B2 Cloud Storage** > **Buckets** > **Create a Bucket**.
2. **Nome:** scegline uno nuovo, per esempio `gazzola-registro-` seguito da qualche numero a caso (deve essere unico al mondo; minuscole, numeri e trattini).
3. **Files in Bucket:** **Private**.
4. **Object Lock:** **Enable**. La crittografia di Backblaze può restare com'è: i file arrivano già cifrati.
5. Crea il bucket.
6. Nella scheda del bucket apri le impostazioni di **Object Lock** e imposta la conservazione predefinita (**Default Retention Policy**): modalità **Compliance**, durata **365 giorni** (va bene anche 366 giorni, o 1 anno).

**Controlla prima di premere Salva** (dopo, i file caricati non si sbloccano più):

| Voce | Deve dire | Non va bene |
| --- | --- | --- |
| Bucket | il nome **nuovo** | quello dei backup |
| Visibilità | Private | Public |
| Object Lock | Enabled | Disabled |
| Modalità | **Compliance** | Governance |
| Durata | **365** (o 366) **giorni**, oppure **1 anno** | 30 giorni, 12 giorni, 2 anni, 365 **anni** |

Con un valore diverso il portale si accorge dell'errore e **non carica nulla**. Una durata troppo lunga non si può accorciare sui file già caricati.

Non aggiungere regole di cancellazione automatica (**Lifecycle Settings**: lascia "Keep all versions").

**In chat puoi incollare:** il nome del bucket e una foto della schermata delle impostazioni.

---

## Passo 2. Creare la chiave del portale

- **Cosa fa:** crea una chiave che vede **solo quel bucket** e può fare solo quattro cose: `listBuckets` (trovare il bucket), `readBucketRetentions` (controllare il blocco), `listFiles` (vedere cosa c'è), `writeFiles` (caricare).
- **Perché:** se qualcuno rubasse la chiave non potrebbe cancellare né scaricare i file. Il portale rifiuta una chiave che può cancellare (`deleteFiles`, `bypassGovernance`) o che vede più bucket.
- **Rischio:** per crearla serve per un momento la **chiave principale** di Backblaze (**Master Application Key**), che può fare tutto.

La pagina web di Backblaze in genere non permette di scegliere i permessi uno per uno, e le sue chiavi "Read and Write" includono la cancellazione [DA VERIFICARE]. Per questo la chiave si crea con un piccolo programma sul Mac.

### 2a. La chiave principale

La trovi in **Application Keys**, riquadro **Master Application Key**: il **keyID** è sempre visibile; la **applicationKey** si vede solo quando viene generata. Se l'hai salvata nel gestore di password, usa quella.

**Se non l'hai salvata, fermati e chiedi prima di premere "Generate New Master Application Key":** generarne una nuova spegne quella vecchia, e qualunque cosa la stia usando (per esempio il backup notturno) smette di funzionare [DA VERIFICARE quale chiave usa il backup].

### 2b. Il programma (sul Mac)

Sostituisci `NOME-DEL-BUCKET` con il nome scelto al passo 1. Lancialo nell'app Terminale, da solo, senza aggiungere altro alla riga:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && source ~/.nvm/nvm.sh && nvm use 24 && node_modules/.bin/tsx scripts/export/crea-chiave-b2.ts NOME-DEL-BUCKET
```

1. Ti chiede il **keyID** della chiave principale, poi la **applicationKey**: incollale e premi Invio. **Non si vede nulla mentre scrivi: è normale.** Non finiscono su disco né nella cronologia.
2. Il programma crea la chiave `fatturazione-export` e la prova con gli stessi controlli del portale (compresi Object Lock e durata). Se qualcosa non va, cancella la chiave appena creata e scrive `ESITO: FALLITO` con il motivo.
3. Se va bene mostra **una sola volta** `B2_EXPORT_KEY_ID`, `B2_EXPORT_APP_KEY` e `B2_EXPORT_BUCKET`. Copiali subito nel gestore di password.

> **ATTENZIONE: quella schermata non va incollata in chat né fotografata.**

4. Premi Invio: lo schermo si pulisce e compare `ESITO: OK`.

**In chat puoi incollare:** solo la riga `ESITO: ...` che resta dopo la pulizia dello schermo.

| Motivo scritto dopo `FALLITO` | Cosa vuol dire |
| --- | --- |
| `chiave_principale_rifiutata` | keyID o applicationKey sbagliati |
| `questa_chiave_non_puo_creare_chiavi` | non è la chiave principale |
| `bucket_non_trovato` | il nome del bucket è scritto male |
| `b2_object_lock` | Object Lock, modalità o durata sbagliati: torna al passo 1 |
| `b2_non_raggiungibile` | rete assente: riprova |
| altro | incolla la riga in chat |

Se hai perso la chiave nuova: in **Application Keys** cancella `fatturazione-export` e rifai il passo 2.

Se il programma si interrompe durante la creazione (finestra chiusa, rete caduta) senza arrivare a `ESITO: OK`: prima di riprovare controlla in **Application Keys** e cancella le chiavi `fatturazione-export` doppie o rimaste a metà.

---

## Passo 3. Inserire i dati nel portale

Solo **dopo il rilascio 0.2.0 con la 011**.

- **Cosa fa:** dice al portale dove copiare e come leggere gli accessi.
- **Perché:** le chiavi restano cifrate nel database e non si possono rileggere (#54).
- **Rischio:** basso. A ogni salvataggio il portale si riavvia da solo (pochi secondi) e può chiederti il codice OTP.

**Prima di cominciare**, per gli accessi, deve essere fatto su Keycloak quanto scritto in `docs/keycloak-mfa.md`, passi 8 (eventi conservati 30 giorni) e 10 (client `gestione-lettura`).

Portale > **Impostazioni** > **Variabili**, riquadro **Avanzate** in fondo, gruppo **Archivio su B2**.

Prima i tre di Backblaze (con questi parte la copia del registro):

| Nome | Cosa metterci |
| --- | --- |
| ID chiave Backblaze (`B2_EXPORT_KEY_ID`) | il keyID mostrato al passo 2 |
| Chiave segreta Backblaze (`B2_EXPORT_APP_KEY`) | la applicationKey mostrata al passo 2 |
| Bucket Backblaze dell’archivio (`B2_EXPORT_BUCKET`) | il nome del bucket |

Poi quelli di Keycloak (con questi partono anche gli accessi):

| Nome | Cosa metterci |
| --- | --- |
| Indirizzo interno di Keycloak (`KEYCLOAK_EVENTI_URL`) | `http://keycloak:8080` (indirizzo interno del cluster, non quello pubblico) [DA VERIFICARE al primo controllo] |
| Client Keycloak per gli accessi (`KEYCLOAK_EVENTI_CLIENT_ID`) | `gestione-lettura` (se lo lasci vuoto vale già questo) |
| Segreto del client Keycloak (`KEYCLOAK_EVENTI_SECRET`) | in Keycloak: realm `p-gestione` > **Clients** > `gestione-lettura` > **Credentials** > **Client secret** |

Tra un salvataggio e l'altro può comparire un avviso "variabili impostate solo in parte": è normale finché non li hai messi tutti. Il segreto di Keycloak si copia da una finestra all'altra, mai in chat.

**In chat puoi incollare:** quali nomi risultano "impostati", senza i valori.

---

## Passo 4. Controllare che funzioni

- **Cosa fa:** guarda soltanto, non cambia nulla.
- **Rischio:** nessuno.

1. Portale > **Impostazioni** > **Variabili**, riquadro **Integrazioni**, pulsante **Verifica**. Le righe **Archivio B2** e **Eventi Keycloak** devono dire che funzionano. Se una è rossa, la colonna del dettaglio dice il motivo.
2. Portale > **Avvisi** (la campanella). Non devono esserci avvisi nuovi che iniziano con "Archivio su B2". Il portale prova la copia appena riparte, poi una volta all'ora.
3. Dopo qualche minuto, in Backblaze > **Browse Files** > il tuo bucket: la cartella `registro/` con dentro `operazioni/`, e `accessi/` e `accessi_admin/` se ci sono stati accessi o modifiche in Keycloak. Senza novità non nasce nessun file: non è un errore. **Non cancellare e non caricare niente lì dentro.**

Un riquadro dedicato in **Impostazioni > Registro attività** (ultima copia riuscita, "Prova ora") è **previsto ma non esiste ancora**.

**In chat puoi incollare:** la tabella delle integrazioni, il testo degli avvisi, i nomi dei file.

---

## Passo 5. Rileggere i file esportati

Serve solo per un controllo o se devi ricostruire cosa è successo.

- **Cosa fa:** controlla che i file scaricati siano interi e in fila, e li apre sul Mac. Non si collega a Backblaze né al portale.
- **Perché:** un archivio mai provato non è un archivio. Provalo dopo la prima copia e poi una volta all'anno.
- **Rischio:** con `--scrivi` restano sul Mac file in chiaro: cancellali quando hai finito.

1. Scarica dalla console di Backblaze (**Browse Files**) i file della cartella `registro/` dentro `~/export-b2/scaricati` sul Mac (crea la cartella nel Finder). Scaricali tutti, a partire dal primo di ogni cartella. Fuori dalla cartella del progetto.
2. Lancia (chiede la **passphrase** della copia di riserva della chiave principale, `docs/sicurezza/chiave-principale.md`; non si vede mentre scrivi):
   ```
   cd /Users/elia/offline/REPO-locali/fatturazione-core && source ~/.nvm/nvm.sh && nvm use 24 && npm run export:leggi -- ~/export-b2/scaricati --copia "$(ls -t ~/chiavi-riserva/fatturazione-cifratura-*.enc | head -1)"
   ```
   Se hai scaricato solo una parte dei file, aggiungi `--parziale` in fondo.
3. Risultato buono: `ESITO: OK catena e file verificati`.
4. Le righe `NOTA` ricordano che il controllo **non si accorge se mancano gli ultimi file o una cartella intera**: confronta l'ultimo numero di ogni cartella con le righe `INFO export` di questo comando (sola lettura, chiede la password sudo del VPS):
   ```
   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/verifica-011.sh
   ```
5. Solo se devi leggere il contenuto, aggiungi al comando del punto 2 `--scrivi ~/export-b2/in-chiaro`. Alla fine sposta `~/export-b2` nel Cestino e svuotalo.

**In chat puoi incollare:** l'output dei comandi (conteggi, `AVVISO`, `ERRORE`, `NOTA`, `ESITO`). **Non** il contenuto dei file in chiaro.
