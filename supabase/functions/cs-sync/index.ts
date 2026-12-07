// cs-sync (versione corrente: la prima voce qui sotto) — tool assistenza clienti, FASE 1: ingest reale della posta cliente in cs_*.
// v38 (2026-11-25, Dan: "se ha un noreply ovunque, non e' una persona"): noreply / no-reply / no_reply /
//   donotreply / do-not-reply in QUALUNQUE punto dell'indirizzo (cloudplatform-noreply@google.com era
//   finito in coda: la v37 lo voleva all'inizio). Blocco PURE:cs-nonumano.
// v37 (2026-11-24, richiesta di Dan dopo la segnalazione di Ginevra del 23-11): risposte automatiche
//   (header Auto-Submitted: auto-replied / X-Autoreply, o oggetto "Risposta automatica", "Out of
//   office"...) e mittenti di sistema (noreply, notifications, newsletter...) vanno nel rumore
//   all'ingest, senza AI. Blocco PURE:cs-nonumano, tests/cs_nonumano.mjs. Il non cliente scritto da
//   una persona (fornitore, servizio, privato) lo prende cs-classify v11.
// v36 (2026-11-13, chat del sito Fase 1 pezzo 6, docs/PROPOSTA_chat_sito.md 7.6 punti 14-18): le chat del sito
//   proiettate in Assistenza (canale `chat_sito`, chiave `chat:<id>`, migr 0193) non sono posta: backfill_stato,
//   reapply_noise e reapply_spam le saltano (non si chiude ne' si manda nel rumore una chat per un'email dichiarata nel
//   widget), backfill_out e backfill_replyto saltano le chiavi `chat:` (non sono id Gmail); chat_autoclose resta sul solo
//   `chat_notifica` (filtro fissato da un test). E il token del link "Continua la chat" delle email di chat-send
//   (`.../apps/chat/riprendi#t=<token>`) non entra piu' in chiaro nella scheda (Gate 2 del pezzo 3, C1): quando la
//   cliente risponde, il thread diventa tracciato e le nostre email e le citazioni nella sua risposta passano da qui.
//   `togliTokenChat` (blocco PURE:cs-tokenchat) lo toglie dal corpo appena estratto, in entrata e in uscita, e dallo
//   snippet di Gmail; lineare (nessuna regex), il token spezzato da un a capo o da "> " di citazione si toglie lo stesso.
// v35 (2026-10-27, incidente del 26-10): dalle 12:20 UTC ~250 giri di fila sono morti con 546
//   WORKER_RESOURCE_LIMIT ("CPU Time exceeded") e la posta di info@ non e' piu' entrata. Causa: la seconda
//   regex di ORDER_PATTERNS aveva tre `\s*` di fila separati da parti opzionali; su una risposta di un
//   fornitore (helpdesk) con "Stato dell'ordine" seguito da ~2.100 caratteri di spazi, tab e a capo il
//   backtracking era cubico (7 s misurati contro un limite di 2 s di CPU). Riscritte le due regex con un
//   solo `\s*` per tratto (stesso linguaggio, lineari), e lineare anche `[ \t]+\n` di stripHtml/stripQuoted.
//   La cintura v18 non scattava perche' contava i fallimenti solo a giro finito: ora il messaggio in
//   lavorazione si segna PRIMA del lavoro pesante (`app_flags.cs_ingest_corrente`), il giro dopo riconosce
//   il giro morto e lo conta, e la salute si scrive subito. Test: `tests/cs_redos.mjs`, `tests/cs_stallo.mjs`.
// v20 (2026-09-14, audit gate B21): setStatoAuto scartava l'errore della lettura di stato e tornava false in
//   silenzio: su un 504 la conversazione chiusa 'auto' non veniva riaperta e la replica del cliente restava
//   'fatto' per sempre. Ora retryOnce e, se la lettura fallisce, una riga cs_events 'stato_auto_read_failed'.
// v18 (2026-09-13, brief cs_sync_stallo_dal_3_9): CINTURA ANTI-STALLO. Dal 01-09 sera al 13-09 il
//   cursore Gmail e' rimasto fermo a 818185: `processMessage`/`processOutbound` ritornavano
//   'transient' su QUALSIASI eccezione, scartando l'errore vero, e su 'transient' il record non si
//   supera. Giusto per un hiccup, ma un errore RIPETIBILE su un singolo messaggio blocca la posta di
//   tutti per sempre, e health_log restava 'warn' (nessuna push). Ora: (1) l'errore vero finisce in
//   `cs_events` (`ingest_error` alla prima occorrenza) e nella label di health_log; (2) si contano i
//   giri consecutivi fermi sullo STESSO messaggio (`app_flags.cs_stall_msg`); (3) alla soglia
//   (STALL_SKIP_AFTER giri) il messaggio non e' piu' transitorio: placeholder `parse_failed` + evento
//   `ingest_failed`, e il record si supera (mai scavalcato in silenzio); (4) stallo oltre 1h ->
//   severity 'error'. Blocco PURE:cs-stallo, test `node tests/cs_stallo.mjs`.
//   CAUSA TROVATA con la cintura (evento ingest_error del 13-09 17:06): `conv_insert_failed: Empty
//   or invalid json`, cioe' PostgREST che rifiuta il payload per un surrogato UTF-16 spaiato (emoji
//   tagliata a meta' da uno slice). Fix: blocco PURE:cs-jsonsafe, `sanitizeRow` su ogni scrittura
//   verso cs_conversations/cs_messages e `stripNull` che ripulisce anche i surrogati.
// v17 (2026-08-04, brief assistenza_4_fix punti C e D): tre cose, tutte misurate prima di scrivere.
//   (C) Un "il" MINUSCOLO nella frase della cliente troncava il suo messaggio. Il marcatore
//       dell'attribution italiana era case-insensitive, agganciava il "il" di "entro il 6 di
//       agosto" e da li' scavalcava l'a capo fino all'attribution vera sotto: a DB restava "Salve
//       sarebbe possibile farla arrivare entro". Ora quella "Il" e' maiuscola per forza.
//   (C-bis) Lo scarto del wrapper Inbox era gated sul CANALE della conversazione, che pero' cambia
//       dopo l'ingest: ricalcolando la stessa riga usciva tutto il boilerplate Shopify al posto
//       della frase della cliente. Ora guarda il messaggio, non l'etichetta.
//   (D) Pre-filtro rumore, `CASI_APERTI` n.15: le voci `@dominio` non coprivano i sottodomini e la
//       stessa voce agganciava anche l'OGGETTO (una cliente che nomina booking.com finiva nel
//       rumore). Ora la forma della voce decide la regola. Piu' l'azione `reapply_noise`, perche'
//       la denylist non e' mai stata retroattiva.
// v15 (2026-08-02, brief cs_crop_e_dati_falsi Parte 1): il CROP delle email. Nella bolla comparivano
//   ancora citazioni, forward, firme dei client di posta e la nostra mail precedente per intero:
//   quindici righe per capirne sei. Non era un difetto ma QUATTRO cause distinte, tutte misurate su
//   `cs_messages` (dettaglio sui marcatori piu' sotto): attribution italiana senza "giorno",
//   marcatori che pretendevano un a capo (c'e' chi manda 1.062 caratteri su una riga sola, tagliati
//   ZERO), "Messaggio Inoltrato" assente, firma tagliata solo a riga esattamente "--".
//   Il taglio delle firme vive SOLO in `stripQuoted` (body_clean): `body_text` resta la rete di
//   sicurezza e il contenuto di "Email completa". Test: `node tests/cs_crop.mjs` (33 casi, di cui
//   11 sono la guardia opposta: il crop non deve mangiarsi il testo vero).
//   `backfill_clean` accetta ora `dry: true`: misura l'impatto sullo storico senza scrivere e
//   restituisce solo lunghezze, mai testo di clienti.
// v14 (2026-08-01 notte, brief cs_reply_to_fonte_indipendente): il riconoscimento dello STAMPO del
//   modulo dentro il corpo faceva due lavori (separare due clienti in due conversazioni; dare
//   l'email di chi ha scritto quel messaggio) e, se sbagliava, li faceva fallire INSIEME e in
//   silenzio. Ora l'header `Reply-To` si CONSERVA in `cs_messages.reply_to` (migr 0100): e' la
//   stessa informazione, ma non passa dal corpo, quindi la cintura cross-cliente di cs-send ha una
//   fonte che sopravvive a un cambio di template. In piu' un giro che incontra una notifica del
//   modulo con uno stampo ignoto NON resta muto: scrive `cs_stampo_ignoto` in `health_log`.
//   Azione nuova `backfill_replyto` per lo storico (rilegge il solo header da Gmail, a blocchi).
// v12 (2026-08-01 notte, brief cs_uiux_rifiniture punto 2): lo stampo del modulo del sito arriva
//   anche in INGLESE (il template segue la lingua della sessione del visitatore) e i marcatori
//   erano solo italiani: sulle notifiche EN non scattava ne' il taglio del boilerplate ne'
//   l'estrazione dei campi, e in coda si vedevano card intestate "amimi' (Shopify)" con dentro il
//   modulo intero. Aggiunti i marcatori EN presi dai messaggi VERI, non indovinati: testata
//   "You received a new message from your online store..." (il brief ipotizzava "You've received",
//   che non esiste), campo libero "Body:", coda "By Clicking Submit...". In piu' il NOME della
//   cliente si prende dal campo "Name:" del modulo e batte quello del mittente della notifica:
//   e' la vera causa di "amimi' (Shopify)" nelle card, e riguardava anche le notifiche italiane.
//   `backfill_clean` ripara anche i nomi gia' scritti (`nomi_scritti` nella risposta).
// v11 (2026-08-01, decisione owner in chat): i thread "Collaborazioni e B2B" NON tornano in coda
//   quando arriva una nuova mail (la promozione rumore->cliente di ensureConv li esclude): il B2B
//   si risponde su Gmail, in app non deve comparire. Uscita dalla coda: cs-classify v7 + migr 0091.
// v10 (2026-08-01, brief cs_stato_automatico_e_rumore, PARTE B, apply su OK owner in chat):
//   regola PREVENTIVA sul bulk mail: un messaggio con header `List-Unsubscribe` o
//   `Precedence: bulk/list` non e' un contatto commerciale, qualunque cosa dica il testo ->
//   canale 'rumore'. Il check sta DOPO i rami form/chat (le notifiche Shopify dei moduli e della
//   chat sono gia' instradate prima e NON possono finirci) e PRIMA del default email_diretta.
//   Deterministico, zero AI: vale piu' di qualunque prompt. Denylist estesa per DOMINIO
//   (12 vendor, forma '@dominio') + riclassifica storico = migr 0090.
// v9 (2026-08-01, brief cs_stato_automatico_e_rumore, PARTE A - decisione testuale owner "assolutamente
//   deve essere automatico"): lo stato della coda segue la realta' della posta, senza gesti manuali.
//   - nuovo `out` ingerito -> conversazione `fatto` con stato_by='auto' + evento cs_events 'stato_auto';
//   - nuovo `in` su conversazione `fatto` chiusa DALL'AUTOMATISMO -> riapre a `da_fare` (stato_by='auto');
//   - LA MANO UMANA VINCE SEMPRE: se stato_by e' un nome di persona l'automatismo non tocca nulla
//     (protegge i "fatto senza risposta" = decisioni consapevoli; un thread chiuso a mano che riceve
//     una replica NON viene riaperto, ma recomputeUrgency lo accende gia' come 'thread riaperto');
//   - doppio out / stato gia' giusto -> zero scritture (niente eventi ridondanti);
//   - azione `backfill_stato` (PIN, dry_run DEFAULT): una tantum, chiude con stato_by='auto' le
//     conversazioni da_fare non marcate a mano il cui ULTIMO messaggio e' un nostro out. NB: "ha un
//     out" NON basta (misurato 01-08: 28 con out ma solo 13 con l'out per ultimo; le altre 15 hanno
//     una replica del cliente DOPO e devono restare aperte, e' cio' che la regola live produrrebbe).
// v8 (2026-08-01, brief cs_pulizia_moduli_form): lo STAMPO dei moduli del sito (form_contatto /
//   form_evento, wrapper "Hai ricevuto un nuovo messaggio dal modulo di contatto...") viene tolto
//   da `body_clean` in modo deterministico, ZERO AI: testa fino all'etichetta del campo libero
//   ("Corpo:" per il contatto, "...Nella Casella Della Richiesta:" per l'evento, tolleranti al
//   word-wrap di Gmail), coda dal legalese "Cliccando Su Invia" in poi. Il taglio avviene DOPO il
//   taglio citazioni (una NOSTRA risposta che quota il modulo non deve perdere il proprio testo)
//   ed e' gated sul CONTENUTO (wrapper presente), non solo sul canale. `extractFormFields`
//   RISCRITTA sul formato reale (etichetta su riga propria, valore sulla riga dopo: la versione
//   vecchia assumeva "label: valore" sulla stessa riga e non ha mai popolato nulla, 0/438) e
//   chiamata solo quando il wrapper c'e' davvero; {} non si scrive piu' (NULL). `backfill_clean`
//   ora ri-deriva anche `form_fields` (solo dove NULL/vuoto) sui messaggi col wrapper.
// v7 (2026-07-31, brief redesign thread + body_clean, Parte A): colonna `cs_messages.body_clean`
//   (migr 0081) = SOLO le parole del mittente, pulite in modo deterministico (ZERO AI) dalla
//   funzione condivisa `stripQuoted` (stessa famiglia di stripQuote: stessi QUOTE_MARKERS per
//   inbound e outbound, come chiesto dal brief): taglio alla prima attribution line (anche a
//   inizio corpo), via le righe quotate '>', via la firma '-- ', boilerplate Inbox estratto per
//   chat_notifica, whitespace normalizzato. Output vuoto -> NULL (la UI fa fallback su body_text:
//   MAI perdere contenuto; body_text resta INTATTO). Valorizzata a ogni insert (in e out) +
//   azione `backfill_clean` (PIN, a blocchi) per lo storico gia' ingerito.
// v6 (2026-07-31, brief contesto risposte out): il replier ora VEDE le nostre risposte.
//   - la posta SENT non viene piu' scartata: un messaggio inviato entra come direction='out',
//     SOLO se il suo thread e' gia' in cs_conversations (fornitori/banca/newsletter restano fuori:
//     un out non crea MAI una conversazione) e mai sui thread 'rumore'. Niente classify sull'out.
//   - citazione del messaggio precedente TRONCATA (stripQuote: taglio al primo marcatore tipico
//     Gmail/Outlook IT+EN + cap 8000 char) per non gonfiare corpi, classificatore e prompt.
//   - azione `backfill_out` (PIN, una tantum, a blocchi con limit/offset): threads.get sui
//     gmail_thread_id gia' noti (canale != rumore) e ingest dei soli messaggi out mancanti;
//     idempotente (UNIQUE gmail_message_id), nessuna conversazione nuova, categorie intatte;
//     i corpi gia' scritti CONVERGONO se le regole di strip migliorano (out_aggiornati).
//   - `last_direction` DERIVATA dal messaggio piu' recente (prima era il letterale 'in').
//   - ricalcolo DETERMINISTICO dell'urgenza (recomputeUrgency) su nuovo messaggio in/out e nel
//     backfill: applica/spegne SOLO la regola sollecito di cs-classify (stessi motivi testuali),
//     senza AI, senza toccare categoria/categoria_source; un'urgenza decisa dall'AI non si tocca.
// v5 (2026-07-26): chat Shopify Inbox — se il "nome" nel subject e' un'email, va in customer_email.
// Design: Cowork12/projects/Servizio_Clienti_2026-06/DESIGN_Tool_Assistenza_Amimi_V1_2026-07-20.md
//
// Azione UNICA: `poll` (PIN-gated, verify_jwt=false come le altre edge, chiamata dal cron */2).
//   - Legge i messaggi NUOVI di info@amimi.it via Gmail API (service account + domain-wide delegation,
//     chiave in app_flags.cs_gmail_sa_key), classifica i 4 flussi cliente + pre-filtro rumore
//     (100% deterministico, ZERO AI in questa fase) e fa upsert idempotente in cs_conversations/cs_messages.
//   - Cursore Gmail in app_flags.cs_last_history_id: primo giro = SEED dal profilo (ingest nulla,
//     parte da qui in avanti, cosi' la coda non si riempie di storico); poi history.list incrementale;
//     404 (historyId scaduto) = RE-SEED + health_log warn (mai perdere il giro).
//   - dryRun=true: classifica i messaggi recenti e ritorna SOLO i CONTEGGI per flusso, scrive NULLA
//     (ne' righe ne' cursore): smoke test sicuro senza esporre contenuti.
//   - source='cron' + cs_enabled!='true' => skip: cs_enabled e' l'interruttore di go-live (deciso dall'owner).
//     Una poll MANUALE gira comunque (per test/diagnosi), ma la SEED-forward non ingerisce storico.
//   - Regola anti-perdita: se un messaggio non e' classificabile entra COMUNQUE come conversazione
//     'email_diretta' con parse_failed=true + evento cs_events 'parse_failed'. Mai persa, mai nel rumore.
//
// CURSORE (correttezza, dopo review): l'`historyId` che history.list ritorna e' SEMPRE il tip della
//   casella (identico su ogni pagina), NON un cursore per-pagina. Quindi si avanza cs_last_history_id
//   al tip SOLO se abbiamo drenato tutte le pagine E processato tutto; se ci si ferma prima (cap o
//   fallimento transitorio) si avanza all'id dell'ULTIMO record interamente processato, mai al tip:
//   il backlog si drena a blocchi e nessun messaggio viene mai scavalcato/perso.
//
// RIMOSSE le azioni Fase 0 `ping`/`status`: esponevano subject/from dell'ultimo messaggio a chiunque
//   conoscesse l'URL (caveat sicurezza). Ora le letture del tool passano dietro Supabase Auth (RLS
//   authenticated) e la edge ritorna solo conteggi.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { utenteTeam } from '../_shared/accesso.ts';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
// 2026-09-13 (sweep incidente doppioni): PostgREST risponde 504 sul ~4% delle letture delle edge (Regola
// Ferrea 20). Una LETTURA e' idempotente: UN solo ritentativo dopo 1,5 s, poi si dichiara l'errore. Mai
// sugli insert/update/upsert di dati: il fermo deve restare visibile, non mascherato.
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const retryOnce = async <T extends { error: unknown }>(fn: () => PromiseLike<T>): Promise<T> => {
  const r = await fn();
  if (!r.error) return r;
  await sleep(1500);
  return await fn();
};
async function sha256hex(s: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const GMAIL_USER = 'info@amimi.it';
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const BODY_MAX = 20000;
const MAX_MSGS_PER_POLL = 200;   // cap morbido: oltre, si drena al giro dopo (cursore = ultimo record sicuro)
const MAX_PAGES = 25;

// --- OAuth 2.0 JWT bearer grant: il service account impersona GMAIL_USER (domain-wide delegation) ---
function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function pemToPkcs8(pem: string): Uint8Array {
  const raw = pem.replace('-----BEGIN PRIVATE KEY-----', '').replace('-----END PRIVATE KEY-----', '').replace(/\s+/g, '');
  const bin = atob(raw);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
async function googleAccessToken(sa: { client_email: string; private_key: string }): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const enc = new TextEncoder();
  const header = b64url(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const claims = b64url(enc.encode(JSON.stringify({ iss: sa.client_email, sub: GMAIL_USER, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 })));
  const key = await crypto.subtle.importKey('pkcs8', pemToPkcs8(sa.private_key).buffer as ArrayBuffer, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(`${header}.${claims}`)));
  const r = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${header}.${claims}.${b64url(sig)}` }),
  });
  const j = await r.json();
  if (!r.ok || !j.access_token) throw new Error(`google_token ${r.status}: ${JSON.stringify(j).slice(0, 200)}`);
  return j.access_token as string;
}

// --- Gmail helpers ---
type Hdr = { name?: string; value?: string };
type Part = { mimeType?: string; filename?: string; body?: { data?: string }; parts?: Part[] };
type GMsg = { id: string; threadId: string; labelIds?: string[]; snippet?: string; internalDate?: string; payload?: { headers?: Hdr[]; mimeType?: string; body?: { data?: string }; parts?: Part[] } };

function decodeB64Url(data: string): string {
  let b64 = data.replace(/-/g, '+').replace(/_/g, '/');
  b64 += '='.repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}
function findPart(part: Part | undefined, mime: string): string | null {
  if (!part) return null;
  if (part.mimeType === mime && part.body?.data && !part.filename) return decodeB64Url(part.body.data);
  for (const p of part.parts ?? []) { const r = findPart(p, mime); if (r) return r; }
  return null;
}
// ==== PURE:cs-html BEGIN ====
// v35: `(?<![ \t])` fa partire il match solo all'inizio di una corsa di spazi. Senza, `[ \t]+\n` riprova da
// ogni spazio della corsa: quadratico, e qui gira sull'HTML INTERO, prima di qualunque taglio a BODY_MAX.
function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&#39;|&apos;/gi, "'").replace(/&quot;/gi, '"')
    .replace(/(?<![ \t])[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/[ \t]{2,}/g, ' ').trim();
}
// ==== PURE:cs-html END ====
function extractBody(payload: GMsg['payload']): string {
  if (!payload) return '';
  const plain = findPart(payload as Part, 'text/plain');
  if (plain != null) return plain.slice(0, BODY_MAX);
  const html = findPart(payload as Part, 'text/html');
  if (html != null) return stripHtml(html).slice(0, BODY_MAX);
  if (payload.body?.data) return decodeB64Url(payload.body.data).slice(0, BODY_MAX);
  return '';
}
const hdr = (headers: Hdr[] | undefined, name: string) => (headers ?? []).find((h) => h.name?.toLowerCase() === name)?.value ?? '';
// Postgres text/jsonb RIFIUTANO il byte NUL (): un corpo che lo contiene (capita, quoted-printable/
// base64) farebbe fallire deterministicamente ogni scrittura -> livelock del cursore. Si toglie a monte.
// ==== PURE:cs-jsonsafe BEGIN ====
// v18 (2026-09-13, brief cs_sync_stallo_dal_3_9): la CAUSA dello stallo di 12 giorni. PostgREST
// (Aeson) rifiuta con "Empty or invalid json" un corpo che contiene un surrogato UTF-16 SPAIATO, e
// JSON.stringify ne produce uno ogni volta che uno `slice` taglia un'emoji a meta' (snippet a 300,
// campi del modulo a 500, corpi a 8000/20000). Stessa classe del NUL: deterministico, quindi
// livelock. `stripNull` lo toglie a monte, `sanitizeRow` e' la rete all'ULTIMO passo prima della
// scrittura, dopo tutti i tagli: ogni payload verso cs_conversations/cs_messages passa di qui.
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const jsonSafe = (s: string) => s.replace(/\u0000/g, '').replace(LONE_SURROGATE_RE, '\uFFFD');
const stripNull = (s: string) => jsonSafe(s);
function sanitizeRow<T extends Record<string, unknown>>(row: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (typeof v === 'string') out[k] = jsonSafe(v);
    else if (v && typeof v === 'object' && !Array.isArray(v)) out[k] = sanitizeRow(v as Record<string, unknown>);
    else out[k] = v;
  }
  return out as T;
}
// ==== PURE:cs-jsonsafe END ====
function parseAddr(v: string): { email: string; name: string } {
  const m = v.match(/<([^>]+)>/);
  const email = (m ? m[1] : v).trim().toLowerCase();
  let name = m ? v.slice(0, v.indexOf('<')).trim() : '';
  name = name.replace(/^["']|["']$/g, '').trim();
  return { email, name };
}

// --- classificazione deterministica dei flussi (design sez. 3, 5; niente AI) ---
type Canale = 'email_diretta' | 'form_contatto' | 'form_evento' | 'chat_notifica' | 'rumore';
// v34 (fix coda falsi positivi, CASI_APERTI n.22): rilevatore DETERMINISTICO di CHIUSURA sull'ultimo
// inbound. Misurato il 14-09 su tutto lo storico: 0 falsi positivi sulle conversazioni aperte reali,
// 21 "grazie" riconosciuti fra le gia' chiuse. Serve a NON riaprire una conversazione il cui ultimo
// messaggio cliente e' solo un ringraziamento/conferma senza domanda (falso positivo n.1 sui clienti veri).
// ==== PURE:cs-closure BEGIN ====
const CLOSURE_YES = /(grazie|ringrazi|a presto|a prestissimo|gentiliss|perfett|va bene|buona giornata|buon lavoro|buona serata|thank|^\s*ok\b)/i;
const CLOSURE_NO = /([?]|\bma\b|però|come |quando|dove |perch|quanto|potete|potrest|riusc|vorrei|posso |vi chiedo|reso|problem|rott|difett|rovinat|danneggiat|guast|sbagli|manca|non funz|aiuto|urgent|how |when |where |but |refund|return|broken|wrong|missing|help|issue)/i;
function isClosure(text: string | null | undefined): boolean {
  const t = String(text ?? '').trim();
  if (!t || t.length >= 160) return false;   // i messaggi lunghi non sono chiusure secche
  return CLOSURE_YES.test(t) && !CLOSURE_NO.test(t);
}
// ==== PURE:cs-closure END ====
const isAmimi = (e: string) => e.endsWith('@amimi.it');
const isShopifySender = (e: string) => e === 'mailer@shopify.com' || e.endsWith('@shopifyemail.com') || e.endsWith('@shopify.com');
// ==== PURE:cs-deny BEGIN ====
function isNoiseSender(from: string, subject: string, extraDeny: string[]): boolean {
  const s = subject.toLowerCase();
  if (/dmarc/.test(from) || /^report[\s_-]?domain/i.test(subject) || s.includes('dmarc aggregate')) return true;   // report DMARC
  if (from === 'mailer-daemon@googlemail.com' || from.startsWith('mailer-daemon@') || from.startsWith('postmaster@')) return true; // bounce
  if (from.endsWith('@send.klaviyo.com') || from.endsWith('@klaviyomail.com') || from.endsWith('@bounce.klaviyo.com')) return true; // newsletter/marketing
  for (const d of extraDeny) if (denyMatch(d, from, s)) return true;   // denylist da app_flags.cs_noise_senders
  return false;
}
// v17 (2026-08-04, brief assistenza_4_fix punto D = CASI_APERTI n.15 (b)): il match della denylist.
// Prima era una sola substring sull'indirizzo INTERO oppure sull'oggetto, e sbagliava in due modi
// opposti. Troppo stretto: `@booking.com` NON matcha `x@property.booking.com`, perche' la stringa
// completa e' un'altra, quindi una notifica identica rientrava in coda il giorno dopo. Troppo
// largo: la stessa voce matchava anche l'OGGETTO, quindi una cliente che scrive "ho prenotato su
// booking.com" finiva nel rumore. Le due cose insieme rendevano la denylist inaffidabile in
// entrambe le direzioni.
// Ora la forma della voce decide la regola, e le tre forme sono quelle che l'owner scrive davvero:
//   - `@dominio` o `dominio.tld`  -> regola di DOMINIO: dominio esatto O suo sottodominio, e solo
//                                    sul MITTENTE, mai sull'oggetto;
//   - `local@dominio.tld`         -> indirizzo ESATTO;
//   - qualunque altra cosa        -> testo libero (es. "Report Domain: amimi.it"), substring su
//                                    mittente e oggetto come prima: quelle voci sono nate per
//                                    l'oggetto e toglierglielo le spegnerebbe.
// Scostamento dichiarato: una voce di dominio non aggancia piu' l'OGGETTO. E' voluto, ed e'
// esattamente il falso positivo descritto sopra: nominare un dominio non rende cliente-non-cliente.
const dominioDi = (email: string) => { const i = email.lastIndexOf('@'); return i < 0 ? '' : email.slice(i + 1); };
function denyMatch(voce: string, from: string, subject: string): boolean {
  const t = (voce || '').trim().toLowerCase();
  if (!t) return false;
  const f = (from || '').toLowerCase(), s = (subject || '').toLowerCase();
  const chiocciole = (t.match(/@/g) || []).length;
  const testoLibero = /[\s:,;]/.test(t) || chiocciole > 1;
  if (testoLibero) return f.includes(t) || s.includes(t);
  if (chiocciole === 1 && !t.startsWith('@')) return f === t;            // indirizzo esatto
  const dom = t.startsWith('@') ? t.slice(1) : t;
  if (!dom.includes('.')) return f.includes(t) || s.includes(t);         // non e' un dominio: testo
  const fd = dominioDi(f);
  return fd === dom || fd.endsWith('.' + dom);                           // dominio o sottodominio
}
// ==== PURE:cs-deny END ====
// ==== PURE:cs-nonumano BEGIN ====
// v37 (2026-11-24, richiesta di Dan dopo la segnalazione di Ginevra del 23-11): due casi in cui non
// scrive una persona, riconosciuti senza AI. Misurati su TUTTO lo storico: nessuna conversazione di
// una cliente vera li tocca; le 9 che sono passate in coda erano tutte da buttare (Amazon, Adobe,
// Google Ads, Aruba, CoverManager, risposte automatiche di Moschino).
//   - RISPOSTA AUTOMATICA: header `Auto-Submitted: auto-replied` (RFC 3834) o `X-Autoreply`, oppure
//     un oggetto che COMINCIA con la formula del fuori ufficio. Solo `auto-replied`: `auto-generated`
//     lo mettono anche notifiche che contano (contestazioni di pagamento), e non si tocca.
//   - MITTENTE DI SISTEMA: un noreply in QUALUNQUE punto dell'indirizzo (v38: googlebase-noreply@,
//     no_reply@communications.paypal.com, x@noreply.dominio.it) oppure la parte prima della @
//     ESATTAMENTE notifications, notifiche, newsletter, bounce. Le forme col separatore (no-reply,
//     no_reply, do-not-reply) contano solo se "no"/"do" apre una parola: stefano.reply@ e' una
//     persona; "noreply" e "donotreply" attaccati contano ovunque. Misurato il 25-11 su tutto lo
//     storico: 15 indirizzi in piu' (81 conversazioni), tutti Google, Poste, PayPal, nessuna persona.
//     Gate 2 (B2): niente news/alerts/mailer/notify con separatore,
//     che prendevano indirizzi personali (news.giulia@gmail.com). Gate 2 (B1): mai sul wrapper di
//     Shopify (una notifica di chat con un oggetto nuovo resta visibile come prima) e mai quando il
//     Reply-To porta a una persona (moduli o marketplace che scrivono da noreply per conto di una
//     cliente).
const RE_OGGETTO_AUTO = /^\s*(?:risposta automatica|automatic reply|auto(?:matic)?[- ]?(?:reply|response)|out of office|fuori ufficio|assente dall.ufficio|r[ée]ponse automatique|abwesenheitsnotiz|respuesta autom[áa]tica)(?:\s*:|\s*$)/i;
const RE_NOREPLY = /noreply|donotreply|(?:^|[^a-z0-9])(?:no|do[-_.]?not)[-_.]?reply/i;
const RE_LOCAL_SISTEMA = /^(?:notifications?|notifiche|newsletter|bounces?)$/i;
const RE_WRAPPER_SHOPIFY = /@(?:shopify\.com|mailer\.shopify\.com|shopifyemail\.com)$/i;
function isRispostaAutomatica(subject: string, autoSubmitted: string, xAutoreply: string): boolean {
  if (/\bauto-replied\b/i.test(autoSubmitted || '')) return true;
  if (/^\s*(?:yes|true|1)\s*$/i.test(xAutoreply || '')) return true;   // Gate 2 (C1): "X-Autoreply: no" non conta
  return RE_OGGETTO_AUTO.test(subject || '');
}
function localDiSistema(email: string): boolean {
  const f = (email || '').toLowerCase().trim();
  const i = f.lastIndexOf('@');
  return i > 0 && (RE_NOREPLY.test(f) || RE_LOCAL_SISTEMA.test(f.slice(0, i)));
}
function isMittenteDiSistema(from: string, replyTo = ''): boolean {
  const f = (from || '').toLowerCase().trim();
  if (!localDiSistema(f) || RE_WRAPPER_SHOPIFY.test(f)) return false;
  const rt = (replyTo || '').toLowerCase().trim();
  if (rt && rt !== f && !localDiSistema(rt)) return false;   // risponde una persona: resta in coda
  return true;
}
// ==== PURE:cs-nonumano END ====
// ==== PURE:cs-spam BEGIN ====
// v19 (2026-09-13, richiesta owner): pre-filtro DETERMINISTICO dello spam "esperto e-commerce".
// Sono bot che scrivono da gmail usa e getta (consulthub, ...growth, ...expert) con pitch commerciali
// ("posso portarti 20 ordini al giorno, commissione del 2%", "ho analizzato il tuo negozio", "BFCM"),
// spesso in lettere Unicode "matematiche" (i caratteri di 𝙋𝙤𝙨𝙨𝙤) per aggirare i filtri.
// Il pre-filtro rumore per DOMINIO non li prende (arrivano da gmail.com, che NON si blocca per
// dominio: i clienti veri usano gmail), e Gemini a valle vede solo il TESTO, non il mittente, quindi
// scambia una sonda per un cliente ("Can you deliver my order?" da consistencyexpert14 -> Spedizione).
// Qui il mittente E' visibile: e' il segnale che manca a valle.
// PUNTEGGIO tarato su TUTTO lo storico (misura in SQL, 1057 conversazioni): soglia >= 3 flagga 27
// conversazioni, TUTTE bot, ZERO clienti noti e ZERO contatti veri (il commercialista e le notifiche
// Google restano a 2, sotto soglia). Il segnale "cifre nel local-part" da SOLO vale 1 di proposito:
// mario1985@gmail.com e' un cliente vero, non uno spammer; serve un secondo segnale per superare 3.
const SPAM_THRESHOLD = 3;
const SPAM_MATH_RE = /[\u{1D400}-\u{1D7FF}][\s\S]*[\u{1D400}-\u{1D7FF}][\s\S]*[\u{1D400}-\u{1D7FF}]/u; // >= 3 lettere "fancy"
const SPAM_PITCH_RE = /reviewed your store|checkout issue|abandoned cart|conversion rate|generate[a-z ]{0,15}(?:sales|revenue|orders)|\bbfcm\b|drive[a-z0-9 ,\u2013-]{0,20}(?:orders|store)|extra sales|vendite extra|aiutart[io] a (?:generare|aumentare|vendere)|commission(?:e del)?|analizzat[oa] (?:il|la|your|il tuo|il vostro)|posso mostrart|is this store live|store live|observation about your product|quick (?:idea|question) (?:for|about) your|your products?[a-z' ]{0,15}(?:has|have)[a-z' ]{0,15}potential|potenziale/i;
const SPAM_TW_STRONG_RE = /(?:expert|growth|consult|agenc|ecom|sovereign|reviewteam|merchantservice|growthhack|salesexpert)[0-9]*@/i;
const SPAM_TW_WEAK_RE = /(?:digital|marketing|media|prime|hub|seo|salesteam)[0-9]*@|[0-9]{3,}@gmail/i;
// Punteggio + motivi (per l'audit in cs_events). PURA: nessun IO, cosi' e' provabile senza rete/DB.
// L'esclusione "ordine che risolve / cliente gia' noto" NON vive qui: la fa il chiamante (classify usa
// il solo numero d'ordine sincrono; reapply_spam controlla anche shopify_orders). Qui solo i segnali.
function vendorSpamScore(fromEmail: string, subject: string, body: string): { score: number; reasons: string[] } {
  const f = (fromEmail || '').toLowerCase();
  const txt = ((subject || '') + ' ' + (body || '')).toLowerCase();
  const reasons: string[] = [];
  let score = 0;
  if (SPAM_MATH_RE.test(body || '')) { score += 3; reasons.push('lettere unicode fancy'); }
  if (SPAM_PITCH_RE.test(txt)) { score += 2; reasons.push('pitch commerciale'); }
  if (SPAM_TW_STRONG_RE.test(f)) { score += 3; reasons.push('mittente usa e getta (parola)'); }
  else if (SPAM_TW_WEAK_RE.test(f)) { score += 1; reasons.push('mittente sospetto (cifre/parola debole)'); }
  return { score, reasons };
}
// ==== PURE:cs-spam END ====
function classify(from: { email: string; name: string }, replyTo: { email: string; name: string }, subject: string, body: string, extraDeny: string[], bulk = false, autoRisposta = false): { canale: Canale; email: string | null; name: string | null; spam?: boolean; spamReasons?: string[] } {
  const fe = from.email, rt = replyTo.email;
  // 1) Notifica chat Shopify Inbox: no-reply@mailer.shopify.com, subject "New Message from <nome>".
  //    Se il visitatore lascia l'email in chat, Shopify la usa come nome: catturarla in customer_email
  //    sblocca storia/ordine/bozze. La RISPOSTA resta dentro Shopify Inbox (Inbox non ha API pubblica).
  if (fe.endsWith('@mailer.shopify.com') && /new message|nuovo messaggio/i.test(subject)) {
    const nm = (subject.match(/from\s+(.+?)\s*$/i)?.[1] || from.name || '').trim();
    const asEmail = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(nm) ? nm.toLowerCase() : null;
    return { canale: 'chat_notifica', email: asEmail, name: nm || null };
  }
  // 2) Form del sito (mittente Shopify CON reply-to del cliente) vs 3) notifica admin Shopify (senza reply-to cliente)
  if (isShopifySender(fe)) {
    const custReplyTo = rt && rt !== fe && !isShopifySender(rt) && !isAmimi(rt);
    if (custReplyTo) {
      const isEvento = /evento|event/i.test(subject) || /hai un evento/i.test(body);
      return { canale: isEvento ? 'form_evento' : 'form_contatto', email: rt, name: replyTo.name || from.name || null };
    }
    return { canale: 'rumore', email: null, name: null };  // notifica amministrativa Shopify
  }
  // 4) Rumore noto (DMARC, bounce, newsletter, denylist owner)
  if (isNoiseSender(fe, subject, extraDeny)) return { canale: 'rumore', email: fe, name: from.name || null };
  // 4bis) v10: bulk mail per HEADER (List-Unsubscribe / Precedence bulk): newsletter e marketing
  // vendor, qualunque cosa dica il testo. DOPO form/chat (mai su una richiesta cliente dai moduli).
  if (bulk) return { canale: 'rumore', email: fe, name: from.name || null };
  // 4ter) v37: risposta automatica (fuori ufficio) o mittente di sistema (noreply, notifications...).
  // Come il bulk, DOPO form/chat: il wrapper Shopify dei moduli non arriva mai qui.
  if (autoRisposta || isMittenteDiSistema(fe, rt)) return { canale: 'rumore', email: fe, name: from.name || null };
  // 5) Posta interna Amimi' (non e' un cliente)
  if (isAmimi(fe)) return { canale: 'rumore', email: fe, name: from.name || null };
  // 5bis) v19: spam "esperto e-commerce" da gmail usa e getta. Guardia: un riferimento a un ordine
  // (#NNNN / "ordine NNNN") NON e' mai spam - un cliente vero cita il suo ordine, un bot no. La
  // verifica che l'ordine ESISTA sta a valle (reapply_spam col DB); qui basta il riferimento a farlo
  // trattare come cliente. Il default cliente resta il ramo finale: si diventa rumore solo con prova.
  const hasOrderRef = extractOrderNumber((subject || '') + '\n' + (body || '')) !== null;
  const sp = vendorSpamScore(fe, subject, body);
  if (!hasOrderRef && sp.score >= SPAM_THRESHOLD) return { canale: 'rumore', email: fe, name: from.name || null, spam: true, spamReasons: sp.reasons };
  // 6) Default: un umano ci ha scritto direttamente = cliente (incl. risposte alle mail transazionali)
  return { canale: 'email_diretta', email: fe, name: from.name || null };
}
// v8: lo stampo REALE del modulo Shopify mette l'etichetta su una riga ("Name:") e il valore su
// quella DOPO, con una riga vuota tra i blocchi; la vecchia versione same-line non agganciava mai.
// Un'etichetta e' valida solo se corta (esclude la domanda lunga e il legalese) e preceduta da una
// riga vuota (esclude i frammenti di word-wrap tipo "...Della Richiesta:" a fine domanda).
function extractFormFields(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = (body || '').replace(/\r\n?/g, '\n').split('\n').slice(0, 60);
  const LABEL_RE = /^\s*([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ '/]{1,30})\s*:\s*$/;
  // 'corpo' e' il campo libero del form_contatto: il suo contenuto e' body_clean, non un campo
  const SKIP_KEYS = new Set(['corpo', 'body']);   // v12: 'body' = il 'corpo' del template EN
  const keep = (k: string) => !SKIP_KEYS.has(k) && !k.includes('richiesta') && !k.includes('cliccando') && !k.includes('clicking');
  for (let i = 0; i < lines.length; i++) {
    const same = lines[i].match(/^\s*([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ '/]{1,30}?)\s*:\s*(.+?)\s*$/);
    if (same) { const k = same[1].trim().toLowerCase(); if (keep(k) && !(k in out)) out[k] = same[2].trim().slice(0, 500); continue; }
    const label = lines[i].match(LABEL_RE);
    if (!label) continue;
    if (i > 0 && lines[i - 1].trim()) continue;   // frammento di wrap, non un'etichetta di campo
    let j = i + 1;
    while (j < lines.length && !lines[j].trim()) j++;
    const v = (lines[j] ?? '').trim();
    if (v && !LABEL_RE.test(v)) { const k = label[1].trim().toLowerCase(); if (keep(k) && !(k in out)) out[k] = v.slice(0, 500); }
  }
  return out;
}
// ==== PURE:cs-tokenchat BEGIN ====
// v36: il link "Continua la chat" di chat-send porta un token di ripresa di 43 caratteri dopo `#t=` (30 giorni, apre la
// chat a chi lo ha). Chi legge Assistenza non ne ha bisogno: si tiene il link, si toglie il token. Lineare: indexOf e
// un passo per carattere. Dentro il token tollera fino a 8 caratteri di spazio, a capo o ">" (un client che manda a
// capo la riga lunga, la citazione "> " di una risposta), mai prima del primo carattere del token.
// Gate 2 del pezzo 6, C5: anche il link codificato da un client (Outlook Safe Links: `apps%2Fchat%2Friprendi%23t%3D`).
const SEGNO_RIPRESA = 'apps/chat/riprendi';
const SEGNO_RIPRESA_COD = 'apps%2fchat%2friprendi';
const TOKEN_TOLTO = '[link personale tolto]';
function togliTokenChat(t: string): string {
  if (!t) return t;
  const basso = t.toLowerCase();
  if (!basso.includes(SEGNO_RIPRESA) && !basso.includes(SEGNO_RIPRESA_COD)) return t;
  let out = '';
  let i = 0;
  // le due posizioni si cercano di nuovo solo quando sono rimaste indietro: una ricerca per forma ad ogni giro rifarebbe la
  // scansione fino in fondo per ogni link (quadratico, misurato: 504 ms su 400 KB)
  let a1 = basso.indexOf(SEGNO_RIPRESA), a2 = basso.indexOf(SEGNO_RIPRESA_COD);
  for (;;) {
    if (a1 >= 0 && a1 < i) a1 = basso.indexOf(SEGNO_RIPRESA, i);
    if (a2 >= 0 && a2 < i) a2 = basso.indexOf(SEGNO_RIPRESA_COD, i);
    const a = a1 < 0 ? a2 : a2 < 0 ? a1 : Math.min(a1, a2);
    if (a < 0) break;
    let j = a + (a === a1 ? SEGNO_RIPRESA.length : SEGNO_RIPRESA_COD.length);
    const pre = basso.startsWith('#t=', j) ? 3 : basso.startsWith('%23t%3d', j) ? 7 : 0;
    if (!pre) { out += t.slice(i, j); i = j; continue; }
    j += pre;
    out += t.slice(i, j) + TOKEN_TOLTO;
    let n = 0, vuoti = 0;
    while (j < t.length && n < 43) {
      const c = t.charCodeAt(j);
      const tok = (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 45 || c === 95;
      if (tok) { n++; vuoti = 0; j++; continue; }
      if (n > 0 && vuoti < 8 && (c === 32 || c === 9 || c === 10 || c === 13 || c === 62)) { vuoti++; j++; continue; }
      break;
    }
    i = j;
  }
  return out + t.slice(i);
}
// ==== PURE:cs-tokenchat END ====
// ==== PURE:cs-crop BEGIN ====
// v8: riconoscimento + taglio dello stampo del modulo. Gated sul CONTENUTO: se il wrapper non c'e'
// (es. la risposta del cliente nello stesso thread) non tocca nulla. Ritorna null = "non era uno
// stampo riconoscibile" (il chiamante lascia il testo com'e', mai un taglio sbagliato); ritorna ''
// = stampo riconosciuto ma SENZA testo libero (a valle diventa body_clean NULL, la UI usa il grezzo).
// v12 (brief cs_uiux_rifiniture punto 2): lo stampo arriva anche in INGLESE, perche' il template
// segue la lingua della sessione del visitatore. Con i soli marcatori italiani non scattava niente:
// ne' il taglio ne' l'estrazione dei campi, e in coda comparivano card intestate "amimi' (Shopify)"
// con dentro il boilerplate. I marcatori EN sono presi dai messaggi VERI in `cs_messages`, non
// indovinati: la testata reale e' "You received a new message..." (non "You've received", che era
// l'ipotesi del brief), la coda e' "By Clicking Submit The User Declares...".
const FORM_WRAP_RE = /(?:Hai\s+ricevuto\s+un\s+nuovo\s+messaggio\s+dal\s+modulo\s+di\s+contatto|You\s+(?:have\s+)?received\s+a\s+new\s+message\s+from\s+your\s+online\s+store)/i;
function stripFormPrint(s: string): string | null {
  if (!FORM_WRAP_RE.test(s)) return null;
  // coda: legalese di consenso fino in fondo (include il "SI'"/"Yes" finale), IT o EN
  let t = s.replace(/(?:^|\n)\s*(?:Cliccando\s+Su\s+Invia|By\s+Clicking\s+Submit)[\s\S]*$/i, '');
  // testa: tutto fino all'etichetta del campo libero (tollerante al word-wrap: \s+ attraversa i newline)
  const m = t.match(/(?:(?:^|\n)\s*(?:Corpo|Body)|Nella\s+Casella\s+Della\s+Richiesta)\s*:\s*/i);
  if (!m || m.index == null) return null;   // wrapper presente ma formato ignoto: non tagliare
  t = t.slice(m.index + m[0].length);
  return t.trim();
}
// v12: il nome che il modulo ha raccolto dal campo "Name:". Senza, `classify` ripiega sul nome del
// MITTENTE, che per le notifiche del modulo e' "amimi' (Shopify)": in coda si leggeva il nostro
// nome al posto di quello della cliente. Vale IT ed EN (lo stampo italiano usa comunque "Name:").
const nomeDalModulo = (ff: Record<string, string> | null): string | null => {
  const v = String(ff?.name ?? ff?.nome ?? '').trim();
  return v && v.length <= 80 ? v : null;
};
// v15 (brief cs_crop_e_dati_falsi Parte 5.1): il numero d'ordine si perdeva se scritto senza
// cancelletto. Caso reale: "informazioni su spedizione ordine del 23 luglio 2026 n. 1538", scritto
// TRE volte. La regex vecchia pretendeva le cifre SUBITO dopo "ordine|order|#": qui dopo "ordine"
// c'e' " del 23 luglio...", quindi non agganciava niente e la conversazione restava senza numero.
// I marcatori sono in ordine di esplicitezza e vince il primo che aggancia, cosi' in "il mio CAP e'
// n. 20152 e l'ordine #1538" il cancelletto batte il "n.".
// v35: MAI due quantificatori sugli spazi uno dopo l'altro con solo parti opzionali in mezzo. La forma
// v15 `ordine\s*(?:n.)?\s*#?\s*(\d...)` su "ordine" + migliaia di spazi senza cifre dopo provava ogni
// modo di dividere gli spazi fra i tre `\s*` (cubico) e il 26-10 ha fatto morire il worker per CPU a
// ogni giro. Qui ogni `\s*` e' seguito da un pezzo OBBLIGATORIO del proprio gruppo: stesso linguaggio
// riconosciuto (provato in `tests/cs_redos.mjs` contro la forma vecchia), tempo lineare.
const ORDER_PATTERNS: RegExp[] = [
  /#\s*(\d{3,6})\b/,                                                                      // #1538
  /\b(?:ordine|ordinazione|order)(?:\s*(?:numero|nr\.?|n[°.]))?\s*(?:#\s*)?(\d{3,6})\b/i, // ordine 1538 / ordine n. 1538
  /\b(?:numero|nr\.?|n[°.])\s*(?:#\s*)?(\d{3,6})\b/i,                                     // n. 1538 (senza la parola ordine)
];
function extractOrderNumber(text: string): number | null {
  for (let i = 0; i < ORDER_PATTERNS.length; i++) {
    const m = text.match(ORDER_PATTERNS[i]);
    if (!m) continue;
    const n = Number(m[1]);
    // l'ultimo marcatore e' il piu' debole (un "n." nudo): li' un 19xx/20xx e' quasi sempre un ANNO
    // preso da una data, non un ordine. Con "#" o "ordine" davanti invece si crede al numero.
    if (i === ORDER_PATTERNS.length - 1 && n >= 1900 && n <= 2099) continue;
    return n;
  }
  return null;
}
const detectLingua = (t: string) => (/\b(the|your|order|hello|hi|please|thanks|would|available)\b/i.test(t) && !/\b(il|la|per|grazie|ordine|ciao|salve|vorrei|disponibile)\b/i.test(t) ? 'en' : 'it');

// v6: tronca la citazione del thread precedente nel corpo di una RISPOSTA (le mail Gmail includono
// tutto il quotato). Regola: taglio al PRIMO marcatore tipico (Gmail IT/EN, Outlook IT/EN, righe
// quotate '>'), poi cap 8000 char. Prevedibile e documentata; meglio perdere una coda ambigua che
// gonfiare corpi/classificatore/prompt col thread intero duplicato.
// v15 (2026-08-02, brief cs_crop_e_dati_falsi Parte 1): quattro cause MISURATE su `cs_messages`
// per cui la bolla mostrava ancora citazioni, forward e firme.
//   (A) l'attribution italiana pretendeva la parola "giorno", che le mail vere NON scrivono:
//       le forme reali sono "Il 22/07/2026 10:13, X ha scritto:" e "Il 31 Luglio 2026, alle
//       17:14:05 UTC X<mail> ha scritto:". Ora basta una DATA dopo "Il". Il vincolo della data
//       non e' cosmetico: senza, "Il corriere mi ha scritto:" mangerebbe il testo vero.
//   (B) ogni marcatore pretendeva un a capo prima, e c'e' chi manda il corpo su UNA riga sola
//       (misurato: 1.062 caratteri, zero \n, tagliato ZERO). L'ancora e' ora un confine, non un
//       newline: i marcatori agganciano anche a meta' riga.
//   (C) i forward italiani scrivono "Messaggio Inoltrato", che non era in lista.
//   (D) la firma si tagliava solo se la riga era ESATTAMENTE "--". Vedi SIG_MARKERS.
const QUOTE_MARKERS = [
  // NB: l'attribution nelle mail reali VA A CAPO nel mezzo (l'email wrappa su una riga nuova):
  // serve [\s\S] lazy, non '.', per attraversare i newline; e il wrap puo' cadere anche PRIMA di
  // "ha scritto"/"wrote", quindi \s al posto dello spazio.
  // v16: l'attribution italiana si riconosce da DATA + ORA, non dalle parole che la aprono.
  // La v15 accettava "giorno" oppure una cifra subito dopo "Il", e perdeva la forma piu' comune su
  // Gmail mobile ("Il Gio 23 Lug 2026, 15:05 X <mail> ha scritto:"), dove dopo "Il" c'e' il giorno
  // della settimana abbreviato. Allargare alle parole sarebbe stato peggio del buco: "Il mar. 4
  // agosto 2026 il vicino mi ha scritto: pacco ritirato" e' prosa italiana plausibile e verrebbe
  // AZZERATA, e la v15 aveva gia' lo stesso difetto latente su "il giorno dopo il corriere mi ha
  // scritto:". Pretendere ANNO e ORA insieme separa le due cose in modo netto: le attribution vere
  // li hanno sempre entrambi e in quest'ordine, una frase di conversazione quasi mai.
  // Direzione di guasto scelta apposta: se un'attribution non ha l'ora non viene tagliata e resta
  // una riga di troppo: meglio una riga in piu' che una frase della cliente buttata via.
  // v17 (2026-08-04, brief assistenza_4_fix punto C): la "Il" che apre l'attribution e' MAIUSCOLA,
  // e questo marcatore non puo' essere case-insensitive. Caso reale, ordine #1605: la cliente
  // scrive "...farla arrivare entro il 6 di agosto ??" e a capo comincia l'attribution vera. Con
  // /i il marcatore agganciava il "il" MINUSCOLO dentro la sua frase, poi la finestra {0,60}
  // scavalcava l'a capo e trovava anno, ora e "ha scritto:" della riga sotto: il taglio partiva 18
  // caratteri troppo presto e a database restava "Salve sarebbe possibile farla arrivare entro".
  // La domanda della cliente spariva dalla bolla, e il tool rispondeva senza averla mai vista.
  // E' la stessa famiglia dei casi 26a/26b (prosa italiana scambiata per attribution), presa dal
  // lato opposto: non una frase che SEMBRA un'attribution, ma una parola comune che fa da falso
  // ancoraggio a un'attribution vera poco piu' avanti. Il vincolo di riga iniziale non era
  // percorribile: la v15 aveva gia' misurato corpi su UNA riga sola (causa B), dove l'attribution
  // sta per forza a meta' riga. La maiuscola separa i due casi senza toccare quella misura.
  // "ha scritto" resta tollerante al maiuscolo: e' la parte che cambia da client a client.
  /(?:^|[\s>])Il\s[\s\S]{0,60}?(?:19|20)\d{2}[\s\S]{0,40}?\d{1,2}[:.]\d{2}[\s\S]{0,120}?\s[Hh]a\s+[Ss]critto:/,   // Gmail/Thunderbird/Libero IT
  /(?:^|[\s>])On\s[\s\S]{0,220}?\swrote:/i,                                 // Gmail EN
  /(?:^|[\s>])-{2,}\s*(?:Original Message|Messaggio originale|Messaggio Inoltrato|Forwarded message)\s*-{2,}/i,
  /\r?\n_{5,}\r?\n/,                                       // divisore Outlook
  /(?:^|[\s>])Da:\s.{1,120}\r?\n\s*(?:Inviato|Data):/i,    // blocco header Outlook IT
  /(?:^|[\s>])From:\s.{1,120}\r?\n\s*Sent:/i,              // blocco header Outlook EN
  /(?:^|[\s>])>\s?(?:Il giorno|On|Da:|From:)\b/i,          // prima riga quotata col prefisso >
];
// v15 causa (D): le firme dei client di posta. Agganciano anche a meta' riga, perche' il caso
// peggiore misurato non ha nemmeno un a capo. Vivono SOLO in stripQuoted (body_clean) e NON in
// stripQuote (body_text): body_text resta la rete di sicurezza e il contenuto di "Email completa",
// quindi la firma si vede ancora espandendo. Regola invariata: mai perdere testo.
const SIG_MARKERS = [
  // riga che comincia con "--", anche se prosegue. ESATTAMENTE due trattini: tre o piu' sono una
  // riga divisoria (le notifiche Shopify sottolineano cosi' i titoli) e tagliarle li' butta via il
  // corpo. Il delimitatore di firma della posta e' "--", non "-----".
  /(?:^|\n)[ \t]*-{2}(?!-)(?=[ \t]|\r?\n|$)/,
  /(?:^|[\s>])-{2,}[ \t]+(?=Inviato\b|Sent\b|Amim)/i,      // "-- Inviato da Libero Mail", "-- Amimi https://..."
  /(?:^|[\s>])Inviato\s+da(?:l)?\s+(?:il\s+)?(?:mio\s+)?(?:iPhone|iPad|iPod|Android|Libero|Outlook|Yahoo|Samsung|Huawei|Windows|Mail\b)/i,
  /(?:^|[\s>])Sent\s+from\s+(?:my\s+)?(?:iPhone|iPad|iPod|Android|Outlook|Yahoo|Samsung|Galaxy|Windows|Mail\b)/i,
  /(?:^|[\s>])(?:Get|Scarica)\s+Outlook\s+(?:for|per)\s+(?:iOS|Android)/i,
];
// indice del primo marcatore che aggancia (o la fine): condiviso da stripQuote e stripQuoted, cosi'
// le due funzioni non possono divergere sul punto di taglio.
function firstMarker(t: string, markers: RegExp[]): number {
  let cut = t.length;
  for (const re of markers) { const m = t.match(re); if (m && m.index != null && m.index < cut) cut = m.index; }
  return cut;
}
// v15 causa (D), seconda meta': le firme scritte come righe interamente fra asterischi in coda
// ("*Cordiali Saluti*", "*Nome Cognome*", "*MAIL: ... *"). Si tolgono solo dalla CODA e solo se
// resta qualcosa: un messaggio che e' tutto fra asterischi non deve sparire.
function dropAsteriskTail(s: string): string {
  const lines = s.split('\n');
  let end = lines.length;
  while (end > 0) {
    const l = lines[end - 1].trim();
    if (!l) { end--; continue; }
    if (/^\*.+\*$/.test(l)) { end--; continue; }
    break;
  }
  return end > 0 ? lines.slice(0, end).join('\n') : s;
}
function stripQuote(t: string): string {
  return t.slice(0, firstMarker(t, QUOTE_MARKERS)).trim().slice(0, 8000);
}

// v35 (Gate 2 del 27-10): il corpo della notifica Inbox SENZA regex annidate. La forma v7
// `new message from[^\n]*\n+([\s\S]*?)\n+\s*Sent via Inbox` aveva tre quantificatori che si contendono gli
// stessi a capo: "new message from" seguito da qualche centinaio di righe vuote e nessun "Sent via Inbox"
// costava secondi di CPU (400 a capo = 21,8 s dentro stripQuoted), cioe' lo stesso guasto del 26-10. Qui lo
// stesso risultato della v7, provato contro la regex vecchia in `tests/cs_redos.mjs`, in tempo lineare:
// `\n+` goloso, poi il primo "Sent via Inbox" preceduto da soli spazi che contengono almeno un a capo.
function corpoInbox(s: string): string | null {
  const a = /new message from[^\n]*\n/i.exec(s);
  if (!a) return null;
  const e = a.index + a[0].length - 1;   // l'a capo che chiude la riga della testata
  let i = e + 1;
  while (s[i] === '\n') i++;
  const fine = /sent via inbox/gi;
  fine.lastIndex = i;
  let primo = -1;
  for (let m = fine.exec(s); m; m = fine.exec(s)) {
    if (primo < 0) primo = m.index;
    let r = m.index;
    while (r > i && /\s/.test(s[r - 1])) r--;
    for (let p = r; p < m.index; p++) if (s[p] === '\n') return s.slice(i, p);
  }
  // la v7 tornava indietro sul `\n+` iniziale: con due o piu' a capo dopo la testata e solo spazi fino a
  // "Sent via Inbox" il risultato era il testo vuoto, non "nessuna notifica"
  if (primo >= 0 && i - e >= 2 && /^\s*$/.test(s.slice(i, primo))) return '';
  return null;
}

// v7: pulizia COMPLETA per body_clean (funzione condivisa in/out, stessa famiglia di stripQuote:
// stessi QUOTE_MARKERS). In piu' rispetto a stripQuote: marcatore riconosciuto anche a INIZIO
// corpo (messaggio che e' solo una citazione -> NULL), via le righe quotate '>' residue, via la
// firma da '-- ' in poi, boilerplate della notifica Inbox estratto per chat_notifica, whitespace
// normalizzato. Ritorna NULL se non resta nulla: la UI fa fallback su body_text (mai perdere).
function stripQuoted(t: string, canale?: string): string | null {
  let s = t || '';
  // v17 (2026-08-04): lo scarto del wrapper Inbox dipende da COM'E' FATTO IL MESSAGGIO, non da come
  // e' etichettata OGGI la conversazione. Prima era gated su `canale === 'chat_notifica'`, e quel
  // canale puo' cambiare dopo l'ingest (il bottone "non e' un cliente", una riclassificazione):
  // ricalcolando la stessa riga si otteneva un `body_clean` DIVERSO, cioe' l'intero boilerplate
  // Shopify al posto della frase della cliente. Trovato da un `backfill_clean --force` in questa
  // sessione: due righe di una conversazione poi passata a `rumore` sono tornate da 74 e 1
  // carattere all'intero wrapper. Il difetto era latente da prima (verificato: la versione
  // precedente del crop si comporta in modo identico), ma finche' nessuno ricalcolava non si
  // vedeva. Il marcatore pretende "new message from" E "Sent via Inbox" insieme: una email vera
  // non li contiene, e se una cliente ci inoltra quella notifica estrarre il messaggio dentro
  // resta la cosa giusta.
  // Il parametro `canale` resta nella firma per i punti di chiamata, ma non governa piu' questo
  // ramo: una riga non deve cambiare significato perche' qualcuno ha spostato un'etichetta.
  const inbox = corpoInbox(s);
  if (inbox !== null) s = inbox;
  // taglio alla prima attribution line (i marcatori agganciano a inizio corpo e a meta' riga: v15)
  s = s.slice(0, firstMarker(s, QUOTE_MARKERS));
  const kept: string[] = [];
  for (const line of s.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^\s*>/.test(line)) continue;          // riga quotata residua
    kept.push(line);
  }
  // v15: la firma si taglia DOPO aver tolto le righe quotate, sulla stringa risultante
  s = kept.join('\n');
  s = dropAsteriskTail(s.slice(0, firstMarker(s, SIG_MARKERS)));
  s = s.replace(/(?<![ \t])[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 8000);   // v35: lineare, vedi stripHtml
  // v8: stampo del modulo del sito: via testa (campi) e coda (legalese), restano le parole della
  // cliente. DOPO il taglio citazioni: una NOSTRA risposta che quota il modulo ha gia' perso il
  // quotato qui sopra, quindi il wrapper non c'e' piu' e questo passo non la tocca.
  if (canale === 'form_contatto' || canale === 'form_evento') {
    const f = stripFormPrint(s);
    if (f !== null) s = f;
  }
  return s || null;
}
// v15: l'anteprima della card = le stesse parole della bolla, su una riga sola. `ripiego` e' lo
// snippet di Gmail: si usa solo se dopo la pulizia non resta niente, cosi' una card non resta muta.
function snippetDa(clean: string | null, ripiego: string): string {
  const s = (clean || '').replace(/\s+/g, ' ').trim();
  return (s || (ripiego || '').replace(/\s+/g, ' ').trim()).slice(0, 300);
}
// ==== PURE:cs-crop END ====

async function gGet(path: string, token: string): Promise<{ ok: boolean; status: number; j: Record<string, unknown> }> {
  const r = await fetch(`${GMAIL}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, j };
}

type Parsed = {
  cl: { canale: Canale; email: string | null; name: string | null; spam?: boolean; spamReasons?: string[] };
  from: { email: string; name: string }; to: { email: string; name: string };
  subject: string; bodyText: string; sentAt: string | null; snippet: string;
  formFields: Record<string, string> | null; order: number | null; lingua: string;
  nuovaSubmission: boolean;   // v13: questo messaggio E' un invio nuovo dal modulo del sito
  replyTo: string | null;     // v14: header Reply-To, conservato (migr 0100)
  stampoIgnoto: boolean;      // v14: notifica del modulo con un template che non riconosciamo
};

// ==== PURE:cs-convkey BEGIN ====
// v13 (brief cs_form_thread_merge). L'oggetto della notifica del modulo ha granularita' al MINUTO
// ("New customer message on 1 August 2026 at 17:38"): due invii nello stesso minuto danno oggetto,
// mittente e destinatario identici, Gmail li accoda nello STESSO thread, e una conversazione sola
// finisce per contenere le richieste di due persone diverse.
//
// SCELTA DI PROGETTO, e il motivo per cui non e' quella "pulita": il vincolo UNIQUE su
// `gmail_thread_id` NON viene tolto. Toglierlo aprirebbe la condizione "due righe per thread", su
// cui oggi si romperebbero cinque `.eq('gmail_thread_id', X).maybeSingle()` di questo file: con due
// righe PostgREST non ritorna la prima, ritorna `data=null` piu' un errore PGRST116 che il codice
// non destruttura, e l'esito sarebbe il cursore Gmail fermo (la posta smette di entrare) oppure la
// nostra risposta scartata in silenzio. Quel percorso da qui non e' provabile end to end, perche'
// serve il token Gmail. Quindi la conversazione nuova nasce con una chiave DIVERSA,
// `<thread>#<gmail_message_id>`: per il database e' un valore nuovo, il vincolo UNIQUE resta valido,
// e ogni lookup esistente per il thread vero continua a trovare esattamente una riga.
// PREZZO DICHIARATO: `gmail_thread_id` smette di essere sempre un id Gmail puro. Chi lo usa per
// chiamare l'API Gmail deve saltare le chiavi che contengono '#' (il thread vero e' `split('#')[0]`).
// Verificato prima di scegliere: 0 conversazioni contengono gia' un '#', quindi non collide.
const chiaveFratelli = (threadId: string) => threadId + '#%';
const isFormCanale = (c: unknown) => c === 'form_contatto' || c === 'form_evento';
const normEmail = (v: unknown): string | null => {
  const hit = String(v ?? '').toLowerCase().match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/);
  return hit ? hit[0] : null;
};
type Fratello = { id: string; canale?: unknown; categoria?: unknown; last_msg_at?: unknown; customer_email?: unknown };
type DecisioneConv = { modo: 'attach'; id: string } | { modo: 'create'; key: string };
/**
 * Decide DOVE va a finire un messaggio in ingresso. Funzione PURA: nessun IO, cosi' e' provabile.
 * `ex` = la conversazione gia' presente sul thread (null se il thread e' nuovo).
 * Ordine delle regole, e ognuna ha il suo perche':
 *  1. thread nuovo -> si crea con la chiave = thread id: identico a oggi;
 *  2. `ex` non e' una conversazione da modulo -> ci si attacca: email_diretta, chat_notifica e
 *     rumore non cambiano di una virgola, li' il threading di Gmail e' quello giusto;
 *  3. non sappiamo chi scrive, o non sapevamo chi era il primo, o e' la STESSA persona -> attach:
 *     un dato mancante non deve mai spezzare una conversazione;
 *  4. esiste gia' un "fratello" con quella email -> attach a lui: il terzo invio della stessa
 *     persona non crea una terza scheda, e il suo follow-up atterra sulla SUA conversazione;
 *  5. e' davvero un invio nuovo dal modulo, da un'altra persona -> si crea con chiave suffissata;
 *  6. tutto il resto (un follow-up da un indirizzo mai visto, che non e' uno stampo del modulo)
 *     -> attach: non si frammenta per un caso ambiguo, ci pensa la cintura di cs-send.
 */
function decidiConv(ex: Fratello | null, fratelli: Fratello[], msg: { id: string; threadId: string; email: string | null; nuovaSubmission: boolean }): DecisioneConv {
  if (!ex) return { modo: 'create', key: msg.threadId };
  if (!isFormCanale(ex.canale)) return { modo: 'attach', id: ex.id };
  const mia = normEmail(msg.email), sua = normEmail(ex.customer_email);
  if (!mia || !sua || mia === sua) return { modo: 'attach', id: ex.id };
  const gemello = fratelli.find((f) => normEmail(f.customer_email) === mia);
  if (gemello) return { modo: 'attach', id: gemello.id };
  if (msg.nuovaSubmission) return { modo: 'create', key: `${msg.threadId}#${msg.id}` };
  return { modo: 'attach', id: ex.id };
}
// ==== PURE:cs-convkey END ====

// ==== PURE:cs-sollecito BEGIN ====
// La regola "2+ messaggi del cliente e nessuna nostra risposta = sollecito" e' giusta per la posta
// normale, ma su una RAFFICA dal modulo (due invii a 43 secondi, che finiscono nello stesso thread)
// accende un'urgenza che nessuno ha sollecitato: e' successo davvero il 01-08.
// GATED SUL CANALE, e non e' un dettaglio: le notifiche della CHAT del sito arrivano da
// `no-reply@mailer.shopify.com`, che e' anch'esso un mittente wrapper, e due messaggi di chat
// ravvicinati sono la norma. Senza il cancello sul canale questa regola spegnerebbe il sollecito
// proprio quando la cliente e' collegata al sito e sta aspettando (trovato da una verifica
// avversariale, con un caso gia' presente nei dati: due notifiche di chat a 23 secondi).
// La raffica si riconosce senza AI: canale da modulo, almeno due messaggi in ingresso, TUTTI dal
// mittente wrapper, e meno di 10 minuti fra il primo e l'ultimo. La soglia e' scelta a tavolino,
// non misurata: serve solo a separare "due invii di fila" da "una cliente che risollecita ore dopo".
// TRE SEDI, UNA REGOLA: questo blocco e' copia IDENTICA in cs-sync, cs-classify e cs-send.
// `tests/cs_convkey.mjs` ne confronta l'impronta e diventa rosso se una sola delle tre cambia.
const RAFFICA_MS = 10 * 60 * 1000;
const isCanaleModulo = (c: unknown) => c === 'form_contatto' || c === 'form_evento';
const isWrapperSender = (e: unknown) => /@(?:shopify\.com|mailer\.shopify\.com|shopifyemail\.com)$/.test(String(e ?? '').toLowerCase());
function isRafficaModulo(inbound: { from_email?: unknown; sent_at?: unknown }[], canale: unknown): boolean {
  if (!isCanaleModulo(canale)) return false;
  if (!Array.isArray(inbound) || inbound.length < 2) return false;
  if (!inbound.every((m) => isWrapperSender(m.from_email))) return false;
  const ts = inbound.map((m) => Date.parse(String(m.sent_at ?? ''))).filter((n) => Number.isFinite(n));
  if (ts.length !== inbound.length) return false;
  return Math.max(...ts) - Math.min(...ts) < RAFFICA_MS;
}
// ==== PURE:cs-sollecito END ====

// ==== PURE:cs-stallo BEGIN ====
// v18 (2026-09-13, brief cs_sync_stallo_dal_3_9): la cintura anti-stallo. Un `catch` che ritorna
// sempre 'transient' e' giusto per un hiccup (DB, rete, 5xx: al giro dopo passa da solo), ma
// trasforma un errore RIPETIBILE su UN messaggio (Gmail che risponde sempre 4xx/5xx su quell'id, un
// dato che Postgres rifiuta) in uno stallo infinito: il cursore resta fermo e la posta di tutti gli
// altri clienti non entra piu'. E' successo dal 01-09 sera al 13-09 (cursore fermo a 818185).
// Regola: si conta quante volte di fila il giro si ferma sullo STESSO messaggio (stato in
// `app_flags.cs_stall_msg`, sopravvive fra un'invocazione e l'altra); alla soglia il messaggio NON
// e' piu' transitorio e si scavalca CON placeholder (conversazione parse_failed + evento), mai in
// silenzio. Oltre un'ora di stallo la health passa a severity 'error': un warn perenne non sveglia
// nessuno (11 giorni di warn non hanno fatto scattare nessuna push).
const STALL_SKIP_AFTER = 5;                    // giri consecutivi sullo stesso messaggio (cron */2 = ~10 minuti)
const STALL_ERROR_AFTER_MS = 60 * 60 * 1000;   // stallo oltre 1h -> health_log severity 'error'
type Stallo = { id: string; thread: string; dir: 'in' | 'out'; n: number; first_at: string; err: string };
function contaStallo(prev: Stallo | null, cur: { id: string; thread: string; dir: 'in' | 'out'; err: string }, nowIso: string): Stallo {
  const stesso = prev !== null && prev.id === cur.id;
  return {
    id: cur.id, thread: cur.thread, dir: cur.dir,
    n: stesso ? prev.n + 1 : 1,
    first_at: stesso ? prev.first_at : nowIso,
    err: String(cur.err ?? '').slice(0, 300),
  };
}
const stalloDaScavalcare = (s: Stallo): boolean => s.n >= STALL_SKIP_AFTER;
const stalloSeverity = (s: Stallo, nowMs: number): 'warn' | 'error' => {
  const t0 = Date.parse(s.first_at);
  return Number.isFinite(t0) && nowMs - t0 >= STALL_ERROR_AFTER_MS ? 'error' : 'warn';
};
function leggiStallo(raw: unknown): Stallo | null {
  try {
    const o = JSON.parse(String(raw ?? '')) as Partial<Stallo> | null;
    if (!o || typeof o.id !== 'string' || !o.id) return null;
    return { id: o.id, thread: String(o.thread ?? ''), dir: o.dir === 'out' ? 'out' : 'in', n: Math.max(1, Number(o.n) || 1), first_at: String(o.first_at ?? ''), err: String(o.err ?? '') };
  } catch { return null; }
}
// v35 (2026-10-27): il giro MORTO. La cintura qui sopra conta un fallimento solo quando il giro arriva a
// `cinturaStallo`; un worker ucciso dal limite di CPU non ci arriva mai, e nemmeno a `writeHealth`. Il 26-10
// ~250 giri sono morti sullo stesso messaggio con `cs_stall_msg` fermo a n=1. Ora prima del lavoro pesante su
// un messaggio si scrive `app_flags.cs_ingest_corrente` ({id, thread, dir, at}), e a fine giro si cancella.
// Se il giro dopo lo trova ancora li' e piu' vecchio di CORRENTE_MORTO_DOPO_MS, il giro precedente e' morto
// su quel messaggio: conta come un fallimento sullo STESSO contatore e con la STESSA soglia.
const CORRENTE_MORTO_DOPO_MS = 90 * 1000;   // un giro vivo riscrive `at` a ogni messaggio; il cron passa ogni 2 minuti
const ERR_INTERROTTO = 'giro interrotto mentre elaborava questo messaggio (limite di CPU, memoria o tempo del worker), nessun errore catturabile';
type Corrente = { id: string; thread: string; dir: 'in' | 'out'; at: string };
function leggiCorrente(raw: unknown): Corrente | null {
  try {
    const o = JSON.parse(String(raw ?? '')) as Partial<Corrente> | null;
    if (!o || typeof o.id !== 'string' || !o.id) return null;
    return { id: o.id, thread: String(o.thread ?? ''), dir: o.dir === 'out' ? 'out' : 'in', at: String(o.at ?? '') };
  } catch { return null; }
}
// `at` illeggibile conta come morto: il segnaposto c'e' e nessun giro vivo lo sta riscrivendo in modo leggibile.
// Anche un `at` nel futuro oltre la stessa soglia: un segnaposto "fresco per sempre" fermerebbe ogni giro, perche'
// davanti a un giro vivo il giro nuovo esce senza fare niente.
const giroInterrotto = (c: Corrente | null, nowMs: number): boolean => {
  if (!c) return false;
  const t = Date.parse(c.at);
  return !Number.isFinite(t) || Math.abs(nowMs - t) >= CORRENTE_MORTO_DOPO_MS;
};
// Due fallimenti sullo stesso messaggio, l'ultimo un giro morto, sono un difetto deterministico (come il 26-10),
// non un hiccup di rete: severity error subito, senza aspettare l'ora di stalloSeverity.
const severitaInterruzione = (s: Stallo, nowMs: number): 'warn' | 'error' => (s.n >= 2 ? 'error' : stalloSeverity(s, nowMs));
// Dopo STALL_SKIP_AFTER giri MORTI sullo stesso messaggio si scavalca senza riprovarlo: riprovare vuol dire morire
// ancora. Se l'ultimo fallimento e' invece un errore catturato, si riprova come nella v18 (puo' essere passato).
const daScavalcarePrimaDiProvare = (s: Stallo | null, id: string): boolean =>
  s !== null && s.id === id && s.err === ERR_INTERROTTO && stalloDaScavalcare(s);
// ==== PURE:cs-stallo END ====

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const body = await req.json().catch(() => ({}));
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

  const { data: cfg } = await sb.from('app_config').select('pin_hash').eq('id', 1).single();
  // 2026-12-07: PIN di servizio (cron, strumenti) oppure il login del team (la PWA, _shared/accesso.ts)
  const pinOk = !!cfg?.pin_hash && !!body.pin && (await sha256hex(String(body.pin))) === cfg.pin_hash;
  if (!pinOk && !(await utenteTeam(req))) return json({ error: 'PIN errato' }, 401);

  const action = String(body.action || 'poll');
  if (action !== 'poll' && action !== 'backfill_out' && action !== 'backfill_clean' && action !== 'backfill_stato' && action !== 'backfill_replyto' && action !== 'backfill_snippet' && action !== 'backfill_order_number' && action !== 'reapply_noise' && action !== 'reapply_spam' && action !== 'chat_autoclose') return json({ error: 'azione sconosciuta: ' + action }, 422);

  const flags: Record<string, string> = {};
  const { data: rows } = await sb.from('app_flags').select('key,value').in('key', ['cs_enabled', 'cs_last_history_id', 'cs_gmail_sa_key', 'cs_noise_senders', 'cs_stall_msg', 'cs_ingest_corrente', 'cs_reopen_skip_closure', 'cs_chat_autoclose_days']);
  for (const r of rows ?? []) flags[r.key] = r.value ?? '';

  const enabled = flags.cs_enabled === 'true';
  const source = String(body.source || 'manual');
  const dryRun = body.dryRun === true;
  if (source === 'cron' && !enabled) return json({ ok: true, skipped: 'disabled' });
  const extraDeny = (flags.cs_noise_senders || '').split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);

  const writeHealth = async (n: number, label: string, severity: 'ok' | 'warn' | 'error') => {
    const today = new Date().toISOString().slice(0, 10);
    await sb.from('health_log').delete().eq('day', today).eq('k', 'cs_sync');
    await sb.from('health_log').insert({ day: today, k: 'cs_sync', label, n, severity, created_at: new Date().toISOString() });
  };

  // v14 (brief cs_reply_to_fonte_indipendente punto 5): chiave PROPRIA per gli stampi non
  // riconosciuti, e ACCUMULA sulla giornata invece di sovrascrivere. Due dettagli che non sono
  // dettagli: (a) se finisse dentro la chiave `cs_sync` il giro successivo la cancellerebbe, e la
  // segnalazione durerebbe cinque minuti; (b) l'unique index e' (day,k), quindi un INSERT nudo al
  // secondo giro della giornata fallirebbe e porterebbe via anche il resto della scrittura, che e'
  // esattamente il modo in cui una guardia si spegne in silenzio (caso ce-guard, 29-07).
  const writeStampoIgnoto = async (n: number, lingue: string[]) => {
    if (n <= 0) return;   // zero non si scrive: la chiave esiste solo quando c'e' qualcosa da vedere
    const today = new Date().toISOString().slice(0, 10);
    const { data: ex } = await sb.from('health_log').select('n').eq('day', today).eq('k', 'cs_stampo_ignoto').maybeSingle();
    const tot = (Number(ex?.n) || 0) + n;
    await sb.from('health_log').delete().eq('day', today).eq('k', 'cs_stampo_ignoto');
    await sb.from('health_log').insert({
      day: today, k: 'cs_stampo_ignoto', n: tot, severity: 'warn', created_at: new Date().toISOString(),
      label: `notifiche dal modulo del sito con uno stampo NON riconosciuto (lingua sospetta: ${lingue.join(', ') || 'n/d'}): i campi del modulo non vengono estratti e due invii ravvicinati non si separano. Controllare il template Shopify e aggiungere i marcatori a FORM_WRAP_RE.`,
    });
  };

  // v9: transizione AUTOMATICA dello stato (Parte A). La mano umana vince sempre: se stato_by e'
  // il nome di una persona non si tocca nulla; la riapertura vale solo per cio' che l'automatismo
  // stesso ha chiuso; stato gia' giusto = zero scritture (niente eventi ridondanti).
  const setStatoAuto = async (convId: string, nuovo: 'fatto' | 'da_fare', motivo: string): Promise<boolean> => {
    // B21 (audit gate 14-09): la lettura dello stato scartava l'errore e tornava false in silenzio, e la funzione gira
    // una volta sola per messaggio: su un 504 la conversazione chiusa 'auto' NON veniva riaperta e la replica del
    // cliente restava 'fatto' per sempre, senza che nessuno lo vedesse. Ora retryOnce e, se la lettura fallisce
    // comunque, una riga cs_events 'stato_auto_read_failed' lo rende visibile (Regola Ferrea 20).
    const { data: c, error: cErr } = await retryOnce(() => sb.from('cs_conversations').select('id, stato, stato_by').eq('id', convId).maybeSingle());
    if (cErr) {
      await sb.from('cs_events').insert({ conversation_id: convId, azione: 'stato_auto_read_failed', chi: 'cs-sync', dettaglio: { nuovo, motivo, error: String(cErr.message ?? '').slice(0, 200) } });
      return false;
    }
    if (!c) return false;
    if (c.stato_by && c.stato_by !== 'auto') return false;   // marcatura umana: mai sovrascritta
    if (c.stato === nuovo) return false;
    if (nuovo === 'da_fare' && !(c.stato === 'fatto' && c.stato_by === 'auto')) return false;   // riapre solo cio' che ha chiuso da sola
    const { error } = await sb.from('cs_conversations').update({ stato: nuovo, stato_by: 'auto', stato_at: new Date().toISOString() }).eq('id', convId);
    if (error) return false;
    await sb.from('cs_events').insert({ conversation_id: convId, azione: 'stato_auto', chi: 'cs-sync', dettaglio: { da: c.stato, a: nuovo, motivo } });
    return true;
  };

  // --- BACKFILL stato (v9, una tantum, dry_run DEFAULT: si applica solo con apply:true) ---
  // Chiude con stato_by='auto' le conversazioni non-rumore, da_fare, NON marcate a mano, il cui
  // ULTIMO messaggio e' un nostro out. Solo DB, niente Gmail. Idempotente: re-run scrive 0.
  if (action === 'backfill_stato') {
    const apply = body.apply === true;
    const { data: convs } = await sb.from('cs_conversations')
      .select('id, subject, stato, stato_by')
      .neq('canale', 'rumore').neq('canale', 'chat_sito').eq('stato', 'da_fare');
    const candidates: { id: string; subject: string }[] = [];
    for (const c of (convs ?? []) as { id: string; subject: string | null; stato: string; stato_by: string | null }[]) {
      if (c.stato_by && c.stato_by !== 'auto') continue;
      const { data: lastM } = await sb.from('cs_messages').select('direction').eq('conversation_id', c.id).not('sent_at', 'is', null).order('sent_at', { ascending: false }).limit(1);
      if (lastM && lastM[0]?.direction === 'out') candidates.push({ id: c.id, subject: String(c.subject ?? '').slice(0, 80) });
    }
    if (!apply) return json({ ok: true, dry_run: true, chiudibili: candidates.length, elenco: candidates });
    let closed = 0;
    for (const c of candidates) if (await setStatoAuto(c.id, 'fatto', 'backfill: risposta gia\' inviata')) closed++;
    return json({ ok: true, dry_run: false, chiusi: closed });
  }

  // v34 (fix 1, CASI_APERTI n.22): auto-chiusura delle chat presumibilmente gia' gestite in Inbox.
  // Le risposte in Shopify Inbox NON tornano su Gmail, quindi una chat_notifica resta da_fare per
  // sempre. Azione ISOLATA (dry_run DEFAULT; la mano umana resta protetta da setStatoAuto): chiude le
  // chat non-fatto senza nuovo messaggio cliente da N giorni. NON e' nel cron: si lancia a mano finche'
  // l'owner non l'ha vista girare, poi si aggiunge alla cadenza. `giorni` dal body o da cs_chat_autoclose_days.
  if (action === 'chat_autoclose') {
    const giorni = Number(body.giorni ?? flags.cs_chat_autoclose_days ?? 7);
    if (!Number.isFinite(giorni) || giorni <= 0) return json({ ok: false, error: 'giorni non valido (>0)' }, 422);
    const apply = body.apply === true;
    const soglia = new Date(Date.now() - giorni * 86400000).toISOString();
    const { data: stali, error: se } = await sb.from('cs_conversations')
      .select('id, subject, stato, stato_by, last_msg_at')
      .eq('canale', 'chat_notifica').neq('stato', 'fatto').lt('last_msg_at', soglia).limit(200);
    if (se) return json({ ok: false, error: 'lettura fallita, riprova: ' + se.message }, 503);
    const cand = ((stali ?? []) as { id: string; subject: string | null; stato: string; stato_by: string | null; last_msg_at: string | null }[]).filter((c) => !c.stato_by || c.stato_by === 'auto');   // mano umana esclusa
    if (!apply) return json({ ok: true, dry_run: true, giorni, chiudibili: cand.length, elenco: cand.map((c) => ({ id: c.id, subject: c.subject, last_msg_at: c.last_msg_at })) });
    let closed = 0;
    for (const c of cand) if (await setStatoAuto(c.id, 'fatto', `chat inattiva da ${giorni}g (presunta gestita in Inbox)`)) closed++;
    return json({ ok: true, dry_run: false, giorni, chiusi: closed });
  }

  // --- RE-APPLY del pre-filtro rumore allo storico (v17, CASI_APERTI n.15 (a)) ---
  // La denylist NON e' mai stata retroattiva: `classify()` gira solo all'ingest, quindi una voce
  // aggiunta oggi non tocca la posta gia' entrata. Effetto misurato il 02-08: mail non-cliente in
  // coda come conversazioni vere, col tool che ci scriveva sopra risposte di assistenza, e
  // `github.com` era GIA' in denylist - la mail era solo piu' vecchia della voce.
  // Dry-run di DEFAULT: si applica solo con apply:true. Tre esclusioni, tutte deliberate:
  //   - conversazioni con un nostro `out`: abbiamo gia' risposto, spostarle nel rumore
  //     nasconderebbe un thread vivo (stessa esclusione della migr 0091);
  //   - `Collaborazioni e B2B`: la regola v11 dell'owner le tiene fuori dal rumore per scelta;
  //   - conversazioni gia' `rumore`: niente da fare.
  // Idempotente: rieseguita a regime sposta 0.
  if (action === 'reapply_noise') {
    const apply = body.apply === true;
    const { data: convs } = await sb.from('cs_conversations')
      .select('id, subject, canale, categoria').neq('canale', 'rumore').neq('canale', 'chat_sito');
    const candidati: { id: string; subject: string; mittente: string; canale: string }[] = [];
    let conNostraRisposta = 0, b2bSaltate = 0;
    for (const c of (convs ?? []) as { id: string; subject: string | null; canale: string; categoria: string | null }[]) {
      if (c.categoria === 'Collaborazioni e B2B') { b2bSaltate++; continue; }
      const { data: msgs } = await sb.from('cs_messages')
        .select('direction, from_email').eq('conversation_id', c.id).order('sent_at', { ascending: true });
      const righe = (msgs ?? []) as { direction: string; from_email: string | null }[];
      if (righe.some((m) => m.direction === 'out')) { conNostraRisposta++; continue; }
      const primo = righe.find((m) => m.direction === 'in');
      const mittente = String(primo?.from_email ?? '').toLowerCase();
      if (!mittente) continue;
      const subject = String(c.subject ?? '');
      // Solo il pre-filtro rumore: NON si rigioca `classify` intero, che rileggerebbe reply-to e
      // corpo (qui non li abbiamo tutti) e potrebbe spostare un thread fra canali CLIENTE.
      // Questa azione fa una cosa sola e in una direzione sola: verso il rumore.
      if (isNoiseSender(mittente, subject, extraDeny)) {
        candidati.push({ id: c.id, subject: subject.slice(0, 70), mittente, canale: c.canale });
      }
    }
    if (!apply) return json({ ok: true, dry_run: true, da_spostare: candidati.length, con_nostra_risposta: conNostraRisposta, b2b_saltate: b2bSaltate, elenco: candidati });
    let spostate = 0; const errori: string[] = [];
    for (const c of candidati) {
      const { error } = await sb.from('cs_conversations').update({ canale: 'rumore' }).eq('id', c.id);
      if (error) { errori.push(`${c.id}: ${error.message}`); continue; }
      spostate++;
      await sb.from('cs_events').insert({ conversation_id: c.id, azione: 'canale_rumore', chi: 'cs-sync', dettaglio: { da: c.canale, a: 'rumore', motivo: 'reapply_noise: mittente in denylist', mittente: c.mittente } });
    }
    return json({ ok: true, dry_run: false, spostate, con_nostra_risposta: conNostraRisposta, b2b_saltate: b2bSaltate, ...(errori.length ? { errori: errori.slice(0, 10) } : {}) });
  }

  // --- RE-APPLY del pre-filtro SPAM allo storico (v19) ---
  // Come reapply_noise ma col punteggio vendorSpamScore (bot "esperto e-commerce" da gmail usa e
  // getta), leggendo anche il PRIMO messaggio in ingresso per i segnali di contenuto (math/pitch).
  // Ordine pensato per fare POCHE query: prima il punteggio (sul testo gia' in mano), e SOLO se >=
  // soglia le esclusioni col DB. Esclusioni, tutte verso la sicurezza (mai un cliente nel rumore):
  //   categoria corretta a mano; un nostro `out` gia' inviato; un riferimento d'ordine; un ordine
  //   che RISOLVE in shopify_orders; un mittente gia' cliente in shopify_orders. Dry-run di DEFAULT.
  if (action === 'reapply_spam') {
    const apply = body.apply === true;
    const { data: convs } = await sb.from('cs_conversations')
      .select('id, subject, customer_email, canale, categoria_source, order_number').neq('canale', 'rumore').neq('canale', 'chat_sito');
    const cand: { id: string; subject: string; mittente: string; score: number; reasons: string[] }[] = [];
    let conNostraRisposta = 0, clienteNoto = 0, manuali = 0, conOrdine = 0;
    for (const c of (convs ?? []) as { id: string; subject: string | null; customer_email: string | null; canale: string; categoria_source: string | null; order_number: number | null }[]) {
      if (c.categoria_source === 'manuale') { manuali++; continue; }
      const mittente = String(c.customer_email ?? '').toLowerCase();
      if (!mittente) continue;
      const { data: msgs } = await sb.from('cs_messages')
        .select('direction, body_text').eq('conversation_id', c.id).order('sent_at', { ascending: true });
      const righe = (msgs ?? []) as { direction: string; body_text: string | null }[];
      if (righe.some((m) => m.direction === 'out')) { conNostraRisposta++; continue; }
      const subject = String(c.subject ?? '');
      const bodyIn = String(righe.find((m) => m.direction === 'in')?.body_text ?? '');
      const sp = vendorSpamScore(mittente, subject, bodyIn);
      if (sp.score < SPAM_THRESHOLD) continue;
      // segnale forte, ora le esclusioni col DB (poche, solo sui candidati)
      if (extractOrderNumber(subject + '\n' + bodyIn) !== null) { conOrdine++; continue; }
      if (c.order_number != null) {
        const { data: o } = await sb.from('shopify_orders').select('order_number').eq('order_number', String(c.order_number)).maybeSingle();
        if (o) { conOrdine++; continue; }
      }
      const { data: kc } = await sb.from('shopify_orders').select('email').ilike('email', mittente).limit(1);
      if (kc && kc.length) { clienteNoto++; continue; }
      cand.push({ id: c.id, subject: subject.slice(0, 70), mittente, score: sp.score, reasons: sp.reasons });
    }
    if (!apply) return json({ ok: true, dry_run: true, da_spostare: cand.length, con_nostra_risposta: conNostraRisposta, cliente_noto: clienteNoto, con_ordine: conOrdine, manuali, elenco: cand });
    let spostate = 0; const errori: string[] = [];
    for (const c of cand) {
      const { error } = await sb.from('cs_conversations').update({ canale: 'rumore' }).eq('id', c.id);
      if (error) { errori.push(`${c.id}: ${error.message}`); continue; }
      spostate++;
      await sb.from('cs_events').insert({ conversation_id: c.id, azione: 'spam_prefiltro', chi: 'cs-sync', dettaglio: { motivo: 'reapply_spam', score: c.score, reasons: c.reasons, mittente: c.mittente } });
    }
    return json({ ok: true, dry_run: false, spostate, con_nostra_risposta: conNostraRisposta, cliente_noto: clienteNoto, con_ordine: conOrdine, manuali, ...(errori.length ? { errori: errori.slice(0, 10) } : {}) });
  }

  // --- chiave service account ---
  if (!flags.cs_gmail_sa_key) { if (!dryRun) await writeHealth(1, 'chiave SA assente', 'error'); return json({ ok: false, needs_key: true }); }
  let sa: { client_email?: string; private_key?: string };
  try { sa = JSON.parse(flags.cs_gmail_sa_key); } catch { if (!dryRun) await writeHealth(1, 'sa_key_invalid_json', 'error'); return json({ ok: false, error: 'sa_key_invalid_json' }); }
  if (!sa.client_email || !sa.private_key) return json({ ok: false, error: 'sa_key_missing_fields' });

  let token: string;
  try { token = await googleAccessToken(sa as { client_email: string; private_key: string }); }
  catch (e) { if (!dryRun) await writeHealth(1, 'google_auth_failed', 'error'); return json({ ok: false, error: 'google_auth_failed', detail: (e as Error).message.slice(0, 200) }); }

  const counts: Record<Canale, number> = { email_diretta: 0, form_contatto: 0, form_evento: 0, chat_notifica: 0, rumore: 0 };
  let parseFailed = 0;
  // v14: notifiche del modulo con uno stampo che non riconosciamo. Contate qui, scritte a fine giro
  // su una chiave PROPRIA di health_log: se finissero dentro `cs_sync` sparirebbero al giro dopo.
  let stampoIgnoto = 0;
  const lingueIgnote = new Set<string>();
  let outMsg = 0;
  // v18: l'errore VERO dell'ultimo fallimento 'transient'. Prima il catch lo scartava, e uno stallo
  // di 12 giorni non ha lasciato nessuna traccia di cosa avesse quel messaggio.
  let lastErr = '';
  let scavalcati = 0;
  const errText = (e: unknown) => String((e as Error)?.message ?? e ?? 'errore sconosciuto').slice(0, 300);
  const gmailErr = (mg: { status: number; j: Record<string, unknown> }) => `gmail_get ${mg.status}: ${JSON.stringify(mg.j ?? {}).slice(0, 200)}`;

  // v6: ricalcolo DETERMINISTICO dell'urgenza. Replica ESATTAMENTE la regola sollecito di
  // cs-classify (ruleUrgency, stessi motivi testuali) e la applica/spegne quando i conteggi
  // in/out cambiano. MAI l'AI, MAI categoria/categoria_source (il filtro "pesca solo mai
  // tentate" di cs-classify resta intatto: fix 1 audit anti-loop). Un'urgenza decisa dall'AI
  // (motivo diverso dai due della regola) non viene mai toccata da qui.
  const RULE_MOTIVI = ['thread riaperto (sollecito)', '2+ messaggi senza nostra risposta'];
  const recomputeUrgency = async (convId: string): Promise<boolean> => {
    const { data: c } = await sb.from('cs_conversations')
      .select('id, canale, stato, stato_at, last_direction, last_msg_at, categoria_source, urgente, urgenza_motivo, flags')
      .eq('id', convId).maybeSingle();
    if (!c || !c.categoria_source) return false;   // mai classificata: ci pensera' cs-classify alla pesca
    // 2026-09-13 (sweep incidente doppioni): lettura fallita = in/out a zero e la regola SPEGNEVA un
    // sollecito vivo (urgente=false, flag 'sollecito' via). Se non si puo' contare, non si tocca nulla.
    const { data: msgs, error: msgsErr } = await retryOnce(() => sb.from('cs_messages').select('direction,from_email,sent_at').eq('conversation_id', convId));
    if (msgsErr) return false;
    const inMsgs = (msgs ?? []).filter((m) => m.direction === 'in');
    const inCnt = inMsgs.length;
    const outCnt = (msgs ?? []).filter((m) => m.direction === 'out').length;
    const reopened = String(c.stato) === 'fatto' && c.last_direction === 'in' && !!c.last_msg_at && (!c.stato_at || (c.last_msg_at as string) > (c.stato_at as string));
    // v13: una RAFFICA dal modulo (due invii di fila nello stesso thread) non e' un sollecito
    const ruleUrg = reopened || (inCnt >= 2 && outCnt === 0 && !isRafficaModulo(inMsgs, c.canale));
    const ruleMotivo = reopened ? 'thread riaperto (sollecito)' : '2+ messaggi senza nostra risposta';
    const flags: string[] = Array.isArray(c.flags) ? [...new Set((c.flags as unknown[]).map(String))] : [];
    const upd: Record<string, unknown> = {};
    if (ruleUrg) {
      if (c.urgente !== true) { upd.urgente = true; upd.urgenza_motivo = ruleMotivo; }
      if (!flags.includes('sollecito')) upd.flags = [...flags, 'sollecito'];
    } else if (c.urgente === true && RULE_MOTIVI.includes(String(c.urgenza_motivo ?? ''))) {
      // l'urgenza era della REGOLA e la regola non vale piu' (abbiamo risposto): si spegne
      upd.urgente = false; upd.urgenza_motivo = null;
      if (flags.includes('sollecito')) upd.flags = flags.filter((f) => f !== 'sollecito');
    } else if (flags.includes('sollecito')) {
      upd.flags = flags.filter((f) => f !== 'sollecito');
    }
    if (!Object.keys(upd).length) return false;
    const { error } = await sb.from('cs_conversations').update(upd).eq('id', convId);
    if (error) return false;
    await sb.from('cs_events').insert({ conversation_id: convId, azione: 'urgenza_ricalcolo', chi: 'cs-sync', dettaglio: { in: inCnt, out: outCnt, ...upd } });
    return true;
  };

  // v6: ingest di un messaggio INVIATO. SOLO su thread gia' tracciato e non-rumore: un out non
  // crea mai una conversazione (fornitori/banca/commercialista restano fuori, design 8.1).
  const processOutbound = async (id: string, threadId: string): Promise<'done' | 'transient' | 'scavalca'> => {
    let conv: { id: string; canale: string; last_msg_at: string | null; customer_email?: string | null } | null = null;
    try {
      // 2026-09-13 (sweep incidente doppioni): lettura fallita = "thread non tracciato" = 'done', e il
      // nostro SENT veniva scavalcato per sempre (niente 'fatto' automatico). Il catch non vede gli
      // errori PostgREST (supabase-js non lancia): ora l'errore e' transitorio e la cintura fa il resto.
      const { data, error: convErr } = await retryOnce(() => sb.from('cs_conversations').select('id, canale, last_msg_at, customer_email').eq('gmail_thread_id', threadId).maybeSingle());
      if (convErr) { lastErr = 'db_conv_out: ' + String(convErr.message ?? '').slice(0, 250); return 'transient'; }
      conv = (data as typeof conv) ?? null;
    } catch (e) { lastErr = 'db_conv_out: ' + errText(e); return 'transient'; }
    if (!conv || conv.canale === 'rumore') return 'done';
    // v35: da qui in poi c'e' il lavoro pesante (fetch, parse, crop): il messaggio si segna prima
    if (daScavalcarePrimaDiProvare(stallo, id)) return 'scavalca';
    await segnaCorrente(id, threadId, 'out');
    let mg: { ok: boolean; status: number; j: Record<string, unknown> };
    try { mg = await gGet(`/messages/${id}?format=full`, token); } catch (e) { lastErr = 'gmail_fetch_out: ' + errText(e); return 'transient'; }
    if (mg.status === 404) return 'done';
    if (!mg.ok) { lastErr = gmailErr(mg); return 'transient'; }
    const msg = mg.j as GMsg;
    const H = msg.payload?.headers;
    const to = parseAddr(hdr(H, 'to'));
    // v13: se sul thread del modulo esistono schede separate (raffica), la nostra risposta va appesa
    // a QUELLA della destinataria, non alla prima. Succede quando si risponde a mano da Gmail dentro
    // il thread del wrapper. Fail-soft: qualunque intoppo lascia il bersaglio di oggi. Non si crea
    // mai una conversazione da un messaggio in uscita: quel principio non cambia.
    if (isFormCanale(conv.canale) && normEmail(to.email) && normEmail(to.email) !== normEmail(conv.customer_email)) {
      try {
        const { data: frat, error: eFrat } = await sb.from('cs_conversations')
          .select('id, canale, last_msg_at, customer_email').like('gmail_thread_id', chiaveFratelli(threadId));
        if (eFrat) throw new Error('fratelli_non_leggibili');   // ripiego: bersaglio di oggi
        const g = ((frat ?? []) as typeof conv[]).find((f) => f && normEmail(f.customer_email) === normEmail(to.email));
        if (g) conv = g;
      } catch { /* fail-soft */ }
    }
    const sentAt = msg.internalDate ? new Date(Number(msg.internalDate)).toISOString() : null;
    const rawBody = togliTokenChat(stripNull(extractBody(msg.payload)));
    const bodyText = stripQuote(rawBody);
    try {
      const { error: me, count } = await sb.from('cs_messages').upsert(sanitizeRow({
        gmail_message_id: id, conversation_id: conv.id, direction: 'out',
        from_email: GMAIL_USER, to_email: to.email || null, sent_at: sentAt, body_text: bodyText || null,
        body_clean: stripQuoted(rawBody, conv.canale),
      }), { onConflict: 'gmail_message_id', ignoreDuplicates: true, count: 'exact' });
      if (me) { lastErr = 'db_upsert_out: ' + String(me.message ?? '').slice(0, 250); return 'transient'; }
      if (count) {
        outMsg += count;
        await sb.from('cs_events').insert({ conversation_id: conv.id, azione: 'ingest', chi: 'cs-sync', dettaglio: { direction: 'out', message_id: id } });
        if (!conv.last_msg_at || (sentAt && sentAt > conv.last_msg_at)) {
          await sb.from('cs_conversations').update({ last_msg_at: sentAt, last_direction: 'out' }).eq('id', conv.id);
        }
        await setStatoAuto(conv.id, 'fatto', 'risposta inviata');   // v9: abbiamo risposto -> chiusa da sola
        await recomputeUrgency(conv.id);
      }
      return 'done';
    } catch (e) { lastErr = 'out: ' + errText(e); return 'transient'; }
  };

  // --- BACKFILL una tantum (v6): porta dentro le risposte GIA' inviate sui thread noti ---
  // history.list e' incrementale: senza questo, la cronologia resta muta sui thread aperti.
  // A blocchi (limit/offset) per stare nei tempi della edge; idempotente (UNIQUE gmail_message_id):
  // ri-eseguito scrive 0. Nessuna conversazione nuova, nessuna riclassificazione.
  if (action === 'backfill_out') {
    const limit = Math.min(Number(body.limit) || 60, 120);
    const offset = Number(body.offset) || 0;
    const { data: convs } = await sb.from('cs_conversations')
      .select('id, gmail_thread_id, canale')
      .neq('canale', 'rumore')
      .order('created_at', { ascending: true })
      .range(offset, offset + limit - 1);
    let scanned = 0, wrote = 0, updated = 0, urgFixed = 0; const errors: string[] = [];
    for (const c of (convs ?? []) as { id: string; gmail_thread_id: string; canale: string }[]) {
      // v13: una chiave suffissata non e' un thread Gmail: la GET /threads/<chiave> darebbe 404 a
      // ogni giro. Per il canale form questo backfill non serve comunque, perche' le nostre risposte
      // ai moduli partono in un thread NUOVO e la riga out la scrive cs-send.
      // v36: nemmeno una chiave `chat:` (chat del sito, migr 0193): non e' un thread Gmail
      if (String(c.gmail_thread_id).includes('#') || String(c.gmail_thread_id).startsWith('chat:')) continue;
      scanned++;
      let th: { ok: boolean; status: number; j: Record<string, unknown> };
      try { th = await gGet(`/threads/${encodeURIComponent(c.gmail_thread_id)}?format=full`, token); }
      catch { errors.push(c.gmail_thread_id + ':fetch'); continue; }
      if (!th.ok) { errors.push(c.gmail_thread_id + ':' + th.status); continue; }
      let convWrote = 0;
      for (const m of ((th.j as { messages?: GMsg[] }).messages ?? [])) {
        const lbl = m.labelIds ?? [];
        if (lbl.includes('DRAFT') || lbl.includes('TRASH')) continue;
        const H = m.payload?.headers;
        const from = parseAddr(hdr(H, 'from'));
        if (!(lbl.includes('SENT') || isAmimi(from.email))) continue;   // solo i NOSTRI messaggi
        const to = parseAddr(hdr(H, 'to'));
        const sentAt = m.internalDate ? new Date(Number(m.internalDate)).toISOString() : null;
        const rawBody = togliTokenChat(stripNull(extractBody(m.payload)));
        const bodyText = stripQuote(rawBody);
        const bodyClean = stripQuoted(rawBody, c.canale);
        const { error: me, count } = await sb.from('cs_messages').upsert(sanitizeRow({
          gmail_message_id: m.id, conversation_id: c.id, direction: 'out',
          from_email: from.email || GMAIL_USER, to_email: to.email || null, sent_at: sentAt, body_text: bodyText || null,
          body_clean: bodyClean,
        }), { onConflict: 'gmail_message_id', ignoreDuplicates: true, count: 'exact' });
        if (me) { errors.push(m.id + ':' + me.message.slice(0, 60)); continue; }
        if (count) { wrote += count; convWrote += count; }
        else if (bodyText) {
          // riga gia' presente: CONVERGI corpo e clean se le regole di strip sono migliorate nel
          // frattempo (ri-derivati dalla fonte Gmail, idempotente); non conta come "scritto"
          const { count: uc } = await sb.from('cs_messages').update(sanitizeRow({ body_text: bodyText, body_clean: bodyClean }), { count: 'exact' })
            .eq('gmail_message_id', m.id).eq('direction', 'out').neq('body_text', bodyText);
          if (uc) updated += uc;
        }
      }
      if (convWrote) {
        // last_msg_at/last_direction DERIVATI dal messaggio realmente piu' recente
        const { data: lastM } = await sb.from('cs_messages').select('direction, sent_at')
          .eq('conversation_id', c.id).not('sent_at', 'is', null)
          .order('sent_at', { ascending: false }).limit(1);
        if (lastM && lastM[0]?.sent_at) {
          await sb.from('cs_conversations').update({ last_msg_at: lastM[0].sent_at, last_direction: lastM[0].direction }).eq('id', c.id);
        }
        if (await recomputeUrgency(c.id)) urgFixed++;
      }
    }
    return json({ ok: true, scanned, out_scritti: wrote, out_aggiornati: updated, urgenze_ricalcolate: urgFixed, offset, next_offset: offset + scanned, ...(errors.length ? { errors: errors.slice(0, 10) } : {}) });
  }

  // --- BACKFILL order_number (v15, brief Parte 5.1): il numero che l'estrattore vecchio perdeva ---
  // Rilegge il testo dei messaggi in ingresso col riconoscimento nuovo e riempie SOLO le
  // conversazioni che oggi non hanno numero. Due guardie prima di scrivere, le stesse di
  // `lookupOrder` in cs-assist: l'ordine deve ESISTERE, e se conosciamo l'email della cliente
  // dev'essere il SUO. Attribuire l'ordine di un'altra persona sarebbe peggio del buco che
  // stiamo chiudendo. `dry: true` conta e non scrive.
  if (action === 'backfill_order_number') {
    const dry = body.dry === true;
    const { data: convRows } = await sb.from('cs_conversations')
      .select('id, subject, customer_email, canale, order_number').is('order_number', null).neq('canale', 'rumore').neq('canale', 'chat_sito');
    const convs = (convRows ?? []) as { id: string; subject: string | null; customer_email: string | null; canale: string }[];
    let scanned = 0, trovati = 0, scritti = 0, ordineInesistente = 0, altroCliente = 0, letturaOrdineFallita = 0; const errors: string[] = [];
    for (const c of convs) {
      scanned++;
      const { data: mrows } = await sb.from('cs_messages')
        .select('body_clean, body_text').eq('conversation_id', c.id).eq('direction', 'in')
        .order('sent_at', { ascending: true });
      const testo = [c.subject ?? '', ...((mrows ?? []) as { body_clean: string | null; body_text: string | null }[])
        .map((m) => m.body_clean ?? m.body_text ?? '')].join('\n');
      const n = extractOrderNumber(testo);
      if (!n) continue;
      trovati++;
      // 2026-09-13 (sweep incidente doppioni): lettura fallita (504, o PGRST116 con righe doppie) contava
      // come "ordine inesistente". Ora si conta a parte e si salta; limit(1) tollera un doppione residuo.
      const { data: ord, error: ordErr } = await retryOnce(() => sb.from('shopify_orders').select('order_number, email').eq('order_number', String(n)).limit(1).maybeSingle());
      if (ordErr) { letturaOrdineFallita++; errors.push(c.id.slice(0, 8) + ':ordine:' + String(ordErr.message ?? '').slice(0, 60)); continue; }
      if (!ord) { ordineInesistente++; continue; }
      const mailOrd = String((ord as { email: string | null }).email ?? '').toLowerCase();
      if (c.customer_email && mailOrd && mailOrd !== c.customer_email.toLowerCase()) { altroCliente++; continue; }
      if (dry) { scritti++; continue; }
      const { error: ue } = await sb.from('cs_conversations').update({ order_number: n }).eq('id', c.id);
      if (ue) { errors.push(c.id.slice(0, 8) + ':' + ue.message.slice(0, 60)); continue; }
      scritti++;
    }
    return json({ ok: true, ...(dry ? { dry: true } : {}), scanned, numeri_trovati: trovati, scritti, ordine_inesistente: ordineInesistente, ordine_di_altro_cliente: altroCliente, lettura_ordine_fallita: letturaOrdineFallita, ...(errors.length ? { errors: errors.slice(0, 10) } : {}) });
  }

  // --- BACKFILL snippet (v15): l'anteprima delle card gia' in coda ---
  // Le card mostravano il boilerplate del modulo perche' `snippet` veniva da Gmail. Qui si riallinea
  // all'ULTIMO messaggio in ingresso della conversazione, che e' quello che l'anteprima rappresenta.
  // `dry: true` conta e non scrive. Idempotente: rieseguito a regime scrive 0.
  if (action === 'backfill_snippet') {
    const dry = body.dry === true;
    // 2026-09-13 (sweep incidente doppioni): la select senza limite si troncava al cap PostgREST (1000
    // righe, la tabella e' gia' oltre) e una lettura fallita dava "scanned 0" senza errore. Ora keyset su
    // id come backfill_clean (limit/after_id, `last_id` in risposta) e la lettura fallita e' un 502.
    const limit = Math.min(Number(body.limit) || 200, 400);
    const { data: convRows, error: convErr } = await retryOnce(() => {
      let qc = sb.from('cs_conversations').select('id, canale, snippet').neq('canale', 'chat_sito').order('id', { ascending: true }).limit(limit);
      if (body.after_id) qc = qc.gt('id', String(body.after_id));
      return qc;
    });
    if (convErr) return json({ ok: false, error: 'cs_conversations non leggibile: ' + convErr.message }, 502);
    const convs = (convRows ?? []) as { id: string; canale: string; snippet: string | null }[];
    let scanned = 0, wrote = 0, invariati = 0, senzaIn = 0; let lastId: string | null = null; const errors: string[] = [];
    for (const c of convs) {
      scanned++; lastId = c.id;
      const { data: mrows } = await sb.from('cs_messages')
        .select('body_text, body_clean, sent_at').eq('conversation_id', c.id).eq('direction', 'in')
        .order('sent_at', { ascending: false, nullsFirst: false }).limit(1);
      const m = (mrows ?? [])[0] as { body_text: string | null; body_clean: string | null } | undefined;
      if (!m) { senzaIn++; continue; }
      const nuovo = snippetDa(m.body_clean ?? stripQuoted(m.body_text ?? '', c.canale), c.snippet ?? '');
      if (!nuovo || nuovo === (c.snippet ?? '')) { invariati++; continue; }
      if (dry) { wrote++; continue; }
      const { error: ue } = await sb.from('cs_conversations').update(sanitizeRow({ snippet: nuovo })).eq('id', c.id);
      if (ue) { errors.push(c.id.slice(0, 8) + ':' + ue.message.slice(0, 60)); continue; }
      wrote++;
    }
    return json({ ok: true, ...(dry ? { dry: true } : {}), scanned, snippet_scritti: wrote, invariati, senza_messaggi_in: senzaIn, last_id: lastId, ...(errors.length ? { errors: errors.slice(0, 10) } : {}) });
  }

  // --- BACKFILL body_clean (v7): pulisce lo storico gia' ingerito con la STESSA stripQuoted ---
  // A blocchi (limit/offset su righe con body_clean NULL e body_text presente); body_text MAI
  // toccato; idempotente (ri-eseguito a coda vuota scrive 0). `force: true` ricalcola TUTTE le
  // righe (convergenza se le regole di strip migliorano in futuro).
  if (action === 'backfill_clean') {
    const limit = Math.min(Number(body.limit) || 200, 400);
    const force = body.force === true;
    // v15: prova a vuoto. Calcola esattamente cio' che scriverebbe e NON scrive niente, restituendo
    // la distribuzione dell'impatto (quante righe cambiano, quante DIVENTEREBBERO NULL, i tagli piu'
    // profondi) con le sole lunghezze: nessun testo di cliente esce da qui. Serve a misurare il
    // rischio opposto al difetto - un crop troppo aggressivo che si mangia le parole vere - PRIMA
    // di toccare lo storico.
    const dry = body.dry === true;
    const tagli: { id: string; da: number; a: number }[] = [];
    const allungati: { id: string; da: number; a: number }[] = [];
    let sarebbeNull = 0;
    // 2026-09-13 (sweep incidente doppioni): la mappa conversazione -> canale veniva da una select di
    // TUTTA cs_conversations, senza limite ne' controllo dell'errore: oltre il cap PostgREST (1000 righe,
    // la tabella e' gia' oltre) e su una lettura fallita `canale` restava undefined e body_clean veniva
    // ricalcolato SENZA il taglio dello stampo del modulo. Ora si leggono solo le conversazioni della
    // pagina di messaggi (piu' sotto, `.in('id', ...)`) e una lettura fallita e' un 502 prima di scrivere.
    const canaleOf = new Map<string, string>();
    const nomeOf = new Map<string, string | null>();
    // v12: un nome "amimi' (Shopify)" o vuoto su una conversazione da modulo e' il nome del MITTENTE
    // della notifica, non della cliente: e' quello che la card mostrava al posto suo.
    const nomeDaSostituire = (n: string | null) => !n || /shopify/i.test(n) || isAmimi(String(n).toLowerCase());
    const nomiScritti: string[] = [];
    // keyset su id (le righe con clean legittimamente NULL restano NULL: senza keyset
    // occuperebbero per sempre la testa della coda non-force)
    let q = sb.from('cs_messages').select('id, conversation_id, direction, body_text, body_clean, form_fields').not('body_text', 'is', null).not('gmail_message_id', 'like', 'chat:%').order('id', { ascending: true }).limit(limit);
    if (!force) q = q.is('body_clean', null);
    if (body.after_id) q = q.gt('id', String(body.after_id));
    const { data: msgs, error: qe } = await q;
    if (qe) return json({ ok: false, error: qe.message }, 500);
    // 2026-09-13 (sweep incidente doppioni): canale/nome delle SOLE conversazioni di questa pagina
    const convIds = [...new Set(((msgs ?? []) as { conversation_id: string }[]).map((m) => m.conversation_id))];
    if (convIds.length) {
      // a blocchi di 100 id: una pagina da 400 messaggi puo' toccare quasi 400 conversazioni e un `in.(...)` di 400 uuid
      // supera la lunghezza di URL che il gateway accetta
      for (let i = 0; i < convIds.length; i += 100) {
        const { data: convRows, error: convErr } = await retryOnce(() => sb.from('cs_conversations').select('id, canale, customer_name').in('id', convIds.slice(i, i + 100)));
        if (convErr) return json({ ok: false, error: 'cs_conversations non leggibile: ' + convErr.message }, 502);
        for (const c of (convRows ?? []) as { id: string; canale: string; customer_name: string | null }[]) { canaleOf.set(c.id, c.canale); nomeOf.set(c.id, c.customer_name); }
      }
    }
    let scanned = 0, wrote = 0, invariati = 0, fieldsWrote = 0; let lastId: string | null = null; const errors: string[] = [];
    for (const m of (msgs ?? []) as { id: string; conversation_id: string; direction: string; body_text: string; body_clean: string | null; form_fields: Record<string, string> | null }[]) {
      scanned++; lastId = m.id;
      const canale = canaleOf.get(m.conversation_id);
      const clean = stripQuoted(m.body_text, canale);
      const upd: Record<string, unknown> = {};
      if (clean !== m.body_clean) upd.body_clean = clean;
      if (clean !== m.body_clean) {
        const da = (m.body_clean ?? m.body_text).length, a = (clean ?? '').length;
        if (clean === null && m.body_clean !== null) sarebbeNull++;
        if (a < da) tagli.push({ id: m.id, da, a });
        // v16: un marcatore piu' STRETTO puo' far ALLUNGARE un messaggio (smette di tagliare dove
        // tagliava). E' la direzione di regressione opposta e prima non la misurava nessuno: senza
        // questo contatore, una modifica che riporta dentro un thread citato per intero passerebbe
        // inosservata, perche' "tagli_piu_profondi" per costruzione guarda solo cio' che si accorcia.
        if (a > da) allungati.push({ id: m.id, da, a });
      }
      if (dry) { if (Object.keys(upd).length) wrote++; else invariati++; continue; }
      // v8: ri-deriva anche form_fields (solo dove NULL/vuoto) sui messaggi 'in' col wrapper del modulo
      if ((canale === 'form_contatto' || canale === 'form_evento') && m.direction === 'in'
        && (!m.form_fields || !Object.keys(m.form_fields).length) && FORM_WRAP_RE.test(m.body_text)) {
        const ff = extractFormFields(m.body_text);
        if (Object.keys(ff).length) upd.form_fields = ff;
      }
      // v12: e con i campi arriva anche il NOME della cliente, che sulla conversazione mancava
      if ((canale === 'form_contatto' || canale === 'form_evento') && m.direction === 'in' && FORM_WRAP_RE.test(m.body_text)) {
        const nome = nomeDalModulo((upd.form_fields as Record<string, string>) ?? m.form_fields ?? extractFormFields(m.body_text));
        if (nome && nomeDaSostituire(nomeOf.get(m.conversation_id) ?? null)) {
          const { error: ne } = await sb.from('cs_conversations').update(sanitizeRow({ customer_name: nome })).eq('id', m.conversation_id);
          if (ne) errors.push(m.conversation_id + ':nome:' + ne.message.slice(0, 50));
          else { nomeOf.set(m.conversation_id, nome); nomiScritti.push(m.conversation_id); }
        }
      }
      if (!Object.keys(upd).length) { invariati++; continue; }
      const { error: ue } = await sb.from('cs_messages').update(sanitizeRow(upd)).eq('id', m.id);
      if (ue) { errors.push(m.id + ':' + ue.message.slice(0, 60)); continue; }
      if (upd.body_clean !== undefined) wrote++;
      if (upd.form_fields !== undefined) fieldsWrote++;
    }
    const { count: remaining } = await sb.from('cs_messages').select('id', { count: 'exact', head: true }).is('body_clean', null).not('body_text', 'is', null);
    if (dry) {
      tagli.sort((a, b) => (b.da - b.a) - (a.da - a.a));
      return json({
        ok: true, dry: true, scanned, cambierebbero: wrote, invariati, last_id: lastId,
        sarebbero_null: sarebbeNull,
        allungherebbero: allungati.length,
        allungamenti: allungati.slice(0, 10).map((x) => ({ id: x.id.slice(0, 8), da: x.da, a: x.a })),
        tagli_piu_profondi: tagli.slice(0, 15).map((x) => ({ id: x.id.slice(0, 8), da: x.da, a: x.a })),
      });
    }
    return json({ ok: true, scanned, clean_scritti: wrote, fields_scritti: fieldsWrote, nomi_scritti: nomiScritti.length, invariati, last_id: lastId, remaining: remaining ?? 0, ...(errors.length ? { errors: errors.slice(0, 10) } : {}) });
  }

  // --- BACKFILL reply_to (v14, brief cs_reply_to_fonte_indipendente punto 2) ---
  // Rilegge da Gmail il SOLO header Reply-To dei messaggi in ingresso che ancora non ce l'hanno.
  // Formato `metadata` con un header solo: la chiamata piu' leggera che Gmail offra. A blocchi, con
  // keyset su id come `backfill_clean`, e per lo stesso motivo: la maggior parte della posta diretta
  // NON ha un Reply-To, quindi quelle righe restano legittimamente NULL e senza keyset occuperebbero
  // per sempre la testa della coda. Il giro finisce quando una pagina non torna piu' righe, non
  // quando `remaining` va a zero. Idempotente: tocca solo cio' che e' NULL e scrive solo se trova.
  // Un messaggio non piu' su Gmail (404) si salta e si dichiara: non e' un errore, e' storia.
  if (action === 'backfill_replyto') {
    const limit = Math.min(Number(body.limit) || 200, 400);
    // v36: i messaggi della chat del sito (`chat:<id>`) non sono in Gmail e non hanno Reply-To
    let q = sb.from('cs_messages').select('id, gmail_message_id').eq('direction', 'in').is('reply_to', null).not('gmail_message_id', 'like', 'chat:%').order('id', { ascending: true }).limit(limit);
    if (body.after_id) q = q.gt('id', String(body.after_id));
    const { data: msgs, error: qe } = await q;
    if (qe) return json({ ok: false, error: qe.message }, 500);
    let scanned = 0, wrote = 0, senzaHeader = 0, spariti = 0; let lastId: string | null = null; const errors: string[] = [];
    for (const m of (msgs ?? []) as { id: string; gmail_message_id: string }[]) {
      scanned++; lastId = m.id;
      const mg = await gGet(`/messages/${encodeURIComponent(m.gmail_message_id)}?format=metadata&metadataHeaders=Reply-To`, token);
      if (mg.status === 404) { spariti++; continue; }
      if (!mg.ok) { errors.push(m.id + ':gmail ' + mg.status); continue; }
      const rt = parseAddr(hdr((mg.j as GMsg).payload?.headers, 'reply-to')).email;
      if (!rt) { senzaHeader++; continue; }
      const { error: ue } = await sb.from('cs_messages').update({ reply_to: rt }).eq('id', m.id);
      if (ue) { errors.push(m.id + ':' + ue.message.slice(0, 60)); continue; }
      wrote++;
    }
    const { count: remaining } = await sb.from('cs_messages').select('id', { count: 'exact', head: true }).eq('direction', 'in').is('reply_to', null);
    return json({ ok: true, scanned, scritti: wrote, senza_header: senzaHeader, spariti_da_gmail: spariti, last_id: lastId, remaining: remaining ?? 0, ...(errors.length ? { errors: errors.slice(0, 10) } : {}) });
  }

  // --- DRY RUN: classifica i messaggi recenti, ritorna SOLO conteggi, scrive NULLA ---
  if (dryRun) {
    const lst = await gGet('/messages?maxResults=40&q=' + encodeURIComponent('in:inbox newer_than:30d'), token);
    if (!lst.ok) return json({ ok: false, error: 'gmail_list ' + lst.status, detail: JSON.stringify(lst.j).slice(0, 200) });
    const ids = ((lst.j.messages as { id: string }[]) ?? []).map((m) => m.id);
    for (const id of ids) {
      const mg = await gGet(`/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Reply-To&metadataHeaders=Subject&metadataHeaders=List-Unsubscribe&metadataHeaders=Precedence&metadataHeaders=Auto-Submitted&metadataHeaders=X-Autoreply`, token);
      if (!mg.ok) { parseFailed++; continue; }
      const p = (mg.j as GMsg).payload;
      const from = parseAddr(hdr(p?.headers, 'from'));
      const replyTo = parseAddr(hdr(p?.headers, 'reply-to'));
      const subject = hdr(p?.headers, 'subject');
      const bulk = !!hdr(p?.headers, 'list-unsubscribe') || /\b(bulk|list)\b/i.test(hdr(p?.headers, 'precedence'));
      const auto = isRispostaAutomatica(subject, hdr(p?.headers, 'auto-submitted'), hdr(p?.headers, 'x-autoreply'));
      counts[classify(from, replyTo, subject, '', extraDeny, bulk, auto).canale]++;
    }
    return json({ ok: true, dryRun: true, scanned: ids.length, counts, parse_failed: parseFailed });
  }

  // --- SEED: primo giro senza cursore = parti da adesso (non ingerire lo storico) ---
  if (!flags.cs_last_history_id) {
    const prof = await gGet('/profile', token);
    if (!prof.ok) { await writeHealth(1, 'gmail_profile ' + prof.status, 'error'); return json({ ok: false, error: 'gmail_profile ' + prof.status }); }
    const hid = String((prof.j as { historyId?: string }).historyId ?? '');
    await sb.from('app_flags').upsert({ key: 'cs_last_history_id', value: hid }, { onConflict: 'key' });
    await writeHealth(0, 'seed cursore Gmail (da qui in avanti)', 'ok');
    return json({ ok: true, seeded: true, historyId: hid });
  }

  // --- INCREMENTALE ---
  const startId = flags.cs_last_history_id;
  let newConv = 0, newMsg = 0, processed = 0;

  const safeParse = (msg: GMsg): Parsed | null => {
    try {
      const H = msg.payload?.headers;
      const from = parseAddr(hdr(H, 'from')); const replyTo = parseAddr(hdr(H, 'reply-to')); const to = parseAddr(hdr(H, 'to'));
      const subject = stripNull(hdr(H, 'subject')); const bodyText = togliTokenChat(stripNull(extractBody(msg.payload)));   // NUL -> Postgres rifiuta; v36: token della chat via
      // v10: header di bulk mail = segnale deterministico di newsletter/marketing
      const bulk = !!hdr(H, 'list-unsubscribe') || /\b(bulk|list)\b/i.test(hdr(H, 'precedence'));
      // v37: fuori ufficio per header o per oggetto
      const auto = isRispostaAutomatica(subject, hdr(H, 'auto-submitted'), hdr(H, 'x-autoreply'));
      const cl = classify(from, replyTo, subject, bodyText, extraDeny, bulk, auto);
      const isForm = cl.canale === 'form_contatto' || cl.canale === 'form_evento';
      // v8: i campi si estraggono solo dallo STAMPO vero (wrapper presente), mai dalle risposte
      // successive del cliente nello stesso thread; {} non si scrive (resta NULL, la UI non accende)
      const ff = isForm && FORM_WRAP_RE.test(bodyText) ? extractFormFields(bodyText) : {};
      // v12: il nome scritto dalla cliente nel modulo batte quello del mittente della notifica
      const nomeForm = isForm ? nomeDalModulo(ff) : null;
      if (nomeForm) cl.name = nomeForm;
      // v13: questo messaggio e' un INVIO NUOVO dal modulo (non una risposta della cliente nello
      // stesso thread)? Le tre condizioni sono gia' tutte calcolate qui sopra: costo zero.
      const nuovaSubmission = isForm && FORM_WRAP_RE.test(bodyText) && isShopifySender(from.email);
      // v14 (brief cs_reply_to_fonte_indipendente punto 5): NON restare muti su uno stampo ignoto.
      // `classify` mette su canale modulo solo cio' che arriva dal mittente wrapper Shopify CON un
      // reply-to cliente: se una riga cosi' non aggancia i marcatori IT/EN, il template e' cambiato
      // (una terza lingua, o un ritocco di Shopify). Le risposte della cliente dentro lo stesso
      // thread NON entrano qui: `classify` le manda su email_diretta, quindi isForm e' false.
      // Misurato il 01-08 sui dati veri: 19 messaggi in ingresso su canale modulo, 19 con lo stampo,
      // quindi oggi questo contatore vale zero, e vale zero per il motivo giusto.
      const stampoIgnoto = isForm && !FORM_WRAP_RE.test(bodyText);
      return {
        cl, from, to, subject, bodyText, nuovaSubmission, stampoIgnoto,
        replyTo: replyTo.email || null,
        sentAt: msg.internalDate ? new Date(Number(msg.internalDate)).toISOString() : null,
        // v15 (UAT 02-08): l'anteprima della card in coda mostrava ancora il boilerplate inglese del
        // modulo ("You received a new message from your online store's contact form. Country Code:
        // GB Name: ..."), mentre la bolla nel thread era gia' pulita: lo snippet arrivava da Gmail,
        // che non sa niente di `body_clean`. Ora e' lo STESSO testo della bolla. Ripiego sullo
        // snippet di Gmail se la pulizia non lascia niente: mai una card senza anteprima.
        snippet: stripNull(snippetDa(stripQuoted(bodyText, cl.canale), togliTokenChat(msg.snippet ?? ''))),
        formFields: Object.keys(ff).length ? ff : null,
        order: extractOrderNumber(subject + '\n' + bodyText), lingua: detectLingua(bodyText || subject),
      };
    } catch { return null; }
  };

  // conversazione: idempotente su gmail_thread_id, non clobbera stato/stato_by; promuove un thread
  // gia' marcato rumore se arriva un messaggio cliente reale. Lancia su errore DB reale (-> transient).
  const ensureConv = async (threadId: string, cl: Parsed['cl'], meta: { sentAt: string | null; subject: string; snippet: string; order: number | null; lingua: string }, msg: { id: string; nuovaSubmission: boolean } = { id: '', nuovaSubmission: false }): Promise<string> => {
    // 2026-09-13 (sweep incidente doppioni): lettura fallita = thread trattato come NUOVO: l'insert
    // rimbalzava sull'UNIQUE e la rilettura dava l'id, ma il blocco di aggiornamento (last_msg_at,
    // subject, snippet, customer_email, promozione rumore->cliente) veniva saltato. Ora si lancia:
    // il chiamante lo tratta come transitorio (cursore fermo, si riprova; alla soglia la cintura).
    const { data: ex0, error: e0 } = await retryOnce(() => sb.from('cs_conversations').select('id,canale,categoria,last_msg_at,customer_email').eq('gmail_thread_id', threadId).maybeSingle());
    if (e0) throw new Error('conv_lookup_failed: ' + String(e0.message ?? '').slice(0, 250));
    let ex = ex0 as Fratello | null;
    // v13: raffica dal modulo. Solo se la conversazione sul thread e' da MODULO e l'email in arrivo
    // e' di un'ALTRA persona si va a vedere se serve una scheda a parte. Tutto il ramo e' FAIL-SOFT:
    // qualunque intoppo ricade sul comportamento di oggi, e non lancia MAI, perche' un throw qui
    // significherebbe 'transient' e cursore Gmail fermo.
    if (ex && isFormCanale(ex.canale) && normEmail(cl.email) && normEmail(ex.customer_email) && normEmail(cl.email) !== normEmail(ex.customer_email)) {
      try {
        const { data: frat, error: eFrat } = await sb.from('cs_conversations')
          .select('id,canale,categoria,last_msg_at,customer_email').like('gmail_thread_id', chiaveFratelli(threadId));
        // se la lettura dei fratelli FALLISCE non si puo' decidere: senza quell'elenco decidiConv non
        // trova il gemello e creerebbe una scheda in piu' ogni volta. Ripiego = comportamento di oggi.
        if (eFrat) throw new Error('fratelli_non_leggibili');
        const d = decidiConv(ex, (frat ?? []) as Fratello[], { id: msg.id, threadId, email: cl.email, nuovaSubmission: msg.nuovaSubmission });
        if (d.modo === 'attach' && d.id !== ex.id) {
          const scelto = ((frat ?? []) as Fratello[]).find((f) => f.id === d.id);
          if (scelto) ex = scelto;
        } else if (d.modo === 'create') {
          const { data: ins2, error: e2 } = await sb.from('cs_conversations').insert(sanitizeRow({
            gmail_thread_id: d.key, canale: cl.canale, customer_email: cl.email, customer_name: cl.name,
            last_msg_at: meta.sentAt, last_direction: 'in', subject: meta.subject, snippet: meta.snippet, order_number: meta.order, lingua: meta.lingua,
          })).select('id').single();
          if (!e2 && ins2) { newConv++; return ins2.id as string; }
          // la chiave e' unica per costruzione: qui la maybeSingle e' legittima
          const { data: gia } = await sb.from('cs_conversations').select('id').eq('gmail_thread_id', d.key).maybeSingle();
          if (gia) return gia.id as string;   // stesso messaggio ripassato dal cursore: idempotente
        }
      } catch { /* fail-soft: si prosegue sulla conversazione di oggi */ }
    }
    if (ex) {
      const upd: Record<string, unknown> = {};
      // last_*/subject/snippet solo se il messaggio e' PIU' RECENTE: il re-processo (cursore che torna a
      // safeHid) puo' ripassare un messaggio vecchio dello stesso thread e non deve regredire la coda.
      if (!ex.last_msg_at || (!!meta.sentAt && meta.sentAt > (ex.last_msg_at as string))) {
        upd.last_msg_at = meta.sentAt; upd.last_direction = 'in'; upd.subject = meta.subject; upd.snippet = meta.snippet;
      }
      if (meta.order) upd.order_number = meta.order;
      // v13: su una conversazione da MODULO che ha gia' una sua cliente, l'email non si sovrascrive
      // piu' (prima l'ultimo messaggio vinceva e cambiava il destinatario dell'invio). Sugli altri
      // canali resta il comportamento di oggi: li' il thread e' della stessa persona per costruzione.
      if (cl.email && !(isFormCanale(ex.canale) && normEmail(ex.customer_email) && normEmail(ex.customer_email) !== normEmail(cl.email))) upd.customer_email = cl.email;
      if (cl.name) upd.customer_name = cl.name;
      // un cliente reale "promuove" un thread-rumore; ECCETTO i B2B (v11, owner 01-08: si
      // rispondono su Gmail, una nuova mail sullo stesso thread non li riporta in coda)
      if (cl.canale !== 'rumore' && ex.canale === 'rumore' && ex.categoria !== 'Collaborazioni e B2B') upd.canale = cl.canale;
      if (Object.keys(upd).length) await sb.from('cs_conversations').update(sanitizeRow(upd)).eq('id', ex.id as string);
      return ex.id as string;
    }
    const { data: ins, error } = await sb.from('cs_conversations').insert(sanitizeRow({
      gmail_thread_id: threadId, canale: cl.canale, customer_email: cl.email, customer_name: cl.name,
      last_msg_at: meta.sentAt, last_direction: 'in', subject: meta.subject, snippet: meta.snippet, order_number: meta.order, lingua: meta.lingua,
    })).select('id').single();
    if (!error && ins) { newConv++; return ins.id as string; }
    const { data: again } = await sb.from('cs_conversations').select('id').eq('gmail_thread_id', threadId).maybeSingle();  // corsa UNIQUE: rileggi
    if (again) return again.id as string;
    throw new Error('conv_insert_failed: ' + (error?.message ?? 'unknown'));   // errore DB reale -> transient
  };

  // anti-perdita idempotente: conversazione grezza (parse_failed) + riga messaggio SENZA corpo
  // (UNIQUE su gmail_message_id -> niente doppioni al re-processo); evento solo alla prima volta.
  const antiLoss = async (threadId: string, messageId: string, detail: Record<string, unknown>) => {
    const { data: ex } = await sb.from('cs_conversations').select('id').eq('gmail_thread_id', threadId).maybeSingle();
    let cid = ex?.id as string | undefined;
    if (!cid) {
      const { data: ins, error: ce } = await sb.from('cs_conversations').insert({ gmail_thread_id: threadId, canale: 'email_diretta', subject: '(non interpretabile)', parse_failed: true }).select('id').single();
      if (!ce && ins) { cid = ins.id as string; newConv++; }
      else {   // corsa UNIQUE o errore DB: rileggi; se manca -> errore reale, PROPAGA (chiamante -> transient, ripresa)
        const { data: again } = await sb.from('cs_conversations').select('id').eq('gmail_thread_id', threadId).maybeSingle();
        if (!again) throw new Error('antiloss_conv_failed: ' + (ce?.message ?? 'no id'));
        cid = again.id as string;
      }
    } else {
      const { error: ue } = await sb.from('cs_conversations').update({ parse_failed: true }).eq('id', cid);
      if (ue) throw new Error('antiloss_update_failed: ' + ue.message);
    }
    const { error: me, count } = await sb.from('cs_messages').upsert({ gmail_message_id: messageId, conversation_id: cid, direction: 'in', body_text: null }, { onConflict: 'gmail_message_id', ignoreDuplicates: true, count: 'exact' });
    if (me) throw new Error('antiloss_msg_failed: ' + me.message);   // errore DB -> transient: mail non persa, ripresa al giro dopo
    if (count) await sb.from('cs_events').insert({ conversation_id: cid, azione: 'parse_failed', chi: 'cs-sync', dettaglio: { message_id: messageId, ...detail } });
  };

  // 'done' = record avanzabile (ingerito / dup benigno / rimosso da Gmail / parse_failed gestito);
  // 'transient' = errore recuperabile (5xx/429/rete/DB) -> NON avanzare il cursore, si riprova.
  const processMessage = async (id: string, threadId: string): Promise<'done' | 'transient' | 'scavalca'> => {
    // v35: il messaggio si segna PRIMA del fetch e del parse: se il worker muore qui dentro, il giro dopo lo sa
    if (daScavalcarePrimaDiProvare(stallo, id)) return 'scavalca';
    await segnaCorrente(id, threadId, 'in');
    let mg: { ok: boolean; status: number; j: Record<string, unknown> };
    try { mg = await gGet(`/messages/${id}?format=full`, token); } catch (e) { lastErr = 'gmail_fetch: ' + errText(e); return 'transient'; }
    if (mg.status === 404) return 'done';   // messaggio rimosso da Gmail: niente da ingerire
    if (!mg.ok) { lastErr = gmailErr(mg); return 'transient'; }   // 5xx/429/...: riprova al giro dopo (cursore fermo); alla soglia la cintura scavalca
    const p = safeParse(mg.j as GMsg);
    if (!p) { parseFailed++; try { await antiLoss(threadId, id, {}); return 'done'; } catch (e) { lastErr = 'antiloss: ' + errText(e); return 'transient'; } }
    try {
      const convId = await ensureConv(threadId, p.cl, { sentAt: p.sentAt, subject: p.subject, snippet: p.snippet, order: p.order, lingua: p.lingua }, { id, nuovaSubmission: p.nuovaSubmission });
      const { error: me, count } = await sb.from('cs_messages').upsert(sanitizeRow({
        gmail_message_id: id, conversation_id: convId, direction: 'in',
        from_email: p.from.email || null, to_email: p.to.email || null, sent_at: p.sentAt, body_text: p.bodyText || null, form_fields: p.formFields,
        body_clean: stripQuoted(p.bodyText, p.cl.canale), reply_to: p.replyTo,
      }), { onConflict: 'gmail_message_id', ignoreDuplicates: true, count: 'exact' });
      if (me) { lastErr = 'db_upsert_in: ' + String(me.message ?? '').slice(0, 250); return 'transient'; }
      if (count) {
        newMsg += count;
        await sb.from('cs_events').insert({ conversation_id: convId, azione: 'ingest', chi: 'cs-sync', dettaglio: { canale: p.cl.canale, message_id: id, ...(p.cl.spam ? { spam: true, spam_reasons: p.cl.spamReasons } : {}) } });
        // v9: il cliente ha replicato a una conversazione chiusa DALL'AUTOMATISMO -> si riapre
        // (setStatoAuto la lascia intatta se e' stata chiusa a mano: la mano umana vince)
        // v34 (fix 2, CASI_APERTI n.22, gated cs_reopen_skip_closure default OFF): se il nuovo
        // messaggio e' una pura CHIUSURA ("grazie mille!"), NON riaprire: e' il falso positivo n.1
        // sui clienti veri (misurato 14-09: 0 falsi positivi sul backlog aperto).
        if (flags.cs_reopen_skip_closure === 'true' && isClosure(stripQuoted(p.bodyText, p.cl.canale) || p.bodyText)) {
          await sb.from('cs_events').insert({ conversation_id: convId, azione: 'reopen_skipped_closure', chi: 'cs-sync', dettaglio: { message_id: id } });
        } else {
          await setStatoAuto(convId, 'da_fare', 'nuovo messaggio del cliente dopo la risposta');
        }
        // v6: su un NUOVO messaggio cliente di una conversazione gia' classificata, la regola
        // sollecito va rivalutata subito (senza AI, senza toccare categoria)
        await recomputeUrgency(convId);
      }
      if (p.stampoIgnoto) { stampoIgnoto++; lingueIgnote.add(p.lingua); }
      counts[p.cl.canale]++; processed++;
      return 'done';
    } catch (e) { lastErr = 'in: ' + errText(e); return 'transient'; }   // errore DB recuperabile: cursore fermo, si riprova
  };

  // v18: la cintura. Un fallimento 'transient' passa da qui: conta i giri consecutivi fermi sullo
  // stesso messaggio, logga l'errore vero alla PRIMA occorrenza (un evento per stallo, non uno ogni
  // due minuti), e alla soglia scavalca con placeholder. Ritorna true se il record puo' avanzare.
  let stallo: Stallo | null = leggiStallo(flags.cs_stall_msg);
  let stalloCorrente: Stallo | null = null;
  const convDi = async (threadId: string) => (await sb.from('cs_conversations').select('id').eq('gmail_thread_id', threadId).maybeSingle()).data?.id ?? null;
  const segnaStallo = async (s: Stallo, id: string, threadId: string, dir: 'in' | 'out') => {
    stallo = s; stalloCorrente = s;
    await sb.from('app_flags').upsert({ key: 'cs_stall_msg', value: JSON.stringify(s) }, { onConflict: 'key' });
    if (s.n === 1) {
      await sb.from('cs_events').insert({ conversation_id: await convDi(threadId), azione: 'ingest_error', chi: 'cs-sync', dettaglio: { message_id: id, thread_id: threadId, direction: dir, errore: s.err, tentativo: s.n } });
    }
  };
  // Soglia superata: non e' un hiccup. Regola anti-perdita: la posta in ingresso compare comunque
  // come conversazione parse_failed (id Gmail conservato, si apre da Gmail); un out non crea mai
  // una scheda, quindi li' si logga e basta. Se il DB non risponde nemmeno qui, resta transitorio.
  const scavalcaStallo = async (id: string, threadId: string, dir: 'in' | 'out'): Promise<boolean> => {
    const s = (stallo as Stallo | null) ?? contaStallo(null, { id, thread: threadId, dir, err: lastErr }, new Date().toISOString());
    // v35 (Gate 2): un messaggio gia' entrato non prende il segnaposto, che segnerebbe parse_failed una
    // conversazione buona. Con la lettura fallita si resta sulla regola anti-perdita della v18.
    let giaEntrato = false;
    if (dir === 'in') {
      const { data: gia, error: giaErr } = await retryOnce(() => sb.from('cs_messages').select('id').eq('gmail_message_id', id).limit(1));
      giaEntrato = !giaErr && (gia ?? []).length > 0;
      if (!giaEntrato) {
        try { await antiLoss(threadId, id, { motivo: 'stallo', errore: s.err, tentativi: s.n }); }
        catch (e) { lastErr = 'antiloss: ' + errText(e); stalloCorrente = { ...s, err: lastErr.slice(0, 300) }; return false; }
      }
    }
    await sb.from('cs_events').insert({ conversation_id: await convDi(threadId), azione: 'ingest_failed', chi: 'cs-sync', dettaglio: { message_id: id, thread_id: threadId, direction: dir, errore: s.err, tentativi: s.n, primo_fallimento: s.first_at, scavalcato: true, ...(giaEntrato ? { gia_entrato: true } : {}) } });
    await sb.from('app_flags').delete().eq('key', 'cs_stall_msg');
    stallo = null; stalloCorrente = null; scavalcati++;
    return true;
  };
  const cinturaStallo = async (id: string, threadId: string, dir: 'in' | 'out'): Promise<boolean> => {
    const s = contaStallo(stallo, { id, thread: threadId, dir, err: lastErr }, new Date().toISOString());
    await segnaStallo(s, id, threadId, dir);
    if (!stalloDaScavalcare(s)) return false;
    return await scavalcaStallo(id, threadId, dir);
  };
  // v35: 'done' avanza; 'transient' passa dalla cintura; 'scavalca' = soglia gia' raggiunta da giri morti.
  const dopoEsito = async (e: 'done' | 'transient' | 'scavalca', id: string, threadId: string, dir: 'in' | 'out'): Promise<boolean> =>
    e === 'done' ? true : e === 'scavalca' ? await scavalcaStallo(id, threadId, dir) : await cinturaStallo(id, threadId, dir);

  // v35: il segnaposto del messaggio in lavorazione (vedi PURE:cs-stallo). Una scrittura per messaggio che
  // arriva al lavoro pesante, e nella STESSA scrittura il cursore avanza all'ultimo record finito: se il worker
  // muore, il giro dopo riparte dal messaggio sospetto con tutto il budget di CPU, invece di rifare il pezzo gia'
  // fatto e morire di nuovo piu' o meno nello stesso punto (Gate 2: la colpa finirebbe sul messaggio sbagliato).
  // Si cancella a fine giro, solo se e' ancora il proprio (un giro sovrapposto puo' averlo riscritto).
  let correnteValore: string | null = null;
  const segnaCorrente = async (id: string, threadId: string, dir: 'in' | 'out') => {
    const v = JSON.stringify({ id, thread: threadId, dir, at: new Date().toISOString() });
    const { error } = await sb.from('app_flags').upsert([{ key: 'cs_ingest_corrente', value: v }, { key: 'cs_last_history_id', value: safeHid }], { onConflict: 'key' });
    if (!error) correnteValore = v;   // a scrittura fallita resta il valore di prima, che chiudiCorrente non deve cercare
  };
  const chiudiCorrente = async () => {
    if (correnteValore === null) return;
    await sb.from('app_flags').delete().eq('key', 'cs_ingest_corrente').eq('value', correnteValore);
    correnteValore = null;
  };
  // Il giro precedente e' morto su un messaggio? Conta come un fallimento PRIMA di qualunque lavoro pesante. Un
  // segnaposto fresco (meno di 90 s) e' di un giro ancora vivo: questo giro esce senza toccarlo (niente giri
  // sovrapposti, e un giro morto tardi si giudica al passaggio dopo, non si sovrascrive). Il segnaposto vecchio si
  // PRENDE con una delete condizionata al suo valore: se due giri lo trovano insieme, lo conta uno solo.
  let interrotto = false;
  const corr = leggiCorrente(flags.cs_ingest_corrente);
  if (corr && !giroInterrotto(corr, Date.now())) return json({ ok: true, skipped: 'giro precedente ancora in corso', message_id: corr.id });
  if (corr) {
    const { count: preso } = await sb.from('app_flags').delete({ count: 'exact' }).eq('key', 'cs_ingest_corrente').eq('value', flags.cs_ingest_corrente);
    if (!preso) return json({ ok: true, skipped: 'segnaposto preso da un altro giro' });
    const s = contaStallo(stallo, { id: corr.id, thread: corr.thread, dir: corr.dir, err: ERR_INTERROTTO }, new Date().toISOString());
    interrotto = true;
    await segnaStallo(s, corr.id, corr.thread, corr.dir);
    // Salute subito solo dal secondo giro morto sullo stesso messaggio (error). Al primo la riga resta com'era:
    // se i giri continuano a morire su messaggi diversi invecchia, e push-eventi avvisa "posta ferma" a 15 minuti.
    if (s.n >= 2) await writeHealth(s.n, `giro precedente interrotto sul messaggio ${s.id} (${s.dir}), tentativo ${s.n} di ${STALL_SKIP_AFTER} (dal ${s.first_at}): ${s.err}`.slice(0, 400), severitaInterruzione(s, Date.now()));
  }

  let tip = startId, safeHid = startId;
  let pageToken: string | undefined; let pages = 0; let stopped = false;
  do {
    const q = `/history?startHistoryId=${encodeURIComponent(startId)}&historyTypes=messageAdded` + (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '');
    // v35 (Gate 2): un errore di rete qui lanciava fuori dal giro e lasciava il segnaposto dell'ultimo messaggio
    // riuscito, contato poi come giro morto. Ora e' un errore di lista come gli altri (ramo !h.ok).
    let h: { ok: boolean; status: number; j: Record<string, unknown> };
    try { h = await gGet(q, token); } catch { h = { ok: false, status: 0, j: {} }; }
    if (h.status === 404) {   // historyId scaduto -> re-seed, mai perdere il giro
      await chiudiCorrente();
      const prof = await gGet('/profile', token);
      const hid = String((prof.j as { historyId?: string }).historyId ?? '');
      await sb.from('app_flags').upsert({ key: 'cs_last_history_id', value: hid }, { onConflict: 'key' });
      await writeHealth(1, 're-seed: historyId scaduto', 'warn');
      return json({ ok: true, reseeded: true, historyId: hid });
    }
    if (!h.ok) {   // errore lista: NON scavalcare, avanza solo fino all'ultimo record sicuro
      await chiudiCorrente();
      await sb.from('app_flags').upsert({ key: 'cs_last_history_id', value: safeHid }, { onConflict: 'key' });
      await writeHealth(1, 'gmail_history ' + h.status, h.status === 0 ? 'warn' : 'error');   // 0 = rete (v35): un hiccup singolo non e' una push
      return json({ ok: false, error: 'gmail_history ' + h.status, advanced: safeHid !== startId });
    }
    tip = String(h.j.historyId ?? tip);
    for (const rec of (h.j.history as { id?: string; messagesAdded?: { message: { id: string; threadId: string; labelIds?: string[] } }[] }[]) ?? []) {
      let recOk = true;
      for (const ma of rec.messagesAdded ?? []) {
        const lbl = ma.message.labelIds ?? [];
        if (lbl.includes('DRAFT') || lbl.includes('TRASH')) continue;
        // v6: la posta INVIATA non si scarta piu': entra come 'out' sui soli thread gia' tracciati
        if (lbl.includes('SENT')) {
          if (!(await dopoEsito(await processOutbound(ma.message.id, ma.message.threadId), ma.message.id, ma.message.threadId, 'out'))) { recOk = false; break; }
          continue;
        }
        if (!(await dopoEsito(await processMessage(ma.message.id, ma.message.threadId), ma.message.id, ma.message.threadId, 'in'))) { recOk = false; break; }
      }
      if (!recOk) { stopped = true; break; }   // non superare un record con un fallimento transitorio
      if (rec.id) safeHid = String(rec.id);     // record intero processato -> cursore sicuro avanza
    }
    if (stopped) break;
    pageToken = h.j.nextPageToken as string | undefined;
    pages++;
  } while (pageToken && pages < MAX_PAGES && processed < MAX_MSGS_PER_POLL);

  // Avanza al tip SOLO se abbiamo drenato tutte le pagine senza fermarci; altrimenti all'ultimo record
  // interamente processato (il backlog residuo si drena ai giri successivi, nessun messaggio scavalcato).
  const drained = !pageToken && !stopped;
  const newHistoryId = drained ? tip : safeHid;
  await sb.from('app_flags').upsert({ key: 'cs_last_history_id', value: newHistoryId }, { onConflict: 'key' });
  await chiudiCorrente();   // v35: giro arrivato in fondo, nessun messaggio e' rimasto a meta'
  // un giro fermato da un errore ricorrente su un messaggio SENZA alcun avanzamento = potenziale stallo:
  // NON scriverlo verde (un singolo hiccup transitorio si autorisolve e torna 'ok' al giro dopo).
  const stalled = stopped && processed === 0;
  // v18: un giro passato senza fermarsi mentre in app_flags c'era uno stallo = era un hiccup vero e
  // si e' risolto da solo: il contatore si azzera, cosi' un futuro stallo sullo stesso id riparte da 1.
  if (!stopped && stallo) { await sb.from('app_flags').delete().eq('key', 'cs_stall_msg'); stallo = null; }
  const s = stalloCorrente as Stallo | null;   // il narrowing di TS non vede le assegnazioni dentro cinturaStallo
  const labelStallo = s
    ? `giro fermato sul messaggio ${s.id} (${s.dir}), tentativo ${s.n} di ${STALL_SKIP_AFTER} (dal ${s.first_at}): ${s.err || lastErr || 'errore non catturato'}`
    : `giro fermato su un messaggio, nessun avanzamento (si riprova): ${lastErr || 'errore non catturato'}`;
  const parti: string[] = [];
  if (parseFailed) parti.push(`${parseFailed} non interpretati`);
  if (scavalcati) parti.push(`${scavalcati} scavalcati dalla cintura anti-stallo (conversazione parse_failed + evento ingest_failed)`);
  await writeHealth(
    stalled ? (s?.n ?? 1) : parseFailed + scavalcati,
    (stalled ? labelStallo : (parti.length ? `giro ok, ${parti.join(', ')}` : 'giro ok')).slice(0, 400),
    stalled ? (s ? (interrotto ? severitaInterruzione(s, Date.now()) : stalloSeverity(s, Date.now())) : 'warn') : (parseFailed || scavalcati ? 'warn' : 'ok'),
  );
  await writeStampoIgnoto(stampoIgnoto, [...lingueIgnote]);

  return json({ ok: true, processed, new_conversations: newConv, new_messages: newMsg, out_messages: outMsg, counts, parse_failed: parseFailed, stampo_ignoto: stampoIgnoto, scavalcati, historyId: newHistoryId, backlog: !drained, stalled, ...(s ? { stallo: { message_id: s.id, direction: s.dir, tentativo: s.n, primo_fallimento: s.first_at, errore: s.err } } : {}) });
});
