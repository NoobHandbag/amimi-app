// lead-outreach v1 (2026-09-22, missione M2 "Negozi B2B": bozze AI + invio dall'app).
// Modulo lead_* (Regola Ferrea 19): edge NUOVA, non un innesto in cs-assist/cs-send (vive, non si toccano).
// Riusa i loro SCHEMI, non il loro codice: Gemini in JSON mode come cs-assist (MAI thinkingConfig, tetto
// token alto: i token di ragionamento contano dentro maxOutputTokens), Gmail API da info@amimi.it col
// service account di cs-send (app_flags.cs_gmail_sa_key, domain-wide delegation con gmail.send).
// v10 (2026-10-15, caso Glitter): azione `aggancia`. Un tocco registrato a mano ("Segna come inviata") non ha thread,
// e il giro automatico legge solo i thread dei tocchi inviati: le risposte del negozio restavano fuori dalla timeline.
// L'azione aggancia il tocco al messaggio partito da Gmail, dopo averlo verificato su Gmail (sola lettura).
// v11 (2026-10-15, blocco A del cruscotto B2B): ogni messaggio del negozio in timeline. Il giro legge i thread di TUTTI i
// tocchi con thread (A1) e cerca per mittente le email e i moduli dei negozi gia' in lavorazione arrivati fuori da quei thread
// (A2); azione `cerca_inviate` per scegliere in app l'email da agganciare a un "Segna come inviata" (A3).
// v12 (2026-10-15, blocco B): azione `rispondi`, la risposta scritta da una persona a un negozio che ci ha scritto, nel
// thread giusto, fuori dal tetto e senza numero di tocco. Il tetto di `send` conta solo le email della sequenza.
// v13 (2026-10-15, blocco C, migr 0158): i messaggi di Assistenza che possono essere un negozio (vista v_lead_inbound) si
// collegano, creano un negozio o escono dalla lista; "Nuovo negozio" a mano per Instagram, telefono, visita e fiera.
// v14 (2026-10-15, gate Fable, migr 0159): opt-out automatico solo negli stadi a freddo, newsletter come risposte
// automatiche, ricerca per mittente che fallisce senza buttare via i thread, rotazione oltre i tetti, fiera e passaparola
// non contano come un contatto del negozio.
// v15 (2026-10-15, Dan: "fallo molto piu' simile ad Assistenza", migr 0160): azioni `proponi_risposta` e `rifinisci`. La
// proposta di risposta legge la CONVERSAZIONE col negozio (lead_touches) come cs-assist legge il thread del cliente; prima
// la sola bozza AI era quella della sequenza a freddo, che non vede i messaggi. `rispondi` accetta il `draft_id` della
// proposta (claim con UPDATE della riga). Flag dedicato lead_risposta_ai_enabled: spegnerlo non ferma gli invii.
// v19 (2026-11-24, Giovanni e Dan: "voi" in tutta la sequenza, migr 0208): la presentazione del tocco 1 e' quella che
// Giovanni scrive a mano; registro "voi" (al team del negozio), riga di opt-out al plurale, un breve paragrafo personale
// (2-3 frasi) invece di una frase; avvisiContenuto segnala anche cotone o tessuto legati a Milano.
// v21 (2026-12-07, CASI_APERTI 24): la regola 4 del prompt nomina la line sheet 2026 (pagina amimi-trade dal 20-11)
// invece della v7 del 02-10 (migr 0149); nessun'altra modifica.
// v20 (2026-11-24, Dan: "togli l'ultima riga come ha fatto lui, ignora la privacy", migr 0209): niente riga di opt-out
// nelle email della sequenza (template, prompt, completaTesto) e l'invio non la chiede piu'. Il "no grazie" di un negozio
// resta un opt-out riconosciuto dal giro; la chiusura del tocco 4 resta nel testo.
// v16 (2026-11-19, Giovanni, migr 0198): il destinatario di ripiego della bozza e' `email_sito` di v_lead_dossier, la
// prima email del sito che vale come email del negozio (lead_email_utile: niente PEC, segnaposto, indirizzi di terzi);
// prima era site_meta.emails[0], che su 5 negozi era una PEC.
// v9 (2026-10-12): la risposta di un negozio con DMARC rigido arriva dal gruppo wholesale@ con il From riscritto;
// si legge l'autore da X-Original-From / Reply-To (mittenteVero) invece di scartarla come posta nostra. CASI_APERTI 29.
// v8 (2026-10-08): azione `prova`. L'invio vero rifiuta i destinatari @amimi.it, quindi una prova mandata a info@
// tornava 422 e non partiva; la prova manda il testo del compositore alla casella di chi e' loggato, senza toccare
// bozza, tocchi ne' tetto. A capo e caratteri di controllo dell'oggetto diventano uno spazio (bozza, prova, invio).
// v7 (2026-10-03, migr 0149): listino e condizioni sono pubblici sulla line sheet (owner 03-10); la regola 4 del prompt
// non dice piu' "non ancora decise" ma "rimanda al link, non riscrivere il listino"; gli avvisi restano, col testo nuovo.
// v5 (2026-10-03): il From e' wholesale@amimi.it, alias "Invia messaggio come" della casella info@
// (Google Group che inoltra a info@). Se l'alias non risulta verificato si ripiega su info@ con un avviso.
//
// Azioni:
//   draft  (JWT @amimi.it) bozza della email di un tocco della sequenza per UN negozio -> lead_drafts 'proposta'.
//          I FATTI li recupera il CODICE (dossier, sequenza approvata, lead_knowledge, firma, link line sheet):
//          il modello scrive solo da quel blocco e mette [DA VERIFICARE: ...] dove manca qualcosa.
//   send   (JWT @amimi.it) invia il testo RIVISTO dalla persona (fa fede il box, non la bozza) e registra il
//          tocco in lead_touches. Revisione umana obbligatoria per costruzione: l'invio parte solo da un click
//          sulla bozza, e ogni segnaposto fra parentesi quadre rimasto nel testo lo BLOCCA.
//   sblocca (JWT @amimi.it) bozza rimasta in_invio da >10 min (esito incerto) -> errore, dopo controllo di Posta inviata.
//   diag   (JWT @amimi.it) stato dei flag e del service account, senza segreti ne' PII.
//   scarta (JWT @amimi.it) v6: una bozza non ancora partita passa a 'scartata' (il cron non la riscrive).
//   prova  (JWT @amimi.it) v8: il testo del compositore, con "[PROVA]" nell'oggetto, alla casella di chi e' loggato
//          (l'email del JWT: il destinatario non arriva mai dal client). Nessuna lettura ne' scrittura sui dati lead_*.
//   aggancia (JWT @amimi.it, oppure la chiave service_role di un operatore con `chi`) v10: `touch_id` di un tocco email
//          in uscita senza thread + `gmail_message_id` del messaggio partito. Il messaggio deve essere in info@, SENT,
//          da @amimi.it, a un contatto del negozio, entro 7 giorni dal tocco (blocco PURE:lead-aggancio). Scrive SOLO
//          gmail_message_id e gmail_thread_id di quel tocco (UPDATE condizionato al thread vuoto); nessuna email parte.
//          Le risposte del thread le scrive il giro successivo del cron.
//   cerca_inviate (JWT @amimi.it) v11: `touch_id` di un tocco email in uscita senza thread -> i messaggi di Posta inviata
//          di info@ agli indirizzi del negozio, entro 3 giorni, che aggancia accetterebbe (oggetto, data, destinatari).
//          Sola lettura; la scelta la fa la persona, poi aggancia.
//   rispondi (JWT @amimi.it) v12: `{account_id, to, oggetto, testo, send_key}` a un negozio che ci ha scritto; destinatario
//          fra gli indirizzi del negozio; claim con l'insert della riga gia' in invio (send_key UNIQUE). v15: con il
//          `draft_id` di una proposta il claim e' l'UPDATE di quella riga ('proposta' o 'errore' -> 'in_invio'); fa fede il
//          testo del box. A zero righe risponde 404/422/409 con un `codice` stabile (il web decide su quello), mai l'insert.
//   proponi_risposta (JWT @amimi.it, flag lead_risposta_ai_enabled) v15: `{account_id}` di un negozio che ci ha scritto ->
//          1-3 risposte alternative (titolo dell'esito + testo) dalla conversazione, dal dossier, dalle note del team e dalla
//          line sheet; numeri, date e link fuori dai fatti segnalati dal linter. Salva una riga 'proposta' in lead_drafts
//          (sequenza_tocco null); non spedisce e non scrive tocchi.
//   rifinisci (JWT @amimi.it, flag lead_risposta_ai_enabled) v15: `{account_id, testo, istruzione, modo}` -> il testo
//          riscritto con l'istruzione della persona (risposta o sequenza a freddo), linter rifatto. Non scrive nulla.
//   inbound_collega / inbound_crea / inbound_scarta (JWT @amimi.it) v13: una conversazione di Assistenza (letta, mai scritta)
//          portata su un negozio esistente o nuovo, o segnata "non e' un negozio" in lead_inbound_esiti.
//   nuovo_negozio (JWT @amimi.it) v13: negozio nuovo a mano con il suo primo tocco in entrata; mai un doppione silenzioso
//          (email, Instagram, sito o nome+citta': risponde 409 con i candidati, `forza` dopo che la persona li ha visti).
//   cron  (senza JWT, come gli altri cron; migr 0148) v6, Blocco 2. NO-OP finche' app_flags.lead_enabled non e' 'true'.
//          1) RISPOSTE: per ogni thread Gmail di un tocco con thread (v11: anche i tocchi in entrata), i messaggi non nostri e non ancora in
//             lead_touches entrano come tocco 'in' (upsert ignoreDuplicates su gmail_message_id). Una risposta vera
//             porta il negozio a "risposto" e ferma la sequenza; "no grazie" = opt-out; bounce e risposte automatiche
//             sono riconosciuti dal CODICE (blocco PURE:lead-inbound), mai dal modello.
//          1b) v11, PER MITTENTE: query Gmail sugli indirizzi dei negozi in lavorazione (stadio diverso da da_contattare o
//             entrati da cs_inbound), ultimi 3 giorni: un'email nuova del negozio entra nel suo thread, il modulo del sito
//             (mailer@shopify.com con il Reply-To del negozio) entra come tocco 'altro' senza thread. Un indirizzo che sta su
//             piu' negozi non si attribuisce (lo collega una persona).
//          2) FOLLOW-UP: negozio "contattato" con la prossima azione scaduta e nessuna risposta -> bozza AI del tocco
//             N+1 in lead_drafts ('proposta', origine 'auto'). L'INVIO RESTA UN CLICK UMANO: il cron non spedisce mai.
//          Se la lettura delle risposte fallisce, il giro NON propone follow-up (non sa chi ha risposto).
//          Tetti per giro (Regola 20c): MAX_THREAD thread letti, MAX_IN risposte scritte, MAX_BOZZE bozze.
//          Risponde solo con conteggi: nessun dato di terzi a chi chiama senza JWT.
//
// Idempotenza (Regola Ferrea 20): claim atomico sulla riga della bozza (UPDATE ... WHERE stato IN (...)), poi
// vincoli a DB della migr 0139: send_key UNIQUE e UN tocco per (negozio, numero di tocco) fra le bozze in
// invio o inviate. Il tocco in lead_touches entra con upsert ignoreDuplicates su gmail_message_id (UNIQUE).
// Ogni lettura che decide COSA si scrive destruttura `error` e si ferma; nessuna scrittura viene ritentata.
// Rollback: app_flags.lead_outreach_ai_enabled = false.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { pinServizioOk } from '../_shared/accesso.ts';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// una lettura idempotente puo' ritentare UNA volta (504 di PostgREST nei primi secondi del minuto); le scritture mai
const retryOnce = async <T extends { error: unknown }>(fn: () => PromiseLike<T>): Promise<T> => {
  const r = await fn();
  if (!r.error) return r;
  await sleep(1500);
  return await fn();
};

const GMAIL_USER = 'info@amimi.it';        // casella impersonata: Posta inviata e thread vivono qui
const FROM_ALIAS = 'wholesale@amimi.it';   // mittente mostrato al negozio (alias sendAs di GMAIL_USER)
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE_SEND = 'https://www.googleapis.com/auth/gmail.send';
const SCOPE_READ = 'https://www.googleapis.com/auth/gmail.readonly';   // solo per leggere Message-ID/References del tocco precedente
const MODEL = 'gemini-flash-latest';
const MAX_TOKENS = 8000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FLAG_KEYS = ['lead_enabled', 'lead_outreach_ai_enabled', 'lead_risposta_ai_enabled', 'lead_linesheet_url', 'lead_firma', 'lead_tetto_giornaliero', 'gemini_api_key', 'cs_gmail_sa_key'];
// tetti del giro automatico (Regola 20c)
const MAX_THREAD = 150;        // thread Gmail letti per giro
const MAX_IN = 25;             // risposte scritte per giro
const MAX_BOZZE = 3;           // bozze di follow-up per giro (una chiamata Gemini ciascuna)
const MAX_PROPOSTE_GIORNO = 10; // v15: proposte di risposta per negozio e giorno (Regola 20c: ogni click e' una chiamata al modello e una riga)
const MAX_CAND = 30;           // negozi esaminati per i follow-up
const FINESTRA_GG = 120;       // si guardano i thread dei tocchi (in e out, v11) degli ultimi N giorni
const BUDGET_MS = 90_000;      // oltre, il giro si ferma e riprende al prossimo
// v11, ricerca per mittente (blocco A2)
const FINESTRA_MITT_GG = 3;    // messaggi degli ultimi N giorni (il giro passa ogni 30 minuti: tre giorni coprono i giri saltati)
const MAX_NEGOZI_MITT = 300;   // negozi in lavorazione di cui si cercano gli indirizzi
const MAX_INDIRIZZI = 200;     // indirizzi cercati per giro
const BLOCCO_QUERY = 15;       // indirizzi per query Gmail
const MAX_MSG_MITT = 60;       // messaggi trovati per mittente e letti per giro

// ==== PURE:lead-inbound BEGIN ====
// Lettura delle risposte, pura e testata in tests/lead_outreach_guardie.mjs. Classifica il CODICE, non il modello.
function indirizzoDi(from: string): string {
  const m = /<([^<>\s]+@[^<>\s]+)>/.exec(from) ?? /([^\s<>"']+@[^\s<>"']+)/.exec(from);
  return (m ? m[1] : '').trim().toLowerCase();
}
// Google Groups (wholesale@) riscrive il From dei mittenti con DMARC rigido con l'indirizzo del gruppo e lascia
// l'autore in X-Original-From / Reply-To. Solo in quel caso si legge l'autore vero; un From @amimi.it qualunque
// altro resta tale (collega, inoltro interno) e viene scartato come prima.
function mittenteVero(from: string, xOriginalFrom: string, replyTo: string): string {
  if (indirizzoDi(from) !== 'wholesale@amimi.it') return from;
  for (const c of [xOriginalFrom, replyTo]) {
    const a = indirizzoDi(c);
    if (a && !a.endsWith('@amimi.it')) return c;
  }
  return from;
}
// toglie il testo citato (la nostra email sotto la risposta): senza, il nostro "mi risponda no grazie" citato
// farebbe scattare un opt-out a ogni risposta
function tagliaCitazione(t: string): string {
  const s = t.replace(/\r\n/g, '\n');
  const tagli = [
    /(^|\n)[ \t]*>/,
    /(^|\n)(Il giorno|Il|On)\b[^\n]{0,240}\n?[^\n]{0,120}(ha scritto|wrote)\s*:/i,
    /(^|\n)-{2,}\s*(Messaggio originale|Original Message|Messaggio inoltrato|Forwarded message)/i,
    /(^|\n)_{5,}/,
    /(^|\n)(Da|From):[^\n]*@[^\n]*\n(Inviato|Sent|Data|Date):/i,
  ];
  let cut = s.length;
  for (const re of tagli) { const m = re.exec(s); if (m && m.index < cut) cut = m.index; }
  return s.slice(0, cut).trim();
}
// 'bounce' | 'risposta_automatica' | 'opt_out' | null (= risposta vera, la gestisce una persona)
function classificaInbound(p: { from: string; subject: string; autoSubmitted: string; testo: string }): string | null {
  const from = indirizzoDi(p.from);
  const sub = p.subject.trim();
  if (/^(mailer-daemon|postmaster)@/.test(from) || /delivery status notification|undeliver|mail delivery (failed|subsystem)|delivery (has )?failed|mancat[oa] (recapito|consegna)|non recapitabil|returned mail|address not found|indirizzo non trovato/i.test(sub)) return 'bounce';
  const auto = p.autoSubmitted.trim().toLowerCase();
  if ((auto && auto !== 'no') || /^(risposta automatica|automatic reply|auto[- ]?reply|autoreply|out of (the )?office|fuori sede|fuori ufficio|assenza)/i.test(sub)) return 'risposta_automatica';
  const pulito = tagliaCitazione(p.testo);
  // opt-out solo se il rifiuto APRE un messaggio breve e senza indirizzi: "Perché no, grazie, passi giovedì" e
  // "non mi scriva qui ma a acquisti@..." restano a una persona. Sbagliare verso l'opt-out chiude un negozio interessato.
  if (pulito.length <= 160 && !pulito.includes('@') && /^[\s\W]*(buongiorno|buonasera|salve|gentile \w+|hello|hi|dear \w+)?[\s\W]*(no,?\s+(grazie|thanks|thank you)|unsubscribe|cancellatemi|rimuovetemi|(per favore|per cortesia|vi prego di|la prego di|please)?\s*(non|do not|don'?t)\s+(ci\s+|mi\s+)?(contatt|scriv|contact|email|write))/i.test(pulito)) return 'opt_out';
  return null;
}
// PostgREST rifiuta il NUL e un surrogato UTF-16 spaiato (CONOSCENZA 13-09): pulizia all'ULTIMO passo, dopo i tagli
function jsonSafe(s: string): string {
  return s.replace(/\u0000/g, '').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
}
// oggi a Roma, YYYY-MM-DD (le scadenze sono date di chi lavora in Italia)
function oggiRoma(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
// il follow-up da proporre, o il motivo per cui NON si propone. `tocchi` = tutti i tocchi del negozio.
function prossimoFollowUp(tocchi: { direzione: string; canale: string; sequenza_tocco: number | null; esito: string | null; at: string; gmail_thread_id?: string | null }[]): { tocco: number; thread: string } | { salta: string } {
  const out = tocchi.filter((t) => t.direzione === 'out' && t.canale === 'email' && t.sequenza_tocco != null);
  if (!out.length) return { salta: 'nessun tocco email registrato' };
  const last = out.reduce((a, b) => (Number(b.sequenza_tocco) > Number(a.sequenza_tocco) ? b : a));
  const n = Number(last.sequenza_tocco);
  if (n >= 4) return { salta: 'sequenza finita' };
  // un tocco registrato a mano ("Segna come inviata") non ha thread: le sue risposte non si possono leggere
  if (!last.gmail_thread_id) return { salta: 'ultimo tocco inviato fuori dall’app: risposte non leggibili' };
  // un bounce immediato porta l'orario di Gmail, che puo' precedere di poco la registrazione del nostro tocco
  const tLast = Date.parse(last.at);
  const dopo = tocchi.filter((t) => t.direzione === 'in' && t.esito !== 'risposta_automatica' && Date.parse(t.at) > tLast - (t.esito === 'bounce' ? 600_000 : 0));
  if (dopo.length) return { salta: dopo.some((t) => t.esito === 'bounce') ? 'email non valida' : 'il negozio ha risposto' };
  return { tocco: n + 1, thread: last.gmail_thread_id };
}
// Gate Fable (15-10, B1): l'opt-out riconosciuto dal codice chiude il negozio da solo SOLO dove chiude una sequenza a
// freddo (da_contattare, contattato, risposto). In uno stadio avanzato ("No grazie, abbiamo gia' ricevuto tutto" di un
// cliente attivo) decide una persona: esito 'opt_out_da_verificare', che il trigger non tratta come opt-out.
function tipoEffettivo(tipo: string | null, st: string | null): string | null {
  if (tipo === 'opt_out' && !(st === 'da_contattare' || st === 'contattato' || st === 'risposto')) return 'opt_out_da_verificare';
  return tipo;
}
// Gate Fable (15-10, B2): newsletter e posta di massa del negozio non sono una risposta. Gli header di lista del NOSTRO
// gruppo wholesale@ non contano: il gruppo li aggiunge a ogni risposta vera che passa da li' (CONOSCENZA 15-10).
function eBulk(h: { listUnsubscribe: string; listId: string; precedence: string }): boolean {
  if (/wholesale\.amimi\.it/i.test(h.listId)) return false;
  return !!h.listUnsubscribe.trim() || !!h.listId.trim() || /\b(bulk|list|junk)\b/i.test(h.precedence);
}
// Gate Fable (15-10, B4): oltre il tetto ogni giro prende la finestra successiva della lista (a rotazione), cosi'
// nessun negozio e nessun indirizzo resta fuori per sempre perche' viene dopo in ordine
function finestraDelGiro<T>(lista: T[], giro: number, max: number): T[] {
  if (lista.length <= max) return lista;
  const ini = (giro * max) % lista.length;
  return [...lista.slice(ini), ...lista.slice(0, ini)].slice(0, max);
}
// Gate Fable (verifica, 15-10): finestre a tasselli per i negozi. Un offset (giro*max) % tot che non avvolge lasciava fuori
// i primi negozi per id per giorni (con 301 negozi il primo entrava una volta ogni 301 giri); cosi' ognuno entra ogni nFin giri
function tasselloDelGiro(tot: number, giro: number, max: number): { off: number; nFin: number } {
  const nFin = Math.max(1, Math.ceil(tot / max));
  return { off: (giro % nFin) * max, nFin };
}
// Gate Fable (verifica, 15-10): il tipo di un messaggio letto da Gmail. Il bounce vince sempre (un DSN puo' portare
// Precedence: bulk); la posta di massa e' "automatica" solo se non risponde a nulla: una newsletter non ha In-Reply-To,
// una risposta vera passata da una lista o da un helpdesk del negozio si'
function tipoRisposta(classe: string | null, bulk: boolean, inReplyTo: string, st: string | null): string | null {
  if (classe === 'bounce') return 'bounce';
  if (bulk && !inReplyTo.trim()) return 'risposta_automatica';
  return tipoEffettivo(classe, st);
}
// v11: i campi del tocco 'in' che dipendono da classificazione e stadio, uguali per ogni via d'ingresso (thread o mittente)
function campiRisposta(tipo: string | null, st: string | null, oggi: string): Record<string, string | null> {
  if (tipo === 'risposta_automatica') return { stage_dopo: st };   // non ferma la sequenza, non tocca la scadenza
  if (tipo === 'opt_out_da_verificare') return { prossima_azione: 'possibile opt-out: leggere il messaggio e decidere', prossima_azione_at: oggi };
  if (tipo === 'bounce') return { stage_dopo: st, prossima_azione: 'email non valida: cercare un altro indirizzo', prossima_azione_at: oggi };
  if (tipo === 'opt_out') return { prossima_azione: 'opt-out: non contattare più' };   // stadio e contatti: trigger
  if (st === 'da_contattare' || st === 'contattato' || st === 'risposto') return { prossima_azione: 'rispondere al negozio', prossima_azione_at: oggi };
  return {};   // stadi avanzati: la prossima azione l'ha decisa una persona, non si sovrascrive
}
// v11 (blocco A2): ricerca per MITTENTE. Una email nuova del negozio (non una risposta nel thread di un nostro invio) o il
// modulo contatti del sito arrivano in info@ fuori dai thread che il giro conosce: si cercano con una query Gmail sugli
// indirizzi dei negozi gia' in lavorazione. L'indirizzo entra nella query solo se e' un'email valida (niente spazi,
// virgolette o parentesi: non puo' cambiare la query).
const INDIRIZZO_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;
// Due query per blocco di indirizzi (Gate 2 del 15-10): le email DAL negozio, e le sole notifiche del modulo che portano
// il suo indirizzo. Una ricerca a testo libero sull'indirizzo pescherebbe anche ordini e altre notifiche: mai attribuite,
// verrebbero rilette a ogni giro per tre giorni e consumerebbero il tetto dei messaggi letti.
function queryMittenti(indirizzi: string[], giorni: number): string[] {
  const ok = indirizzi.filter((a) => INDIRIZZO_RE.test(a));
  if (!ok.length) return [];
  const base = `newer_than:${giorni}d -in:sent -in:drafts`;
  return [
    `${base} {${ok.map((a) => `from:${a}`).join(' ')}}`,
    `${base} from:mailer@shopify.com {subject:"nuovo messaggio cliente" subject:"new customer message"} {${ok.map((a) => `"${a}"`).join(' ')}}`,
  ];
}
// a quale negozio appartiene un messaggio trovato dalla ricerca. Il modulo del sito arriva da mailer@shopify.com con il
// Reply-To del cliente e l'oggetto "Nuovo messaggio cliente" / "New customer message": e' l'unica notifica Shopify accettata.
function attribuisciMessaggio(p: { from: string; xOriginalFrom: string; replyTo: string; subject: string; etichette: string[] }, mappa: Map<string, string[]>): { via: 'mittente' | 'modulo'; account: string; indirizzo: string } | { salta: string } {
  if (p.etichette.includes('SENT') || p.etichette.includes('DRAFT')) return { salta: 'nostro' };
  const da = indirizzoDi(mittenteVero(p.from, p.xOriginalFrom, p.replyTo));
  let via: 'mittente' | 'modulo' = 'mittente';
  let indirizzo = da;
  if (da === 'mailer@shopify.com') {
    if (!/nuovo messaggio cliente|new customer message/i.test(p.subject)) return { salta: 'notifica shopify' };
    via = 'modulo';
    indirizzo = indirizzoDi(p.replyTo);
  }
  if (!indirizzo || indirizzo.endsWith('@amimi.it')) return { salta: 'nostro' };
  const acc = mappa.get(indirizzo) ?? [];
  if (!acc.length) return { salta: 'mittente di nessun negozio' };
  if (acc.length > 1) return { salta: 'indirizzo su piu negozi' };   // lo collega una persona (blocco C)
  return { via, account: acc[0], indirizzo };
}
// v12 (blocco B): "il negozio ci ha scritto" = almeno un tocco in entrata, di qualunque canale, che non sia un bounce, una
// risposta automatica o un opt-out (stessa regola di web/src/lib/leadRegole.ts, provata sugli stessi casi). Solo a chi ci ha
// scritto si "risponde"; per il primo contatto resta la sequenza a freddo, con opt-out, verdetto e tetto.
function ciHaScritto(tocchi: { direzione: string; esito: string | null }[]): boolean {
  return tocchi.some((t) => t.direzione === 'in' && !['bounce', 'risposta_automatica', 'opt_out'].includes(t.esito ?? ''));
}
// dove va la risposta: nel thread dell'ultimo MESSAGGIO del negozio o nostro (un tocco con gmail_message_id). Se quel
// messaggio e' una notifica del modulo (nessun thread) la risposta parte come email nuova: il thread della notifica e'
// di mailer@shopify.com (CONOSCENZA 14-09). Telefonate e "Sposta a" non hanno messaggio e non contano.
function bersaglioRisposta(tocchi: { direzione: string; esito: string | null; at: string; gmail_message_id: string | null; gmail_thread_id: string | null; subject: string | null }[]): { threadId: string; messageId: string; subject: string } | null {
  const msg = tocchi.filter((t) => t.gmail_message_id && t.esito !== 'bounce' && t.esito !== 'risposta_automatica').sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  if (!msg || !msg.gmail_thread_id) return null;
  return { threadId: msg.gmail_thread_id, messageId: String(msg.gmail_message_id), subject: String(msg.subject ?? '') };
}
// v13 (blocco C): i tocchi di una conversazione di Assistenza portata su un negozio, in ordine di tempo. Il modulo del
// sito entra come 'altro' senza thread (il thread e' quello della notifica), l'email del negozio nel thread della
// conversazione, le nostre risposte da Assistenza come tocchi 'out' senza numero di tocco. La prossima azione segue le
// stesse regole del giro (campiRisposta); se l'ultimo messaggio e' nostro, si aspetta la risposta del negozio.
type MsgCs = { gmail_message_id: string | null; direction: string; from_email: string | null; reply_to: string | null; sent_by: string | null; sent_at: string | null; created_at: string; body_clean: string | null; form_fields: unknown };
function righeDaConversazione(msgs: MsgCs[], p: { accountId: string; stage: string | null; oggi: string; promemoria: string; chi: string; thread: string | null; oggetto: string }): Record<string, unknown>[] {
  const ord = msgs.filter((m) => m.gmail_message_id).sort((a, b) => Date.parse(a.sent_at ?? a.created_at) - Date.parse(b.sent_at ?? b.created_at));
  let st = p.stage;
  const righe: Record<string, unknown>[] = [];
  for (const m of ord) {
    const at = new Date(Date.parse(m.sent_at ?? m.created_at)).toISOString();
    const testo = String(m.body_clean ?? '').slice(0, 3800);
    const comuni = { account_id: p.accountId, gmail_message_id: m.gmail_message_id, stage_prima: st, at, esito: null };
    if (m.direction === 'out') {
      righe.push({ ...comuni, canale: 'email', direzione: 'out', gmail_thread_id: p.thread, sequenza_tocco: null, subject: jsonSafe(p.oggetto.slice(0, 300)) || null, body_clean: jsonSafe(testo), chi: String(m.sent_by || p.chi).slice(0, 60) });
      continue;
    }
    const modulo = m.form_fields != null;
    const da0 = indirizzoDi(String((modulo ? m.reply_to : m.from_email) ?? m.from_email ?? ''));
    // Gate Fable (C2): un modulo senza Reply-To porterebbe mailer@shopify.com in prima riga, che poi "Rispondi" accetterebbe
    const da = /@(mailer\.)?shopify\.com$/.test(da0) ? '' : da0;
    // Gate 2 (15-10): un'email importata si classifica come nel giro (risposta automatica, bounce, opt-out); il modulo e'
    // sempre un messaggio vero. Assistenza non salva l'header Auto-Submitted: decidono mittente, oggetto e testo.
    const tipo = modulo ? null : tipoEffettivo(classificaInbound({ from: da, subject: p.oggetto, autoSubmitted: '', testo }), st);
    righe.push({
      // Gate Fable (C4): chi = la persona che collega (il trigger ne fa l'owner se il negozio non ne ha uno), mai 'assistenza'
      ...comuni, direzione: 'in', chi: p.chi.slice(0, 60), esito: tipo,
      canale: modulo ? 'altro' : 'email', gmail_thread_id: modulo ? null : p.thread,
      subject: jsonSafe((modulo ? `Modulo contatti amimi.it: ${p.oggetto}` : p.oggetto).slice(0, 300)) || null,
      body_clean: jsonSafe(`${da}\n${testo}`.slice(0, 4000)),
      ...campiRisposta(tipo, st, p.oggi),
    });
    if (tipo === null && (st === 'da_contattare' || st === 'contattato')) st = 'risposto';
  }
  const ultima = righe[righe.length - 1];
  if (ultima && ultima.direzione === 'out') Object.assign(ultima, { prossima_azione: 'attesa risposta del negozio', prossima_azione_at: p.promemoria });
  return righe;
}
// v13 (blocco C): i dati di un negozio nuovo, dal modulo "Nuovo negozio" o da "Crea negozio" su un messaggio
const TIPI_NEGOZIO = ['boutique', 'concept_store', 'hotel_shop', 'gruppo_multimarca', 'corner_department', 'negozio_regalo', 'online_multibrand'];
function igPulito(s: string): string { return s.trim().replace(/^@/, '').replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/\/.*$/, '').toLowerCase(); }
function dominioDi(s: string): string { return s.trim().toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/^www\./, '').replace(/[/:?#].*$/, ''); }
function bloccantiNegozio(p: { nome: string; citta: string; tipo: string; email: string; ig: string; website: string }): string[] {
  const b: string[] = [];
  if (p.nome.trim().length < 2 || p.nome.length > 120) b.push('nome del negozio mancante o troppo lungo');
  if (p.citta.length > 80) b.push('citta\' troppo lunga');
  if (!TIPI_NEGOZIO.includes(p.tipo)) b.push('tipo di negozio non valido');
  if (p.email && !INDIRIZZO_RE.test(p.email.trim().toLowerCase())) b.push('email non valida');
  if (p.ig && !/^[a-z0-9._]{1,30}$/.test(igPulito(p.ig))) b.push('handle Instagram non valido');
  if (p.website && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(dominioDi(p.website))) b.push('sito non valido');
  return b;
}
// il testo che il cliente ha scritto nel modulo, senza lo stampo di Shopify (marcatori IT e EN di cs-sync v12)
function testoModulo(t: string): string {
  const s = t.replace(/\r\n/g, '\n');
  const ini = /(^|\n)\s*(Corpo|Body)\s*:\s*\n/i.exec(s);
  if (!ini) return s.trim();
  const dopo = s.slice(ini.index + ini[0].length);
  const fine = /(^|\n)\s*(Cliccando Su Invia|By Clicking Submit)/i.exec(dopo);
  return (fine ? dopo.slice(0, fine.index) : dopo).trim();
}
// ==== PURE:lead-inbound END ====

// ==== PURE:lead-guard BEGIN ====
// Regole di invio, pure e testate in tests/lead_outreach_guardie.mjs. Un blocco qui = l'email NON parte.
// Gli account del team: chi entra col JWT e chi non riceve mai un invio vero. Stessa lista di public.email_del_team
// (migr 0161) e di DOMINI_TEAM del web (tests/dominio_team.mjs). Qui dentro perche' il test ritaglia questo blocco.
const EMAIL_TEAM = /@(?:amimi\.it|telaioconsulting\.com)$/;
const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
// v20 (24-11, Dan: "ignora la privacy"): nessuna riga di opt-out obbligatoria ne' aggiunta in fondo alle email
function segnapostoResidui(t: string): string[] {
  const out: string[] = [];
  for (const m of t.matchAll(/\[[^\]\n]{1,200}\]|\{\{[^}\n]{1,60}\}\}/g)) out.push(m[0]);
  return out;
}
// v8: a capo e caratteri di controllo dell'oggetto diventano uno spazio, all'ingresso di bozza, prova e invio. Negli
// header non arrivano comunque nudi (encHdr li codifica in base64): qui si toglie cio' che il campo Oggetto del
// compositore non mostra, cosi' quello che parte e' quello che la persona ha letto.
function pulisciOggetto(s: string): string {
  return s.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
}
// v8: la prova va solo a chi e' loggato e non entra in pipeline. Segnaposto e riga di opt-out NON la bloccano:
// serve a vedere l'email mentre la si sta ancora sistemando.
const PROVA_PREFISSO = '[PROVA] ';
function bloccantiProva(p: { oggetto: string; testo: string }): string[] {
  const b: string[] = [];
  if (!p.oggetto.trim()) b.push('oggetto vuoto');
  if (p.oggetto.length > 200) b.push('oggetto troppo lungo');
  if (!p.testo.trim()) b.push('testo vuoto');
  if (p.testo.length > 6000) b.push('testo troppo lungo');
  return b;
}
// 20-11 (Giovanni): un tocco della sequenza puo' andare a piu' indirizzi dello stesso negozio (es. info@ e buying@),
// separati da virgola nel campo "to"; minuscoli e senza doppioni
const MAX_DESTINATARI = 3;
function destinatari(s: string): string[] {
  return [...new Set(s.split(/[,;\s]+/).map((x) => x.trim().toLowerCase()).filter(Boolean))];
}
function bloccantiInvio(p: { to: string; oggetto: string; testo: string }): string[] {
  const b: string[] = [];
  const tos = destinatari(p.to);
  if (!tos.length || tos.some((x) => !EMAIL_RE.test(x))) b.push('destinatario mancante o non valido');
  else if (tos.length > MAX_DESTINATARI) b.push(`troppi destinatari (massimo ${MAX_DESTINATARI})`);
  else if (tos.some((x) => EMAIL_TEAM.test(x))) b.push('il destinatario e\' un indirizzo del team (@amimi.it o @telaioconsulting.com): l\'invio vero va solo ai negozi (per vedere l\'email usa "Manda una prova a me")');
  if (!p.oggetto.trim()) b.push('oggetto vuoto');
  if (p.oggetto.length > 200) b.push('oggetto troppo lungo');
  if (p.testo.trim().length < 80) b.push('testo troppo corto');
  if (p.testo.length > 6000) b.push('testo troppo lungo');
  const seg = segnapostoResidui(`${p.oggetto}\n${p.testo}`);
  if (seg.length) b.push(`restano ${seg.length} parti da completare fra parentesi: ${seg.slice(0, 3).join(' ')}`);
  return b;
}
// v12 (blocco B): la risposta scritta da una persona a un negozio che ci ha scritto. Niente riga di opt-out obbligatoria
// (decisione owner 15-10: solo per chi non ci ha mai scritto) e nessuna lunghezza minima ("Va bene, a martedi'" e' una
// risposta); restano destinatario valido e non @amimi.it, oggetto, tetti di lunghezza e segnaposto rimasti.
function bloccantiRisposta(p: { to: string; oggetto: string; testo: string }): string[] {
  const b: string[] = [];
  const to = p.to.trim().toLowerCase();
  if (!EMAIL_RE.test(to)) b.push('destinatario mancante o non valido');
  else if (EMAIL_TEAM.test(to)) b.push('il destinatario e\' un indirizzo del team (@amimi.it o @telaioconsulting.com): per vedere l\'email usa "Manda una prova a me"');
  if (!p.oggetto.trim()) b.push('oggetto vuoto');
  if (p.oggetto.length > 200) b.push('oggetto troppo lungo');
  if (!p.testo.trim()) b.push('testo vuoto');
  if (p.testo.length > 6000) b.push('testo troppo lungo');
  const seg = segnapostoResidui(`${p.oggetto}\n${p.testo}`);
  if (seg.length) b.push(`restano ${seg.length} parti da completare fra parentesi: ${seg.slice(0, 3).join(' ')}`);
  return b;
}
// garantisce la firma anche se il modello l'ha dimenticata (mai due volte); v20: niente riga di opt-out
function completaTesto(testo: string, firma: string, _lingua: 'it' | 'en'): string {
  let t = testo.trim();
  const f = firma.trim();
  if (f && !t.includes(f.split('\n')[0].trim())) t += `\n\n${f}`;
  return t;
}
// cotone = produzione India: mai "Italia" ne' "India" associati al cotone (CONOSCENZA sez. 1)
function avvisiContenuto(testo: string): string[] {
  const a: string[] = [];
  const low = testo.toLowerCase();
  if (/\bindia\b/.test(low)) a.push('il testo nomina l\'India: non si dice mai');
  if (/cotone[^.\n]{0,80}(made in italy|in italia|italian)|(made in italy|in italia)[^.\n]{0,80}cotone/.test(low)) a.push('il testo associa il cotone all\'Italia: vale solo per la pelle');
  // v19: "fatte a mano a Milano, in pelle e tessuto" lega anche il cotone a Milano (email del 23-11)
  if (low.split(/[.\n]/).some((s) => /\bmilan[oe]?\b/.test(s) && /cotone|cotton|tessut|fabric/.test(s) && !/showroom/.test(s))) a.push('il testo lega il cotone o il tessuto a Milano: "fatte a Milano" vale solo per la pelle');
  if (/\d+\s?%/.test(testo)) a.push('il testo contiene una percentuale: nelle email non si scrivono sconti ne\' supplementi, si rimanda alla line sheet');
  if (/ordine minimo|minimo d.ordine|conto vendita|consignment|minimum order/.test(low)) a.push('il testo cita minimi d\'ordine o conto vendita: controlla che coincida con la line sheet (primo ordine 12 pezzi e 400 euro netto; il conto vendita non c\'e\' piu\')');
  if (/alleg|attach/.test(low)) a.push('il testo parla di un allegato: l\'email parte senza allegati');
  return a;
}
// mezzanotte di oggi a Roma, in ISO UTC (il tetto e' "al giorno" per chi lavora in Italia, non per UTC)
function inizioGiornoRoma(now = new Date()): string {
  const base = new Date(now.getTime()); base.setUTCSeconds(0, 0);   // i secondi sfalserebbero l'offset di un minuto
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(base).map((x) => [x.type, x.value]));
  const romaComeUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  const offsetMin = Math.round((romaComeUtc - base.getTime()) / 60000);
  return new Date(Date.UTC(+p.year, +p.month - 1, +p.day) - offsetMin * 60000).toISOString();
}
// ==== PURE:lead-guard END ====

// ==== PURE:lead-aggancio BEGIN ====
// v10: regole dell'azione aggancia, pure e testate in tests/lead_outreach_guardie.mjs. Un blocco qui = nessuna scrittura.
const GMAIL_ID_RE = /^[0-9a-f]{12,24}$/i;
const AGGANCIO_FINESTRA_MS = 7 * 864e5;
// tutti gli indirizzi di un header (To e Cc ne portano piu' d'uno: "Nome <a@b.it>, c@d.it")
function indirizziDi(h: string): string[] {
  return [...h.matchAll(/[^\s<>",;:]+@[^\s<>",;:]+\.[a-z]{2,}/gi)].map((m) => m[0].toLowerCase());
}
function bloccantiAggancio(p: { tocco: { direzione: string; canale: string; gmail_message_id: string | null; gmail_thread_id: string | null; at: string }; messaggioId: string; etichette: string[]; from: string; destinatari: string; internalDate: number; indirizziNegozio: string[] }): string[] {
  const b: string[] = [];
  if (p.tocco.direzione !== 'out' || p.tocco.canale !== 'email') b.push('si aggancia solo un tocco email in uscita');
  if (p.tocco.gmail_thread_id || (p.tocco.gmail_message_id && p.tocco.gmail_message_id !== p.messaggioId)) b.push('il tocco e\' gia\' agganciato a un altro messaggio Gmail');
  if (!p.etichette.includes('SENT')) b.push('il messaggio non e\' fra la posta inviata di info@');
  if (!indirizziDi(p.from).some((a) => a.endsWith('@amimi.it'))) b.push('il mittente del messaggio non e\' un indirizzo @amimi.it');
  const negozio = new Set(p.indirizziNegozio.map((x) => x.trim().toLowerCase()).filter(Boolean));
  if (!indirizziDi(p.destinatari).some((a) => negozio.has(a))) b.push('il messaggio non e\' indirizzato a un contatto di questo negozio');
  const dt = Math.abs(p.internalDate - Date.parse(p.tocco.at));
  if (!Number.isFinite(dt) || dt > AGGANCIO_FINESTRA_MS) b.push('messaggio e tocco sono a piu\' di 7 giorni di distanza: e\' davvero quello giusto?');
  return b;
}
// v11 (A3): i messaggi di Posta inviata a uno degli indirizzi del negozio, nei `giorni` attorno all'istante del tocco.
// Solo indirizzi validi entrano nella query; '' se non ce n'e' nessuno.
function queryInviate(indirizzi: string[], istanteMs: number, giorni: number): string {
  const ok = [...new Set(indirizzi.map((a) => a.trim().toLowerCase()).filter((a) => /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(a) && !a.endsWith('@amimi.it')))];
  if (!ok.length || !Number.isFinite(istanteMs)) return '';
  const s = Math.floor(istanteMs / 1000), d = giorni * 86400;
  return `in:sent {${ok.map((a) => `to:${a}`).join(' ')}} after:${s - d} before:${s + d}`;
}
// confronto a tempo costante della chiave dell'operatore (nessun indizio dalla durata del confronto)
function stessaChiave(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
// v18 (20-11, Dan: "perche' dovrebbe farlo a mano?"): un'email partita da Gmail a un negozio in pipeline la registra il
// giro, senza "Segna come inviata" ne' "Collega". Indirizzo -> negozio: un indirizzo di due negozi (sede di un gruppo)
// e' ambiguo e non si usa.
function mappaIndirizzi(righe: { id: string; indirizzi: string[] }[]): Map<string, string | null> {
  const m = new Map<string, string | null>();
  for (const r of righe) {
    for (const a of new Set(r.indirizzi.map((x) => x.trim().toLowerCase()).filter((x) => /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(x) && !x.endsWith('@amimi.it')))) {
      m.set(a, m.has(a) && m.get(a) !== r.id ? null : r.id);
    }
  }
  return m;
}
// cosa fare di un messaggio di Posta inviata: niente se e' gia' un tocco; agganciarlo al tocco registrato a mano (email
// in uscita senza thread, entro 7 giorni, il piu' vicino); altrimenti un tocco nuovo, numerato come la sequenza se il
// negozio non ci ha mai scritto (fino al 4), senza numero se e' una risposta a chi ci ha scritto
function decidiInviata(p: { messaggioId: string; at: number; leadStage: string; tocchi: { id: string; direzione: string; canale: string; esito: string | null; gmail_message_id: string | null; gmail_thread_id: string | null; sequenza_tocco: number | null; at: string }[] }):
  { tipo: 'salta' } | { tipo: 'aggancia'; touchId: string } | { tipo: 'nuovo'; sequenza_tocco: number | null; stage_dopo: string | null } {
  if (p.tocchi.some((t) => t.gmail_message_id === p.messaggioId)) return { tipo: 'salta' };
  const manuali = p.tocchi
    .filter((t) => t.direzione === 'out' && t.canale === 'email' && !t.gmail_thread_id && !t.gmail_message_id && Math.abs(Date.parse(t.at) - p.at) <= AGGANCIO_FINESTRA_MS)
    .sort((a, b) => Math.abs(Date.parse(a.at) - p.at) - Math.abs(Date.parse(b.at) - p.at));
  if (manuali.length) return { tipo: 'aggancia', touchId: manuali[0].id };
  const scritto = p.tocchi.some((t) => t.direzione === 'in' && !['bounce', 'risposta_automatica', 'opt_out'].includes(t.esito ?? ''));
  const usati = p.tocchi.filter((t) => t.direzione === 'out' && t.canale === 'email' && t.sequenza_tocco != null).map((t) => Number(t.sequenza_tocco));
  const prossimo = (usati.length ? Math.max(...usati) : 0) + 1;
  return { tipo: 'nuovo', sequenza_tocco: scritto || prossimo > 4 ? null : prossimo, stage_dopo: p.leadStage === 'da_contattare' ? 'contattato' : null };
}
// ==== PURE:lead-aggancio END ====

// ==== PURE:lead-risposta BEGIN ====
// v15 (2026-10-15, Dan: "fallo molto piu' simile ad Assistenza"): la proposta di risposta nasce dalla CONVERSAZIONE col
// negozio, non dal template della sequenza. Copie DICHIARATE da cs-assist (factKeys e lintDraft -> lintTesto,
// scrubPlaceholders -> scrubSegnaposto, sembraTroncata -> testoTroncato; regole RAMI e FORMATO_EMAIL adattate al B2B):
// le edge non condividono codice (Regola 19). Nessuna dipendenza da altri blocchi: il test lo importa da solo.
type ToccoConv = { at: string; direzione: string; canale: string; esito: string | null; subject: string | null; body_clean: string | null };
const OPT_OUT_RIGA_RE = /no grazie|no thanks|non la contatter[oò]|won'?t contact you|will not contact you/i;
const NOTA_CANALE: Record<string, string> = { telefono: 'telefonata', visita: 'visita', instagram_dm: 'messaggio Instagram' };
// il testo di un tocco come lo legge il modello: senza l'indirizzo che il giro mette in prima riga dei messaggi in entrata,
// e senza la riga di opt-out delle nostre email della sequenza (non e' contenuto)
function corpoTocco(t: ToccoConv): string {
  let b = String(t.body_clean ?? '').replace(/\r\n/g, '\n');
  if (t.direzione === 'in') {
    const righe = b.split('\n');
    if (/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test((righe[0] ?? '').trim())) b = righe.slice(1).join('\n');
  } else b = b.split('\n').filter((l) => !OPT_OUT_RIGA_RE.test(l)).join('\n');
  return b.trim();
}
// la conversazione dal piu' vecchio al piu' recente (ultimi `max` tocchi), senza bounce, risposte automatiche e spostamenti
// di stadio; telefonate, visite e note sono "nota interna" (il negozio non le ha lette). `ultimoNegozio` e' cio' a cui si
// risponde; `corpus` e' il testo intero per il linter (i numeri scritti nella conversazione valgono come fatti).
function threadRisposta(tocchi: ToccoConv[], max = 30): { righe: string[]; ultimoNegozio: string; ultimoAt: string; corpus: string } {
  const utili = tocchi
    .filter((t) => t.esito !== 'bounce' && t.esito !== 'risposta_automatica')
    .filter((t) => !(t.direzione === 'out' && t.canale === 'altro' && /^Spostato a "/.test(String(t.body_clean ?? ''))))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .slice(-max);
  const righe: string[] = [];
  const pezzi: string[] = [];
  let ultimoNegozio = '', ultimoAt = '';
  for (const t of utili) {
    const corpo = corpoTocco(t);
    if (!corpo && !t.subject) continue;
    const nota = NOTA_CANALE[t.canale] ? `, ${NOTA_CANALE[t.canale]} (nota interna)` : t.canale === 'altro' ? (t.direzione === 'in' ? ', modulo del sito' : ', nota interna') : '';
    righe.push(`[${t.at.slice(0, 10)}] ${t.direzione === 'in' ? 'NEGOZIO' : 'NOI'}${nota}${t.subject ? ` | oggetto: ${t.subject.slice(0, 150)}` : ''}\n${corpo.slice(0, 800)}`);
    pezzi.push(`${t.subject ?? ''}\n${corpo.slice(0, 4000)}`);
    // si risponde a un MESSAGGIO del negozio (email o modulo): una telefonata registrata come "Loro -> noi" e' una nota
    if (t.direzione === 'in' && (t.canale === 'email' || t.canale === 'altro')) { ultimoNegozio = corpo.slice(0, 1500); ultimoAt = t.at; }
  }
  return { righe, ultimoNegozio, ultimoAt, corpus: pezzi.join('\n') };
}
// la lingua di chi ci ha scritto per ultimo; senza abbastanza parole, quella del paese del negozio
function linguaRisposta(testo: string, paese: string | null): 'it' | 'en' {
  const t = ` ${testo.toLowerCase()} `;
  const it = (t.match(/\b(il|lo|che|per|non|sono|siamo|grazie|buongiorno|buonasera|ciao|vorrei|negozio|borse|della|nostro|vostro|domani)\b/g) ?? []).length;
  const en = (t.match(/\b(the|and|you|we|our|your|thanks|thank|would|please|hello|hi|shop|store|bags|with|tomorrow)\b/g) ?? []).length;
  if (it + en >= 3) return en > it ? 'en' : 'it';
  return paese && paese !== 'IT' ? 'en' : 'it';
}
// copia di factKeys di cs-assist: date, numeri (formato italiano normalizzato) e domini/URL di un testo
function factKeys(text: string): Set<string> {
  const out = new Set<string>();
  const t = text || '';
  for (const m of t.matchAll(/(\d{4})-(\d{2})-(\d{2})/g)) { out.add('d:' + (+m[3]) + '/' + (+m[2])); out.add('d:' + (+m[3]) + '/' + (+m[2]) + '/' + m[1]); }
  for (const m of t.matchAll(/(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/g)) {
    out.add('d:' + (+m[1]) + '/' + (+m[2]));
    if (m[3]) out.add('d:' + (+m[1]) + '/' + (+m[2]) + '/' + (m[3].length === 2 ? '20' + m[3] : m[3]));
  }
  for (const m of t.matchAll(/\d+(?:[.,]\d+)*/g)) {
    let s = m[0];
    if (s.includes('.') && s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    else if (s.includes(',')) s = s.replace(',', '.');
    const n = parseFloat(s);
    if (Number.isFinite(n)) out.add('n:' + String(n));
  }
  for (const m of t.matchAll(/(?:https?:\/\/)?(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,6})((?:\/[^\s"',;!?)\]]*)?)/gi)) {
    const host = m[1].toLowerCase();
    out.add('u:' + host);
    if (m[2]) out.add('u:' + host + m[2].replace(/[.,;:!?)]+$/, '').toLowerCase());
  }
  return out;
}
// copia di lintDraft di cs-assist: cio' che nella bozza NON sta nei fatti (massimo 8), segnaposto compresi
function lintTesto(testo: string, corpus: Set<string>): string[] {
  const clean = (testo || '').replace(/\[DA VERIFICARE[^\]]*\]/gi, ' ');
  const missing: string[] = [];
  const seen = new Set<string>();
  const flag = (raw: string, key: string) => { if (!corpus.has(key) && !seen.has(raw)) { seen.add(raw); missing.push(raw); } };
  for (const m of clean.matchAll(/(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/g)) flag(m[0], 'd:' + (+m[1]) + '/' + (+m[2]));
  for (const m of clean.matchAll(/(?<![\d/.,])(\d+(?:[.,]\d+)*)(?![\d/])/g)) {
    let s = m[1];
    if (s.includes('.') && s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    else if (s.includes(',')) s = s.replace(',', '.');
    const n = parseFloat(s);
    if (Number.isFinite(n)) flag(m[1], 'n:' + String(n));
  }
  for (const m of clean.matchAll(/(?:https?:\/\/)?(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,6})((?:\/[^\s"',;!?)\]]*)?)/gi)) {
    const host = m[1].toLowerCase();
    const full = 'u:' + host + (m[2] ? m[2].replace(/[.,;:!?)]+$/, '').toLowerCase() : '');
    if (!corpus.has(full) && !corpus.has('u:' + host)) flag(m[0], full);
  }
  for (const m of clean.matchAll(/\[[^\]\n]{1,60}\]/g)) flag(m[0], 'ph:' + m[0]);
  return missing.slice(0, 8);
}
// copia di scrubPlaceholders di cs-assist: ogni [segnaposto] diventa un [DA VERIFICARE: ...], che blocca l'invio
function scrubSegnaposto(t: string): string {
  return (t || '').replace(/\[(?!\s*DA VERIFICARE)([A-Za-z][^\]\n]{0,39})\]/g, (_m, inner: string) => `[DA VERIFICARE: ${inner.trim()}]`);
}
// adattata da sembraTroncata di cs-assist: si guarda il corpo PRIMA della firma (la nostra finisce con la partita IVA)
function testoTroncato(testo: string, firma: string): boolean {
  let s = (testo || '').trim();
  const f = firma.trim();
  if (f && s.endsWith(f)) s = s.slice(0, -f.length).trim();
  if (!s) return true;
  if (/(salut[oi]|regards|a presto|grazie|thanks|cordialmente|best)\s*[,.]?$/i.test(s)) return false;
  return !/[.!?…:;)\]"'»]$/u.test(s);
}
// una risposta a chi ci ha scritto: niente riga di opt-out (decisione owner 15-10), firma identica in fondo, mai due volte
function conFirma(testo: string, firma: string): string {
  let t = testo.split('\n').filter((l) => !OPT_OUT_RIGA_RE.test(l)).join('\n').trim();
  const f = firma.trim();
  if (f && !t.includes(f.split('\n')[0].trim())) t += `\n\n${f}`;
  return t.replace(/\n{3,}/g, '\n\n');
}
// le alternative del modello, tollerando un JSON con testo attorno; scarta quelle vuote, massimo 3
function leggiAlternative(raw: string): { titolo: string; testo: string }[] {
  let j: unknown = null;
  try { j = JSON.parse(raw); } catch { const m = raw.match(/\{[\s\S]*\}/); if (m) { try { j = JSON.parse(m[0]); } catch { j = null; } } }
  const o = (j ?? {}) as { alternative?: unknown; testo?: unknown };
  const lista = Array.isArray(o.alternative) ? o.alternative : o.testo ? [o] : [];
  return lista
    .map((a) => ({ titolo: String((a as { titolo?: unknown }).titolo ?? '').trim().slice(0, 60), testo: String((a as { testo?: unknown }).testo ?? '').replace(/\r\n/g, '\n').trim() }))
    .filter((a) => a.testo.length >= 20)
    .slice(0, 3);
}
type FattiRisposta = { lingua: 'it' | 'en'; firma: string; negozio: Record<string, unknown>; knowledge: { titolo: string; contenuto: string }[]; linesheet: string; righe: string[] };
function blocchiFatti(p: FattiRisposta): string[] {
  return [
    `NEGOZIO:\n${JSON.stringify(p.negozio, null, 1)}`,
    ...(p.knowledge.length ? ['', 'AMIMI (note del team):', ...p.knowledge.map((k) => `- ${k.titolo}: ${k.contenuto}`)] : []),
    '',
    `LINK: line sheet ${p.linesheet || '(non c\'e\': se serve scrivi [DA VERIFICARE: link line sheet])'}`,
    ...(p.righe.length ? ['', 'CONVERSAZIONE (dalla piu\' vecchia alla piu\' recente; le note interne sono appunti nostri, il negozio non le ha lette):', ...p.righe] : []),
  ];
}
const REGOLE_FATTI = [
  'Usa SOLO i fatti dei blocchi NEGOZIO, AMIMI, LINK e CONVERSAZIONE. Nessun numero, prezzo, condizione, data, orario, indirizzo o nome che non sia scritto li\': per cio\' che manca scrivi [DA VERIFICARE: cosa manca]. Puoi riprendere le date e gli orari scritti dal negozio.',
  'Condizioni commerciali: solo quelle scritte nel blocco AMIMI, con gli stessi numeri. Mai sconti, percentuali, margini o credito al negozio; il conto vendita non esiste piu\'. Per catalogo e listino rimanda alla line sheet (link esatto del blocco LINK), senza riscriverla.',
  'Il cotone NON e\' fatto in Italia: "Made in Italy" o "in Italia" solo per la pelle. Non nominare mai l\'India. L\'email parte senza allegati: mai "in allegato".',
  'Niente elenchi puntati, niente punti esclamativi, niente em dash.',
  'FORMATO email: saluto, riga vuota, corpo in uno o piu\' paragrafi separati da una riga vuota, riga vuota, firma. Dentro il JSON la riga vuota si scrive \\n\\n.',
];
function promptRisposta(p: FattiRisposta & { ultimoNegozio: string }): string {
  const io = p.firma.split('\n')[0].split(' - ')[0].trim() || 'Benedetta';
  return [
    `Sei ${io} di Amimì Milano, brand di borse artigianali. Un negozio multimarca ci ha scritto: proponi le RISPOSTE al suo ULTIMO messaggio, tenendo conto di TUTTA la conversazione. Non le invii tu: le rilegge e le manda una persona del team.`,
    `Lingua: ${p.lingua === 'en' ? 'English' : 'italiano'} (quella dell'ultimo messaggio del negozio).`,
    '',
    'REGOLE (vincolanti):',
    '1. Rispondi a cio\' che il negozio ha scritto davvero: domande, richieste, date o orari proposti. Se propone date o orari, la risposta parla di quelli. Non ripresentare il brand se la presentazione c\'e\' gia\' stata nella conversazione.',
    '2. QUANTE ALTERNATIVE: se la risposta giusta dipende da qualcosa che sa solo il team (una data o un orario libero, chi va all\'appuntamento, un prezzo su misura, campioni, tempi di consegna, un\'eccezione), scrivi UNA alternativa per ogni esito possibile, massimo 3, ognuna completa e coerente col SOLO suo esito. Se i fatti decidono da soli, scrivi UNA sola alternativa.',
    '3. TITOLO: ogni alternativa ha un titolo di massimo 5 parole che dichiara l\'esito (esempi: "Confermo domani", "Propongo martedi\'", "Serve una persona").',
    ...REGOLE_FATTI.map((r, i) => `${i + 4}. ${r}`),
    '9. Registro: quello del negozio. Se ci da\' del tu, rispondi col tu; altrimenti col lei. Cordiale e concreto, massimo 120 parole nel corpo.',
    '10. NIENTE riga di opt-out ("no grazie"): e\' una risposta a chi ci ha scritto, non un primo contatto.',
    `11. Chiudi con questa firma, identica:\n${p.firma}`,
    '',
    ...blocchiFatti(p),
    '',
    `ULTIMO MESSAGGIO DEL NEGOZIO (e' a questo che rispondi):\n${p.ultimoNegozio || '(nessun testo: rispondi alla conversazione)'}`,
    '',
    'Rispondi SOLO con JSON: {"alternative":[{"titolo":"...","testo":"..."}]}',
  ].join('\n');
}
function promptRifinisci(p: FattiRisposta & { modo: 'risposta' | 'sequenza'; testo: string; istruzione: string }): string {
  return [
    'Riscrivi questa email di Amimì Milano a un negozio multimarca applicando SOLO l\'istruzione della collega: il resto resta com\'e\'.',
    `Lingua: ${p.lingua === 'en' ? 'English' : 'italiano'}.`,
    '',
    'REGOLE (vincolanti):',
    ...REGOLE_FATTI.map((r, i) => `${i + 1}. ${r}`),
    `6. Firma identica in fondo:\n${p.firma}`,
    p.modo === 'sequenza'
      ? '7. E\' un\'email della sequenza a freddo: se il testo finisce con la riga di opt-out ("no grazie"), lasciala identica come ultima riga.'
      : '7. E\' una risposta a chi ci ha scritto: niente riga di opt-out.',
    '',
    `ISTRUZIONE DELLA COLLEGA: ${p.istruzione}`,
    '',
    `TESTO ATTUALE:\n${p.testo}`,
    '',
    ...blocchiFatti(p),
    '',
    'Rispondi SOLO con JSON: {"alternative":[{"titolo":"Modificata","testo":"..."}]}',
  ].join('\n');
}
// ==== PURE:lead-risposta END ====

type Flags = Record<string, string>;
type Row = Record<string, unknown>;

// v11: indirizzi e stato di un negozio, per aggancia e cerca_inviate (le stesse regole in un posto solo)
// deno-lint-ignore no-explicit-any
async function contattiNegozio(sb: any, accountId: string): Promise<{ errore: string } | { stage: string | null; indirizzi: string[]; chiuso: boolean }> {
  const [{ data: ac, error: acErr }, { data: cts, error: ctErr }] = await Promise.all([
    retryOnce(() => sb.from('lead_accounts').select('email_generica,lead_stage').eq('id', accountId).maybeSingle()),
    retryOnce(() => sb.from('lead_contacts').select('email,opt_out').eq('account_id', accountId).not('email', 'is', null).limit(200)),
  ]);
  if (acErr) return { errore: 'lettura negozio fallita, riprova: ' + acErr.message };
  if (ctErr) return { errore: 'lettura contatti fallita, riprova: ' + ctErr.message };
  const righe = (cts ?? []) as { email: string | null; opt_out: boolean | null }[];
  const stage = (ac?.lead_stage as string | undefined) ?? null;
  return { stage, indirizzi: [String(ac?.email_generica ?? ''), ...righe.map((c) => String(c.email ?? ''))], chiuso: stage === 'opt_out' || stage === 'chiuso_no' || righe.some((c) => c.opt_out) };
}
// v13 (blocco C): negozi gia' esistenti che potrebbero essere lo stesso, per email, Instagram, dominio del sito o
// nome+citta' (la chiave unica della tabella). MAI per il solo nome: due "Glitter" diversi esistono (Trieste e Ceva).
// Letture mirate (.ilike sul valore cercato), mai l'elenco intero (Regola 20b).
const DOMINI_LIBERI = ['gmail.com', 'googlemail.com', 'hotmail.com', 'hotmail.it', 'outlook.com', 'outlook.it', 'live.com', 'live.it', 'yahoo.com', 'yahoo.it', 'icloud.com', 'me.com', 'libero.it', 'virgilio.it', 'alice.it', 'tiscali.it', 'tin.it', 'fastwebnet.it', 'email.it', 'msn.com', 'aol.com', 'pec.it', 'legalmail.it'];
const esc = (s: string) => s.replace(/[\\%_]/g, '\\$&');
// deno-lint-ignore no-explicit-any
async function duplicatiNegozio(sb: any, p: { nome: string; citta: string; email: string; ig: string; website: string }): Promise<{ errore: string } | { duplicati: { id: string; nome: string; citta: string | null; via: string }[] }> {
  const email = p.email.trim().toLowerCase(), ig = igPulito(p.ig), dom = dominioDi(p.website || (email.split('@')[1] ?? ''));
  const letture: [string, PromiseLike<{ data: unknown; error: { message: string } | null }>][] = [];
  if (email) {
    letture.push(['email', retryOnce(() => sb.from('lead_accounts').select('id,nome,citta').ilike('email_generica', esc(email)).limit(10))]);
    letture.push(['contatto', retryOnce(() => sb.from('lead_contacts').select('account_id').ilike('email', esc(email)).limit(10))]);
  }
  if (ig) letture.push(['instagram', retryOnce(() => sb.from('lead_accounts').select('id,nome,citta').ilike('ig_handle', esc(ig)).limit(10))]);
  if (dom && !DOMINI_LIBERI.includes(dom)) letture.push(['sito', retryOnce(() => sb.from('lead_accounts').select('id,nome,citta,website').ilike('website', `%${esc(dom)}%`).limit(20))]);
  letture.push(['nome e citta\'', retryOnce(() => sb.from('lead_accounts').select('id,nome,citta').ilike('nome', esc(p.nome.trim())).ilike('citta', esc(p.citta.trim())).limit(10))]);
  const esiti = await Promise.all(letture.map(([, q]) => q));
  const out = new Map<string, { id: string; nome: string; citta: string | null; via: string }>();
  const idContatti: string[] = [];
  for (const [i, r] of esiti.entries()) {
    if (r.error) return { errore: 'lettura dei negozi esistenti fallita, riprova: ' + r.error.message };
    const via = letture[i][0];
    for (const x of (r.data ?? []) as { id?: string; account_id?: string; nome?: string; citta?: string | null; website?: string | null }[]) {
      if (via === 'contatto') { if (x.account_id) idContatti.push(x.account_id); continue; }
      if (via === 'sito' && dominioDi(String(x.website ?? '')) !== dom) continue;   // l'ilike trova anche "xdom.it": serve il dominio esatto
      if (x.id && !out.has(x.id)) out.set(x.id, { id: x.id, nome: String(x.nome), citta: x.citta ?? null, via });
    }
  }
  const mancanti = idContatti.filter((id) => !out.has(id));
  if (mancanti.length) {
    const { data: ac, error } = await retryOnce(() => sb.from('lead_accounts').select('id,nome,citta').in('id', mancanti));
    if (error) return { errore: 'lettura dei negozi esistenti fallita, riprova: ' + error.message };
    for (const x of (ac ?? []) as { id: string; nome: string; citta: string | null }[]) out.set(x.id, { ...x, via: 'contatto' });
  }
  return { duplicati: [...out.values()] };
}
// v13 (blocco C): porta i messaggi di una conversazione di Assistenza (lettura, cs-* intatte) nella timeline di un negozio,
// aggiunge chi ha scritto ai contatti e registra la decisione. Idempotente: upsert ignoreDuplicates su gmail_message_id,
// contatto gia' presente = niente, decisione con chiave primaria sulla conversazione.
// deno-lint-ignore no-explicit-any
async function portaConversazione(sb: any, p: { convId: string; accountId: string; esito: 'collegato' | 'creato'; chi: string }): Promise<{ errore: string; status: number } | { tocchi: number; contatto: boolean }> {
  const [{ data: conv, error: cvErr }, { data: msgs, error: msErr }, { data: acc, error: acErr }] = await Promise.all([
    retryOnce(() => sb.from('cs_conversations').select('id,gmail_thread_id,subject,customer_email,customer_name').eq('id', p.convId).maybeSingle()),
    retryOnce(() => sb.from('cs_messages').select('gmail_message_id,direction,from_email,reply_to,sent_by,sent_at,created_at,body_clean,form_fields').eq('conversation_id', p.convId).order('created_at').limit(101)),
    retryOnce(() => sb.from('lead_accounts').select('id,lead_stage').eq('id', p.accountId).maybeSingle()),
  ]);
  if (cvErr || msErr || acErr) return { errore: 'lettura fallita, riprova: ' + (cvErr ?? msErr ?? acErr).message, status: 503 };
  if (!conv) return { errore: 'conversazione di Assistenza inesistente', status: 404 };
  if (!acc) return { errore: 'negozio inesistente', status: 404 };
  // Gate 2 (15-10): un negozio chiuso o in opt-out non riceve messaggi nuovi ne' contatti nuovi
  if (p.esito === 'collegato') {
    const ng = await contattiNegozio(sb, p.accountId);
    if ('errore' in ng) return { errore: ng.errore, status: 503 };
    if (ng.chiuso) return { errore: `negozio in opt-out o chiuso (${ng.stage ?? 'stadio n/d'}): non si collega`, status: 409 };
  }
  if ((msgs ?? []).length > 100) return { errore: 'conversazione con piu\' di 100 messaggi: collegala a mano', status: 422 };
  const righe = righeDaConversazione((msgs ?? []) as MsgCs[], {
    accountId: p.accountId, stage: acc.lead_stage, oggi: oggiRoma(), promemoria: new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10),
    chi: p.chi, thread: conv.gmail_thread_id ?? null, oggetto: String(conv.subject ?? ''),
  });
  // chi ha scritto diventa un contatto del negozio (il modulo porta il Reply-To): da qui il giro ne cerca le email.
  // PRIMA della timeline (Gate 2, 15-10): appena un messaggio e' in lead_touches la conversazione esce dalla lista, e un
  // errore dopo quel punto non si potrebbe piu' ripetere da li'.
  const primoIn = ((msgs ?? []) as MsgCs[]).find((m) => m.direction === 'in');
  const email = indirizzoDi(String((primoIn?.form_fields != null ? primoIn?.reply_to : primoIn?.from_email) ?? conv.customer_email ?? ''));
  let contatto = false;
  if (INDIRIZZO_RE.test(email) && !email.endsWith('@amimi.it')) {
    const { error } = await sb.from('lead_contacts').insert({ account_id: p.accountId, email, nome: conv.customer_name ? String(conv.customer_name).slice(0, 80) : null, fonte: `Assistenza, ${oggiRoma()}` });
    if (error && error.code !== '23505') return { errore: 'contatto non salvato: ' + error.message, status: 500 };
    contatto = !error;
  }
  let scritti = 0;
  for (const r of righe) {   // in ordine di tempo: il trigger lead_touches_apply aggiorna stadio e prossima azione riga per riga
    const { data: ins, error } = await sb.from('lead_touches').upsert(r, { onConflict: 'gmail_message_id', ignoreDuplicates: true }).select('id');
    if (error) return { errore: `scrittura della timeline fallita dopo ${scritti} messaggi: ${error.message}`, status: 500 };
    scritti += (ins ?? []).length;
  }
  const { error: eErr } = await sb.from('lead_inbound_esiti').insert({ cs_conversation_id: p.convId, esito: p.esito, account_id: p.accountId, chi: p.chi });
  if (eErr && eErr.code !== '23505') return { errore: 'decisione non registrata: ' + eErr.message, status: 500 };
  return { tocchi: scritti, contatto };
}
// v11: token Gmail in sola lettura dalla chiave del service account, con l'errore gia' pronto per la risposta
async function tokenLettura(flags: Flags): Promise<{ token: string } | { errore: string; status: number }> {
  if (!flags.cs_gmail_sa_key) return { errore: 'chiave service account assente (app_flags.cs_gmail_sa_key)', status: 500 };
  let sa: { client_email: string; private_key: string };
  try { sa = JSON.parse(flags.cs_gmail_sa_key); } catch { return { errore: 'chiave service account non valida', status: 500 }; }
  try { return { token: await googleAccessToken(sa, SCOPE_READ) }; }
  catch (e) { return { errore: 'autenticazione Google fallita: ' + (e as Error).message.slice(0, 180), status: 502 }; }
}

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
async function googleAccessToken(sa: { client_email: string; private_key: string }, scope: string, signal?: AbortSignal): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const enc = new TextEncoder();
  const header = b64url(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const claims = b64url(enc.encode(JSON.stringify({ iss: sa.client_email, sub: GMAIL_USER, scope, aud: TOKEN_URL, iat: now, exp: now + 3600 })));
  const key = await crypto.subtle.importKey('pkcs8', pemToPkcs8(sa.private_key).buffer as ArrayBuffer, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(`${header}.${claims}`)));
  const r = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${header}.${claims}.${b64url(sig)}` }),
    ...(signal ? { signal } : {}),
  });
  const j = await r.json();
  if (!r.ok || !j.access_token) throw new Error(`google_token ${r.status}: ${JSON.stringify(j).slice(0, 200)}`);
  return j.access_token as string;
}
// Gmail riscrive in silenzio il From se l'alias non e' fra i sendAs verificati della casella: lo si controlla
// prima, cosi' la UI dice il mittente vero. Qualunque dubbio (alias assente, non verificato, Gmail giu') = info@.
// Tetto di 5 secondi sulle due chiamate: gira PRIMA del claim e non deve tenere appeso l'invio.
async function mittente(sa: { client_email: string; private_key: string }): Promise<{ from: string; avviso: string }> {
  try {
    const signal = AbortSignal.timeout(5000);
    const rtoken = await googleAccessToken(sa, SCOPE_READ, signal);
    const r = await fetch(`${GMAIL}/settings/sendAs/${encodeURIComponent(FROM_ALIAS)}`, { headers: { Authorization: `Bearer ${rtoken}` }, signal });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j?.verificationStatus === 'accepted') return { from: FROM_ALIAS, avviso: '' };
    const perche = r.ok ? `non verificato in Gmail (${j?.verificationStatus ?? 'stato assente'})` : `non leggibile in Gmail (${r.status})`;
    return { from: GMAIL_USER, avviso: `alias ${FROM_ALIAS} ${perche}: inviata da ${GMAIL_USER}` };
  } catch (e) {
    return { from: GMAIL_USER, avviso: `alias ${FROM_ALIAS} non controllabile (${scrub((e as Error).message).slice(0, 100)}): inviata da ${GMAIL_USER}` };
  }
}
// ==== PURE:lead-mime BEGIN ====
// Testato in tests/lead_outreach_guardie.mjs: encHdr e' cio' che tiene un a capo fuori dagli header (v8).
const b64 = (s: string): string => {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
};
const wrap76 = (s: string): string => s.replace(/(.{76})/g, '$1\r\n');
const encHdr = (s: string): string => (/[^\x20-\x7e]/.test(s) ? `=?UTF-8?B?${b64(s)}?=` : s);
// ==== PURE:lead-mime END ====

// nessun segreto in un messaggio d'errore (Gate 2 del 23-09, A1): la chiave sta nell'header, non nell'URL, perche' un
// errore di rete di Deno cita l'URL intero nel messaggio, e quel messaggio arriva alla UI
const scrub = (s: string) => s.replace(/key=[^&\s)]+/gi, 'key=***').replace(/AIza[0-9A-Za-z_-]{20,}/g, '***');
async function gemini(prompt: string, key: string): Promise<{ text: string; finish: string }> {
  // MAI thinkingConfig (400); tetto alto perche' il ragionamento consuma lo stesso budget (CONOSCENZA 01-08)
  const g = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.4, maxOutputTokens: MAX_TOKENS, responseMimeType: 'application/json' } }),
  });
  const gj = await g.json();
  if (!g.ok) throw new Error(scrub('Gemini ' + g.status + ': ' + JSON.stringify(gj).slice(0, 200)));
  const cand = gj?.candidates?.[0];
  return { text: String(cand?.content?.parts?.[0]?.text ?? '').trim(), finish: String(cand?.finishReason ?? 'n/d') };
}

// v15: alternative di risposta con schema (come ai-compila) e timeout, perche' le aspetta una persona davanti allo schermo.
// Tutte le parti della risposta (non solo la prima), finishReason e token totali per la diagnosi; mai thinkingConfig.
const SCHEMA_ALTERNATIVE = { type: 'OBJECT', properties: { alternative: { type: 'ARRAY', items: { type: 'OBJECT', properties: { titolo: { type: 'STRING' }, testo: { type: 'STRING' } }, required: ['titolo', 'testo'] } } }, required: ['alternative'] };
async function geminiAlternative(prompt: string, key: string): Promise<{ text: string; finish: string; tokens: number | null }> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 45_000);
  try {
    const g = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
      method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.3, maxOutputTokens: 16384, responseMimeType: 'application/json', responseSchema: SCHEMA_ALTERNATIVE } }),
    });
    const gj = await g.json().catch(() => ({}));
    if (!g.ok) throw new Error('Gemini ' + g.status + ': ' + JSON.stringify(gj).slice(0, 200));
    const cand = gj?.candidates?.[0];
    const text = ((cand?.content?.parts ?? []) as { text?: string }[]).map((x) => x.text ?? '').join('').trim();
    return { text, finish: String(cand?.finishReason ?? 'n/d'), tokens: Number(gj?.usageMetadata?.totalTokenCount) || null };
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw new Error('Gemini non ha risposto in 45 secondi');
    throw new Error(scrub((e as Error).message));
  } finally { clearTimeout(timer); }
}

const fill = (tpl: string, v: Record<string, string>) => tpl.replace(/\{\{(\w+)\}\}/g, (_m, k) => v[k] ?? `[DA VERIFICARE: ${k}]`);

// blocco FATTI: tutto cio' che il modello puo' usare, raccolto dal codice. Niente qui = niente nell'email.
function fattiNegozio(d: Row): Record<string, unknown> {
  const bc = (d.brands_carried ?? {}) as { peer_match?: string[]; vendors?: string[] | null };
  const pb = (d.price_band ?? {}) as { borse?: { min: number; mediana: number; max: number } | null };
  const ig = (d.ig_metrics ?? {}) as { follower?: number | null; bio?: string | null };
  const mp = (d.maps ?? {}) as { categoria?: string | null; rating?: number | null };
  const sm = (d.site_meta ?? {}) as { meta?: string | null };
  return {
    nome: d.nome, tipo: d.tipo, citta: d.citta, paese: d.paese,
    gancio_dal_dossier: d.gancio ?? null,
    brand_affini_a_scaffale: bc.peer_match ?? [],
    brand_a_catalogo: (bc.vendors ?? []).slice(0, 15),
    borse_a_catalogo_eur: pb.borse ? { min: pb.borse.min, mediana: pb.borse.mediana, max: pb.borse.max } : null,
    instagram_follower: ig.follower ?? null,
    bio_instagram: ig.bio ? String(ig.bio).slice(0, 300) : null,
    descrizione_sito: sm.meta ? String(sm.meta).slice(0, 300) : null,
    categoria_google: mp.categoria ?? null,
    valutazione_interna: d.motivazione ? String(d.motivazione).slice(0, 500) : null,
    nota_owner: d.owner_note ?? null,
  };
}

function buildPrompt(p: { lingua: 'it' | 'en'; negozio: Record<string, unknown>; template: { oggetto: string; corpo: string }; knowledge: { titolo: string; contenuto: string }[]; linesheet: string; firma: string; referente: string; tocco: number }): string {
  const it = p.lingua === 'it';
  return [
    `Sei ${p.firma.split('\n')[0].split(' - ')[0] || 'Benedetta'} di Amimì Milano, brand di borse artigianali. Scrivi la email ${p.tocco === 1 ? 'di PRIMO contatto' : `di follow-up (tocco ${p.tocco} di 4)`} a un negozio multimarca, per proporgli di vendere le nostre borse.`,
    `Lingua: ${it ? 'italiano, registro "voi" (scrivi al team del negozio; "lei" solo se il referente e\' una persona con il suo nome)' : 'English'}.`,
    '',
    'REGOLE (vincolanti):',
    '1. Usa SOLO i fatti nei blocchi NEGOZIO, AMIMI e LINK. Nessun numero, prezzo, condizione, nome o data che non sia scritto li\'.',
    '2. Un breve paragrafo personale sul negozio (due o tre frasi), preso dal NEGOZIO (gancio, brand affini, stile, dove si trova): cosa hai notato e perche\' Amimì sta bene nella loro selezione. Se non c\'e\' niente di specifico, scrivi [DA VERIFICARE: gancio personale] al suo posto.',
    '3. Obiettivo della email: fargli guardare la line sheet e fissare un appuntamento (in negozio o in showroom a Milano). Chiudi con una domanda semplice.',
    '4. Listino wholesale e condizioni commerciali sono pubblicati nella line sheet 2026 (pagina amimi-trade dal 20-11-2026): nell\'email rimanda al link e NON riscrivere il listino, ANCHE SE il template lo fa. Puoi citare al massimo UN dato delle condizioni, solo se e\' scritto identico nel blocco AMIMI (per esempio il primo ordine da 12 pezzi). Mai sconti, percentuali, margini o credito al negozio. Il conto vendita non esiste piu\': non proporlo.',
    '4b. L\'email parte SENZA allegati: non scrivere "in allegato" o "le allego". Non dare per scontata una telefonata precedente ("come anticipato", "come da telefonata"), anche se il template lo dice.',
    '5. Il cotone NON e\' fatto in Italia: "Made in Italy" o "in Italia" solo per la pelle. Non nominare mai l\'India.',
    `6. Line sheet: ${p.linesheet ? `inserisci questo link esatto: ${p.linesheet}` : 'il link non esiste ancora: scrivi [DA VERIFICARE: link line sheet] dove andrebbe'}.`,
    `7. Referente: ${p.referente ? `rivolgiti a ${p.referente}` : 'nome non noto, usa un saluto generico al team del negozio'}.`,
    '8. Breve: massimo 160 parole nel corpo, niente elenchi puntati, niente punti esclamativi, niente em dash.',
    `9. Chiudi con questa firma, identica:\n${p.firma}`,
    '10. Niente riga di opt-out ("no grazie") in fondo: l\'email finisce con la firma.',
    '',
    'Il TEMPLATE qui sotto e\' il testo approvato dal team per questo tocco: prendilo come riferimento di tono e di contenuto, ma personalizzalo.',
    '',
    `NEGOZIO:\n${JSON.stringify(p.negozio, null, 1)}`,
    '',
    `AMIMI (template approvato):\nOggetto: ${p.template.oggetto}\n${p.template.corpo}`,
    ...(p.knowledge.length ? ['', 'AMIMI (note del team):', ...p.knowledge.map((k) => `- ${k.titolo}: ${k.contenuto}`)] : []),
    '',
    `LINK: ${p.linesheet || '(nessuno)'}`,
    '',
    'Rispondi SOLO con JSON: {"oggetto": "...", "testo": "...", "fatti_usati": ["..."]} dove fatti_usati elenca i fatti del blocco NEGOZIO che hai usato.',
  ].join('\n');
}

// bozza di UN tocco per UN negozio: usata dall'azione draft (persona) e dal giro cron (follow-up automatico)
// deno-lint-ignore no-explicit-any
async function creaBozza(sb: any, flags: Flags, p: { accountId: string; tocco: number; lingua?: string; referente?: string; chi: string; origine: 'manuale' | 'auto' }): Promise<{ status: number; body: Record<string, unknown> }> {
  const { accountId, tocco } = p;
  if (!flags.gemini_api_key) return { status: 500, body: { error: 'gemini_api_key assente' } };

  const { data: d, error: dErr } = await retryOnce(() => sb.from('v_lead_dossier').select('*').eq('id', accountId).maybeSingle());
  if (dErr) return { status: 503, body: { error: 'lettura dossier fallita, riprova: ' + dErr.message } };
  if (!d) return { status: 404, body: { error: 'negozio inesistente' } };
  if (d.verdetto === 'no' || d.stato_ricerca === 'rejected') return { status: 409, body: { error: 'negozio con verdetto "no" o scartato: niente bozza', bloccante: true } };
  const lingua: 'it' | 'en' = p.lingua === 'en' || (p.lingua !== 'it' && d.paese && d.paese !== 'IT') ? 'en' : 'it';
  const codice = lingua === 'en' ? 'boutique_en' : 'boutique_it';

  const { data: seq, error: sErr } = await retryOnce(() => sb.from('lead_sequences').select('oggetto,corpo,canale').eq('codice', codice).eq('tocco', tocco).eq('attiva', true).maybeSingle());
  if (sErr) return { status: 503, body: { error: 'lettura sequenza fallita, riprova: ' + sErr.message } };
  if (!seq || seq.canale !== 'email') return { status: 404, body: { error: `nessun template email attivo per ${codice} tocco ${tocco}` } };
  const { data: kn, error: kErr } = await retryOnce(() => sb.from('lead_knowledge').select('titolo,contenuto').eq('attiva', true).order('id').limit(40));
  if (kErr) return { status: 503, body: { error: 'lettura lead_knowledge fallita, riprova: ' + kErr.message } };

  const firma = flags.lead_firma || '[DA VERIFICARE: firma]';
  const referente = String(p.referente || '').trim().slice(0, 80);
  // v4: {{linesheet}} nei template = link della pagina riservata; senza flag resta un [DA VERIFICARE] che blocca l'invio
  const vars = { nome_negozio: String(d.nome), citta: String(d.citta ?? ''), referente: referente || (lingua === 'en' ? `${d.nome} team` : `team di ${d.nome}`), gancio: String(d.gancio ?? '[DA VERIFICARE: gancio]'), firma, linesheet: flags.lead_linesheet_url || '[DA VERIFICARE: link line sheet]' };
  const template = { oggetto: fill(String(seq.oggetto ?? ''), vars), corpo: fill(String(seq.corpo), vars) };
  const prompt = buildPrompt({ lingua, negozio: fattiNegozio(d), template, knowledge: (kn ?? []) as { titolo: string; contenuto: string }[], linesheet: flags.lead_linesheet_url || '', firma, referente, tocco });

  let parsed: { oggetto?: string; testo?: string; fatti_usati?: string[] } | null = null;
  let finish = '';
  try {
    const g = await gemini(prompt, flags.gemini_api_key);
    finish = g.finish;
    parsed = JSON.parse(g.text);
  } catch (e) {
    return { status: 502, body: { error: 'generazione non riuscita: ' + scrub((e as Error).message.slice(0, 200)) + (finish ? ` (${finish})` : '') } };
  }
  // la misura va fatta PRIMA di aggiungere firma e opt-out, che da sole superano qualunque soglia
  const grezzo = String(parsed?.testo ?? '').trim();
  if (grezzo.length < 80) return { status: 502, body: { error: `bozza vuota o troncata (${finish}): riprova` } };
  const testo = completaTesto(grezzo, flags.lead_firma || '', lingua);
  const oggetto = pulisciOggetto(String(parsed?.oggetto ?? template.oggetto)).slice(0, 200);
  const to = String(d.email_generica ?? '').trim() || String(d.email_sito ?? '');

  const { data: ins, error: iErr } = await sb.from('lead_drafts').insert({
    account_id: accountId, lingua, testo, oggetto, to_email: to || null, sequenza_tocco: tocco, model: MODEL,
    fatti_usati: { fatti_usati: parsed?.fatti_usati ?? [], avvisi: avvisiContenuto(testo) }, stato: 'proposta', chi: p.chi, origine: p.origine,
  }).select('id').single();
  // 23505 = lead_drafts_auto_uq (migr 0148): la bozza automatica di questo tocco esiste gia'
  if (iErr) return { status: iErr.code === '23505' ? 409 : 500, body: { error: iErr.code === '23505' ? 'bozza automatica già presente per questo tocco' : 'salvataggio bozza fallito: ' + iErr.message, doppione: iErr.code === '23505' } };
  return { status: 200, body: { ok: true, draft_id: ins.id, oggetto, testo, to, lingua, tocco, segnaposto: segnapostoResidui(`${oggetto}\n${testo}`), avvisi: avvisiContenuto(testo) } };
}

// ------------------------------------------------------------------------------------------- cron
// testo leggibile di un messaggio Gmail: text/plain se c'e', altrimenti l'HTML senza tag
type GPart = { mimeType?: string; body?: { data?: string }; parts?: GPart[] };
function b64urlToText(data: string): string {
  const bin = atob(data.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}
function corpoMessaggio(payload: GPart | undefined): string {
  const trova = (p: GPart | undefined, mime: string): string => {
    if (!p) return '';
    if (p.mimeType === mime && p.body?.data) return b64urlToText(p.body.data);
    for (const c of p.parts ?? []) { const t = trova(c, mime); if (t) return t; }
    return '';
  };
  const plain = trova(payload, 'text/plain');
  if (plain) return plain;
  const html = trova(payload, 'text/html');
  return html.replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>|<\/p>|<\/div>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\n{3,}/g, '\n\n');
}

// un messaggio da scrivere come tocco 'in'. via: 'thread' = nel thread di un tocco gia' noto (A1); 'mittente' = email del
// negozio trovata per indirizzo (A2), nel suo thread; 'modulo' = notifica del modulo del sito (A2), senza thread.
type Cand = { id: string; threadId: string; accountId: string; at: number; via: 'thread' | 'mittente' | 'modulo' };

// v11 (blocco A2): email e moduli dei negozi gia' in lavorazione (stadio diverso da da_contattare, o entrati da un inbound)
// arrivati FUORI dai thread che il giro conosce. Aggiunge i candidati a `cand`; la scrittura e' quella comune.
// deno-lint-ignore no-explicit-any
async function cercaPerMittente(sb: any, auth: { headers: Record<string, string> }, t0: number, esito: Record<string, number | boolean | string>, stage: Map<string, string>, cand: Map<string, Cand>, sospesi: Set<string>): Promise<void> {
  // Gate Fable (B4, C5): negozi chiusi o in opt-out fuori dalla ricerca; oltre il tetto, a rotazione per giro (ordine
  // stabile per id: un ordine per updated_at lasciava fuori per sempre proprio i negozi fermi da piu' tempo)
  const giro = Math.floor(Date.now() / 1_800_000);
  // deno-lint-ignore no-explicit-any
  const filtro = (q: any) => q.or('lead_stage.neq.da_contattare,fonte_seed.eq.cs_inbound').not('lead_stage', 'in', '(opt_out,chiuso_no)');
  const { count: nNeg, error: nErr } = await retryOnce(() => filtro(sb.from('lead_accounts').select('id', { count: 'exact', head: true })));
  if (nErr) throw new Error('conteggio negozi in lavorazione fallito: ' + nErr.message);
  if (nNeg == null) throw new Error('conteggio negozi in lavorazione assente');
  const { off, nFin } = tasselloDelGiro(nNeg, giro, MAX_NEGOZI_MITT);
  if (nFin > 1) esito.mittenti_troncati = true;
  const { data: accs, error: aErr } = await retryOnce(() => filtro(sb.from('lead_accounts').select('id,lead_stage,email_generica')).order('id').range(off, off + MAX_NEGOZI_MITT - 1));
  if (aErr) throw new Error('lettura negozi in lavorazione fallita: ' + aErr.message);
  const lista = ((accs ?? []) as { id: string; lead_stage: string; email_generica: string | null }[]);
  if (!lista.length) return;
  const mappa = new Map<string, string[]>();
  const aggiungi = (indirizzo: string | null, acc: string) => {
    const a = String(indirizzo ?? '').trim().toLowerCase();
    if (!INDIRIZZO_RE.test(a) || a.endsWith('@amimi.it')) return;
    const v = mappa.get(a) ?? [];
    if (!v.includes(acc)) v.push(acc);
    mappa.set(a, v);
  };
  for (const a of lista) { if (!stage.has(a.id)) stage.set(a.id, a.lead_stage); aggiungi(a.email_generica, a.id); }
  // 20 negozi per lettura (Gate 2 del 15-10): il fermo a 1.000 righe resta, ma servirebbero 50 contatti per negozio
  for (let i = 0; i < lista.length; i += 20) {
    const ids = lista.slice(i, i + 20).map((a) => a.id);
    const { data: cts, error: cErr } = await retryOnce(() => sb.from('lead_contacts').select('account_id,email').in('account_id', ids).not('email', 'is', null).limit(1000));
    if (cErr) throw new Error('lettura contatti fallita: ' + cErr.message);
    if ((cts ?? []).length >= 1000) throw new Error('lettura contatti troncata a 1.000 righe');   // Regola 20b: mai un elenco parziale
    for (const c of (cts ?? []) as { account_id: string; email: string | null }[]) aggiungi(c.email, c.account_id);
  }
  const tutti = [...mappa.keys()].sort();
  if (tutti.length > MAX_INDIRIZZI) esito.mittenti_troncati = true;
  // il tassello dei negozi torna ogni nFin giri: la finestra degli indirizzi avanza una volta per ritorno (con giro intero
  // due cicli possono coincidere: nFin 2 e 400 indirizzi darebbero sempre la stessa finestra)
  const indirizzi = finestraDelGiro(tutti, Math.floor(giro / nFin), MAX_INDIRIZZI);
  // id messaggio -> thread e negozi del blocco di indirizzi che l'ha trovato (se il messaggio non si legge, sono loro i
  // negozi da tenere sospesi: niente follow-up a chi forse ci ha appena scritto)
  const trovati = new Map<string, { threadId: string; negozi: string[] }>();
  for (let i = 0; i < Math.min(indirizzi.length, MAX_INDIRIZZI); i += BLOCCO_QUERY) {
    if (Date.now() - t0 > BUDGET_MS) { esito.mittenti_troncati = true; break; }
    const blocco = indirizzi.slice(i, Math.min(i + BLOCCO_QUERY, MAX_INDIRIZZI));
    const negoziBlocco = [...new Set(blocco.flatMap((a) => mappa.get(a) ?? []))];
    for (const q of queryMittenti(blocco, FINESTRA_MITT_GG)) {
      const r = await fetch(`${GMAIL}/messages?maxResults=50&q=${encodeURIComponent(q)}`, auth);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`Gmail messages.list ${r.status}: ${JSON.stringify(j).slice(0, 160)}`);
      if ((j as { nextPageToken?: string }).nextPageToken) esito.mittenti_troncati = true;
      for (const m of ((j as { messages?: { id: string; threadId: string }[] }).messages ?? [])) if (!cand.has(m.id) && !trovati.has(m.id)) trovati.set(m.id, { threadId: m.threadId, negozi: negoziBlocco });
    }
  }
  if (!trovati.size) return;
  // gia' in lead_touches: si scartano PRIMA di leggerli da Gmail (.in() sui soli id, Regola 20b)
  const ids = [...trovati.keys()];
  for (let i = 0; i < ids.length; i += 100) {
    const { data: ex, error: exErr } = await retryOnce(() => sb.from('lead_touches').select('gmail_message_id').in('gmail_message_id', ids.slice(i, i + 100)));
    if (exErr) throw new Error('lettura tocchi esistenti fallita: ' + exErr.message);
    for (const r of (ex ?? []) as { gmail_message_id: string }[]) trovati.delete(r.gmail_message_id);
  }
  let letti = 0;
  for (const [id, { threadId, negozi: negoziBlocco }] of trovati) {
    // oltre il tetto: i negozi di quel blocco restano sospesi, i messaggi si leggono al prossimo giro
    if (letti >= MAX_MSG_MITT || Date.now() - t0 > BUDGET_MS) { esito.mittenti_troncati = true; for (const n of negoziBlocco) sospesi.add(n); continue; }
    letti++;
    const r = await fetch(`${GMAIL}/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=X-Original-From&metadataHeaders=Reply-To&metadataHeaders=Subject`, auth);
    if (r.status === 404) continue;
    const m = await r.json().catch(() => ({}));
    // un messaggio che non si legge non ferma il giro (niente stallo sullo stesso record): si conta e si riprova al prossimo
    if (!r.ok) { esito.illeggibili = Number(esito.illeggibili) + 1; for (const n of negoziBlocco) sospesi.add(n); if (!esito.primo_errore) esito.primo_errore = `Gmail messages.get ${r.status}`; continue; }
    const mm = m as { labelIds?: string[]; internalDate?: string; payload?: { headers?: { name?: string; value?: string }[] } };
    const mh = (n: string) => (mm.payload?.headers ?? []).find((h) => h.name?.toLowerCase() === n)?.value ?? '';
    const a = attribuisciMessaggio({ from: mh('from'), xOriginalFrom: mh('x-original-from'), replyTo: mh('reply-to'), subject: mh('subject'), etichette: mm.labelIds ?? [] }, mappa);
    if ('salta' in a) { if (a.salta === 'indirizzo su piu negozi') esito.ambigui = Number(esito.ambigui) + 1; continue; }
    esito.mittenti = Number(esito.mittenti) + 1;
    cand.set(id, { id, threadId, accountId: a.account, at: Number(mm.internalDate ?? Date.now()), via: a.via });
  }
}

// deno-lint-ignore no-explicit-any
async function leggiRisposte(sb: any, flags: Flags, t0: number): Promise<{ esito: Record<string, number | boolean | string>; sospesi: Set<string>; letti: Set<string> }> {
  const esito: Record<string, number | boolean | string> = { thread: 0, thread_troncati: false, mittenti: 0, mittenti_troncati: false, nuove: 0, risposte: 0, moduli: 0, opt_out: 0, bounce: 0, automatiche: 0, rimandate: 0, illeggibili: 0, ambigui: 0 };
  // negozi con una risposta arrivata ma NON ancora scritta (oltre il tetto, o messaggio illeggibile): niente follow-up per loro
  const sospesi = new Set<string>();
  // thread letti fino in fondo in questo giro: un follow-up si propone solo se il thread dell'ultimo tocco e' qui
  const letti = new Set<string>();
  const fine = () => ({ esito, sospesi, letti });
  const dal = new Date(Date.now() - FINESTRA_GG * 864e5).toISOString();
  // v11 (A1): i thread di TUTTI i tocchi con thread, in e out (prima solo dei tocchi email inviati): cosi' si leggono anche
  // i thread aperti dal negozio (email trovate per mittente) e quelli agganciati a mano
  const { data: outs, error: oErr } = await retryOnce(() => sb.from('lead_touches').select('account_id,gmail_thread_id,at')
    .not('gmail_thread_id', 'is', null).gte('at', dal).order('at', { ascending: false }).limit(MAX_THREAD * 4 + 1));
  if (oErr) throw new Error('lettura tocchi con thread fallita: ' + oErr.message);
  const threadAcc = new Map<string, string>();
  for (const r of (outs ?? []) as { account_id: string; gmail_thread_id: string }[]) if (!threadAcc.has(r.gmail_thread_id)) threadAcc.set(r.gmail_thread_id, r.account_id);
  // stadio dei negozi: prima i thread dei "contattato" (li' una risposta ferma la sequenza), poi gli altri per recenza.
  // Senza questa precedenza, oltre MAX_THREAD thread i piu' vecchi (quelli in scadenza) non verrebbero mai letti.
  const stage = new Map<string, string>();
  const tuttiAcc = [...new Set(threadAcc.values())];
  for (let i = 0; i < tuttiAcc.length; i += 100) {
    const ids = tuttiAcc.slice(i, i + 100);
    const { data: accs, error: aErr } = await retryOnce(() => sb.from('lead_accounts').select('id,lead_stage').in('id', ids));
    if (aErr) throw new Error('lettura stadio negozi fallita: ' + aErr.message);
    for (const a of (accs ?? []) as { id: string; lead_stage: string }[]) stage.set(a.id, a.lead_stage);
  }
  const inSequenza = (th: string) => Number(stage.get(threadAcc.get(th)!) === 'contattato');
  const threads = [...threadAcc.keys()].sort((a, b) => inSequenza(b) - inSequenza(a)).slice(0, MAX_THREAD);
  esito.thread_troncati = threadAcc.size > MAX_THREAD || (outs ?? []).length > MAX_THREAD * 4;

  if (!flags.cs_gmail_sa_key) throw new Error('chiave service account assente (app_flags.cs_gmail_sa_key)');
  const token = await googleAccessToken(JSON.parse(flags.cs_gmail_sa_key), SCOPE_READ);
  const auth = { headers: { Authorization: `Bearer ${token}` } };

  // 1) quali messaggi non nostri ci sono in quei thread (format=metadata: id, etichette e mittente, niente corpo)
  const cand = new Map<string, Cand>();
  for (const th of threads) {
    if (Date.now() - t0 > BUDGET_MS) { esito.thread_troncati = true; break; }
    const r = await fetch(`${GMAIL}/threads/${encodeURIComponent(th)}?format=metadata&metadataHeaders=From&metadataHeaders=X-Original-From&metadataHeaders=Reply-To`, auth);
    if (r.status === 404) { letti.add(th); continue; }   // thread cancellato dalla casella: niente da leggere
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Gmail threads.get ${r.status}: ${JSON.stringify(j).slice(0, 160)}`);
    esito.thread = Number(esito.thread) + 1;
    for (const m of ((j as { messages?: { id: string; labelIds?: string[]; internalDate?: string; payload?: { headers?: { name?: string; value?: string }[] } }[] }).messages ?? [])) {
      const lbl = m.labelIds ?? [];
      if (lbl.includes('SENT') || lbl.includes('DRAFT')) continue;
      // un messaggio da @amimi.it (collega in copia, inoltro interno) non e' una risposta: scartato QUI, cosi' non
      // occupa a ogni giro un posto fra le risposte da scrivere
      const mh = (n: string) => (m.payload?.headers ?? []).find((h) => h.name?.toLowerCase() === n)?.value ?? '';
      const da = mittenteVero(mh('from'), mh('x-original-from'), mh('reply-to'));
      if (indirizzoDi(da).endsWith('@amimi.it')) continue;
      cand.set(m.id, { id: m.id, threadId: th, accountId: threadAcc.get(th)!, at: Number(m.internalDate ?? Date.now()), via: 'thread' });
    }
    letti.add(th);
  }
  // 1b) v11 (A2): email e moduli dei negozi in lavorazione arrivati fuori da quei thread
  // Gate Fable (B3): un errore qui non butta via le risposte gia' trovate nei thread (sarebbe uno stallo a ogni giro);
  // si segna, e il giro non propone follow-up (non sa se un negozio in sequenza ci ha scritto fuori thread)
  try { await cercaPerMittente(sb, auth, t0, esito, stage, cand, sospesi); }
  catch (e) { esito.mittenti_errore = scrub((e as Error).message).slice(0, 200); }
  if (!cand.size) return fine();

  // 2) quali sono gia' in lead_touches: .in() sui soli id da controllare (Regola 20b), a blocchi
  const tuttiCand = [...cand.values()];
  const noti = new Set<string>();
  for (let i = 0; i < tuttiCand.length; i += 100) {
    const ids = tuttiCand.slice(i, i + 100).map((c) => c.id);
    const { data: ex, error: exErr } = await retryOnce(() => sb.from('lead_touches').select('gmail_message_id').in('gmail_message_id', ids));
    if (exErr) throw new Error('lettura tocchi esistenti fallita: ' + exErr.message);
    for (const r of (ex ?? []) as { gmail_message_id: string }[]) noti.add(r.gmail_message_id);
  }
  const nuovi = tuttiCand.filter((c) => !noti.has(c.id)).sort((a, b) => a.at - b.at);
  esito.rimandate = Math.max(0, nuovi.length - MAX_IN);
  for (const c of nuovi.slice(MAX_IN)) sospesi.add(c.accountId);
  const lotto = nuovi.slice(0, MAX_IN);
  if (!lotto.length) return fine();

  // 3) un tocco 'in' per messaggio, in ordine di arrivo. Lo stadio lo aggiorna il trigger lead_touches_apply:
  //    qui lo si segue in locale solo per non riportare indietro un negozio con un stage_dopo stantio.
  const oggi = oggiRoma();
  for (const c of lotto) {
    if (Date.now() - t0 > BUDGET_MS) { esito.rimandate = Number(esito.rimandate) + 1; sospesi.add(c.accountId); continue; }
    // un messaggio che non si legge o non si scrive NON ferma il giro (sarebbe uno stallo sullo stesso record a ogni
    // giro, CONOSCENZA 13-09): si conta, si segnala in health_log, si riprova al prossimo, e quel negozio resta sospeso
    const illeggibile = (perche: string) => { esito.illeggibili = Number(esito.illeggibili) + 1; sospesi.add(c.accountId); if (!esito.primo_errore) esito.primo_errore = perche.slice(0, 200); };
    const r = await fetch(`${GMAIL}/messages/${encodeURIComponent(c.id)}?format=full`, auth);
    const m = await r.json().catch(() => ({}));
    if (!r.ok) { illeggibile(`Gmail messages.get ${r.status}`); continue; }
    const hs = ((m as { payload?: { headers?: { name?: string; value?: string }[] } }).payload?.headers ?? []);
    const hdr = (n: string) => hs.find((h) => h.name?.toLowerCase() === n)?.value ?? '';
    const testo = corpoMessaggio((m as { payload?: GPart }).payload);
    const st = stage.get(c.accountId) ?? null;
    const comuni = { account_id: c.accountId, direzione: 'in', gmail_message_id: c.id, stage_prima: st, chi: 'auto', at: new Date(c.at).toISOString() };
    let tipo: string | null = null;
    let base: Record<string, unknown>;
    if (c.via === 'modulo') {
      // v11: il modulo del sito e' sempre un messaggio vero (la notifica Shopify porta header automatici: classificarla la
      // farebbe passare per risposta automatica). Senza thread: e' quello della notifica, e una risposta parte come email
      // nuova al Reply-To (CONOSCENZA 14-09); il giro non lo rilegge.
      base = { ...comuni, canale: 'altro', gmail_thread_id: null, esito: null,
        subject: jsonSafe(`Modulo contatti amimi.it: ${hdr('subject')}`.slice(0, 300)), body_clean: jsonSafe(`${indirizzoDi(hdr('reply-to'))}\n${testoModulo(testo)}`.slice(0, 4000)) };
    } else {
      const from = mittenteVero(hdr('from'), hdr('x-original-from'), hdr('reply-to'));
      // un messaggio da @amimi.it nel thread (collega in copia, inoltro interno) non e' una risposta del negozio
      if (indirizzoDi(from).endsWith('@amimi.it')) continue;
      tipo = tipoRisposta(classificaInbound({ from, subject: hdr('subject'), autoSubmitted: hdr('auto-submitted'), testo }),
        eBulk({ listUnsubscribe: hdr('list-unsubscribe'), listId: hdr('list-id'), precedence: hdr('precedence') }), hdr('in-reply-to'), st);
      const pulito = tagliaCitazione(testo) || testo.trim();
      base = { ...comuni, canale: 'email', gmail_thread_id: c.threadId, esito: tipo,
        subject: jsonSafe(hdr('subject').slice(0, 300)) || null, body_clean: jsonSafe(`${indirizzoDi(from)}\n${pulito}`.slice(0, 4000)) };
    }
    const riga = { ...base, ...campiRisposta(tipo, st, oggi) };
    const { data: ins, error: iErr } = await sb.from('lead_touches').upsert(riga, { onConflict: 'gmail_message_id', ignoreDuplicates: true }).select('id');
    if (iErr) { illeggibile('scrittura della risposta fallita: ' + iErr.message); continue; }
    if (!ins?.length) continue;   // gia' scritta da un giro concorrente
    esito.nuove = Number(esito.nuove) + 1;
    if (c.via === 'modulo') esito.moduli = Number(esito.moduli) + 1;
    if (tipo === 'bounce') esito.bounce = Number(esito.bounce) + 1;
    else if (tipo === 'risposta_automatica') esito.automatiche = Number(esito.automatiche) + 1;
    else if (tipo === 'opt_out') { esito.opt_out = Number(esito.opt_out) + 1; stage.set(c.accountId, 'opt_out'); }
    else { esito.risposte = Number(esito.risposte) + 1; if (st === 'da_contattare' || st === 'contattato') stage.set(c.accountId, 'risposto'); }
  }
  return fine();
}

// deno-lint-ignore no-explicit-any
async function proponiFollowUp(sb: any, flags: Flags, t0: number, sospesi: Set<string>, letti: Set<string>): Promise<Record<string, number | string>> {
  const esito: Record<string, number | string> = { candidati: 0, proposte: 0, saltati: 0, errori: 0 };
  // v_lead_followup_due (migr 0148) esclude A MONTE chi non va riproposto (risposta o bounce, opt-out, bozza gia' scritta,
  // ultimo tocco a mano): cosi' i negozi saltati non occupano per sempre i primi MAX_CAND posti. I controlli qui sotto
  // restano come seconda cintura, sulla stessa regola (prossimoFollowUp).
  const { data: accs, error: aErr } = await retryOnce(() => sb.from('v_lead_followup_due').select('id,paese').order('prossima_azione_at', { ascending: true }).limit(MAX_CAND));
  if (aErr) throw new Error('lettura negozi in scadenza fallita: ' + aErr.message);
  esito.candidati = (accs ?? []).length;
  for (const a of (accs ?? []) as { id: string; paese: string | null }[]) {
    if (Number(esito.proposte) >= MAX_BOZZE || Date.now() - t0 > BUDGET_MS) break;
    if (sospesi.has(a.id)) { esito.saltati = Number(esito.saltati) + 1; continue; }
    const { data: tocchi, error: tErr } = await retryOnce(() => sb.from('lead_touches').select('direzione,canale,sequenza_tocco,esito,at,gmail_thread_id').eq('account_id', a.id).order('at', { ascending: false }).limit(200));
    if (tErr) throw new Error('lettura tocchi fallita: ' + tErr.message);
    const fu = prossimoFollowUp((tocchi ?? []) as { direzione: string; canale: string; sequenza_tocco: number | null; esito: string | null; at: string; gmail_thread_id: string | null }[]);
    if ('salta' in fu) { esito.saltati = Number(esito.saltati) + 1; continue; }
    // il thread dell'ultimo tocco non e' stato letto in questo giro: non si sa se hanno risposto, si riprova al prossimo
    if (!letti.has(fu.thread)) { esito.saltati = Number(esito.saltati) + 1; continue; }
    const { count: nOpt, error: oErr } = await retryOnce(() => sb.from('lead_contacts').select('id', { count: 'exact', head: true }).eq('account_id', a.id).eq('opt_out', true));
    if (oErr) throw new Error('lettura opt-out fallita: ' + oErr.message);
    if ((nOpt ?? 0) > 0) { esito.saltati = Number(esito.saltati) + 1; continue; }
    // bozze del negozio: una automatica per tocco (vincolo a DB), e niente doppione di una bozza gia' scritta da una persona
    const { data: bozze, error: bErr } = await retryOnce(() => sb.from('lead_drafts').select('stato,origine,lingua,sequenza_tocco,sent_at').eq('account_id', a.id).order('created_at', { ascending: false }).limit(100));
    if (bErr) throw new Error('lettura bozze fallita: ' + bErr.message);
    const bz = (bozze ?? []) as { stato: string; origine: string; lingua: string | null; sequenza_tocco: number | null; sent_at: string | null }[];
    if (bz.some((b) => b.sequenza_tocco === fu.tocco && (b.origine === 'auto' || ['proposta', 'approvata', 'in_invio', 'inviata'].includes(b.stato)))) { esito.saltati = Number(esito.saltati) + 1; continue; }
    // lingua: quella dell'ultima email partita dall'app, altrimenti dal paese
    const lingua = bz.find((b) => b.stato === 'inviata' && b.lingua)?.lingua ?? undefined;
    const r = await creaBozza(sb, flags, { accountId: a.id, tocco: fu.tocco, lingua, chi: 'auto', origine: 'auto' });
    if (r.status === 200) esito.proposte = Number(esito.proposte) + 1;
    else if (r.body.doppione) esito.saltati = Number(esito.saltati) + 1;
    else {
      esito.errori = Number(esito.errori) + 1;
      if (!esito.primo_errore) esito.primo_errore = String(r.body.error ?? '').slice(0, 200);
      if (r.status === 502 || r.status === 503) break;   // Gemini o DB in difficolta': si riprova al prossimo giro
    }
  }
  return esito;
}

// deno-lint-ignore no-explicit-any
// v18: la Posta inviata degli ultimi 3 giorni verso gli indirizzi dei negozi in pipeline (anche i messaggi partiti da Gmail
// con "Apri in Gmail") diventa un tocco, o completa quello registrato a mano. Negozi in opt-out o chiusi esclusi.
const MAX_INVIATE = 25;
// deno-lint-ignore no-explicit-any
async function registraInviate(sb: any, flags: Flags, t0: number): Promise<Record<string, number | string>> {
  const esito: Record<string, number | string> = { registrate: 0, agganciate: 0, ambigue: 0 };
  const [{ data: neg, error: nErr }, { data: cts, error: cErr }] = await Promise.all([
    retryOnce(() => sb.from('v_lead_outreach').select('id,paese,lead_stage,owner_outreach,email_generica,emails_sito,n_opt_out').not('lead_stage', 'in', '(opt_out,chiuso_no)')),
    retryOnce(() => sb.from('lead_contacts').select('account_id,email,opt_out').not('email', 'is', null).limit(2000)),
  ]);
  if (nErr || cErr) throw new Error('lettura negozi fallita: ' + (nErr ?? cErr).message);
  type Neg = { id: string; paese: string; lead_stage: string; owner_outreach: string | null; email_generica: string | null; emails_sito: string[] | null; n_opt_out: number };
  const negozi = new Map(((neg ?? []) as Neg[]).filter((n) => !(Number(n.n_opt_out) > 0)).map((n) => [n.id, n]));
  const perNeg = new Map<string, string[]>();
  for (const c of (cts ?? []) as { account_id: string; email: string; opt_out: boolean | null }[]) if (negozi.has(c.account_id) && !c.opt_out) perNeg.set(c.account_id, [...(perNeg.get(c.account_id) ?? []), c.email]);
  const mappa = mappaIndirizzi([...negozi.values()].map((n) => ({ id: n.id, indirizzi: [n.email_generica ?? '', ...(n.emails_sito ?? []), ...(perNeg.get(n.id) ?? [])] })));
  const indirizzi = [...mappa.keys()].slice(0, 150);
  if (!indirizzi.length) return esito;
  const tl = await tokenLettura(flags);
  if ('errore' in tl) throw new Error(tl.errore);
  const auth = { headers: { Authorization: `Bearer ${tl.token}` } };
  const q = `in:sent newer_than:3d {${indirizzi.map((a) => `to:${a}`).join(' ')}}`;
  const lr = await fetch(`${GMAIL}/messages?maxResults=${MAX_INVIATE}&q=${encodeURIComponent(q)}`, auth);
  const lj = await lr.json().catch(() => ({}));
  if (!lr.ok) throw new Error(`Gmail messages.list ${lr.status}`);
  const ids = ((lj as { messages?: { id: string }[] }).messages ?? []).map((m) => m.id).filter((x) => GMAIL_ID_RE.test(x));
  if (!ids.length) return esito;
  const { data: noti, error: kErr } = await retryOnce(() => sb.from('lead_touches').select('gmail_message_id').in('gmail_message_id', ids));
  if (kErr) throw new Error('lettura tocchi fallita: ' + kErr.message);
  const giaNoti = new Set(((noti ?? []) as { gmail_message_id: string }[]).map((r) => r.gmail_message_id));
  for (const id of ids.filter((x) => !giaNoti.has(x))) {
    if (Date.now() - t0 > BUDGET_MS) { esito.troncato = 1; break; }
    const mr = await fetch(`${GMAIL}/messages/${encodeURIComponent(id)}?format=full`, auth);
    if (!mr.ok) continue;
    const mm = await mr.json().catch(() => ({})) as { threadId?: string; labelIds?: string[]; internalDate?: string; payload?: GPart & { headers?: { name?: string; value?: string }[] } };
    const hv = (n: string) => (mm.payload?.headers ?? []).filter((h) => h.name?.toLowerCase() === n).map((h) => h.value ?? '').join(', ');
    if (!(mm.labelIds ?? []).includes('SENT') || !indirizziDi(hv('from')).some((a) => a.endsWith('@amimi.it'))) continue;
    const accs = [...new Set(indirizziDi(`${hv('to')}, ${hv('cc')}`).map((a) => mappa.get(a)).filter((x) => x !== undefined))];
    if (accs.includes(null) || accs.length !== 1) { esito.ambigue = Number(esito.ambigue) + 1; continue; }
    const accountId = accs[0] as string;
    const n = negozi.get(accountId)!;
    const at = Number(mm.internalDate ?? NaN);
    if (!Number.isFinite(at) || !mm.threadId) continue;
    const { data: tocchi, error: tErr } = await retryOnce(() => sb.from('lead_touches').select('id,direzione,canale,esito,gmail_message_id,gmail_thread_id,sequenza_tocco,at').eq('account_id', accountId));
    if (tErr) throw new Error('lettura tocchi fallita: ' + tErr.message);
    const d = decidiInviata({ messaggioId: id, at, leadStage: n.lead_stage, tocchi: tocchi ?? [] });
    if (d.tipo === 'salta') continue;
    if (d.tipo === 'aggancia') {
      const { data: up, error: uErr } = await sb.from('lead_touches').update({ gmail_message_id: id, gmail_thread_id: mm.threadId }).eq('id', d.touchId).is('gmail_thread_id', null).select('id');
      if (uErr && uErr.code !== '23505') throw new Error('aggancio fallito: ' + uErr.message);
      if (up?.length) esito.agganciate = Number(esito.agganciate) + 1;
      continue;
    }
    let prossima: { prossima_azione: string; prossima_azione_at: string | null } | null = null;
    if (d.sequenza_tocco != null) {
      const { data: nx, error: sqErr } = await retryOnce(() => sb.from('lead_sequences').select('tocco,giorni_attesa').eq('codice', n.paese === 'IT' ? 'boutique_it' : 'boutique_en').eq('tocco', d.sequenza_tocco + 1).eq('attiva', true).maybeSingle());
      if (sqErr) throw new Error('lettura sequenza fallita: ' + sqErr.message);
      prossima = nx ? { prossima_azione: `follow-up ${nx.tocco} di 4`, prossima_azione_at: new Date(at + Number(nx.giorni_attesa) * 864e5).toISOString().slice(0, 10) } : { prossima_azione: 'chiusura: nessun altro tocco', prossima_azione_at: null };
    }
    const riga = {
      account_id: accountId, canale: 'email', direzione: 'out', gmail_message_id: id, gmail_thread_id: mm.threadId, at: new Date(at).toISOString(),
      subject: jsonSafe(hv('subject').slice(0, 300)), body_clean: jsonSafe(tagliaCitazione(corpoMessaggio(mm.payload)).slice(0, 8000)),
      stage_prima: n.lead_stage, stage_dopo: d.stage_dopo, sequenza_tocco: d.sequenza_tocco, chi: n.owner_outreach,
      ...(prossima ?? {}),
    };
    const { data: ins, error: iErr } = await sb.from('lead_touches').upsert(riga, { onConflict: 'gmail_message_id', ignoreDuplicates: true }).select('id');
    if (iErr) {
      // lo stesso numero di tocco gia' registrato (indice unico account+tocco): si registra senza numero
      if (iErr.code !== '23505' || d.sequenza_tocco == null) throw new Error('registrazione fallita: ' + iErr.message);
      const { error: i2Err } = await sb.from('lead_touches').upsert({ ...riga, sequenza_tocco: null, prossima_azione: null, prossima_azione_at: null }, { onConflict: 'gmail_message_id', ignoreDuplicates: true });
      if (i2Err) throw new Error('registrazione fallita: ' + i2Err.message);
      esito.registrate = Number(esito.registrate) + 1;
    } else if (ins?.length) esito.registrate = Number(esito.registrate) + 1;
    if (n.lead_stage === 'da_contattare') n.lead_stage = 'contattato';
  }
  return esito;
}

async function giroCron(sb: any): Promise<Response> {
  const t0 = Date.now();
  const { data: frows, error: ferr } = await retryOnce(() => sb.from('app_flags').select('key,value').in('key', FLAG_KEYS));
  if (ferr) return json({ error: 'lettura flag fallita' }, 503);
  const flags: Flags = Object.fromEntries(((frows ?? []) as { key: string; value: string | null }[]).map((r) => [r.key, r.value ?? '']));
  // NO-OP a flag spento (Regola 19): niente Gmail, niente scritture, nemmeno in health_log
  if (flags.lead_enabled !== 'true') return json({ ok: true, skipped: 'lead_enabled spento' });
  // l'azione non chiede JWT: chiunque la chiami, parte al massimo un giro ogni 5 minuti
  const { data: ult, error: uErr } = await retryOnce(() => sb.from('health_log').select('created_at').eq('k', 'lead_cron').order('created_at', { ascending: false }).limit(1));
  if (uErr) return json({ error: 'lettura ultimo giro fallita' }, 503);
  const ultimo = (ult ?? [])[0]?.created_at as string | undefined;
  if (ultimo && Date.now() - Date.parse(ultimo) < 5 * 60000) return json({ ok: true, skipped: 'giro recente' });

  let inbound: Record<string, number | boolean | string> | null = null;
  let sospesi = new Set<string>();
  let letti = new Set<string>();
  let followup: Record<string, number | string> | null = null;
  const errori: string[] = [];
  try { const r = await leggiRisposte(sb, flags, t0); inbound = r.esito; sospesi = r.sospesi; letti = r.letti; }
  catch (e) { errori.push('risposte: ' + scrub((e as Error).message.slice(0, 200))); }
  let inviate: Record<string, number | string> | null = null;
  try { inviate = await registraInviate(sb, flags, t0); }
  catch (e) { errori.push('inviate da Gmail: ' + scrub((e as Error).message.slice(0, 200))); }
  // senza una lettura riuscita delle risposte non si sa chi ha risposto: nessun follow-up in questo giro. A lettura
  // riuscita il follow-up e' deciso negozio per negozio: thread letto in questo giro e nessuna risposta in sospeso.
  if (inbound && !inbound.mittenti_errore && flags.lead_outreach_ai_enabled === 'true') {
    try { followup = await proponiFollowUp(sb, flags, t0, sospesi, letti); }
    catch (e) { errori.push('follow-up: ' + scrub((e as Error).message.slice(0, 200))); }
  }
  const fuErr = (followup?.primo_errore ? `; errore bozza: ${followup.primo_errore}` : '') + (inbound?.illeggibili ? `; ${inbound.illeggibili} risposte non lette: ${inbound.primo_errore ?? ''}` : '');
  const label = errori.length ? errori.join(' | ')
    : `risposte ${inbound?.nuove ?? 0} (vere ${inbound?.risposte ?? 0}, opt-out ${inbound?.opt_out ?? 0}, bounce ${inbound?.bounce ?? 0}, automatiche ${inbound?.automatiche ?? 0}; trovate per mittente ${inbound?.mittenti ?? 0}, moduli ${inbound?.moduli ?? 0}), follow-up proposti ${followup?.proposte ?? 0}, inviate da Gmail registrate ${inviate?.registrate ?? 0} e collegate ${inviate?.agganciate ?? 0}${inviate?.ambigue ? ` (${inviate.ambigue} a piu' negozi: a mano)` : ''}${followup?.saltati ? ` (${followup.saltati} rimandati)` : ''}${inbound?.ambigui ? `; ${inbound.ambigui} messaggi da un indirizzo di piu' negozi: da collegare a mano` : ''}${inbound?.mittenti_errore ? `; ricerca per mittente fallita (follow-up fermi): ${inbound.mittenti_errore}` : ''}${inbound?.thread_troncati || inbound?.mittenti_troncati || inbound?.rimandate ? '; giro troncato, il resto al prossimo' : ''}${fuErr}`;
  const sev = errori.length || inbound?.mittenti_errore ? 'error' : (inbound?.thread_troncati || inbound?.mittenti_troncati || inbound?.rimandate || inbound?.ambigui || fuErr) ? 'warn' : 'ok';
  const { error: hErr } = await sb.from('health_log').upsert({ day: oggiRoma(), k: 'lead_cron', label: jsonSafe(label.slice(0, 500)), n: Number(inbound?.nuove ?? 0) + Number(followup?.proposte ?? 0), severity: sev, created_at: new Date().toISOString() }, { onConflict: 'day,k' });
  return json({ ok: !errori.length, inbound: inbound ? { ...inbound, primo_errore: undefined } : null, inviate, followup: followup ? { ...followup, primo_errore: undefined } : null, errori: errori.length, health: hErr ? 'non scritto' : sev, ms: Date.now() - t0 }, errori.length ? 500 : 200);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method' }, 405);

  const url = Deno.env.get('SUPABASE_URL')!;
  const anon = Deno.env.get('SUPABASE_ANON_KEY')!;
  const svc = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const body = await req.json().catch(() => ({}));
  const action = String(body.action || '');
  if (!['draft', 'send', 'sblocca', 'diag', 'scarta', 'prova', 'rispondi', 'proponi_risposta', 'rifinisci', 'inbound_collega', 'inbound_crea', 'inbound_scarta', 'nuovo_negozio', 'cerca_inviate', 'aggancia', 'cron'].includes(action)) return json({ error: 'azione sconosciuta' }, 422);
  // giro automatico: nessun JWT (lo chiama pg_cron), nessun dato di terzi in risposta, NO-OP a lead_enabled spento.
  // Dal 2026-12-07 vuole il PIN di servizio che il cron manda (prima partiva per chiunque lo chiamasse).
  if (action === 'cron') {
    const sbc = createClient(url, svc);
    if (!(await pinServizioOk(sbc, body.pin))) return json({ error: 'non autorizzato' }, 401);
    return await giroCron(sbc);
  }

  // 1) autorizzazione: utente reale @amimi.it (dati di terzi e invio a terzi)
  const authz = req.headers.get('Authorization') || '';
  const tk = authz.toLowerCase().startsWith('bearer ') ? authz.slice(7).trim() : '';
  if (!tk) return json({ error: 'non autenticato' }, 401);
  // v10: la chiave service_role vale SOLO per aggancia, con `chi` obbligatorio (operatore: Claude Code da script, come il
  // collector di workers/lead, che la legge a runtime dalla Management API). Chi ha quella chiave scrive gia' tutto il DB:
  // non e' un accesso in piu'. Ogni altra azione resta di una persona con JWT del team (EMAIL_TEAM).
  const operatore = stessaChiave(tk, svc);
  let userEmail = '';
  if (operatore) {
    if (action !== 'aggancia') return json({ error: 'chiave di servizio ammessa solo per aggancia' }, 403);
    if (!String(body.chi || '').trim()) return json({ error: 'chi obbligatorio con la chiave di servizio' }, 422);
    userEmail = 'service_role';
  } else {
    const { data: ures, error: uerr } = await createClient(url, anon).auth.getUser(tk);
    if (uerr || !ures?.user) return json({ error: 'sessione non valida' }, 401);
    userEmail = (ures.user.email || '').toLowerCase();
    if (!EMAIL_TEAM.test(userEmail)) return json({ error: 'dominio non ammesso' }, 403);
  }
  const chi = String(body.chi || userEmail).slice(0, 60);

  const sb = createClient(url, svc);
  const { data: frows, error: ferr } = await retryOnce(() => sb.from('app_flags').select('key,value').in('key', FLAG_KEYS));
  if (ferr) return json({ error: 'lettura flag fallita, riprova: ' + ferr.message }, 503);
  const flags: Flags = Object.fromEntries((frows ?? []).map((r: { key: string; value: string | null }) => [r.key, r.value ?? '']));
  const enabled = flags.lead_outreach_ai_enabled === 'true';

  if (action === 'diag') {
    let sa = 'assente', mitt = GMAIL_USER, mittAvviso = '';
    if (flags.cs_gmail_sa_key) {
      try {
        const k = JSON.parse(flags.cs_gmail_sa_key);
        await googleAccessToken(k, SCOPE_SEND); sa = 'ok (gmail.send)';
        const m = await mittente(k); mitt = m.from; mittAvviso = m.avviso;
      }
      catch (e) { sa = (e as Error).message.slice(0, 160); }
    }
    return json({ ok: true, enabled, cron: flags.lead_enabled === 'true', mittente: mitt, ...(mittAvviso ? { mittente_avviso: mittAvviso } : {}), gemini: !!flags.gemini_api_key, risposta_ai: flags.lead_risposta_ai_enabled === 'true', service_account: sa, linesheet: !!flags.lead_linesheet_url, firma: !!flags.lead_firma, tetto: Number.parseInt(flags.lead_tetto_giornaliero || '20', 10) });
  }
  if (!enabled) return json({ error: 'Bozze e invio B2B spenti (app_flags.lead_outreach_ai_enabled = false).', bloccante: true }, 403);

  // ------------------------------------------------------------------------------------------ draft
  if (action === 'draft') {
    const accountId = String(body.account_id || '');
    if (!UUID_RE.test(accountId)) return json({ error: 'account_id non valido' }, 422);
    const tocco = Math.max(1, Math.min(4, Number(body.tocco || 1)));
    const r = await creaBozza(sb, flags, { accountId, tocco, lingua: body.lingua, referente: body.referente, chi, origine: 'manuale' });
    return json(r.body, r.status);
  }

  // ---------------------------------------------------------------------- proponi_risposta, rifinisci
  // v15 (Dan 15-10: "fallo molto piu' simile ad Assistenza"): la proposta di risposta legge la CONVERSAZIONE col negozio
  // (lead_touches) oltre a dossier, note del team e line sheet, come cs-assist legge il thread del cliente. Al click, mai
  // da un cron; 1-3 alternative per esito, con titolo; il linter segnala numeri, date e link che non stanno nei fatti.
  // Generare non spedisce e non scrive tocchi: la proposta e' una riga 'proposta' di lead_drafts (sequenza_tocco null) e
  // l'invio resta `rispondi`, col click e la conferma di una persona. `rifinisci` riscrive il testo del box con
  // l'istruzione della persona (anche per la sequenza a freddo) e non scrive nulla. Rollback: lead_risposta_ai_enabled.
  if (action === 'proponi_risposta' || action === 'rifinisci') {
    if (flags.lead_risposta_ai_enabled !== 'true') return json({ error: 'Proposte AI delle risposte spente (app_flags.lead_risposta_ai_enabled).', bloccante: true }, 403);
    if (!flags.gemini_api_key) return json({ error: 'gemini_api_key assente' }, 500);
    const accountId = String(body.account_id || '');
    if (!UUID_RE.test(accountId)) return json({ error: 'account_id non valido' }, 422);
    const modo: 'risposta' | 'sequenza' = action === 'rifinisci' && body.modo === 'sequenza' ? 'sequenza' : 'risposta';
    const istruzione = String(body.istruzione || '').trim().slice(0, 400);
    const testoAttuale = String(body.testo || '').replace(/\r\n/g, '\n').trim();
    if (action === 'rifinisci' && (!istruzione || !testoAttuale)) return json({ error: 'servono il testo e l\'istruzione' }, 422);
    if (testoAttuale.length > 6000) return json({ error: 'testo troppo lungo' }, 422);
    const [{ data: d, error: dErr }, { data: tocchiP, error: tpErr }, { data: kn, error: knErr }, { count: nOptP, error: opErr }] = await Promise.all([
      retryOnce(() => sb.from('v_lead_dossier').select('*').eq('id', accountId).maybeSingle()),
      retryOnce(() => sb.from('lead_touches').select('id,at,direzione,canale,esito,subject,body_clean,gmail_message_id,gmail_thread_id').eq('account_id', accountId).order('at', { ascending: false }).limit(200)),
      retryOnce(() => sb.from('lead_knowledge').select('titolo,contenuto').eq('attiva', true).order('id').limit(40)),
      retryOnce(() => sb.from('lead_contacts').select('id', { count: 'exact', head: true }).eq('account_id', accountId).eq('opt_out', true)),
    ]);
    const errP = dErr ?? tpErr ?? knErr ?? opErr;
    if (errP) return json({ error: 'lettura dei fatti fallita, riprova: ' + errP.message }, 503);
    if (!d) return json({ error: 'negozio inesistente', bloccante: true }, 404);
    if (d.lead_stage === 'opt_out' || d.lead_stage === 'chiuso_no' || (nOptP ?? 0) > 0) return json({ error: 'negozio in opt-out o chiuso: non si contatta', bloccante: true }, 409);
    const tocchiL = (tocchiP ?? []) as (ToccoConv & { id: string; gmail_message_id: string | null; gmail_thread_id: string | null })[];
    if (modo === 'risposta' && !ciHaScritto(tocchiL)) return json({ error: 'questo negozio non ci ha mai scritto: per il primo contatto si usa la sequenza (verdetto e tetto giornaliero)', bloccante: true }, 409);
    const th = threadRisposta(tocchiL);
    const firmaP = flags.lead_firma || '';
    const lingua: 'it' | 'en' = modo === 'sequenza' && (body.lingua === 'en' || body.lingua === 'it') ? body.lingua : linguaRisposta(modo === 'sequenza' ? testoAttuale : th.ultimoNegozio, d.paese);
    let kTot = 0;
    const knowledge = ((kn ?? []) as { titolo: string; contenuto: string }[]).filter((k) => (kTot += k.titolo.length + k.contenuto.length) <= 6000);
    const negozio = { ...fattiNegozio(d), stadio: d.lead_stage };
    const linesheet = flags.lead_linesheet_url || '';
    const fatti = { lingua, firma: firmaP || '[DA VERIFICARE: firma]', negozio, knowledge, linesheet, righe: th.righe };
    // i numeri del testo attuale li ha scritti o tenuti la persona: per il linter valgono come fatti
    const corpus = factKeys([JSON.stringify(negozio), ...knowledge.map((k) => `${k.titolo} ${k.contenuto}`), linesheet, firmaP, th.corpus, action === 'rifinisci' ? testoAttuale : ''].join('\n'));
    const prompt = action === 'rifinisci' ? promptRifinisci({ ...fatti, modo, testo: testoAttuale, istruzione }) : promptRisposta({ ...fatti, ultimoNegozio: th.ultimoNegozio });
    // tetto per negozio e giorno (Regola 20c), PRIMA della chiamata al modello: oltre, si scrive a mano o si riprende una
    // proposta fra le bozze. Solo per la proposta: la rifinitura non scrive righe.
    if (action === 'proponi_risposta') {
      const { count: nOggi, error: oggiErr } = await retryOnce(() => sb.from('lead_drafts').select('id', { count: 'exact', head: true }).eq('account_id', accountId).is('sequenza_tocco', null).eq('fatti_usati->>tipo', 'risposta').gte('created_at', inizioGiornoRoma()));
      if (oggiErr) return json({ error: 'conteggio delle proposte di oggi fallito, riprova: ' + oggiErr.message }, 503);
      if ((nOggi ?? 0) >= MAX_PROPOSTE_GIORNO) return json({ error: `gia' ${nOggi} proposte oggi per questo negozio (tetto ${MAX_PROPOSTE_GIORNO}): scrivi la risposta a mano, o riprendine una fra le bozze`, bloccante: true }, 429);
    }
    let alt: { titolo: string; testo: string }[] = [];
    let finish = '', tokens: number | null = null, errG = '';
    // si riprova UNA volta solo se il modello ha risposto ma con alternative vuote o tagliate; un timeout o un errore del
    // modello non si ripete (Gate 2 v15, C1: la persona aspetta davanti allo schermo, 45 s bastano)
    for (let tentativo = 0; tentativo < 2 && !alt.length; tentativo++) {
      errG = '';
      try { const g = await geminiAlternative(prompt, flags.gemini_api_key); finish = g.finish; tokens = g.tokens; alt = leggiAlternative(g.text); }
      catch (e) { errG = (e as Error).message.slice(0, 200); break; }
    }
    if (!alt.length) return json({ error: errG ? `proposta non riuscita: ${errG}. Riprova` : `proposta vuota o tagliata (${finish}): riprova` }, 502);
    const proposte = alt.slice(0, action === 'rifinisci' ? 1 : 3).map((a) => {
      const pulito = scrubSegnaposto(a.testo);
      const testo = modo === 'sequenza' ? completaTesto(pulito, firmaP, lingua) : conFirma(pulito, firmaP);
      return { titolo: a.titolo || (action === 'rifinisci' ? 'Modificata' : 'Risposta'), testo, non_grounded: lintTesto(testo, corpus), troncata: testoTroncato(testo, firmaP), avvisi: avvisiContenuto(testo), segnaposto: segnapostoResidui(testo) };
    });
    if (action === 'rifinisci') return json({ ok: true, ...proposte[0], lingua, finish });
    // destinatario e oggetto come li prepara il web (rispostaPreparata): chi ci ha scritto per ultimo, nel thread giusto
    const ultimoInT = tocchiL.find((t) => t.direzione === 'in' && (t.canale === 'email' || t.canale === 'altro') && !['bounce', 'risposta_automatica', 'opt_out'].includes(t.esito ?? ''));
    const riga0 = String(ultimoInT?.body_clean ?? '').split('\n')[0].trim().toLowerCase();
    const toP = EMAIL_RE.test(riga0) && !/@(mailer\.)?shopify\.com$/.test(riga0) ? riga0 : String(d.email_generica ?? '');
    const bersP = bersaglioRisposta(tocchiL);
    const baseP = String(bersP?.subject ?? '').replace(/^\s*((re|r|fwd?|i)\s*:\s*)+/i, '').trim();
    const oggettoP = pulisciOggetto(bersP ? `Re: ${baseP || `Amimì Milano per ${d.nome}`}` : `Amimì Milano per ${d.nome}`).slice(0, 200);
    const { data: insP, error: insPErr } = await sb.from('lead_drafts').insert({
      account_id: accountId, touch_in_id: ultimoInT?.id ?? null, lingua, testo: proposte[0].testo, oggetto: oggettoP, to_email: toP || null,
      sequenza_tocco: null, model: MODEL, stato: 'proposta', chi, origine: 'manuale',
      fatti_usati: { tipo: 'risposta', alternative: proposte, finish, tokens, fonti: { messaggi: th.righe.length, note_team: knowledge.length, line_sheet: !!linesheet } },
    }).select('id').single();
    if (insPErr) return json({ error: 'salvataggio della proposta fallito: ' + insPErr.message }, 500);
    // la proposta nuova supera quelle ancora aperte dello stesso negozio, anche quelle in 'errore' (Gmail aveva rifiutato):
    // niente righe accumulate, e nessuna vecchia rimandabile col testo di allora. DOPO l'insert: se questo fallisse, la
    // persona terrebbe la proposta di prima. Chi aveva aperto la vecchia riceve 409 proposta_superata e rimanda il suo testo.
    const { error: supErr } = await sb.from('lead_drafts').update({ stato: 'scartata', errore: 'superata da una proposta nuova', updated_at: new Date().toISOString() })
      .eq('account_id', accountId).is('sequenza_tocco', null).in('stato', ['proposta', 'errore']).neq('id', insP.id);
    return json({ ok: true, draft_id: insP.id, alternative: proposte, lingua, oggetto: oggettoP, to: toP, ultimo_at: th.ultimoAt || null, finish, ...(supErr ? { avviso: 'le proposte precedenti non sono state chiuse: ' + supErr.message } : {}) });
  }

  // ----------------------------------------------------------------------------------------- scarta
  // v6: una bozza non partita esce dalla Coda. Mai su una bozza in invio o inviata.
  if (action === 'scarta') {
    const id = String(body.draft_id || '');
    if (!UUID_RE.test(id)) return json({ error: 'draft_id non valido' }, 422);
    const { data: sc, error: scErr } = await sb.from('lead_drafts')
      .update({ stato: 'scartata', errore: `scartata da ${chi}`, updated_at: new Date().toISOString() })
      .eq('id', id).in('stato', ['proposta', 'approvata', 'errore']).select('id');
    if (scErr) return json({ error: 'scarto fallito: ' + scErr.message }, 500);
    if (!sc?.length) return json({ error: 'niente da scartare: la bozza è già partita o già scartata', bloccante: true }, 409);
    return json({ ok: true, scartata: id });
  }

  // ---------------------------------------------------------------------------------------- sblocca
  // Una bozza resta 'in_invio' se la funzione muore fra il claim e l'esito di Gmail: stato INCERTO, che
  // blocca giustamente quel tocco. Una persona controlla "Posta inviata" di info@ e, se l'email NON c'e',
  // la sblocca qui (passa a 'errore' e si puo' reinviare). Solo dopo 10 minuti, mai su una bozza inviata.
  if (action === 'sblocca') {
    const id = String(body.draft_id || '');
    if (!UUID_RE.test(id)) return json({ error: 'draft_id non valido' }, 422);
    const limite = new Date(Date.now() - 10 * 60000).toISOString();
    const { data: sb1, error: sbErr } = await sb.from('lead_drafts')
      .update({ stato: 'errore', errore: `sbloccata da ${chi} (${userEmail}): email non trovata in Posta inviata`, updated_at: new Date().toISOString() })
      .eq('id', id).eq('stato', 'in_invio').lt('updated_at', limite).select('id');
    if (sbErr) return json({ error: 'sblocco fallito: ' + sbErr.message }, 500);
    if (!sb1?.length) return json({ error: 'niente da sbloccare: la bozza non e\' in invio da piu\' di 10 minuti', bloccante: true }, 409);
    return json({ ok: true, sbloccata: id });
  }

  // --------------------------------------------------------------------------------------- rispondi
  // v12 (blocco B del cruscotto B2B): la risposta scritta da una persona, in qualunque stadio, a un negozio che ci ha
  // scritto. Nel thread dell'ultimo messaggio con In-Reply-To e References veri; email nuova se l'ultimo messaggio e' il
  // modulo del sito. Nessun numero di tocco (non consuma i 4 della sequenza), fuori dal tetto giornaliero, nessuna riga di
  // opt-out obbligatoria, nessun verdetto richiesto (decisioni owner 15-10). Restano: il click della persona, l'opt-out
  // del negozio e dell'indirizzo, gli stadi opt_out e chiuso_no, i destinatari @amimi.it rifiutati.
  // Idempotenza: la riga di lead_drafts nasce GIA' 'in_invio' con send_key UNIQUE: l'insert e' il claim, un secondo click
  // con la stessa chiave trova la riga e non rimanda. Esito incerto (rete giu' durante l'invio) = la riga resta in invio e
  // si sblocca a mano dopo aver guardato Posta inviata, come per l'invio della sequenza.
  if (action === 'rispondi') {
    const INVIO_INCERTO_R = 'una risposta a questo negozio e\' ancora in invio (esito incerto): controlla "Posta inviata" di info@amimi.it; se non c\'e\', sbloccala da "Bozze di questo negozio" (dopo 10 minuti) e riprova';
    const accountId = String(body.account_id || '');
    const sendKeyR = String(body.send_key || '');
    if (!UUID_RE.test(accountId) || !UUID_RE.test(sendKeyR)) return json({ error: 'account_id o send_key non validi' }, 422);
    const toR = String(body.to || '').trim().toLowerCase();
    const oggettoR = pulisciOggetto(String(body.oggetto || ''));
    const testoR = String(body.testo || '').replace(/\r\n/g, '\n').trim();
    const blocchiR = bloccantiRisposta({ to: toR, oggetto: oggettoR, testo: testoR });
    if (blocchiR.length) return json({ error: 'Risposta bloccata: ' + blocchiR.join('; '), bloccante: true }, 422);
    // una richiesta ripetuta con la stessa chiave: se la risposta e' gia' partita lo si dice, senza rimandarla
    const { data: gia, error: giaErr } = await retryOnce(() => sb.from('lead_drafts').select('id,stato,account_id,gmail_message_id').eq('send_key', sendKeyR).maybeSingle());
    if (giaErr) return json({ error: 'lettura bozza fallita, riprova: ' + giaErr.message }, 503);
    if (gia) {
      if (gia.stato === 'inviata' && gia.account_id === accountId) return json({ ok: true, already_sent: true, to: toR, gmail_message_id: gia.gmail_message_id });
      // Gate Fable (C1): una risposta rifiutata da Gmail (o sbloccata) non e' "in invio": si riprova con una chiave nuova
      if (gia.stato === 'errore') return json({ error: 'questa risposta non e\' partita (rifiutata da Gmail o sbloccata): riprova', bloccante: true }, 409);
      // Gate Fable (verifica, A): ancora in invio = esito incerto, la scheda tiene la chiave (prima ne prendeva una nuova
      // e il click dopo rimandava l'email)
      return json({ error: INVIO_INCERTO_R, bloccante: true, incerto: true }, 409);
    }
    // ... e una risposta a questo negozio in invio blocca anche una chiave nuova (scheda ricaricata): prima si guarda
    // Posta inviata e la si sblocca, poi si riprova
    const { count: nInvR, error: invErr } = await retryOnce(() => sb.from('lead_drafts').select('id', { count: 'exact', head: true }).eq('account_id', accountId).eq('stato', 'in_invio').is('sequenza_tocco', null));
    if (invErr) return json({ error: 'lettura delle risposte in invio fallita, riprova: ' + invErr.message }, 503);
    if ((nInvR ?? 0) > 0) return json({ error: INVIO_INCERTO_R, bloccante: true, incerto: true }, 409);
    const [{ data: accR, error: accErr }, { data: tocchiR, error: tocErr }, { count: nOptR, error: optErr }, { count: nOptToR, error: optToErr }] = await Promise.all([
      retryOnce(() => sb.from('lead_accounts').select('id,lead_stage').eq('id', accountId).maybeSingle()),
      retryOnce(() => sb.from('lead_touches').select('id,direzione,canale,esito,at,gmail_message_id,gmail_thread_id,subject,body_clean').eq('account_id', accountId).order('at', { ascending: false }).limit(200)),
      retryOnce(() => sb.from('lead_contacts').select('id', { count: 'exact', head: true }).eq('account_id', accountId).eq('opt_out', true)),
      retryOnce(() => sb.from('lead_contacts').select('id', { count: 'exact', head: true }).ilike('email', toR.replace(/[\\%_]/g, '\\$&')).eq('opt_out', true)),
    ]);
    if (accErr) return json({ error: 'lettura negozio fallita, riprova: ' + accErr.message }, 503);
    if (tocErr) return json({ error: 'lettura tocchi fallita, riprova: ' + tocErr.message }, 503);
    if (optErr || optToErr) return json({ error: 'lettura opt-out fallita, riprova: ' + (optErr ?? optToErr)!.message }, 503);
    if (!accR) return json({ error: 'negozio inesistente', bloccante: true }, 404);
    if (accR.lead_stage === 'opt_out' || accR.lead_stage === 'chiuso_no') return json({ error: `negozio in stadio ${accR.lead_stage}: non si contatta`, bloccante: true }, 409);
    if ((nOptR ?? 0) > 0) return json({ error: 'opt-out registrato su questo negozio: non si contatta', bloccante: true }, 409);
    if ((nOptToR ?? 0) > 0) return json({ error: `${toR} ha chiesto di non essere contattato`, bloccante: true }, 409);
    const tocchiList = (tocchiR ?? []) as { id: string; direzione: string; canale: string; esito: string | null; at: string; gmail_message_id: string | null; gmail_thread_id: string | null; subject: string | null; body_clean: string | null }[];
    if (!ciHaScritto(tocchiList)) return json({ error: 'questo negozio non ci ha mai scritto: per il primo contatto si usa la sequenza (verdetto e tetto giornaliero)', bloccante: true }, 409);
    // Gate 2 (15-10): fuori dal tetto e senza riga di opt-out, una risposta va SOLO a un indirizzo del negozio (contatti,
    // email del negozio, chi ci ha scritto: la prima riga dei tocchi in entrata scritti dal giro). Senza questa cintura,
    // cambiare il destinatario farebbe di "Rispondi" un invio libero a chiunque.
    const ngR = await contattiNegozio(sb, accountId);
    if ('errore' in ngR) return json({ error: ngR.errore }, 503);
    const noti = new Set([...ngR.indirizzi, ...tocchiList.filter((t) => t.direzione === 'in').map((t) => String(t.body_clean ?? '').split('\n')[0])].map((x) => x.trim().toLowerCase()).filter((x) => EMAIL_RE.test(x) && !/@(mailer\.)?shopify\.com$/.test(x)));
    if (!noti.has(toR)) return json({ error: `${toR} non e\' un indirizzo di questo negozio: si risponde a un contatto del negozio o a chi ci ha scritto`, bloccante: true }, 422);
    const bers = bersaglioRisposta(tocchiList);
    const ultimoIn = tocchiList.find((t) => t.direzione === 'in' && !['bounce', 'risposta_automatica'].includes(t.esito ?? ''))?.id ?? null;
    if (!flags.cs_gmail_sa_key) return json({ error: 'chiave service account assente (app_flags.cs_gmail_sa_key)' }, 500);
    let saR: { client_email: string; private_key: string };
    try { saR = JSON.parse(flags.cs_gmail_sa_key); } catch { return json({ error: 'chiave service account non valida' }, 500); }
    let stokenR = '';
    try { stokenR = await googleAccessToken(saR, SCOPE_SEND); }
    catch (e) { return json({ error: 'autenticazione Google fallita: ' + (e as Error).message.slice(0, 180) }, 502); }
    const mittR = await mittente(saR);
    const warningsR: string[] = mittR.avviso ? [mittR.avviso] : [];
    let inReplyToR = '', referencesR = '';
    if (bers) {
      try {
        const rtokenR = await googleAccessToken(saR, SCOPE_READ);
        const mr = await fetch(`${GMAIL}/messages/${encodeURIComponent(bers.messageId)}?format=metadata&metadataHeaders=Message-ID&metadataHeaders=References`, { headers: { Authorization: `Bearer ${rtokenR}` } });
        const mj = await mr.json().catch(() => ({}));
        const hs = (mj?.payload?.headers ?? []) as { name?: string; value?: string }[];
        const hdr = (n: string) => hs.find((h) => h.name?.toLowerCase() === n)?.value ?? '';
        const mid = mr.ok ? hdr('message-id') : '';
        if (mid) { inReplyToR = mid; referencesR = (hdr('references') ? hdr('references') + ' ' : '') + mid; }
        else warningsR.push(`header di reply non impostati (Gmail ${mr.status}): la risposta si vede nel thread solo nella nostra casella`);
      } catch (e) { warningsR.push('header di reply non impostati: ' + scrub((e as Error).message).slice(0, 120)); }
    }
    // claim: la riga nasce in invio; il send_key UNIQUE fa fallire il secondo inserimento con la stessa chiave.
    // v15: con il draft_id di una proposta AI il claim e' l'UPDATE di quella riga ('proposta' -> 'in_invio'), condizionato
    // allo stato: fa fede il testo del box. Si riparte anche da 'errore' (Gmail ha rifiutato: l'email NON e' partita).
    // Una proposta gia' partita, scartata, superata o di un altro negozio FERMA l'invio (Gate 2 v15, B2): ricadere
    // sull'insert avrebbe mandato la stessa risposta due volte da due schede.
    const nowR = new Date().toISOString();
    const draftIdR = UUID_RE.test(String(body.draft_id || '')) ? String(body.draft_id) : '';
    let insR: { id: string } | null = null;
    if (draftIdR) {
      const { data: upP, error: upPErr } = await sb.from('lead_drafts').update({ stato: 'in_invio', send_key: sendKeyR, testo: testoR, oggetto: oggettoR, to_email: toR, touch_in_id: ultimoIn, sent_by: chi, errore: null, updated_at: nowR })
        .eq('id', draftIdR).eq('account_id', accountId).is('sequenza_tocco', null).in('stato', ['proposta', 'errore']).select('id');
      if (upPErr) {
        const dupP = upPErr.code === '23505';
        return json(dupP ? { error: INVIO_INCERTO_R, bloccante: true, incerto: true } : { error: 'salvataggio della risposta fallito: ' + upPErr.message }, dupP ? 409 : 500);
      }
      if (upP?.length) insR = upP[0];
      else {
        // zero righe: la proposta non e' piu' 'proposta' ne' 'errore', o non e' di questo negozio. Si rilegge e si
        // risponde con un `codice` stabile (il web decide su quello, non sul testo): mai l'insert al suo posto
        const { data: pr, error: prErr } = await retryOnce(() => sb.from('lead_drafts').select('id,account_id,stato,errore,sent_at,sent_by,created_at').eq('id', draftIdR).maybeSingle());
        if (prErr) return json({ error: 'lettura della proposta fallita, riprova: ' + prErr.message }, 503);
        if (!pr) return json({ error: 'proposta inesistente: ricarica la scheda', bloccante: true, codice: 'proposta_inesistente' }, 404);
        if (pr.account_id !== accountId) return json({ error: 'la proposta e\' di un altro negozio', bloccante: true, codice: 'proposta_altro_negozio' }, 422);
        if (pr.stato === 'inviata' || pr.stato === 'in_invio') return json({ error: `questa proposta e' gia' partita${pr.sent_by ? ` (${pr.sent_by}${pr.sent_at ? `, ${String(pr.sent_at).slice(0, 16).replace('T', ' ')} UTC` : ''})` : ''}: ricarica la scheda prima di rispondere di nuovo`, bloccante: true, codice: 'proposta_partita' }, 409);
        // una risposta partita DOPO questa proposta (anche da una proposta piu' recente) ferma l'invio: si ricarica
        const { count: nDopo, error: dopoErr } = await retryOnce(() => sb.from('lead_drafts').select('id', { count: 'exact', head: true }).eq('account_id', accountId).is('sequenza_tocco', null).eq('stato', 'inviata').gt('sent_at', String(pr.created_at)));
        if (dopoErr) return json({ error: 'lettura delle risposte partite fallita, riprova: ' + dopoErr.message }, 503);
        if ((nDopo ?? 0) > 0 || pr.errore === 'superata dalla risposta inviata') return json({ error: 'a questo negozio e\' gia\' partita una risposta dopo questa proposta: ricarica la scheda', bloccante: true, codice: 'proposta_dopo_risposta' }, 409);
        if (pr.stato === 'scartata') return json({ error: 'questa proposta e\' stata scartata o superata da una piu\' recente: il testo resta tuo, rimandalo senza proposta', bloccante: true, codice: 'proposta_superata' }, 409);
        return json({ error: `questa proposta non si puo' usare (stato ${pr.stato}): ricarica la scheda`, bloccante: true, codice: 'proposta_stato' }, 409);
      }
    }
    if (!insR) {
      const { data: insN, error: insErr } = await sb.from('lead_drafts').insert({
        account_id: accountId, touch_in_id: ultimoIn, testo: testoR, oggetto: oggettoR, to_email: toR, sequenza_tocco: null, stato: 'in_invio',
        send_key: sendKeyR, chi, sent_by: chi, origine: 'manuale', updated_at: nowR,
      }).select('id').single();
      if (insErr) {
        const dup = insErr.code === '23505';
        return json(dup ? { error: INVIO_INCERTO_R, bloccante: true, incerto: true } : { error: 'salvataggio della risposta fallito: ' + insErr.message }, dup ? 409 : 500);
      }
      insR = insN;
    }
    const idR = insR!.id;
    const mimeR = [
      `From: ${encHdr('Amimì Milano')} <${mittR.from}>`,
      `To: <${toR}>`,
      `Subject: ${encHdr(oggettoR)}`,
      ...(inReplyToR ? [`In-Reply-To: ${inReplyToR}`] : []),
      ...(referencesR ? [`References: ${referencesR}`] : []),
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      wrap76(b64(testoR)),
    ].join('\r\n');
    let srR: Response;
    try {
      srR = await fetch(`${GMAIL}/messages/send`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${stokenR}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ raw: b64url(new TextEncoder().encode(mimeR)), ...(bers ? { threadId: bers.threadId } : {}) }),
      });
    } catch (e) {
      return json({ error: 'Rete giu\' durante l\'invio: esito incerto. Controlla "Posta inviata" di info@amimi.it prima di riprovare. ' + (e as Error).message.slice(0, 120), bloccante: true, incerto: true }, 504);
    }
    const sjR = await srR.json().catch(() => ({}));
    if (!srR.ok) {
      const msg = `Gmail ha rifiutato l'invio (${srR.status}): ${JSON.stringify(sjR).slice(0, 250)}`;
      const { error: eErr } = await sb.from('lead_drafts').update({ stato: 'errore', errore: msg, updated_at: new Date().toISOString() }).eq('id', idR);
      return json({ error: msg + (eErr ? ' (e la risposta e\' rimasta in invio: sbloccala)' : '') }, 502);
    }
    // da qui la mail E' PARTITA: gli errori successivi sono avvisi, mai un fallimento dell'invio
    const msgIdR = String((sjR as { id?: string }).id ?? '') || null;
    const threadIdR = String((sjR as { threadId?: string }).threadId ?? '') || null;
    if (!msgIdR) warningsR.push('Gmail non ha restituito l\'id del messaggio: il tocco e\' registrato senza');
    const sentAt = new Date().toISOString();
    const { error: upErrR } = await sb.from('lead_drafts').update({ stato: 'inviata', sent_at: sentAt, gmail_message_id: msgIdR, gmail_thread_id: threadIdR, updated_at: sentAt }).eq('id', idR);
    if (upErrR) warningsR.push('email partita, ma lo stato della risposta non e\' stato aggiornato: ' + upErrR.message);
    const promemoria = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);
    const touchR = {
      account_id: accountId, canale: 'email', direzione: 'out', gmail_message_id: msgIdR, gmail_thread_id: threadIdR, subject: oggettoR, body_clean: testoR,
      stage_prima: accR.lead_stage, sequenza_tocco: null, chi, prossima_azione: 'attesa risposta del negozio', prossima_azione_at: promemoria,
    };
    const { error: tErrR } = msgIdR
      ? await sb.from('lead_touches').upsert(touchR, { onConflict: 'gmail_message_id', ignoreDuplicates: true })
      : await sb.from('lead_touches').insert(touchR);
    if (tErrR) warningsR.push('email partita, ma il tocco non e\' stato registrato: registralo a mano. ' + tErrR.message);
    // v15: le altre proposte di risposta di questo negozio sono superate dalla risposta partita (escono da "Riprendi")
    const { error: scErrR } = await sb.from('lead_drafts').update({ stato: 'scartata', errore: 'superata dalla risposta inviata', updated_at: new Date().toISOString() })
      .eq('account_id', accountId).is('sequenza_tocco', null).in('stato', ['proposta', 'errore']).neq('id', idR);
    if (scErrR) warningsR.push('le proposte di risposta vecchie non sono state chiuse: ' + scErrR.message);
    return json({ ok: true, to: toR, from: mittR.from, oggetto: oggettoR, nel_thread: !!bers, gmail_message_id: msgIdR, ...(warningsR.length ? { warnings: warningsR } : {}) });
  }

  // ------------------------------------------------------------------------- inbound e nuovo negozio
  // v13 (blocco C del cruscotto B2B): i messaggi di Assistenza che possono essere un negozio (vista v_lead_inbound, migr
  // 0158) si collegano a un negozio esistente, creano un negozio nuovo, o escono dalla lista. "Nuovo negozio" registra a
  // mano un ingresso da Instagram, telefono, visita o fiera. Assistenza si LEGGE soltanto (cs-* intatte, decisione 6 del
  // 15-10); si scrivono solo tabelle lead_*. Un negozio nuovo non nasce se ne esiste uno uguale per email, Instagram, sito
  // o nome+citta' (mai per il solo nome), salvo `forza` dopo che la persona ha visto i candidati.
  if (action === 'inbound_collega' || action === 'inbound_scarta' || action === 'inbound_crea' || action === 'nuovo_negozio') {
    const convId = String(body.conv_id || '');
    if (action !== 'nuovo_negozio' && !UUID_RE.test(convId)) return json({ error: 'conv_id non valido' }, 422);
    if (action === 'inbound_scarta') {
      const { error } = await sb.from('lead_inbound_esiti').insert({ cs_conversation_id: convId, esito: 'non_negozio', account_id: null, chi });
      if (error) return json({ error: error.code === '23505' ? 'questo messaggio e\' gia\' stato deciso: ricarica' : 'scarto fallito: ' + error.message, bloccante: error.code === '23505' }, error.code === '23505' ? 409 : 500);
      return json({ ok: true, scartato: convId });
    }
    if (action === 'inbound_collega') {
      const accountId = String(body.account_id || '');
      if (!UUID_RE.test(accountId)) return json({ error: 'account_id non valido' }, 422);
      const r = await portaConversazione(sb, { convId, accountId, esito: 'collegato', chi });
      if ('errore' in r) return json({ error: r.errore }, r.status);
      return json({ ok: true, account_id: accountId, tocchi: r.tocchi, contatto: r.contatto });
    }
    // inbound_crea e nuovo_negozio: un negozio nuovo
    const nome = String(body.nome || '').trim(), citta = String(body.citta || '').trim(), tipo = String(body.tipo || 'boutique');
    const email = String(body.email || '').trim().toLowerCase(), ig = String(body.ig_handle || ''), website = String(body.website || '').trim(), telefono = String(body.telefono || '').trim().slice(0, 40);
    let emailNeg = email;
    if (action === 'inbound_crea') {
      const { data: cv, error: cvErr } = await retryOnce(() => sb.from('cs_conversations').select('customer_email').eq('id', convId).maybeSingle());
      if (cvErr) return json({ error: 'lettura della conversazione fallita, riprova: ' + cvErr.message }, 503);
      if (!cv) return json({ error: 'conversazione di Assistenza inesistente', bloccante: true }, 404);
      emailNeg = email || String(cv.customer_email ?? '').trim().toLowerCase();
    }
    const blocchiN = bloccantiNegozio({ nome, citta, tipo, email: emailNeg, ig, website });
    if (blocchiN.length) return json({ error: 'Negozio non creato: ' + blocchiN.join('; '), bloccante: true }, 422);
    const canaleN = String(body.canale || 'altro');
    if (action === 'nuovo_negozio' && !['instagram_dm', 'telefono', 'visita', 'email', 'altro'].includes(canaleN)) return json({ error: 'canale non valido' }, 422);
    const dup = await duplicatiNegozio(sb, { nome, citta, email: emailNeg, ig, website });
    if ('errore' in dup) return json({ error: dup.errore }, 503);
    if (dup.duplicati.length && body.forza !== true) return json({ error: 'Esiste gia\' un negozio che puo\' essere lo stesso: controlla prima di crearne uno nuovo', bloccante: true, duplicati: dup.duplicati }, 409);
    const { data: nuovo, error: nErr } = await sb.from('lead_accounts').insert({
      nome, citta: citta || null, tipo, paese: 'IT', website: website || null, ig_handle: igPulito(ig) || null, telefono: telefono || null,
      email_generica: emailNeg || null, fonte_seed: action === 'inbound_crea' ? 'cs_inbound' : `manuale:${canaleN}`, stato_ricerca: 'seed',
      chi, owner_outreach: chi, owner_note: String(body.nota || '').trim().slice(0, 500) || null,
    }).select('id').single();
    if (nErr) return json({ error: nErr.code === '23505' ? 'esiste gia\' un negozio con questo nome e citta\' (o con questo Instagram)' : 'creazione fallita: ' + nErr.message, bloccante: nErr.code === '23505' }, nErr.code === '23505' ? 409 : 500);
    if (action === 'inbound_crea') {
      const r = await portaConversazione(sb, { convId, accountId: nuovo.id, esito: 'creato', chi });
      if ('errore' in r) return json({ error: `negozio creato, ma i messaggi non sono stati portati: ${r.errore}. Ricollegali dalla Coda.`, account_id: nuovo.id }, r.status);
      return json({ ok: true, account_id: nuovo.id, tocchi: r.tocchi, contatto: r.contatto });
    }
    // nuovo_negozio: contatto e primo tocco in entrata (ci ha cercato lui: Instagram, telefono, visita, fiera)
    if (emailNeg || telefono) {
      const { error } = await sb.from('lead_contacts').insert({ account_id: nuovo.id, email: emailNeg || null, telefono: telefono || null, nome: String(body.referente || '').trim().slice(0, 80) || null, fonte: `inserito a mano (${canaleN}), ${oggiRoma()}` });
      if (error && error.code !== '23505') return json({ error: 'negozio creato, ma il contatto non e\' stato salvato: ' + error.message, account_id: nuovo.id }, 500);
    }
    const etichetta: Record<string, string> = { instagram_dm: 'Instagram', telefono: 'telefono', visita: 'visita', email: 'email', altro: 'altro (fiera, passaparola)' };
    // Gate Fable (15-10, B7): "fiera, passaparola" non vuol dire che il negozio ci ha cercato. Quel negozio NON deve risultare
    // "ci ha scritto" (aprirebbe "Rispondi" fuori da tetto, riga di opt-out e verdetto): si registra come nota, stadio fermo
    // a da_contattare, prossima azione "primo contatto". Instagram, telefono, visita ed email restano un loro contatto.
    const nota = jsonSafe(String(body.nota || '').trim().slice(0, 4000)) || null;
    const { error: tErr } = await sb.from('lead_touches').insert(canaleN === 'altro'
      ? { account_id: nuovo.id, canale: 'altro', direzione: 'out', subject: 'Inserito a mano: fiera, passaparola o altro', body_clean: nota, stage_prima: 'da_contattare', stage_dopo: 'da_contattare', chi, prossima_azione: 'primo contatto da fare', prossima_azione_at: oggiRoma() }
      : { account_id: nuovo.id, canale: canaleN, direzione: 'in', subject: `Primo contatto: ${etichetta[canaleN]}`, body_clean: nota, stage_prima: 'da_contattare', chi, ...campiRisposta(null, 'da_contattare', oggiRoma()) });
    if (tErr) return json({ error: 'negozio creato, ma il primo contatto non e\' stato registrato: ' + tErr.message, account_id: nuovo.id }, 500);
    return json({ ok: true, account_id: nuovo.id });
  }

  // ----------------------------------------------------------------------------------- cerca_inviate
  // v11 (blocco A3): dopo "Segna come inviata" (o su un tocco vecchio senza thread) la persona sceglie in app QUALE email
  // di Posta inviata e' quella registrata. Qui si cercano i candidati: messaggi SENT di info@ agli indirizzi del negozio,
  // entro 3 giorni dal tocco, che passerebbero le regole di aggancia e non sono gia' di un altro tocco. Sola lettura:
  // l'aggancio lo fa l'azione aggancia, sul messaggio scelto. Mai una scelta automatica, nemmeno con un solo candidato.
  if (action === 'cerca_inviate') {
    const touchId = String(body.touch_id || '');
    if (!UUID_RE.test(touchId)) return json({ error: 'touch_id non valido' }, 422);
    const { data: tc, error: tcErr } = await retryOnce(() => sb.from('lead_touches').select('id,account_id,direzione,canale,gmail_message_id,gmail_thread_id,at').eq('id', touchId).maybeSingle());
    if (tcErr) return json({ error: 'lettura tocco fallita, riprova: ' + tcErr.message }, 503);
    if (!tc) return json({ error: 'tocco inesistente', bloccante: true }, 404);
    if (tc.direzione !== 'out' || tc.canale !== 'email') return json({ error: 'si collega solo un tocco email in uscita', bloccante: true }, 422);
    if (tc.gmail_thread_id) return json({ ok: true, gia_agganciato: true, candidati: [] });
    const ng = await contattiNegozio(sb, tc.account_id);
    if ('errore' in ng) return json({ error: ng.errore }, 503);
    if (ng.chiuso) return json({ error: `negozio in opt-out o chiuso (${ng.stage ?? 'stadio n/d'}): niente aggancio`, bloccante: true }, 409);
    const q = queryInviate(ng.indirizzi, Date.parse(tc.at), 3);
    if (!q) return json({ ok: true, candidati: [], motivo: 'il negozio non ha un indirizzo email in anagrafica' });
    const tl = await tokenLettura(flags);
    if ('errore' in tl) return json({ error: tl.errore }, tl.status);
    const authC = { headers: { Authorization: `Bearer ${tl.token}` } };
    let lr: Response;
    try { lr = await fetch(`${GMAIL}/messages?maxResults=10&q=${encodeURIComponent(q)}`, authC); }
    catch (e) { return json({ error: 'Gmail non raggiungibile: riprova. ' + scrub((e as Error).message).slice(0, 120) }, 504); }
    const lj = await lr.json().catch(() => ({}));
    if (!lr.ok) return json({ error: `Gmail messages.list ${lr.status}: ${JSON.stringify(lj).slice(0, 160)}` }, 502);
    const ids = ((lj as { messages?: { id: string }[] }).messages ?? []).map((m) => m.id).filter((x) => GMAIL_ID_RE.test(x));
    if (!ids.length) return json({ ok: true, candidati: [] });
    const { data: usati, error: usErr } = await retryOnce(() => sb.from('lead_touches').select('gmail_message_id').in('gmail_message_id', ids));
    if (usErr) return json({ error: 'lettura tocchi fallita, riprova: ' + usErr.message }, 503);
    const giaUsati = new Set(((usati ?? []) as { gmail_message_id: string }[]).map((r) => r.gmail_message_id));
    const candidati: { gmail_message_id: string; oggetto: string; data: string; a: string }[] = [];
    const daLeggere = ids.filter((id) => !giaUsati.has(id));
    let letture: (Response | null)[];
    try { letture = await Promise.all(daLeggere.map((id) => fetch(`${GMAIL}/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Subject`, authC))); }
    catch (e) { return json({ error: 'Gmail non raggiungibile: riprova. ' + scrub((e as Error).message).slice(0, 120) }, 504); }
    for (const [k, id] of daLeggere.entries()) {
      const mr = letture[k];
      if (!mr?.ok) continue;   // un messaggio illeggibile non e' un candidato; gli altri si mostrano
      const mm = await mr.json().catch(() => ({})) as { labelIds?: string[]; internalDate?: string; payload?: { headers?: { name?: string; value?: string }[] } };
      const mh = (n: string) => (mm.payload?.headers ?? []).filter((h) => h.name?.toLowerCase() === n).map((h) => h.value ?? '').join(', ');
      const internal = Number(mm.internalDate ?? NaN);
      if (bloccantiAggancio({ tocco: tc, messaggioId: id, etichette: mm.labelIds ?? [], from: mh('from'), destinatari: `${mh('to')}, ${mh('cc')}`, internalDate: internal, indirizziNegozio: ng.indirizzi }).length) continue;
      candidati.push({ gmail_message_id: id, oggetto: mh('subject').slice(0, 200), data: new Date(internal).toISOString(), a: mh('to').slice(0, 200) });
    }
    return json({ ok: true, candidati, esclusi: ids.length - candidati.length });
  }

  // --------------------------------------------------------------------------------------- aggancia
  // v10: il tocco registrato a mano prende id e thread del messaggio partito da Gmail, cosi' il giro automatico ne legge
  // le risposte. Il messaggio si verifica su Gmail (scope readonly) prima di scrivere; si scrivono SOLO le due colonne
  // Gmail di QUEL tocco, con UPDATE condizionato al thread ancora vuoto (due richieste insieme: ne passa una) e UNIQUE
  // su gmail_message_id. Nessuna email parte, nessuno stadio cambia qui: li cambia il cron quando scrive le risposte.
  // Effetto voluto (Gate 2, 15-10): un negozio "contattato" con l'ultimo tocco agganciato torna anche fra i candidati
  // dei follow-up automatici (v_lead_followup_due vuole un thread): da li' il cron puo' proporre la bozza del tocco
  // successivo in Coda, come per un'email partita dall'app. L'invio resta un click.
  if (action === 'aggancia') {
    const touchId = String(body.touch_id || '');
    const msgId = String(body.gmail_message_id || '').trim();
    if (!UUID_RE.test(touchId) || !GMAIL_ID_RE.test(msgId)) return json({ error: 'touch_id o gmail_message_id non validi' }, 422);
    const { data: tc, error: tcErr } = await retryOnce(() => sb.from('lead_touches').select('id,account_id,direzione,canale,gmail_message_id,gmail_thread_id,at').eq('id', touchId).maybeSingle());
    if (tcErr) return json({ error: 'lettura tocco fallita, riprova: ' + tcErr.message }, 503);
    if (!tc) return json({ error: 'tocco inesistente', bloccante: true }, 404);
    if (tc.gmail_message_id === msgId && tc.gmail_thread_id) return json({ ok: true, gia_agganciato: true, touch_id: touchId, gmail_thread_id: tc.gmail_thread_id });
    const [ng, { count: nUsato, error: nuErr }] = await Promise.all([
      contattiNegozio(sb, tc.account_id),
      retryOnce(() => sb.from('lead_touches').select('id', { count: 'exact', head: true }).eq('gmail_message_id', msgId).neq('id', touchId)),
    ]);
    if ('errore' in ng) return json({ error: ng.errore }, 503);
    if (nuErr) return json({ error: 'lettura tocchi fallita, riprova: ' + nuErr.message }, 503);
    // Gate 2 (15-10): agganciare il thread di un negozio che ha chiesto di non essere contattato farebbe rientrare i suoi
    // messaggi nel giro automatico; non serve a nessuno, quindi si rifiuta
    if (ng.chiuso) return json({ error: `negozio in opt-out o chiuso (${ng.stage ?? 'stadio n/d'}): niente aggancio`, bloccante: true }, 409);
    if ((nUsato ?? 0) > 0) return json({ error: 'questo messaggio Gmail e\' gia\' agganciato a un altro tocco', bloccante: true }, 409);
    const tl = await tokenLettura(flags);
    if ('errore' in tl) return json({ error: tl.errore }, tl.status);
    const rtokenA = tl.token;
    let gr: Response;
    try { gr = await fetch(`${GMAIL}/messages/${encodeURIComponent(msgId)}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc`, { headers: { Authorization: `Bearer ${rtokenA}` } }); }
    catch (e) { return json({ error: 'Gmail non raggiungibile, niente e\' stato scritto: riprova. ' + scrub((e as Error).message).slice(0, 120) }, 504); }
    const gj = await gr.json().catch(() => ({}));
    if (gr.status === 404) return json({ error: 'messaggio non trovato nella casella info@', bloccante: true }, 404);
    if (!gr.ok) return json({ error: `Gmail messages.get ${gr.status}: ${JSON.stringify(gj).slice(0, 160)}` }, 502);
    const gm = gj as { threadId?: string; labelIds?: string[]; internalDate?: string; payload?: { headers?: { name?: string; value?: string }[] } };
    const gh = (n: string) => (gm.payload?.headers ?? []).filter((h) => h.name?.toLowerCase() === n).map((h) => h.value ?? '').join(', ');
    const blocchiA = bloccantiAggancio({ tocco: tc, messaggioId: msgId, etichette: gm.labelIds ?? [], from: gh('from'), destinatari: `${gh('to')}, ${gh('cc')}`, internalDate: Number(gm.internalDate ?? NaN), indirizziNegozio: ng.indirizzi });
    if (blocchiA.length) return json({ error: 'Aggancio rifiutato: ' + blocchiA.join('; '), bloccante: true }, 422);
    const threadA = String(gm.threadId ?? '');
    if (!threadA) return json({ error: 'Gmail non ha restituito il thread del messaggio' }, 502);
    const { data: upA, error: upAErr } = await sb.from('lead_touches').update({ gmail_message_id: msgId, gmail_thread_id: threadA })
      .eq('id', touchId).is('gmail_thread_id', null).select('id');
    if (upAErr) {
      const dup = upAErr.code === '23505';
      return json({ error: dup ? 'questo messaggio Gmail e\' gia\' agganciato a un altro tocco' : 'aggancio fallito: ' + upAErr.message, bloccante: dup }, dup ? 409 : 500);
    }
    if (!upA?.length) return json({ error: 'il tocco e\' cambiato nel frattempo (gia\' agganciato?): ricarica', bloccante: true }, 409);
    // traccia nei log della edge: chi ha agganciato cosa (nessun indirizzo ne' testo)
    console.log(JSON.stringify({ azione: 'aggancia', chi, touch_id: touchId, gmail_message_id: msgId, gmail_thread_id: threadA }));
    return json({ ok: true, touch_id: touchId, gmail_message_id: msgId, gmail_thread_id: threadA, prima: { gmail_message_id: tc.gmail_message_id, gmail_thread_id: tc.gmail_thread_id } });
  }

  // ------------------------------------------------------------------------------------------ prova
  // v8: il testo del compositore mandato ALLA CASELLA DI CHI E' LOGGATO, per vederlo in una casella vera prima
  // dell'invio. Il destinatario e' l'email del JWT (gia' verificata @amimi.it) e non arriva mai dal client: non e'
  // un secondo canale di invio. Mittente, tipo e codifica sono quelli dell'invio vero; in piu' un follow-up vero
  // parte dentro il thread del tocco precedente (In-Reply-To, References, oggetto del primo invio), la prova no.
  // Nessuna lettura ne' scrittura sui dati: bozza, tocchi, stadio e tetto restano come sono.
  if (action === 'prova') {
    if (!EMAIL_RE.test(userEmail)) return json({ error: 'email del login non valida: prova non inviata', bloccante: true }, 422);
    const oggetto = pulisciOggetto(String(body.oggetto || ''));
    const testo = String(body.testo || '').replace(/\r\n/g, '\n').trim();
    const blocchi = bloccantiProva({ oggetto, testo });
    if (blocchi.length) return json({ error: 'Prova non inviata: ' + blocchi.join('; '), bloccante: true }, 422);
    if (!flags.cs_gmail_sa_key) return json({ error: 'chiave service account assente (app_flags.cs_gmail_sa_key)' }, 500);
    let sa: { client_email: string; private_key: string };
    try { sa = JSON.parse(flags.cs_gmail_sa_key); } catch { return json({ error: 'chiave service account non valida' }, 500); }
    let gtoken = '';
    try { gtoken = await googleAccessToken(sa, SCOPE_SEND); }
    catch (e) { return json({ error: 'autenticazione Google fallita: ' + (e as Error).message.slice(0, 180) }, 502); }
    const mitt = await mittente(sa);
    const oggettoProva = PROVA_PREFISSO + oggetto;
    const mimeProva = [
      `From: ${encHdr('Amimì Milano')} <${mitt.from}>`,
      `To: <${userEmail}>`,
      `Subject: ${encHdr(oggettoProva)}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      wrap76(b64(testo)),
    ].join('\r\n');
    let pr: Response;
    try {
      pr = await fetch(`${GMAIL}/messages/send`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${gtoken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ raw: b64url(new TextEncoder().encode(mimeProva)) }),
      });
    } catch (e) {
      return json({ error: 'Rete giu\' durante la prova: riprova. ' + scrub((e as Error).message).slice(0, 120) }, 504);
    }
    const pj = await pr.json().catch(() => ({}));
    if (!pr.ok) return json({ error: `Gmail ha rifiutato la prova (${pr.status}): ${JSON.stringify(pj).slice(0, 250)}` }, 502);
    return json({ ok: true, prova: true, to: userEmail, from: mitt.from, oggetto: oggettoProva, segnaposto: segnapostoResidui(`${oggetto}\n${testo}`).length, ...(mitt.avviso ? { warnings: [mitt.avviso] } : {}) });
  }

  // ------------------------------------------------------------------------------------------- send
  const draftId = String(body.draft_id || '');
  const sendKey = String(body.send_key || '');
  if (!UUID_RE.test(draftId) || !UUID_RE.test(sendKey)) return json({ error: 'draft_id o send_key non validi' }, 422);
  const tos = destinatari(String(body.to || ''));
  const to = tos.join(', ');
  const oggetto = pulisciOggetto(String(body.oggetto || ''));
  const testo = String(body.testo || '').replace(/\r\n/g, '\n').trim();
  const blocchi = bloccantiInvio({ to, oggetto, testo });
  if (blocchi.length) return json({ error: 'Invio bloccato: ' + blocchi.join('; '), bloccante: true }, 422);

  const { data: dr, error: drErr } = await retryOnce(() => sb.from('lead_drafts').select('id,account_id,stato,send_key,sequenza_tocco,lingua,gmail_message_id').eq('id', draftId).maybeSingle());
  if (drErr) return json({ error: 'lettura bozza fallita, riprova: ' + drErr.message }, 503);
  if (!dr) return json({ error: 'bozza inesistente', bloccante: true }, 404);
  if (dr.stato === 'inviata' && dr.send_key === sendKey) return json({ ok: true, already_sent: true, to, gmail_message_id: dr.gmail_message_id });
  if (dr.stato === 'inviata' || dr.stato === 'in_invio') return json({ error: 'questa bozza e\' gia\' stata inviata (o e\' in invio)', bloccante: true }, 409);
  if (dr.stato === 'scartata') return json({ error: 'bozza scartata', bloccante: true }, 409);
  // v12, Gate 2: una risposta (riga senza numero di tocco) non parte mai come tocco della sequenza a freddo
  if (dr.sequenza_tocco == null) return json({ error: 'questa e\' una risposta, non un tocco della sequenza: si manda dal riquadro "Rispondi"', bloccante: true }, 409);

  // negozio: opt-out e verdetto (una persona ha detto "no" = non si scrive)
  const { data: acc, error: aErr } = await retryOnce(() => sb.from('lead_accounts').select('id,nome,lead_stage,verdetto,stato_ricerca').eq('id', dr.account_id).maybeSingle());
  if (aErr) return json({ error: 'lettura negozio fallita, riprova: ' + aErr.message }, 503);
  if (!acc) return json({ error: 'negozio inesistente', bloccante: true }, 404);
  if (acc.lead_stage === 'opt_out' || acc.lead_stage === 'chiuso_no') return json({ error: `negozio in stadio ${acc.lead_stage}: non si contatta`, bloccante: true }, 409);
  if (acc.verdetto !== 'da_contattare') return json({ error: 'serve il verdetto "Da contattare" prima di scrivere', bloccante: true }, 409);
  if (acc.stato_ricerca === 'rejected') return json({ error: 'negozio scartato dopo la bozza: non si scrive', bloccante: true }, 409);
  const { count: nOpt, error: oErr } = await retryOnce(() => sb.from('lead_contacts').select('id', { count: 'exact', head: true }).eq('account_id', dr.account_id).eq('opt_out', true));
  if (oErr) return json({ error: 'lettura opt-out fallita, riprova: ' + oErr.message }, 503);
  if ((nOpt ?? 0) > 0) return json({ error: 'opt-out registrato su questo negozio: non si contatta', bloccante: true }, 409);
  // l'indirizzo e' testo libero: un opt-out vale per la PERSONA, anche se sta su un altro negozio (es. sede di un gruppo)
  for (const x of tos) {
    const { count: nOptTo, error: otErr } = await retryOnce(() => sb.from('lead_contacts').select('id', { count: 'exact', head: true }).ilike('email', x.replace(/[\\%_]/g, '\\$&')).eq('opt_out', true));
    if (otErr) return json({ error: 'lettura opt-out fallita, riprova: ' + otErr.message }, 503);
    if ((nOptTo ?? 0) > 0) return json({ error: `${x} ha chiesto di non essere contattato`, bloccante: true }, 409);
  }

  // lo stesso tocco registrato A MANO (Gmail + "Segna come inviata") conta come inviato
  const tocco = Number(dr.sequenza_tocco ?? 1);
  const { count: nTocco, error: ntErr } = await retryOnce(() => sb.from('lead_touches').select('id', { count: 'exact', head: true }).eq('account_id', dr.account_id).eq('direzione', 'out').eq('canale', 'email').eq('sequenza_tocco', tocco));
  if (ntErr) return json({ error: 'lettura tocchi fallita, riprova: ' + ntErr.message }, 503);
  if ((nTocco ?? 0) > 0) return json({ error: `il tocco ${tocco} risulta gia' inviato a questo negozio (vedi Timeline)`, bloccante: true }, 409);

  // tetto giornaliero (Regola 20c) sul giorno di ROMA: inviate oggi + quelle in invio. Conteggio head:true.
  // Non atomico con il claim: due invii contemporanei all'ultimo posto passano entrambi (tetto morbido, accettato).
  const tetto = Number.parseInt(flags.lead_tetto_giornaliero || '20', 10);
  if (!Number.isFinite(tetto) || tetto < 0) return json({ error: 'app_flags.lead_tetto_giornaliero non e\' un numero: invio fermo finche\' non viene corretto' }, 500);
  // v12: contano solo le email della sequenza a freddo (con numero di tocco); le risposte a chi ci ha scritto ne restano
  // fuori (decisione owner 15-10: il tetto protegge l'outreach a freddo)
  const { count: nOggi, error: cErr } = await retryOnce(() => sb.from('lead_drafts').select('id', { count: 'exact', head: true }).not('sequenza_tocco', 'is', null).or(`stato.eq.in_invio,sent_at.gte.${inizioGiornoRoma()}`));
  if (cErr) return json({ error: 'conteggio invii fallito, riprova: ' + cErr.message }, 503);
  if ((nOggi ?? 0) >= tetto) return json({ error: `tetto di ${tetto} invii al giorno raggiunto`, bloccante: true }, 429);

  // follow-up: stesso thread Gmail del tocco precedente (threadId, che vale solo nella NOSTRA casella) piu' gli header
  // In-Reply-To/References letti dal messaggio precedente con lo scope readonly, come fa cs-send: senza quegli header il
  // destinatario riceve un "Re:" che apre una conversazione nuova. Senza thread niente "Re:" finto; con thread, un
  // oggetto che inizia per "Re:" riprende quello del primo invio (Gmail incrocia anche l'oggetto).
  const warnings: string[] = [];
  const { data: prevT, error: ptErr } = await retryOnce(() => sb.from('lead_touches').select('gmail_thread_id,gmail_message_id,subject').eq('account_id', dr.account_id).eq('direzione', 'out').eq('canale', 'email').not('gmail_thread_id', 'is', null).order('at', { ascending: false }).limit(1));
  if (ptErr) return json({ error: 'lettura thread fallita, riprova: ' + ptErr.message }, 503);
  const prev = tocco > 1 ? (prevT?.[0] ?? null) : null;
  const threadId: string | null = prev?.gmail_thread_id ?? null;
  const oggettoInvio = threadId
    ? (/^\s*(re|r)\s*:/i.test(oggetto) && prev?.subject ? 'Re: ' + String(prev.subject).replace(/^\s*(re|r)\s*:\s*/i, '') : oggetto)
    : oggetto.replace(/^\s*(re|r)\s*:\s*/i, '');

  if (!flags.cs_gmail_sa_key) return json({ error: 'chiave service account assente (app_flags.cs_gmail_sa_key)' }, 500);
  let sa: { client_email: string; private_key: string };
  try { sa = JSON.parse(flags.cs_gmail_sa_key); } catch { return json({ error: 'chiave service account non valida' }, 500); }
  let gtoken = '';
  try { gtoken = await googleAccessToken(sa, SCOPE_SEND); }
  catch (e) { return json({ error: 'autenticazione Google fallita: ' + (e as Error).message.slice(0, 180) }, 502); }
  const mitt = await mittente(sa);
  if (mitt.avviso) warnings.push(mitt.avviso);
  let inReplyTo = '', references = '';
  if (threadId && prev?.gmail_message_id) {
    try {
      const rtoken = await googleAccessToken(sa, SCOPE_READ);
      const mr = await fetch(`${GMAIL}/messages/${encodeURIComponent(String(prev.gmail_message_id))}?format=metadata&metadataHeaders=Message-ID&metadataHeaders=References`, { headers: { Authorization: `Bearer ${rtoken}` } });
      const mj = await mr.json().catch(() => ({}));
      const hs = (mj?.payload?.headers ?? []) as { name?: string; value?: string }[];
      const hdr = (n: string) => hs.find((h) => h.name?.toLowerCase() === n)?.value ?? '';
      const mid = mr.ok ? hdr('message-id') : '';
      if (mid) { inReplyTo = mid; references = (hdr('references') ? hdr('references') + ' ' : '') + mid; }
      else warnings.push(`header di reply non impostati (Gmail ${mr.status}): il follow-up si vede come thread solo nella nostra casella`);
    } catch (e) {
      warnings.push('header di reply non impostati: ' + (e as Error).message.slice(0, 120));
    }
  }

  // claim atomico: solo UNA richiesta porta la bozza in 'in_invio'. L'indice unico (account, tocco) della
  // migr 0139 fa fallire qui il secondo invio dello stesso tocco allo stesso negozio.
  const { data: claimed, error: clErr } = await sb.from('lead_drafts')
    .update({ stato: 'in_invio', send_key: sendKey, to_email: to, oggetto: oggettoInvio, testo, sent_by: chi, errore: null, updated_at: new Date().toISOString() })
    .eq('id', draftId).in('stato', ['proposta', 'approvata', 'errore']).select('id');
  if (clErr) {
    const dup = /duplicate key|unique/i.test(clErr.message);
    return json({ error: dup ? `il tocco ${dr.sequenza_tocco} e' gia' stato inviato a questo negozio` : 'blocco della bozza fallito: ' + clErr.message, bloccante: dup }, dup ? 409 : 500);
  }
  if (!claimed?.length) return json({ error: 'la bozza e\' cambiata nel frattempo (gia\' in invio?): ricarica', bloccante: true }, 409);

  const mime = [
    `From: ${encHdr('Amimì Milano')} <${mitt.from}>`,
    `To: ${tos.map((x) => `<${x}>`).join(', ')}`,
    `Subject: ${encHdr(oggettoInvio)}`,
    ...(inReplyTo ? [`In-Reply-To: ${inReplyTo}`] : []),
    ...(references ? [`References: ${references}`] : []),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrap76(b64(testo)),
  ].join('\r\n');
  let sr: Response;
  try {
    sr = await fetch(`${GMAIL}/messages/send`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${gtoken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw: b64url(new TextEncoder().encode(mime)), ...(threadId ? { threadId } : {}) }),
    });
  } catch (e) {
    // esito INCERTO (la richiesta puo' essere arrivata a Gmail): la bozza resta 'in_invio' e blocca il tocco.
    // Si sblocca a mano dopo aver guardato "Posta inviata" (azione sblocca), mai con un reinvio automatico.
    return json({ error: 'Rete giu\' durante l\'invio: esito incerto. Controlla "Posta inviata" di info@amimi.it prima di riprovare. ' + (e as Error).message.slice(0, 120), bloccante: true, incerto: true }, 504);
  }
  const sj = await sr.json().catch(() => ({}));
  if (!sr.ok) {
    const msg = `Gmail ha rifiutato l'invio (${sr.status}): ${JSON.stringify(sj).slice(0, 250)}`;
    const { error: eErr } = await sb.from('lead_drafts').update({ stato: 'errore', errore: msg, updated_at: new Date().toISOString() }).eq('id', draftId);
    return json({ error: msg + (eErr ? ' (e la bozza e\' rimasta in invio: sbloccala)' : '') }, 502);
  }
  // da qui la mail E' PARTITA: gli errori successivi sono avvisi, mai un fallimento dell'invio
  const gmailMsgId = String((sj as { id?: string }).id ?? '') || null;
  const gmailThreadId = String((sj as { threadId?: string }).threadId ?? '') || null;
  if (!gmailMsgId) warnings.push('Gmail non ha restituito l\'id del messaggio: il tocco e\' registrato senza');
  const nowIso = new Date().toISOString();
  const { error: upErr } = await sb.from('lead_drafts').update({ stato: 'inviata', sent_at: nowIso, gmail_message_id: gmailMsgId, gmail_thread_id: gmailThreadId, updated_at: nowIso }).eq('id', draftId);
  if (upErr) warnings.push('email partita, ma lo stato della bozza non e\' stato aggiornato: ' + upErr.message);

  const codice = dr.lingua === 'en' ? 'boutique_en' : 'boutique_it';
  const { data: next, error: nErr } = await sb.from('lead_sequences').select('tocco,giorni_attesa').eq('codice', codice).eq('tocco', tocco + 1).eq('attiva', true).maybeSingle();
  if (nErr) warnings.push('prossimo follow-up non calcolato: ' + nErr.message);
  const nextAt = next ? new Date(Date.now() + Number(next.giorni_attesa) * 864e5).toISOString().slice(0, 10) : null;
  const touch = {
    account_id: dr.account_id, canale: 'email', direzione: 'out', gmail_message_id: gmailMsgId, gmail_thread_id: gmailThreadId,
    subject: oggettoInvio, body_clean: testo, stage_prima: acc.lead_stage, sequenza_tocco: tocco, chi,
    prossima_azione: next ? `follow-up ${next.tocco} di 4` : 'chiusura: nessun altro tocco', prossima_azione_at: nextAt,
  };
  const { error: tErr } = gmailMsgId
    ? await sb.from('lead_touches').upsert(touch, { onConflict: 'gmail_message_id', ignoreDuplicates: true })
    : await sb.from('lead_touches').insert(touch);
  if (tErr) warnings.push('email partita, ma il tocco non e\' stato registrato: registralo a mano. ' + tErr.message);

  return json({ ok: true, to, from: mitt.from, oggetto: oggettoInvio, gmail_message_id: gmailMsgId, prossimo: nextAt, ...(warnings.length ? { warnings } : {}) });
});
