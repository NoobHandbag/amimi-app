import { useEffect, useRef, useState } from 'react';
import { csClient, EMAIL_TEAM_TESTO } from '../lib/csClient';
import { pushBack, popBack } from '../lib/backnav';
import { fetchCoda, fetchConcluse, cursoreDi, PAGINA_CONCLUSE, isChatSito, fetchRumore, fetchMessages, csPollNow, setCategoria, setStato, addNoise, removeNoise, fetchContext, fetchCaseData, generateOptions, proposteDa, refineDraft, sendReply, recordRamo, ultimaBozza, salvaTestoBozza, getAiConfig, setAiIstruzioni, catEmoji, CS_CATEGORIES, CASE_CATS } from '../lib/csApi';
import type { CsConversation, CsMessage, Canale, CsContext, DraftOption, CaseData, Stato, BozzaSalvata, Proposte } from '../lib/csApi';
import AppBar from '../components/AppBar';
import { ChatThread, ChatScheda } from './AssistenzaChat';
import Icon from '../components/Icon';
import '../styles/screens/assistenza.css';

// email in testo semplice: preserva gli a-capo (CSS pre-wrap) e collassa i vuoti multipli (feedback 24-07)
const cleanBody = (t: string) => (t || '').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
// 31-10 (cs-classify v9, CASI_APERTI n.54): il PASSAGGIO del chatbot di Shopify Inbox. Quando il chatbot
// passa la chat al team, la notifica dice solo "Agent transferred this conversation to your team for
// further support": la domanda della cliente NON c'e', resta in Inbox. Lo si dice in italiano e si
// manda in Inbox, invece di mostrare una frase inglese che sembra un messaggio della cliente.
// Stessa regex di `isPassaggioAgente` in cs-classify (tests/cs_passaggio.mjs le confronta). ANCORATA:
// e' un passaggio solo un testo che e' SOLO la frase del chatbot; parole della cliente nello stesso
// messaggio non verrebbero mai nascoste (Gate 2 del 31-10, B2).
const RE_PASSAGGIO_AGENTE = /^\s*agent\s+transferred\s+this\s+conversation\s+to\s+your\s+team(?:\s+for\s+further\s+support)?\.?\s*$/i;
const TESTO_PASSAGGIO = '🤖 Il chatbot di Shopify ha passato questa chat al team. La domanda della cliente non arriva per email: leggila in Inbox.';
const isPassaggio = (t: string | null | undefined) => RE_PASSAGGIO_AGENTE.test(t || '');
// anteprima di una card di CHAT: il passaggio del chatbot detto in chiaro
const snipOf = (c: { canale?: string | null; snippet?: string | null; subject?: string | null }) =>
  c.canale === 'chat_notifica' && isPassaggio(c.snippet) ? '🤖 Passata dal chatbot di Shopify: la domanda è in Inbox' : (c.snippet || c.subject || '');
// mittenti CONDIVISI di Shopify (chat del sito, modulo contatti): non si bloccano mai (cs-api v12)
const isMittenteShopify = (s: string) => /@(?:shopify\.com|mailer\.shopify\.com|shopifyemail\.com)$/.test((s || '').trim().toLowerCase());
// notifica chat Shopify Inbox: le sole parole del mittente, senza il boilerplate della notifica
const estraiChat = (t: string) => {
  const s = cleanBody(t);
  const m = s.match(/new message from[^\n]*\n+([\s\S]*?)\n+\s*Sent via Inbox/i);
  return m ? m[1].trim() : s;
};
// le parole di un messaggio di chat: body_clean (cs-sync) o, se manca, estratte dal grezzo
const testoChat = (m: CsMessage) => m.body_clean ?? estraiChat(m.body_text || '');
const cleanChatBody = (t: string) => {
  const corpo = estraiChat(t);
  return isPassaggio(corpo) ? TESTO_PASSAGGIO : corpo;
};
// deep-link alla conversazione esatta in Shopify Inbox: e' nel corpo di ogni notifica ("Reply in Inbox")
const inboxUrlOf = (ms: CsMessage[] | null): string | null => {
  for (const m of [...(ms ?? [])].reverse()) {
    const hit = (m.body_text || '').match(/https:\/\/inbox\.shopify\.com\/store\/[\w-]+\/conversations\/open\/[\w-]+/);
    if (hit) return hit[0];
  }
  return null;
};

// Sezione Assistenza clienti — FASE 1: SOLA LETTURA dietro login Supabase Auth.
// Login = solo cancello (@amimi.it); l'identita' che firma (Benny/Ginni) e' un selettore in-tool,
// ricordato per dispositivo (design 3.4). Niente AI, niente bozze, niente invio (Fasi 2-4).

const IDENTS: Record<string, { n: string; cls: string }> = { B: { n: 'Benedetta', cls: 'cs-b' }, G: { n: 'Ginevra', cls: 'cs-g' }, A: { n: 'Ale', cls: 'cs-a' } };
const KEY_BY_NAME: Record<string, string> = { Benedetta: 'B', Ginevra: 'G', Ale: 'A' };
// Foto profilo (rounded): file in web/public/avatars/. Se il file manca -> fallback all'iniziale colorata.
const AVATAR_SRC: Record<string, string> = { B: 'avatars/benedetta.jpg', G: 'avatars/ginevra.jpg', A: 'avatars/ale.jpg' };

function Avatar({ k, size = 30 }: { k: string; size?: number }) {
  const [err, setErr] = useState(false);
  const id = IDENTS[k];
  if (!id) return null;
  if (err || !AVATAR_SRC[k]) return <span className={'cs-av ' + id.cls} style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }}>{k}</span>;
  return <img className="cs-avimg" src={import.meta.env.BASE_URL + AVATAR_SRC[k]} alt={id.n} style={{ width: size, height: size }} onError={() => setErr(true)} />;
}
// 13-11 (chat del sito pezzo 6, punto 2 di PROPOSTA_chat_sito 7.6): chat_sito = la chat nostra del sito, chat_notifica =
// le notifiche delle chat di Shopify Inbox ("Chat Inbox", dopo la pulizia "Chat Inbox (allarme)", 12.5).
const CANALI: Record<Canale, string> = { email_diretta: '✉️ email', form_contatto: '📝 form sito', form_evento: '💍 form evento', chat_notifica: '💬 chat Inbox', chat_sito: '💬 chat sito', rumore: '🔕 rumore' };
// coda (tema A, 23-10): canali e flag senza emoji. Il thread tiene CANALI e FLAG_LABEL fino alla sua PR.
const CANALE_CODA: Record<Canale, string> = { email_diretta: 'Email', form_contatto: 'Form sito', form_evento: 'Form evento', chat_notifica: 'Chat Inbox', chat_sito: 'Chat sito', rumore: 'Rumore' };
const BUCKETS: [string, string][] = [['oggi', 'Oggi'], ['ieri', 'Ieri'], ['sett', 'Questa settimana'], ['vecchie', 'Piu’ vecchie']];
const TONO_LABEL: Record<string, string> = { breve: '⚡ Breve', calda: '💛 Calda', formale: '🎩 Formale', bozza: '✍️ Bozza' };
// v18: perche' il sistema NON dice entro/fuori pur avendo l'ordine sotto gli occhi.
const NON_APP_UI: Record<string, string> = {
  rimborsato: 'Ordine gia’ rimborsato per intero: il caso e’ chiuso a favore della cliente. La bozza riconosce il rimborso e non parla di finestra.',
  rimborsato_parziale: 'Ordine gia’ rimborsato in parte: la bozza riconosce il rimborso parziale senza dare per scontato a cosa si riferisce.',
  annullato: 'Ordine annullato: niente finestra da calcolare. La bozza riconosce l’annullamento.',
  pre_ritiro: 'Merce non ancora ritirata dal corriere: non c’e’ niente da rendere. La bozza non parla di reso ne’ di rientro.',
};
const SHOPIFY_INBOX = 'https://admin.shopify.com/store/amimi-10000/apps/inbox';
// Fase 4: canali con INVIO dall'app (chat = solo copia + deep-link Inbox; rumore = niente)
const CAN_SEND: Set<Canale> = new Set(['email_diretta', 'form_contatto', 'form_evento']);

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
function bucketOf(iso: string | null): string {
  if (!iso) return 'vecchie';
  const d = new Date(iso), now = new Date(), y = new Date(now); y.setDate(now.getDate() - 1);
  if (sameDay(d, now)) return 'oggi';
  if (sameDay(d, y)) return 'ieri';
  const weekAgo = new Date(now); weekAgo.setDate(now.getDate() - 7);
  return d >= weekAgo ? 'sett' : 'vecchie';
}
function fmtWhen(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso), now = new Date(), y = new Date(now); y.setDate(now.getDate() - 1);
  const hm = d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
  if (sameDay(d, now)) return hm;
  if (sameDay(d, y)) return 'ieri ' + hm;
  return d.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit' });
}
const nmeOf = (c: CsConversation) => c.customer_name || c.customer_email || '(senza nome)';
// 3.5: le date del pannello CASO arrivano ISO ("2026-07-24") e comparivano cosi' a video, mentre
// tutto il resto del tool (e le istruzioni AI) parla italiano. Solo presentazione: il dato non si tocca.
const fmtData = (s: string | null | undefined): string => {
  if (!s) return '';
  const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(s);
};
// 3.7: sulle chat del sito il nome della cliente non arriva (limite noto del canale) e al suo posto
// finiva l'indirizzo email grezzo, ripetuto sopra ogni bolla. Meglio la parte prima della chiocciola,
// che e' quasi sempre il nome: l'indirizzo per esteso resta nella testata della conversazione.
const primoNomeOf = (c: CsConversation): string => {
  const n = (c.customer_name || '').trim();
  if (n) return n.split(' ')[0];
  const mail = (c.customer_email || '').trim();
  if (!mail) return 'Cliente';
  const local = mail.split('@')[0].replace(/[._-]+/g, ' ').trim();
  if (!local) return 'Cliente';
  return local.length > 22 ? local.slice(0, 22) + '…' : local;
};

// brief cs_crop_e_dati_falsi 5.2: le ALTRE conversazioni ancora aperte della stessa cliente.
// Il caso che l'ha fatto emergere: una cliente ha scritto quattro volte in cinque giorni per lo
// stesso ordine gia' evaso, le prime tre sono rimaste senza risposta, e nel tool erano tre card
// separate che l'operatrice apriva come tre problemi diversi. Nessuna delle misure poteva vederlo,
// perche' guardano una conversazione alla volta. Costo zero: la lista delle conversazioni e' gia'
// tutta nel client, non serve nessun recupero.
// 13-11 (punto 25 di PROPOSTA_chat_sito 7.6): mai con una chat del sito, in nessuno dei due versi. L'email di una chat e'
// solo DICHIARATA nel widget: chi scrive l'email di un'altra persona non deve finire trattato come lei, accanto alle sue
// email. La chat ha la sua riga "stessa email dichiarata, non verificata" (AssistenzaChat).
const altreAperte = (c: CsConversation, tutte: CsConversation[] | null): CsConversation[] => {
  const mail = (c.customer_email || '').trim().toLowerCase();
  if (!mail || isChatSito(c)) return [];
  return (tutte ?? []).filter((x) => x.id !== c.id && x.stato !== 'fatto' && x.canale !== 'rumore' && !isChatSito(x)
    && (x.customer_email || '').trim().toLowerCase() === mail);
};

const FLAG_LABEL: Record<string, string> = { sollecito: '⏱ sollecito', reclamo_assistenza: '⚠️ reclamo', chiusura: '✅ chiusura', passaggio_agente: '🤖 dal chatbot', prova: '🧪 prova' };
const FLAG_CODA: Record<string, string> = { sollecito: 'Sollecito', reclamo_assistenza: 'Reclamo', chiusura: 'Chiusura', passaggio_agente: 'Dal chatbot', prova: 'Prova' };
// sulla chat del sito il passaggio e' la cliente che ha chiesto una persona, non il chatbot di Inbox
const flagLab = (c: CsConversation, f: string, mappa: Record<string, string>): string | undefined => {
  if (!isChatSito(c) || f !== 'passaggio_agente') return mappa[f];
  const ora = c.stato === 'da_fare';   // presa o conclusa: l'ha chiesta, non la chiede piu' (Gate 2, C10)
  return mappa === FLAG_LABEL ? (ora ? '🙋 chiede una persona' : '🙋 ha chiesto una persona') : (ora ? 'Chiede una persona' : 'Ha chiesto una persona');
};
// stato a parole; D-11: una chat del sito rimasta alle risposte fisse e' fra le Concluse come "Gestita dal bot"
const statoConclusa = (c: CsConversation): string => c.stato_by === 'auto' ? 'Chiusa da sola' : c.stato_by === 'bot' ? 'Gestita dal bot' : `Conclusa${c.stato_by ? ` · ${c.stato_by}` : ''}`;
const isUrg = (c: CsConversation) => c.urgente === true;
// La coda mette gli urgenti in cima, poi per anzianita' del messaggio (piu' recente prima) (design 6.4).
const urgSort = (a: CsConversation, b: CsConversation) => {
  if (isUrg(a) !== isUrg(b)) return isUrg(a) ? -1 : 1;
  return (b.last_msg_at || '').localeCompare(a.last_msg_at || '');
};

// Badge riga: categoria (o "da confermare"), urgenza col motivo, flag. Sulle card della coda.
function Badges({ c }: { c: CsConversation }) {
  const daConfermare = !c.categoria && c.categoria_source === 'ai_low';
  return (
    <div className="cs-badges">
      {c.categoria && <span className="cs-badge cs-cat">{c.categoria}</span>}
      {daConfermare && <span className="cs-badge cs-confirm">Da confermare</span>}
      {isUrg(c) && <span className="cs-badge cs-urg">{c.urgenza_motivo ? `Urgente · ${c.urgenza_motivo}` : 'Urgente'}</span>}
      {(c.flags ?? []).filter((f) => f !== 'urgente' && FLAG_CODA[f]).map((f) => (
        <span key={f} className="cs-badge cs-flag">{flagLab(c, f, FLAG_CODA)}</span>
      ))}
    </div>
  );
}

// v33 (Gate 2, C2): giorno e ora nello stesso fuso (quello del dispositivo). Prima il giorno veniva
// dalla stringa UTC e l'ora dal fuso locale: una bozza delle 00:30 di Roma risultava del giorno prima.
const giornoLocale = (iso: string) => new Date(iso).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' });
const oraLocale = (iso: string) => new Date(iso).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });

export default function Assistenza({ onBack }: { onBack: () => void }) {
  const [session, setSession] = useState<'loading' | 'in' | 'out'>('loading');
  const [ident, setIdentS] = useState(() => localStorage.getItem('amimi_cs_ident') || '');
  const setIdent = (k: string) => { setIdentS(k); localStorage.setItem('amimi_cs_ident', k); };
  const [view, setView] = useState<'coda' | 'thread' | 'rumore' | 'chat'>('coda');
  // chat di prova (flag `prova`, sez. 13 della proposta): fuori dalla coda, salvo questa scelta del dispositivo
  const [mostraProve, setMostraProveS] = useState(() => { try { return localStorage.getItem('amimi_cs_prove') === '1'; } catch { return false; } });
  const setMostraProve = (v: boolean) => { setMostraProveS(v); try { localStorage.setItem('amimi_cs_prove', v ? '1' : '0'); } catch { /* niente */ } };
  // concluse piu' vecchie della prima pagina (punto 6 di 7.6): si caricano a richiesta
  const [altreConcluse, setAltreConcluse] = useState(false);
  const [caricoConcluse, setCaricoConcluse] = useState(false);
  const [filtro, setFiltro] = useState<'dafare' | 'incorso' | 'fatte' | 'tutte'>('dafare');
  const [savingStato, setSavingStato] = useState(false);
  // swipe sulle card (mobile): trascina a sinistra oltre soglia = conclusa
  const swipeRef = useRef<{ id: string; x0: number; dx: number } | null>(null);
  const suppressOpenRef = useRef('');
  const [swipeDx, setSwipeDx] = useState<{ id: string; dx: number } | null>(null);
  const [codaView, setCodaView] = useState<'tema' | 'tempo'>('tempo');
  const [savingCat, setSavingCat] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [ctx, setCtx] = useState<CsContext | null>(null);
  const [caso, setCaso] = useState<CaseData | null>(null);
  const [confirmDate, setConfirmDate] = useState('');
  const [casoBusy, setCasoBusy] = useState(false);
  const [options, setOptions] = useState<DraftOption[] | null>(null);
  // cs-assist v17: la generazione a 3 opzioni si e' interrotta e la edge ha ripiegato su una bozza
  // sola. Prima non lo diceva nessuno e sembrava un capriccio del tool (caso S10 del benchmark).
  const [fallbackSingola, setFallbackSingola] = useState(false);
  const [troncate, setTroncate] = useState(0);   // v19: opzioni tagliate a meta' arrivate comunque
  // v24 (schema RAMI): 'rami' = le alternative sono ESITI con un titolo, non toni. `draftId` serve a
  // registrare, dopo l'invio, quale esito e' stato scelto davvero (dataset dei casi predefiniti).
  const [schema, setSchema] = useState<'rami' | 'toni'>('toni');
  const [draftId, setDraftId] = useState<string | null>(null);
  // parte 3: la bozza gia' salvata per questa conversazione. Si MOSTRA, non si carica da sola:
  // ricaricarla d'ufficio sovrascriverebbe senza chiedere quello che l'operatrice sta guardando.
  const [bozzaSalvata, setBozzaSalvata] = useState<BozzaSalvata | null>(null);
  // v33: le proposte a schermo vengono da una bozza gia' pronta (ISO di quando e' stata scritta), non da un click
  const [pronte, setPronte] = useState<string | null>(null);
  const genRef = useRef(false);   // Gate 2 (B3): generazione a mano in corso (letto da callback asincrone)
  // guardia race (audit #7): le risposte async di un thread APERTO PRIMA non devono scrivere sul corrente
  const threadRef = useRef('');
  const [selIdx, setSelIdx] = useState(0);
  const [daVer, setDaVer] = useState(0);
  // linter di aderenza: numeri/date/URL della bozza NON trovati nei dati reali (calcolato server-side)
  const [nonGrounded, setNonGrounded] = useState<string[]>([]);
  const [fonti, setFonti] = useState<string[]>([]);
  const [bozzaText, setBozzaText] = useState('');
  const [genBozza, setGenBozza] = useState(false);
  const [refineTxt, setRefineTxt] = useState('');
  const [refining, setRefining] = useState(false);
  const [copied, setCopied] = useState(false);
  // Fase 4: invio dall'app. sendKey (uuid) nasce all'apertura del dialog = anti doppio invio
  // (doppio click / retry di rete portano la stessa chiave, la edge non spedisce due volte).
  const [sendOpen, setSendOpen] = useState(false);
  const [sendKey, setSendKey] = useState('');
  const [sending, setSending] = useState(false);
  const [sendErr, setSendErr] = useState('');
  // 3.1: il rifiuto e' STRUTTURALE (cs-send v7, `bloccante`)? Allora "Invia adesso" si spegne: nella
  // UAT restava acceso sotto il messaggio rosso e l'operatrice ripremeva senza capire.
  const [sendBloccato, setSendBloccato] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);   // invio riuscito per QUESTO testo (si azzera se il testo cambia)
  const [convs, setConvs] = useState<CsConversation[] | null>(null);
  const [rumore, setRumore] = useState<CsConversation[] | null>(null);
  const [current, setCurrent] = useState<CsConversation | null>(null);
  const [msgs, setMsgs] = useState<CsMessage[] | null>(null);
  const [menu, setMenu] = useState(false);
  const [err, setErr] = useState('');
  const [email, setEmail] = useState('');
  const [pwd, setPwd] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  // toast (feedback swipe + azioni). undo opzionale.
  const [toast, setToast] = useState<{ msg: string; undo?: () => void } | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const showToast = (msg: string, undo?: () => void) => {
    setToast({ msg, undo });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 4500);
  };

  useEffect(() => {
    csClient.auth.getSession().then(({ data }) => setSession(data.session ? 'in' : 'out'));
    const { data: sub } = csClient.auth.onAuthStateChange((_e, s) => setSession(s ? 'in' : 'out'));
    return () => sub.subscription.unsubscribe();
  }, []);

  // Back del browser / swipe-back: da un thread (o dal rumore) torna alla CODA, non fuori dall'app.
  // Push di uno stato quando si apre un sotto-livello; il popstate lo consuma riportando alla coda (feedback 24-07).
  // UAT 02-08, "Indietro riporta alla home". LA CAUSA VERA, e non era la contabilita' dei livelli:
  // questa pagina si era costruita una history PARALLELA (pushState + popstate propri) accanto alla
  // pila condivisa dell'app (`lib/backnav.ts`), che ha un suo listener `popstate`. Entrando nella
  // sezione, `go('assistenza')` registra in quella pila l'handler "torna alla home"; aprendo un
  // thread, la pagina spingeva una entry di history SENZA dirlo alla pila. Alla prima "‹ Coda" il
  // popstate svegliava ENTRAMBI i listener e backnav estraeva il suo unico handler, cioe' proprio
  // "torna alla home", che vince perche' cambia tab e smonta la sezione. Ora i sotto-livelli
  // dell'Assistenza usano il contratto condiviso: un handler per gradino, nell'ordine giusto, e chi
  // esce dalla sezione resta in fondo alla pila dov'e' sempre stato.
  const [daDove, setDaDove] = useState<'coda' | 'rumore'>('coda');
  const entra = (sotto: 'thread' | 'rumore' | 'chat', da: 'coda' | 'rumore') => {
    if (sotto === 'thread') setDaDove(da);
    pushBack(() => { setMenu(false); setView(da); });
  };
  // il bottone di chiusura consuma la SUA entry (popBack), col ripiego se la pila e' gia' vuota
  const goCoda = () => popBack(() => { setMenu(false); setView('coda'); });

  useEffect(() => {
    if (session !== 'in' || !ident) return;
    setErr(''); setConvs(null); setAltreConcluse(false);
    fetchCoda().then((r) => { setConvs(r.convs); setAltreConcluse(r.altreConcluse); }).catch((e: Error) => setErr(e.message));
  }, [session, ident]);
  // ogni rilettura della coda passa da qui: prima pagina delle concluse e stato del bottone "piu' vecchie" insieme (Gate 2, B1)
  const ricaricaCoda = async (): Promise<CsConversation[]> => {
    const r = await fetchCoda();
    setConvs(r.convs); setAltreConcluse(r.altreConcluse);
    return r.convs;
  };
  const caricaConcluse = async () => {
    setCaricoConcluse(true); setErr('');
    try {
      const altre = await fetchConcluse(cursoreDi(convs ?? []));
      setConvs((prev) => { const ids = new Set((prev ?? []).map((x) => x.id)); return [...(prev ?? []), ...altre.filter((x) => !ids.has(x.id))]; });
      setAltreConcluse(altre.length >= PAGINA_CONCLUSE);
    } catch (e) { setErr((e as Error).message); }
    setCaricoConcluse(false);
  };

  // "Aggiorna": forza un giro di lettura posta (come il cron) + ricarica la coda, per non aspettare i 2'.
  const doRefresh = async () => {
    setRefreshing(true); setErr('');
    await csPollNow();
    try { await ricaricaCoda(); if (rumore) setRumore(await fetchRumore()); } catch (e) { setErr((e as Error).message); }
    setRefreshing(false);
  };

  const doLogin = async () => {
    setBusy(true); setErr('');
    const { error } = await csClient.auth.signInWithPassword({ email: email.trim(), password: pwd });
    setBusy(false);
    if (error) setErr('Accesso non riuscito. Controlla email e password.');
    else setPwd('');
  };
  // "Accedi con Google": redirect OAuth. Niente `hd`: con due domini del team (migr 0161) il suggerimento
  // amimi.it nascondeva gli account dell'altro; il vincolo vero e' la RLS (email_del_team). Al ritorno il client raccoglie la
  // sessione dall'URL (detectSessionInUrl) e onAuthStateChange porta dentro. Se il provider Google
  // non e' ancora attivo nel pannello Supabase, signInWithOAuth ritorna errore e resta email/password.
  const doGoogle = async () => {
    setBusy(true); setErr('');
    const { error } = await csClient.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: window.location.origin + import.meta.env.BASE_URL, queryParams: { prompt: 'select_account' } },
    });
    if (error) { setBusy(false); setErr('Google non ancora attivo (manca il setup nel pannello Supabase). Per ora accedi con email/password qui sotto.'); }
  };
  const logout = async () => { setMenu(false); await csClient.auth.signOut(); setConvs(null); setCurrent(null); setView('coda'); };
  // Motore verdetti: carica il caso (reso/cambio/indirizzo) calcolato dal sistema. Best-effort:
  // se l'edge live non ha ancora `case_data` (deploy pending) il pannello semplicemente non appare.
  const loadCaso = (tid: string, deliveredAt?: string) => {
    setCasoBusy(true);
    fetchCaseData(tid, deliveredAt)
      .then((cd) => {
        if (threadRef.current !== tid) return;
        setCaso(cd);
        // v31: una data di consegna rifiutata dal motore (prima dell'ordine, nel futuro, inesistente)
        // lascia il reso 'sconosciuto': lo si dice, altrimenti il clic sembra non aver fatto niente.
        if (deliveredAt && cd.categoria !== 'Modifica / correzione indirizzo' && cd.verificato && cd.reso.verdetto === 'sconosciuto') {
          setErr(`Data di consegna ${fmtData(deliveredAt)} non accettata: e’ prima dell’ordine o nel futuro. Controlla dal tracking.`);
        } else if (deliveredAt) setErr('');
      })
      .catch(() => { if (threadRef.current === tid) setCaso(null); })
      .finally(() => { if (threadRef.current === tid) setCasoBusy(false); });
  };
  const openThread = async (c: CsConversation) => {
    entra('thread', view === 'rumore' ? 'rumore' : 'coda');
    threadRef.current = c.id;
    setCurrent(c); setMsgs(null); setView('thread'); setErr('');
    setCtx(null); setCaso(null); setConfirmDate(''); setOptions(null); setBozzaText(''); setFonti([]); setRefineTxt(''); setCopied(false); setNonGrounded([]); setBozzaSalvata(null); setPronte(null);
    setSendOpen(false); setSending(false); setSendErr(''); setSendBloccato(false); setSentTo(null);
    let letti: CsMessage[] | null = null;
    try { const m = await fetchMessages(c.id); letti = m; if (threadRef.current === c.id) setMsgs(m); }
    catch (e) { if (threadRef.current === c.id) setErr((e as Error).message); }
    // chat del sito (punti 3 e 13 di 7.6): niente bozze, contesto ne' verdetti AI; il pannello della chat legge da se'
    if (isChatSito(c)) return;
    // parte 3: c'e' gia' una bozza per questa conversazione? Lettura diretta col JWT, nessuna spesa
    // AI. Best-effort: se fallisce si continua come prima, con "Genera".
    // cs-assist v33 (24-11): se la bozza ha le proposte complete, nessuno l'ha ritoccata e dopo non e'
    // successo niente nel thread, le proposte si mostrano SUBITO (di solito le ha scritte il cron prima
    // che qualcuno aprisse). All'apertura non c'e' ancora niente sullo schermo da sovrascrivere. Se il
    // thread e' andato avanti, o la bozza e' ritoccata, resta il riquadro "C'e' gia' una bozza" di prima.
    ultimaBozza(c.id).then((b) => {
      if (threadRef.current !== c.id) return;
      setBozzaSalvata(b);
      // Gate 2 (B3): se intanto l'operatrice ha premuto Genera, la generazione vince
      if (!b || !b.risposta || b.edited || letti === null || genRef.current) return;
      // Gate 2 (A2): fresca = nessun messaggio piu' recente di quello su cui la bozza si basa
      // (base_msg_at; created_at solo per le bozze di prima della v33). Date confrontate come istanti.
      const base = Date.parse(String(b.risposta.base_msg_at ?? b.created_at));
      const fresca = Number.isFinite(base) && !letti.some((m) => m.sent_at && Date.parse(m.sent_at) > base);
      if (fresca) { applicaProposte({ ...proposteDa(b.risposta), draftId: b.id }); setPronte(b.created_at); }
    }).catch(() => { /* niente */ });
    // Contesto (link ordine + storico acquisti): nessuna spesa AI, best-effort (non blocca il thread).
    // Vale anche per la chat del sito (dal 26-07): se il visitatore ha lasciato l'email, storia e ordine si agganciano.
    if (c.canale !== 'rumore') {
      fetchContext(c.id).then((x) => { if (threadRef.current === c.id) setCtx(x); }).catch(() => { /* testata best-effort */ });
      if (c.categoria && CASE_CATS.has(c.categoria)) loadCaso(c.id);
    }
  };
  // Fase 3: 3 opzioni di risposta con dati reali (edge cs-assist, JWT). Recupero dati deterministico + Gemini.
  // v33: le proposte arrivano o dalla generazione live o da una bozza salvata: stesso caricamento.
  const applicaProposte = (r: Proposte) => {
    setOptions(r.options); setSelIdx(0); setBozzaText(r.options[0]?.testo ?? ''); setDaVer(r.options[0]?.da_verificare ?? 0); setNonGrounded(r.options[0]?.non_grounded ?? []); setFonti(r.fonti); setFallbackSingola(r.fallbackSingola); setTroncate(r.troncate);
    setSchema(r.schema); setDraftId(r.draftId);
    setCtx((x) => x ?? { fonti: r.fonti, order_admin_url: r.order_admin_url, storia: r.storia });
  };
  const doGenOptions = async () => {
    if (!current) return;
    const tid = current.id;
    setGenBozza(true); genRef.current = true; setErr(''); setCopied(false); setSentTo(null); setSendOpen(false); setPronte(null);
    try {
      const r = await generateOptions(tid, ident, confirmDate || undefined);
      if (threadRef.current !== tid) return;   // thread cambiato nel frattempo: butta la risposta
      applicaProposte(r); setPronte(null);
    } catch (e) { if (threadRef.current === tid) setErr((e as Error).message); }
    finally { genRef.current = false; }
    if (threadRef.current === tid) setGenBozza(false);
  };
  const pickOption = (i: number) => { if (!options?.[i]) return; setSelIdx(i); setBozzaText(options[i].testo); setDaVer(options[i].da_verificare); setNonGrounded(options[i].non_grounded ?? []); setCopied(false); setSentTo(null); };
  // "Chiedi una modifica": l'AI riscrive la bozza corrente applicando l'istruzione, sempre sui dati reali.
  const doRefine = async () => {
    if (!current || !bozzaText.trim() || !refineTxt.trim()) return;
    const tid = current.id;
    setRefining(true); setErr(''); setCopied(false);
    try {
      const r = await refineDraft(tid, ident, bozzaText, refineTxt);
      if (threadRef.current === tid) {
        setBozzaText(r.draft); setDaVer(r.da_verificare); setNonGrounded(r.non_grounded ?? []); setRefineTxt(''); setSentTo(null);
        // parte 3: `refine` non persisteva NULLA. Senza questa riga, una riscrittura chiesta all'AI
        // spariva alla chiusura del thread e "Riprendi" avrebbe restituito il testo di prima.
        if (draftId) void salvaTestoBozza(draftId, r.draft);
      }
    }
    catch (e) { if (threadRef.current === tid) setErr((e as Error).message); }
    if (threadRef.current === tid) setRefining(false);
  };
  // v19 (brief cs_uiux_rifiniture punto 1): la copia negli appunti puo' FALLIRE (permessi negati,
  // documento non a fuoco) e prima il tool diceva "Copiata" lo stesso: l'operatrice incollava in
  // Inbox il contenuto precedente senza saperlo. Ora l'esito e' quello vero.
  const copiaNegliAppunti = async (): Promise<boolean> => {
    try { await navigator.clipboard.writeText(bozzaText); setCopied(true); setTimeout(() => setCopied(false), 2000); return true; }
    catch { return false; }
  };
  const copiaBozza = async () => {
    if (!(await copiaNegliAppunti())) showToast('Copia non riuscita: seleziona il testo e copialo a mano.');
  };
  // Fase 4 — chat del sito: NESSUN invio dall'app (decisione owner 01-08: un'email autonoma
  // creerebbe due tracce). Copia il testo finale e apre la conversazione ESATTA in Inbox,
  // dove e' Inbox a consegnare (chat live o email al cliente).
  const copiaEApriInbox = async () => {
    const ok = await copiaNegliAppunti();
    // v24: sul canale chat l'invio non passa da qui, quindi la copia riuscita E' il gesto
    // impegnativo: e' li' che si registra il ramo scelto. Se la copia fallisce non si registra
    // nulla, perche' non e' stato usato niente.
    if (ok && schema === 'rami' && draftId) await recordRamo(draftId, options?.[selIdx]?.titolo ?? '', ident);
    // Inbox si apre comunque (il deep-link e' meta' del gesto), ma il messaggio dice la verita':
    // senza questo, si incollava in Inbox il contenuto vecchio degli appunti credendolo giusto.
    window.open(inboxUrlOf(msgs) ?? SHOPIFY_INBOX, '_blank', 'noopener');
    showToast(ok
      ? 'Copiata. Incolla in Inbox e chiudi lì la conversazione dopo la risposta.'
      : '⚠ Copia NON riuscita: gli appunti hanno ancora il contenuto di prima. Torna qui, seleziona la bozza e copiala a mano.');
  };
  // Fase 4 — apertura del dialog di conferma: OGNI invio passa da qui (mai invio automatico).
  // La send_key nasce adesso: doppio click e retry porteranno la stessa chiave (anti doppio invio).
  const openSend = () => {
    setSendKey(crypto.randomUUID()); setSendErr(''); setSendBloccato(false); setSendOpen(true);
    // parte 3: il momento in cui si apre la conferma e' il punto in cui il testo e' quello buono.
    // Salvandolo qui, una bozza ripresa domani e' quella vera e non il primo getto del modello.
    if (draftId && bozzaText.trim()) void salvaTestoBozza(draftId, bozzaText);
  };
  const doSend = async () => {
    if (!current || sending) return;
    const tid = current.id;
    setSending(true); setSendErr('');
    try {
      const r = await sendReply(tid, ident, bozzaText, sendKey);
      if (threadRef.current !== tid) return;
      setSendOpen(false); setSentTo(r.to);
      showToast(r.already_sent ? `Era già partita: inviata a ${r.to}` : `✓ Inviata a ${r.to}`);
      // v24: il ramo si registra QUI, dopo un invio riuscito: e' la scelta impegnativa, non
      // l'anteprima. Best-effort dentro recordRamo: non deve mai far sembrare fallito un invio
      // che invece e' partito.
      if (schema === 'rami' && draftId) await recordRamo(draftId, options?.[selIdx]?.titolo ?? '', ident);
      // la contabilita' post-invio fallita NON e' silenziosa: la mail e' partita, ma va controllato
      if (r.warnings.length) setErr('Email inviata, ma da controllare: ' + r.warnings.join(' · '));
      try {
        const m = await fetchMessages(tid);
        if (threadRef.current === tid) setMsgs(m);
        const list = await ricaricaCoda();
        const cur = list.find((x) => x.id === tid);
        if (cur && threadRef.current === tid) setCurrent(cur);   // stato aggiornato (fatto/auto) in testata
      } catch { /* refresh best-effort: l'invio resta riuscito */ }
    } catch (e) {
      if (threadRef.current === tid) {
        setSendErr((e as Error).message);
        if ((e as { bloccante?: boolean }).bloccante === true) setSendBloccato(true);
      }
    }
    if (threadRef.current === tid) setSending(false);
  };
  // chat del sito: dopo un'azione di chat-staff si rileggono messaggi, coda e testata (la proiezione e' gia' scritta)
  const ricaricaChat = async () => {
    if (!current) return;
    const tid = current.id;
    try {
      const m = await fetchMessages(tid);
      if (threadRef.current === tid) setMsgs(m);
      const list = await ricaricaCoda();
      const cur = list.find((x) => x.id === tid);
      if (cur && threadRef.current === tid) setCurrent(cur);
    } catch (e) { if (threadRef.current === tid) setErr((e as Error).message); }
  };
  // dopo "Non e' un cliente" o "Cancella dati": la chat esce dalla lista (e dal Rumore, senza svuotarlo: Gate 2, B4), poi la
  // coda si rilegge dal server (una card email cancellata insieme sparisce anche lei)
  const esciDallaChat = (msg: string) => {
    const id = current?.id;
    if (!id || threadRef.current !== id) return;
    setConvs((prevC) => prevC ? prevC.filter((x) => x.id !== id) : prevC);
    setRumore((p) => (p ? p.filter((x) => x.id !== id) : p));
    goCoda();
    showToast(msg);
    void ricaricaCoda().catch(() => { /* la lista locale e' gia' giusta */ });
    if (rumore) void fetchRumore().then(setRumore).catch(() => { /* idem */ });
  };
  const openChatScheda = () => { entra('chat', 'coda'); setView('chat'); setErr(''); };
  const openRumore = async () => {
    entra('rumore', 'coda');
    setView('rumore'); setErr('');
    if (!rumore) { try { setRumore(await fetchRumore()); } catch (e) { setErr((e as Error).message); } }
  };
  // gesto inverso del "non e' un cliente": riporta in coda e toglie il mittente dalla denylist
  const doUnNoise = async (c: CsConversation) => {
    setSavingStato(true); setErr('');
    try {
      const r = await removeNoise(c.id, ident);
      setRumore((prev) => (prev ?? []).filter((x) => x.id !== c.id));
      await ricaricaCoda();
      if (r.dominio_che_blocca) setErr(`Riportata in coda, ma il dominio ${r.dominio_che_blocca} resta in denylist (copre altri mittenti): le sue prossime mail finiranno ancora nel rumore.`);
    } catch (e) { setErr((e as Error).message); }
    setSavingStato(false);
  };
  // correzione manuale categoria (scrive via cs-api, JWT-gated); aggiorna subito la UI
  const applyCat = async (categoria: string | null) => {
    if (!current) return;
    setSavingCat(true); setErr('');
    try {
      await setCategoria(current.id, categoria, ident);
      const patch = { categoria, categoria_source: categoria ? 'manuale' : 'ai_low' } as Partial<CsConversation>;
      setCurrent({ ...current, ...patch } as CsConversation);
      setConvs((prev) => prev ? prev.map((x) => x.id === current.id ? { ...x, ...patch } as CsConversation : x) : prev);
      // correzione verso una categoria a caso (reso/cambio/indirizzo): carica subito il verdetto
      if (categoria && CASE_CATS.has(categoria) && !isChatSito(current)) loadCaso(current.id, confirmDate || undefined); else setCaso(null);
      // 25-11: con le bozze pronte il selettore e' visibile insieme alle proposte, che restano quelle della categoria di prima
      if (options) showToast('Categoria cambiata: le proposte sono della categoria di prima. ↻ Rigenera per aggiornarle.');
    } catch (e) { setErr((e as Error).message); }
    setSavingCat(false);
  };
  // workflow coda: da_fare (da iniziare) -> in_corso (chi la prende) -> fatto (conclusa)
  const patchConv = (id: string, patch: Partial<CsConversation>) => {
    setConvs((prev) => prev ? prev.map((x) => x.id === id ? { ...x, ...patch } as CsConversation : x) : prev);
    setCurrent((cur) => cur && cur.id === id ? { ...cur, ...patch } as CsConversation : cur);
  };
  const doStato = async (c: CsConversation, stato: Stato) => {
    setSavingStato(true); setErr('');
    const prev = { stato: c.stato, stato_by: c.stato_by };
    patchConv(c.id, { stato, stato_by: stato === 'da_fare' ? null : (IDENTS[ident]?.n ?? ident) });   // ottimistico
    try { await setStato(c.id, stato, ident); }
    catch (e) { patchConv(c.id, prev); setErr((e as Error).message); }
    setSavingStato(false);
  };
  // "Non e' un cliente": mittente in denylist + conversazione nel Rumore (fuori dalla coda)
  const doNoise = async (c: CsConversation) => {
    const sender = ([...(msgs ?? [])].reverse().find((m) => m.direction === 'in')?.from_email) || c.customer_email || '';
    if (!sender) { setErr('Mittente non identificabile.'); return; }
    // 31-10 (cs-api v12): chat e moduli arrivano da un mittente Shopify CONDIVISO da tutte le clienti:
    // si sposta solo questa conversazione, il mittente non si blocca (lo rifiuta anche il server).
    const condiviso = isMittenteShopify(sender);
    const domanda = condiviso
      ? 'Sposto questa conversazione nel Rumore. Il mittente è Shopify (porta le chat e i moduli di tutte le clienti): non viene bloccato. Confermi?'
      : `Blocco "${sender}" (le prossime mail finiscono nel Rumore) e sposto questa conversazione fuori dalla coda. Confermi?`;
    // 25-11: il bottone ora e' in vista e su telefono il suo title non si legge: la conferma dice anche come si torna indietro
    if (!window.confirm(`${domanda}\n\nSi può annullare: la conversazione resta in “Rumore”, da dove si rimette in coda.`)) return;
    setSavingStato(true); setErr('');
    try {
      await addNoise(c.id, sender, ident);
      setConvs((prevC) => prevC ? prevC.filter((x) => x.id !== c.id) : prevC);
      setRumore(null);   // la vista Rumore si ricarichera'
      goCoda();
      showToast(condiviso ? 'Conversazione spostata nel Rumore' : `"${sender}" spostata nel Rumore`);
    } catch (e) { setErr((e as Error).message); }
    setSavingStato(false);
  };
  // swipe a sinistra su una card = conclusa (sparisce da "Da iniziare", la ritrovi in "Concluse") + toast con Annulla
  const doSwipeDone = (c: CsConversation) => {
    suppressOpenRef.current = c.id;
    setTimeout(() => { if (suppressOpenRef.current === c.id) suppressOpenRef.current = ''; }, 450);
    void doStato(c, 'fatto');
    showToast(`"${nmeOf(c).slice(0, 22)}" tolta dalla coda`, () => doStato(c, 'da_fare'));
  };

  // ---- login gate ----
  if (session === 'loading') return <div className="screen scr-assist"><div className="muted center cs-wait">Carico…</div></div>;

  if (session === 'out') return (
    <div className="screen scr-assist">
      <AppBar title="Assistenza" onBack={onBack} backLabel="Home" />
      <div className="cs-login">
        <div className="cs-logo">amimi<span>&#8217; assistenza</span></div>
        <div className="cs-lt">Accedi con il tuo account Amimi&#8217;</div>
        <button className="cs-btn cs-google" onClick={doGoogle} disabled={busy} type="button">
          <span aria-hidden="true" className="cs-gmark">G</span>
          <span>Accedi con Google</span>
        </button>
        <div className="cs-or">oppure con email</div>
        <div className="cs-fld"><label>Email ({EMAIL_TEAM_TESTO})</label>
          <input type="email" autoCapitalize="none" autoCorrect="off" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="info@amimi.it" /></div>
        <div className="cs-fld"><label>Password</label>
          <input type="password" value={pwd} onChange={(e) => setPwd(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') doLogin(); }} /></div>
        {err && <div className="err">{err}</div>}
        <button className="cs-btn cs-primary" onClick={doLogin} disabled={busy} type="button">{busy ? 'Accesso…' : 'Entra'}</button>
        <div className="cs-note">Login vero (Supabase Auth), vale qualsiasi casella {EMAIL_TEAM_TESTO}. Si fa una volta: questo dispositivo resta collegato.</div>
      </div>
    </div>
  );

  // ---- "chi sei?" ----
  if (!ident) return (
    <div className="screen scr-assist">
      <AppBar title="Assistenza" onBack={onBack} backLabel="Home" actions={<button className="badge" onClick={logout} type="button">Esci</button>} />
      <div className="cs-login">
        <div className="cs-logo">Chi sei?</div>
        <div className="cs-lt">L&#8217;identita&#8217; firma le tue risposte, il login no</div>
        <div className="ds-group cs-whos">
          {(['B', 'G', 'A'] as const).map((k) => (
            <button key={k} className="cs-who" onClick={() => setIdent(k)} type="button">
              <Avatar k={k} size={42} />
              <span className="cs-whn">{IDENTS[k].n}{k === 'A' ? ' (admin)' : ''}</span>
              <Icon name="chevron" size={18} className="chev" />
            </button>
          ))}
        </div>
        <div className="cs-note">Ricordata su questo dispositivo. La cambi quando vuoi toccando l&#8217;avatar in alto.</div>
      </div>
    </div>
  );

  // ---- thread ----
  if (view === 'thread' && current) {
    const c = current;
    // bozze generate: testata compressa, contesto lascia spazio (mockup frame 3). 25-11 (Dan): NON con le
    // bozze pronte del cron (`pronte`), che si aprono insieme al thread: l'operatrice non l'ha ancora letto,
    // e categoria, stato e riassunto le servono prima di usare la bozza (con la v33 sparivano all'apertura).
    const draftMode = options !== null && !pronte;
    const primoNome = primoNomeOf(c);
    const ordSub = ctx?.ordine ? [
      ctx.ordine.created_at_shop ? `${ctx.ordine.created_at_shop.slice(8, 10)}-${ctx.ordine.created_at_shop.slice(5, 7)}` : null,
      ctx.ordine.gross_total != null ? `${Math.round(ctx.ordine.gross_total)}€` : null,
      ctx.ordine.righe[0]?.nome ?? null,   // 4.1: niente slice(26): al contenimento pensa il CSS, che ora manda a capo
    ].filter(Boolean).join(' · ') : '';
    return (
      <div className="screen scr-assist">
        {/* l'etichetta dice dove si torna davvero: un thread aperto dal Rumore torna al Rumore */}
        <AppBar title="Assistenza" onBack={goCoda} backLabel={daDove === 'rumore' ? 'Rumore' : 'Coda'}
          actions={<button onClick={() => setMenu((m) => !m)} type="button" className="cs-identbtn" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)', fontWeight: 700, fontSize: 13 }}>{IDENTS[ident]?.n ?? ident} ▾</button>} />
        {menu && <IdentMenu ident={ident} setIdent={(k) => { setIdent(k); setMenu(false); }} logout={logout} />}
        {/* testata: compatta; in modalita' bozza si comprime a nome + ordine/categoria + urgenza */}
        <div className="card">
          <div className="cs-chead-r1">
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className={'cs-tnm' + (draftMode ? ' sm' : '')}>{nmeOf(c)}</div>
              {/* UAT 02-08 (badge sorgente): il canale c'e' SEMPRE, anche a bozze generate. Prima in
                  draftMode lo sostituiva la categoria e non si capiva piu' se il messaggio fosse
                  arrivato per email diretta o dal sito. */}
              <div className="cs-tem">{draftMode
                ? `${c.order_number ? `#${c.order_number} · ` : ''}${CANALI[c.canale]}${c.categoria ? ` · ${catEmoji(c.categoria)} ${c.categoria}` : ''}`
                : `${c.customer_email || '—'} · ${CANALI[c.canale]}`}</div>
            </div>
            {isUrg(c) && <span className="cs-urgpill" title={c.urgenza_motivo || 'urgente'}>🚨 {c.urgenza_motivo || 'urgente'}</span>}
          </div>
          {/* 25-11: la riga delle azioni NON dipende da draftMode. Ci stava insieme alle chip e con le
              bozze pronte spariva gia' all'apertura "Prendo io / Conclusa / ⋯ Non e' un cliente"
              (Dan: "e' sparito il bottone"). In modalita' bozza si comprimono solo le chip. */}
          {c.canale !== 'rumore' && (
            <>
              {!draftMode && <div className="cs-chiprow">
                <select className="cs-catchip" value={c.categoria ?? ''} disabled={savingCat} onChange={(e) => applyCat(e.target.value || null)} aria-label="Categoria">
                  <option value="">🏷️ da confermare</option>
                  {CS_CATEGORIES.map((k) => <option key={k.label} value={k.label}>{k.emoji} {k.label}</option>)}
                </select>
                <span className={'cs-badge cs-state' + (c.stato === 'fatto' ? ' cs-state-done' : c.stato === 'in_corso' ? ' cs-state-prog' : '')}>
                  {c.stato === 'fatto' ? (c.stato_by === 'auto' ? '✓ conclusa da sola (risposta inviata)' : c.stato_by === 'bot' ? '✓ gestita dal bot (solo risposte automatiche)' : `✓ conclusa${c.stato_by ? ' · ' + c.stato_by : ''}`) : c.stato === 'in_corso' ? `✋ in corso · ${c.stato_by ?? ''}` : 'da iniziare'}
                </span>
                {c.parse_failed && <span className="cs-badge cs-warn">da rivedere</span>}
                {(c.flags ?? []).filter((f) => f !== 'urgente' && FLAG_LABEL[f]).map((f) => (
                  <span key={f} className="cs-badge cs-flag">{flagLab(c, f, FLAG_LABEL)}</span>
                ))}
                {savingCat && <span className="muted" style={{ fontSize: 12 }}>salvo…</span>}
              </div>}
              {/* chat del sito: le azioni (Prendo io, Chiudi, Rumore, Revoca, Cancella) stanno nel pannello della chat */}
              {!isChatSito(c) && <div className="cs-actions-row">
                {c.stato === 'da_fare' && <button className="cs-btn cs-ghost" disabled={savingStato} onClick={() => doStato(c, 'in_corso')} type="button">✋ Prendo io</button>}
                {c.stato !== 'fatto'
                  ? <button className="cs-btn cs-ghost cs-okbtn" disabled={savingStato} onClick={() => doStato(c, 'fatto')} type="button">✓ Conclusa</button>
                  : <button className="cs-btn cs-ghost" disabled={savingStato} onClick={() => doStato(c, 'da_fare')} type="button">↩ Riapri</button>}
                {/* 25-11 (Dan: "ma non c'e'"): bottone visibile in testata, non piu' nel menu ⋯ del
                    redesign 31-07. Cosa fa (cs-api `add_noise`: mittente in `cs_noise_senders`,
                    conversazione nel Rumore) lo dichiara la conferma di doNoise prima di procedere. */}
                <button className="cs-btn cs-ghost cs-noisebtn" disabled={savingStato} onClick={() => doNoise(c)} type="button"
                  title="Blocca anche i prossimi messaggi di questo mittente. Resta visibile in “Rumore”, da dove si può rimettere in coda.">🚫 Non è un cliente</button>
              </div>}
            </>
          )}
          {!draftMode && c.canale === 'rumore' && (
            <div style={{ marginTop: 6 }}><span className="cs-badge cs-can">{CANALI[c.canale]}</span></div>
          )}
        </div>
        {isChatSito(c) && err && <div className="err">{err}</div>}
        {isChatSito(c) && (
          <ChatThread c={c} msgs={msgs} ident={ident} convs={convs} onRicarica={ricaricaChat} onApri={openThread} onUscita={esciDallaChat} showToast={showToast} />
        )}
        {!isChatSito(c) && <>
        {/* INFO UTILI (brief cs_info_utili, richiesta dell'owner). Quattro fatti che restano a video
            ANCHE a bozze generate: prima la strip spariva nell'istante in cui `draftMode` diventava
            true, cioe' esattamente quando l'operatrice smette di leggere e comincia a scrivere la
            risposta che quei dati contiene. Richiudibile, ma nasce APERTO.
            Zero recuperi nuovi: ordine, spedizione, prodotto e cliente vengono tutti dalla stessa
            risposta di `context` gia' chiesta all'apertura del thread.
            Lo stato del corriere NON dipende piu' dalla categoria: prima viveva dentro il pannello
            CASO, gated su CASE_CATS, quindi su "Spedizione e stato ordine" - dove "a che punto e' il
            mio pacco?" e' letteralmente la domanda - non compariva. */}
        {c.canale !== 'rumore' && ctx && (ctx.ordine || ctx.order_admin_url || ctx.ship || ctx.tracking || (ctx.prodotti && ctx.prodotti.length > 0) || (ctx.storia && ctx.storia.n_ordini > 0)) && (
          <details className="cs-info" open>
            <summary><span className="cs-tri">▶</span> Info utili</summary>
            <div className="cs-facts">
              {(ctx.ordine || ctx.order_admin_url || c.order_number) && (ctx.order_admin_url ? (
                <a className="cs-fact link" href={ctx.order_admin_url} target="_blank" rel="noreferrer">
                  <span className="fl">Ordine</span>
                  <span className="fv">#{ctx.ordine?.order_number ?? c.order_number ?? ''} ↗</span>
                  {ordSub && <span className="fs">{ordSub}</span>}
                </a>
              ) : (
                <div className="cs-fact">
                  <span className="fl">Ordine</span>
                  <span className="fv">#{ctx.ordine?.order_number ?? c.order_number ?? ''}</span>
                  {ordSub && <span className="fs">{ordSub}</span>}
                </div>
              ))}
              {/* Spedizione: lo stato TWS batte il solo numero di tracking, perche' e' la risposta
                  alla domanda. Se manca si dice, come gia' faceva la strip per il tracking. */}
              {ctx.ship ? (
                ctx.tracking ? (
                  <a className="cs-fact link" href={ctx.tracking.url} target="_blank" rel="noreferrer">
                    <span className="fl">Spedizione</span>
                    <span className="fv">🚚 {ctx.ship.stato_tws} ↗</span>
                    <span className="fs">{ctx.tracking.numero} · aggiornato al {fmtData(ctx.ship.updated_at.slice(0, 10))}</span>
                  </a>
                ) : (
                  <div className="cs-fact">
                    <span className="fl">Spedizione</span>
                    <span className="fv">🚚 {ctx.ship.stato_tws}</span>
                    <span className="fs">aggiornato al {fmtData(ctx.ship.updated_at.slice(0, 10))}</span>
                  </div>
                )
              ) : ctx.tracking ? (
                <a className="cs-fact link" href={ctx.tracking.url} target="_blank" rel="noreferrer">
                  <span className="fl">Spedizione</span>
                  <span className="fv">{ctx.tracking.corriere} ↗</span>
                  <span className="fs">{ctx.tracking.numero}</span>
                </a>
              ) : ctx.ordine ? (
                <div className="cs-fact warn">
                  <span className="fl">Spedizione</span>
                  <span className="fv">⚠ non disponibile</span>
                  <span className="fs">la bozza userà [DA VERIFICARE]</span>
                </div>
              ) : null}
              {/* Prodotto: il dato ricco c'era gia' e finiva solo nel muro di testo delle FONTI. */}
              {ctx.prodotti && ctx.prodotti.length > 0 && (() => {
                const p = ctx.prodotti[0];
                const sub = [
                  `${p.disponibili} disponibil${p.disponibili === 1 ? 'e' : 'i'}`,
                  p.prezzo != null ? `${p.prezzo}€` : null,
                ].filter(Boolean).join(' · ');
                const nome = `${p.item} ${p.variant}`.trim();
                return p.url ? (
                  <a className="cs-fact link" href={p.url} target="_blank" rel="noreferrer">
                    <span className="fl">Prodotto</span>
                    <span className="fv">{nome} ↗</span>
                    <span className="fs">{sub}</span>
                  </a>
                ) : (
                  <div className="cs-fact">
                    <span className="fl">Prodotto</span>
                    <span className="fv">{nome}</span>
                    <span className="fs">{sub}{p.on_shopify ? '' : ' · non a catalogo'}</span>
                  </div>
                );
              })()}
              {ctx.storia && ctx.storia.n_ordini > 0 && (
                <div className="cs-fact">
                  <span className="fl">Cliente</span>
                  <span className="fv">{ctx.storia.n_ordini} {ctx.storia.n_ordini === 1 ? 'ordine' : 'ordini'}</span>
                  <span className="fs">{ctx.storia.totale}€ totali{ctx.storia.n_ordini > 1 ? ' · abituale' : ''}</span>
                </div>
              )}
            </div>
          </details>
        )}
        {/* 5.2: la stessa cliente ha altre conversazioni aperte. Cliccabile: si passa di la' senza
            tornare in coda a cercarla. */}
        {c.canale !== 'rumore' && altreAperte(c, convs).length > 0 && (
          <div className="cs-gaps">
            👥 <b>Questa cliente ha altre {altreAperte(c, convs).length === 1 ? 'una conversazione aperta' : `${altreAperte(c, convs).length} conversazioni aperte`}</b>, probabilmente per lo stesso motivo. Guardale prima di rispondere, o le risponderai due volte.
            <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {altreAperte(c, convs).map((a) => (
                <button key={a.id} type="button" className="cs-btn cs-ghost" style={{ fontSize: 12 }} onClick={() => openThread(a)}>
                  {fmtWhen(a.last_msg_at)} · {(snipOf(a) || 'apri').slice(0, 40)}
                </button>
              ))}
            </div>
          </div>
        )}
        {c.canale !== 'rumore' && ctx?.gaps && ctx.gaps.length > 0 && (
          <div className="cs-gaps">⚠️ <b>Contesto incompleto:</b> {ctx.gaps.join(' · ')}. La bozza usera&#8217; [DA VERIFICARE], mai inventare.</div>
        )}
        {/* "In breve" (riassunto AI) subito sopra la conversazione */}
        {!draftMode && c.summary && (
          <div className="ds-aisum"><div className="ds-aisum-h">📝 In breve</div><p>{c.summary}</p></div>
        )}
        {c.canale === 'chat_notifica' && !draftMode && (
          <div className="cs-banner">
            {/* 31-10 (CASI_APERTI n.54): se la notifica e' solo il passaggio del chatbot, qui non c'e' la domanda */}
            {(msgs ?? []).some((m) => m.direction === 'in') && (msgs ?? []).filter((m) => m.direction === 'in').every((m) => isPassaggio(testoChat(m)))
              ? <><b>🤖 Il chatbot di Shopify ha passato questa chat al team.</b> La domanda della cliente non arriva per email: aprila in Inbox per leggerla e rispondere lì. Qui sotto non c'è niente da cui scrivere una bozza.</>
              : <>💬 Chat del sito (Shopify Inbox): si risponde DENTRO Inbox, non da qui (una nostra email a parte creerebbe due tracce). Genera la bozza qui sotto, poi &#8220;Copia risposta e apri in Inbox&#8221;.</>}
            <div style={{ marginTop: 8 }}><a className="cs-btn cs-inbox" href={inboxUrlOf(msgs) ?? SHOPIFY_INBOX} target="_blank" rel="noreferrer">{inboxUrlOf(msgs) ? 'Rispondi in Inbox ↗' : 'Apri Shopify Inbox ↗'}</a></div>
          </div>
        )}
        {err && <div className="err">{err}</div>}
        {msgs !== null && msgs.length > 0 && <div className="ds-seclb" style={{ marginTop: 12 }}>Conversazione</div>}
        {msgs === null ? <div className="muted center" style={{ padding: 20 }}>Carico messaggi…</div> :
          msgs.length === 0 ? <div className="muted center" style={{ padding: 20 }}>Nessun messaggio.</div> :
            msgs.map((m) => {
              const out = m.direction === 'out';
              // bolla = body_clean (solo le parole del mittente); NULL -> grezzo come prima, senza expander
              const fallback = m.body_text ? (c.canale === 'chat_notifica' ? cleanChatBody(m.body_text) : cleanBody(m.body_text)) : '';
              // 31-10: il passaggio del chatbot ha un body_clean (la frase inglese): in chat va detto in chiaro
              const passaggio = c.canale === 'chat_notifica' && !out && isPassaggio(testoChat(m));
              const testo = passaggio ? TESTO_PASSAGGIO : (m.body_clean ?? fallback);
              // 3.4: l'expander si mostra solo se dietro c'e' DAVVERO qualcosa in piu'. Il confronto
              // ora usa lo stesso normalizzatore del fallback: sulle chat del sito confrontavamo il
              // testo pulito col boilerplate della notifica, quindi differivano sempre e il bottone
              // compariva anche sotto tre messaggi di due righe gia' puliti (thread Lavezzola).
              const showOrig = !!m.body_clean && !!m.body_text && m.body_clean.trim() !== fallback.trim();
              return (
                <div key={m.id} className={'cs-msg ' + (out ? 'out' : 'in')}>
                  <div className="cs-mh">{out ? `${fmtWhen(m.sent_at)} · ${m.sent_by || 'Amimi’'}` : `${primoNome} · ${fmtWhen(m.sent_at)}`}</div>
                  <div className="cs-mb">
                    {/* riga compatta coi campi del modulo (brief cs_pulizia_moduli_form): telefono cliccabile */}
                    {m.form_fields && Object.keys(m.form_fields).length > 0 && (
                      <div className="cs-formrow">
                        {Object.entries(m.form_fields).map(([k, v]) => {
                          const tel = /telefono|phone/i.test(k) ? String(v).replace(/[^\d+]/g, '') : '';
                          return (
                            <span key={k} className="cs-ff">
                              <b>{k}</b>{tel.length >= 6 ? <a href={'tel:' + tel}>{v}</a> : v}
                            </span>
                          );
                        })}
                      </div>
                    )}
                    <div className="cs-body">{testo || (m.form_fields ? '' : '(vuoto)')}</div>
                  </div>
                  {showOrig && (
                    <details className="cs-orig">
                      <summary><span className="cs-tri">▶</span> Email completa <span style={{ fontWeight: 400 }}>(citazioni e riepilogo)</span></summary>
                      <div className="cs-obody">{m.body_text}</div>
                      <div className="cs-ofoot">Testo originale conservato tale e quale: questa è solo una vista.</div>
                    </details>
                  )}
                </div>
              );
            })}
        {c.canale !== 'rumore' && c.categoria && CASE_CATS.has(c.categoria) && caso && (
          <div className="cs-case">
            <div className="cs-case-h">{c.categoria === 'Modifica / correzione indirizzo' ? '📍 Caso indirizzo — calcolato dal sistema' : '↩️ Caso reso — calcolato dal sistema'}</div>
            {/* lo stato TWS viveva qui: ora sta in INFO UTILI, dove si vede su OGNI conversazione con
                una spedizione agganciata e non solo sulle tre categorie di CASE_CATS. Qui restano i
                soli verdetti, che sono un'altra cosa (brief cs_info_utili, vincolo 2). */}
            {c.categoria === 'Modifica / correzione indirizzo' ? (
              caso.indirizzo.caso === 'correggibile' ? (
                <div className="cs-verdict cs-v-ok"><b>🚚 Non ancora ritirata dal corriere · ✅ correggibile</b><span>Chiedi l&#8217;indirizzo completo; correggi su Shopify e TWS prima del ritiro.</span></div>
              ) : caso.indirizzo.caso === 'consegnato' ? (
                <div className="cs-verdict cs-v-no"><b>📬 Risulta gia&#8217; consegnata · nulla da fare sulla spedizione</b><span>Bozza: empatia + vicini/portineria, niente promesse impossibili.</span></div>
              ) : caso.indirizzo.caso === 'verificare_tracking' ? (
                <div className="cs-verdict cs-v-warn">
                  <b>🚚 Gia&#8217; partita: in viaggio o gia&#8217; consegnata?</b>
                  <span>{caso.tracking_url ? <>Controlla dal <a href={caso.tracking_url} target="_blank" rel="noreferrer">tracking ↗</a> — se risulta consegnata, conferma qui la data.</> : 'Tracking non disponibile: la bozza resta prudente su entrambe le ipotesi.'}</span>
                  <div className="cs-case-row">
                    <input type="date" value={confirmDate} onChange={(e) => setConfirmDate(e.target.value)} aria-label="Data di consegna" />
                    <button className="cs-btn cs-ghost" type="button" disabled={!confirmDate || casoBusy} onClick={() => loadCaso(c.id, confirmDate)}>{casoBusy ? '…' : '✓ Consegnata in questa data'}</button>
                  </div>
                </div>
              ) : (
                <div className="cs-verdict cs-v-info"><b>Stato spedizione non determinabile</b><span>Ordine non agganciato con certezza alla cliente: la bozza usa [DA VERIFICARE].</span></div>
              )
            ) : (
              <>
                {caso.reso.difetto_sospetto && (
                  <div className="cs-verdict cs-v-warn"><b>⚠️ Possibile difetto segnalato</b><span>La finestra non si applica da sola (garanzia legale 24 mesi): bozza prudente, mai un rifiuto.</span></div>
                )}
                {caso.reso.verdetto === 'non_applicabile' ? (
                  <div className="cs-verdict cs-v-info">
                    <b>🧾 Ordine del {fmtData(caso.reso.ordine_del)} · nessun verdetto sulla finestra</b>
                    <span>{NON_APP_UI[caso.reso.non_applicabile ?? 'rimborsato']}</span>
                  </div>
                ) : (caso.reso.verdetto === 'entro' || caso.reso.verdetto === 'fuori') && caso.reso.difetto_sospetto ? (
                  // con un difetto sospetto la riga sopra dice "mai un rifiuto": il verdetto della finestra resta una riga
                  // chiara, sotto, senza il peso della card scura (audit del 07-12)
                  <div className={`cs-verdict ${caso.reso.verdetto === 'entro' ? 'cs-v-ok' : 'cs-v-no'}`}>
                    <b>Consegnato il {fmtData(caso.reso.delivered_at)}{caso.reso.giorni != null ? ` · ${caso.reso.giorni} ${caso.reso.giorni === 1 ? 'giorno' : 'giorni'} fa` : ''} · {caso.reso.verdetto === 'entro' ? `entro i ${caso.reso.finestra} giorni` : `fuori dai ${caso.reso.finestra} giorni`} (dalla consegna)</b>
                    <span>Data di consegna: {caso.reso.fonte}. {caso.reso.verdetto === 'entro' ? 'Reso ammesso: istruzioni + rientro a carico cliente + rimborso in 14 giorni.' : 'La finestra da sola non decide: vale la riga sul difetto.'}</span>
                  </div>
                ) : caso.reso.verdetto === 'entro' || caso.reso.verdetto === 'fuori' ? (
                  // Tema A, PR 13 del piano (caso 44, Dan 07-12 "decidi tu"): il verdetto della finestra e' la card scura
                  // del thread. Il numero che conta sono i giorni dalla consegna; l'esito e' una pillola piena, a parole.
                  <div className={`cs-verdict hero ${caso.reso.verdetto === 'entro' ? 'cs-v-ok' : 'cs-v-no'}`}>
                    <div className="cs-vfin">
                      {caso.reso.giorni != null && <span className="cs-vfin-n">{caso.reso.giorni}<small>{caso.reso.giorni === 1 ? ' giorno dalla consegna' : ' giorni dalla consegna'}</small></span>}
                      <span className={`ds-pill ${caso.reso.verdetto === 'entro' ? 'pos' : 'neg'}`}>{caso.reso.verdetto === 'entro' ? `entro i ${caso.reso.finestra} giorni` : `fuori dai ${caso.reso.finestra} giorni`}</span>
                    </div>
                    <b>Consegnato il {fmtData(caso.reso.delivered_at)}</b>
                    <span>Data di consegna: {caso.reso.fonte}. {caso.reso.verdetto === 'entro' ? 'Reso ammesso: istruzioni + rientro a carico cliente + rimborso in 14 giorni.' : <>Rifiuto garbato con un&#8217;alternativa (salvo difetto).</>}</span>
                  </div>
                ) : caso.verificato ? (
                  // v31 (Dan 03-11): ordine agganciato ma consegna non nota. La data si conferma dal
                  // tracking, come nel caso indirizzo, e vale anche per la bozza (generateOptions la passa).
                  <div className="cs-verdict cs-v-warn">
                    <b>🧾 Ordine del {fmtData(caso.reso.ordine_del)} · data di consegna da verificare</b>
                    <span>La finestra dei {caso.reso.finestra} giorni decorre dalla consegna. {caso.tracking_url ? <>Controlla dal <a href={caso.tracking_url} target="_blank" rel="noreferrer">tracking ↗</a> e conferma qui la data;</> : 'Conferma qui la data;'} senza, la bozza usa [DA VERIFICARE: data di consegna].</span>
                    <div className="cs-case-row">
                      <input type="date" value={confirmDate} onChange={(e) => setConfirmDate(e.target.value)} aria-label="Data di consegna" />
                      <button className="cs-btn cs-ghost" type="button" disabled={!confirmDate || casoBusy} onClick={() => loadCaso(c.id, confirmDate)}>{casoBusy ? '…' : '✓ Consegnata in questa data'}</button>
                    </div>
                  </div>
                ) : (
                  <div className="cs-verdict cs-v-info">
                    <b>Ordine non identificato con certezza</b>
                    <span>La finestra dei {caso.reso.finestra} giorni decorre dalla consegna: senza l&#8217;ordine agganciato niente verdetto, la bozza usa [DA VERIFICARE: numero ordine].</span>
                  </div>
                )}
              </>
            )}
          </div>
        )}
        {c.canale !== 'rumore' && (
          <div className="cs-draftbox">
            {/* parte 3: bozza gia' salvata. Si DICHIARA e si lascia scegliere: caricarla d'ufficio
                cambierebbe sotto gli occhi quello che l'operatrice sta leggendo, e rigenerare
                d'ufficio costa 30 secondi e una chiamata al modello ogni volta che si riapre.
                Se dopo la bozza e' successo qualcosa (un messaggio nuovo della cliente, o una
                risposta gia' partita) lo si dice: e' l'unico caso in cui la bozza vecchia inganna. */}
            {!options && bozzaSalvata && (() => {
              const q = bozzaSalvata.created_at;
              // v33 (Gate 2, A2): conta il messaggio su cui la bozza si basa, non l'ora della riga
              const base = Date.parse(String(bozzaSalvata.risposta?.base_msg_at ?? q));
              const dopo = (msgs ?? []).filter((m) => m.sent_at && Date.parse(m.sent_at) > base);
              const inDopo = dopo.some((m) => m.direction === 'in');
              const outDopo = dopo.some((m) => m.direction === 'out');
              const stantia = inDopo || outDopo;
              return (
                <div className={stantia ? 'cs-lint' : 'cs-note'} style={{ textAlign: 'left', marginBottom: 8 }}>
                  <b>C&#8217;&#232; gi&#224; una bozza</b> del {giornoLocale(q)} alle {oraLocale(q)}
                  {bozzaSalvata.edited ? ', con le tue modifiche' : ''}.
                  {inDopo && <div style={{ marginTop: 4 }}>⚠️ Dopo quella bozza la cliente ha scritto di nuovo: rigenerala, o risponderai a un messaggio vecchio.</div>}
                  {!inDopo && outDopo && <div style={{ marginTop: 4 }}>⚠️ Dopo quella bozza &#232; gi&#224; partita una risposta: controlla il thread prima di usarla.</div>}
                  <div style={{ marginTop: 6, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button className="cs-btn cs-ghost" type="button" onClick={() => {
                      setOptions([{ tono: 'bozza', testo: bozzaSalvata.testo, da_verificare: 0 }]);
                      setSchema('toni'); setDraftId(bozzaSalvata.id); setSelIdx(0);
                      setBozzaText(bozzaSalvata.testo); setDaVer(0); setNonGrounded([]); setFonti(bozzaSalvata.fonti);
                      setSentTo(null); setCopied(false);
                    }}>↩ Riprendi questa bozza</button>
                  </div>
                </div>
              );
            })()}
            {genBozza && (
              // v33 (24-11): la generazione dura ~30 s di ragionamento del modello. Prima era un bottone
              // grigio fermo e sembrava bloccata: ora un'animazione e una barra che avanza (a tempo, non
              // a progresso reale: si ferma al 95% e aspetta), piu' l'avviso di non cambiare thread,
              // perche' cambiandolo la risposta si butta (la bozza resta comunque salvata).
              <div className="cs-gen" role="status" aria-live="polite">
                <div className="cs-gen-top">
                  <span className="cs-gen-dots" aria-hidden="true"><i /><i /><i /></span>
                  <span>Scrivo le proposte con i dati reali…</span>
                </div>
                <div className="cs-gen-bar" aria-hidden="true"><span /></div>
                <div className="cs-gen-nota">Di solito ci vuole mezzo minuto: resta su questa conversazione.</div>
              </div>
            )}
            {/* Gate 2 (C4): durante "Rigenera" le proposte restano leggibili sotto il caricamento */}
            {!options ? (!genBozza && (
              <button className="cs-btn cs-primary" style={{ width: '100%' }} onClick={doGenOptions} type="button">
                {/* v24: niente "3" nel bottone. Col nuovo schema il numero di alternative dipende dal
                    caso (una sola quando i dati decidono), e la UI non sa quale schema e' attivo
                    prima di generare: promettere tre e darne una sembrerebbe un guasto. */}
                ✍️ Genera le risposte con i dati reali
              </button>
            )) : (
              <>
                {pronte && !genBozza && (
                  <div className="cs-note" style={{ textAlign: 'left', marginBottom: 8 }}>
                    ✨ Proposte gi&#224; pronte, scritte alle {oraLocale(pronte)}{giornoLocale(pronte) !== giornoLocale(new Date().toISOString()) ? ` del ${giornoLocale(pronte)}` : ''}. Se servono dati pi&#249; freschi: ↻ Rigenera.
                    {c.categoria && CASE_CATS.has(c.categoria) && ' Se confermi la data di consegna qui sopra, rigenera: queste proposte non la conoscono.'}
                  </div>
                )}
                {options.length > 1 && (
                  <div className="cs-opts">
                    {options.map((o, i) => (
                      <button key={i} className={'cs-opt' + (i === selIdx ? ' on' : '')} onClick={() => pickOption(i)} type="button">
                        {/* v24: col nuovo schema l'etichetta e' l'ESITO ("Si', arriva in tempo"),
                            non il tono: la collega sceglie leggendo i titoli, non i testi. */}
                        <span className="cs-opt-t">{schema === 'rami' ? (o.titolo || `Alternativa ${i + 1}`) : (TONO_LABEL[o.tono] ?? o.tono)}</span>
                        <span className="cs-opt-p">{o.testo.slice(0, 90)}{o.testo.length > 90 ? '…' : ''}</span>
                      </button>
                    ))}
                  </div>
                )}
                {/* v24: col nuovo schema UNA sola alternativa e' un esito legittimo ("i dati
                    decidono da soli"), non un giro andato male: il ripiego si annuncia solo se e'
                    davvero un ripiego, altrimenti si allarmerebbe l'operatrice per niente. */}
                {fallbackSingola && (
                  <div className="cs-note">Una sola proposta: la generazione si è interrotta. Rigenera per riprovare.</div>
                )}
                {schema === 'rami' && !fallbackSingola && options.length === 1 && (
                  <div className="cs-note">Una sola risposta possibile: i dati bastano a decidere, non ci sono esiti alternativi da scegliere.</div>
                )}
                {troncate > 0 && (
                  <div className="cs-note">⚠ {troncate === 1 ? 'Una proposta risulta tagliata a metà' : `${troncate} proposte risultano tagliate a metà`}: la generazione si è interrotta anche al secondo tentativo. Rigenera o completa a mano prima di inviare.</div>
                )}
                <div className="cs-draft-h">
                  <span>✍️ Bozza (ritoccala o chiedi una modifica)</span>
                  {daVer > 0 && <span className="cs-badge cs-warn">{daVer} da verificare</span>}
                  {nonGrounded.length > 0 && <span className="cs-badge cs-urg">⚠ {nonGrounded.length} non nel gestionale</span>}
                </div>
                <textarea className="cs-draft-ta" value={bozzaText} onChange={(e) => { setBozzaText(e.target.value); setSentTo(null); }} rows={8} />
                {nonGrounded.length > 0 && (
                  <div className="cs-lint">⚠️ <b>Controlla questi dati</b> — l&#8217;AI li ha scritti ma NON risultano dal gestionale: {nonGrounded.map((t, i) => <span key={i} className="cs-lint-t">{t}</span>)}</div>
                )}
                <div className="cs-refine">
                  <input className="cs-refine-in" value={refineTxt} onChange={(e) => setRefineTxt(e.target.value)} placeholder="Chiedi una modifica all’AI (es. più formale, aggiungi il reso)" onKeyDown={(e) => { if (e.key === 'Enter') doRefine(); }} disabled={refining} />
                  <button className="cs-btn cs-ghost" onClick={doRefine} disabled={refining || !refineTxt.trim()} type="button">{refining ? '…' : '✨ Applica'}</button>
                </div>
                <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                  {c.canale === 'chat_notifica' ? (
                    /* Fase 4, decisione owner 01-08: la chat si risponde DENTRO Inbox (niente invio da qui) */
                    <button className="cs-btn cs-primary" onClick={copiaEApriInbox} type="button">{copied ? '✓ Copiata' : '📋 Copia risposta e apri in Inbox ↗'}</button>
                  ) : (
                    CAN_SEND.has(c.canale) && c.customer_email && (
                      <button className="cs-btn cs-primary" onClick={openSend} disabled={sending || !!sentTo || !bozzaText.trim()} type="button">{sentTo ? '✓ Inviata' : '✉️ Invia…'}</button>
                    )
                  )}
                  {c.canale !== 'chat_notifica' && <button className="cs-btn cs-ghost" onClick={copiaBozza} type="button">{copied ? '✓ Copiata' : '📋 Copia'}</button>}
                  <button className="cs-btn cs-ghost" onClick={doGenOptions} disabled={genBozza} type="button">{genBozza ? '…' : '↻ Rigenera'}</button>
                </div>
                {CAN_SEND.has(c.canale) && !c.customer_email && (
                  <div className="cs-note" style={{ textAlign: 'left', marginTop: 8 }}>Email del cliente non presente: l&#8217;invio da qui non &#232; possibile, rispondi dal thread Gmail.</div>
                )}
                {fonti.length > 0 && (
                  <div className="cs-fonti">
                    <div className="cs-fonti-h">Fonti (dati recuperati dal gestionale)</div>
                    {fonti.map((f, i) => <div key={i} className="cs-fonti-row">• {f}</div>)}
                  </div>
                )}
              </>
            )}
            <div className="cs-note">Le bozze usano SOLO i dati reali; dove manca un dato scrivono [DA VERIFICARE]. {c.canale === 'chat_notifica' ? 'Copia e rispondi dentro Shopify Inbox (la chat non si invia da qui): chiudi lì la conversazione dopo la risposta.' : 'Controlla, ritocca e premi Invia: parte da info@amimi.it solo dopo la tua conferma.'}</div>
            {/* Fase 4: dialog di conferma — destinatario, canale e warning del linter SEMPRE in vista */}
            {sendOpen && (
              <div className="cs-sendwrap" role="dialog" aria-modal="true" aria-label="Conferma invio">
                <div className="cs-sendmodal">
                  <div className="cs-send-h">✉️ Conferma invio</div>
                  <div className="cs-send-row"><span className="k">A</span><b>{c.customer_email}</b></div>
                  <div className="cs-send-row"><span className="k">Da</span><span>info@amimi.it{ident && IDENTS[ident] ? ` · firma ${IDENTS[ident].n}` : ''}</span></div>
                  <div className="cs-send-row"><span className="k">Come</span><span>{c.canale === 'email_diretta' ? 'risposta nello stesso thread Gmail' : 'email nuova al cliente (il modulo del sito non è rispondibile)'}</span></div>
                  {/* v19 (brief cs_uiux_rifiniture punto 3): risposta gia' partita? Benny e Ginni
                      condividono account e coda, e il 01-08 la stessa cliente di test ha ricevuto
                      due risposte quasi identiche a un'ora e mezza di distanza senza nessun avviso.
                      Solo warning, mai blocco (decisione owner T12). */}
                  {(() => {
                    const ts = (d: string) => (msgs ?? []).filter((m) => m.direction === d && m.sent_at).map((m) => m.sent_at as string).sort().pop();
                    const out = ts('out'), inn = ts('in');
                    if (!out || (inn && inn > out)) return null;
                    const quando = new Date(out).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
                    return (
                      <div className="cs-lint" style={{ marginTop: 10 }}>
                        ⚠️ A questa cliente risulta <b>già inviata una risposta</b> il {quando}, e da allora non ha più scritto. Se è un secondo invio voluto va bene, altrimenti annulla.
                      </div>
                    );
                  })()}
                  {(() => {
                    // v19 (punto 4): i segnaposto rimasti nel testo FINALE, elencati per esteso. Una
                    // mail con [DA VERIFICARE: numero ordine] e [link resi] nel corpo e' partita
                    // davvero il 01-08: il linter li segnalava in fase di bozza, ma al momento
                    // dell'invio nessuno li rimetteva davanti agli occhi.
                    const ph = bozzaText.match(/\[[^\]\n]{2,}\]/g) || [];
                    if (!ph.length && !nonGrounded.length) return null;
                    return (
                      <div className="cs-lint" style={{ marginTop: 10 }}>
                        {ph.length > 0 && (
                          <div>
                            ⚠️ Nel testo ci sono ancora <b>{ph.length} segnaposto</b>: {ph.map((t, i) => <span key={i} className="cs-lint-t">{t}</span>)}
                            <div style={{ marginTop: 4 }}>Completali o toglili. Invia solo se è una scelta consapevole.</div>
                          </div>
                        )}
                        {nonGrounded.length > 0 && <div style={{ marginTop: ph.length > 0 ? 6 : 0 }}>⚠️ Dati NON trovati nel gestionale (dall&#8217;ultima generazione): {nonGrounded.map((t, i) => <span key={i} className="cs-lint-t">{t}</span>)}</div>}
                      </div>
                    );
                  })()}
                  <div className="cs-send-preview">{bozzaText}</div>
                  {sendErr && <div className="err" style={{ marginTop: 10 }}>{sendErr}</div>}
                  {/* 3.1: se il rifiuto e' strutturale il bottone si spegne e si dice cosa fare al
                      suo posto. Lasciarlo acceso sotto un "invio bloccato" faceva ripremere a vuoto. */}
                  {sendBloccato && (
                    <div className="cs-note" style={{ textAlign: 'left', marginTop: 8 }}>
                      L&#8217;invio da qui non &#232; possibile per questa conversazione: ripremere darebbe lo stesso esito.
                      Copia la risposta e mandala dal thread Gmail.
                    </div>
                  )}
                  <div className="cs-send-actions">
                    <button className="cs-btn cs-ghost" onClick={() => setSendOpen(false)} disabled={sending} type="button">{sendBloccato ? 'Chiudi' : 'Annulla'}</button>
                    {sendBloccato
                      ? <button className="cs-btn cs-ghost" onClick={copiaBozza} type="button">{copied ? '✓ Copiata' : '📋 Copia la risposta'}</button>
                      : <button className="cs-btn cs-primary" onClick={doSend} disabled={sending} type="button">{sending ? 'Invio…' : '✓ Invia adesso'}</button>}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
        </>}
      </div>
    );
  }

  // ---- scheda Chat (sez. 10 della proposta) ----
  if (view === 'chat') return (
    <div className="screen scr-assist">
      <AppBar title="Chat del sito" onBack={goCoda} backLabel="Coda" />
      <ChatScheda ident={ident} mostraProve={mostraProve} setMostraProve={setMostraProve} />
    </div>
  );

  // ---- rumore ----
  if (view === 'rumore') return (
    <div className="screen scr-assist">
      <AppBar title="Rumore" onBack={goCoda} backLabel="Coda" />
      {err && <div className="err">{err}</div>}
      {rumore === null ? <div className="muted center cs-empty">Carico…</div> :
        rumore.length === 0 ? <div className="muted center cs-empty">Niente rumore.</div> :
          <div className="ds-group cs-group">
            {rumore.map((c) => (
              <div key={c.id} className="cs-card cs-quiet" onClick={() => openThread(c)} role="button" tabIndex={0}>
                <div className="cs-ctop"><span className="cs-cn">{isChatSito(c) ? `Chat · ${nmeOf(c)}` : (c.subject || nmeOf(c))}</span><span className="cs-cora">{fmtWhen(c.last_msg_at)}</span></div>
                <div className="cs-rowact">
                  <button className="cs-btn cs-ghost" type="button" disabled={savingStato} onClick={(e) => { e.stopPropagation(); doUnNoise(c); }}><Icon name="return" size={16} /> È un cliente, riporta in coda</button>
                </div>
              </div>
            ))}
          </div>}
      <div className="cs-note">Nascosto di default, mai passato all&#8217;AI. Serve a controllare che il filtro non abbia nascosto un cliente per errore: se succede, &#8220;È un cliente&#8221; lo riporta in coda e sblocca il mittente.</div>
    </div>
  );

  // ---- coda ----
  const passa = (c: CsConversation) => filtro === 'tutte' ? true : filtro === 'fatte' ? c.stato === 'fatto' : filtro === 'incorso' ? c.stato === 'in_corso' : c.stato === 'da_fare';
  // le chat di prova (sez. 13) restano fuori dalla coda e dai conteggi, salvo "Mostra le chat di prova" nella scheda Chat
  const visibili = (convs ?? []).filter((c) => mostraProve || !(c.flags ?? []).includes('prova'));
  const list = visibili.filter(passa).slice().sort(urgSort);   // urgenti in cima (design 6.4)
  const daf = visibili.filter((c) => c.stato === 'da_fare').length;
  const inc = visibili.filter((c) => c.stato === 'in_corso').length;
  const fatte = visibili.filter((c) => c.stato === 'fatto').length;
  const conclusePossibili = convs !== null && altreConcluse;
  const rumCount = rumore?.length;

  const card = (c: CsConversation) => (
    <button key={c.id} className={'cs-card' + (isUrg(c) ? ' cs-cardurg' : '')}
      onClick={() => { if (suppressOpenRef.current === c.id) return; openThread(c); }}
      onTouchStart={(e) => { swipeRef.current = { id: c.id, x0: e.touches[0].clientX, dx: 0 }; }}
      onTouchMove={(e) => { const s = swipeRef.current; if (!s || s.id !== c.id) return; s.dx = e.touches[0].clientX - s.x0; if (s.dx < -8) setSwipeDx({ id: c.id, dx: s.dx }); }}
      onTouchEnd={() => { const s = swipeRef.current; swipeRef.current = null; setSwipeDx(null); if (s && s.dx < -90 && c.stato !== 'fatto' && !isChatSito(c)) doSwipeDone(c); }}
      style={swipeDx?.id === c.id ? { transform: `translateX(${Math.max(swipeDx.dx, -150)}px)`, opacity: Math.max(0.35, 1 + swipeDx.dx / 400) } : undefined}
      type="button">
      <div className="cs-ctop">
        <span className="cs-cn">{nmeOf(c)}</span>
        {c.stato_by && c.stato !== 'da_fare' && KEY_BY_NAME[c.stato_by] && <span className="cs-assignee" title={c.stato_by}><Avatar k={KEY_BY_NAME[c.stato_by]} size={20} /></span>}
        <span className="cs-cora">{fmtWhen(c.last_msg_at)}</span>
      </div>
      <div className="cs-snip">{snipOf(c)}</div>
      <Badges c={c} />
      <div className="cs-badges">
        <span className="cs-badge cs-can">{CANALE_CODA[c.canale]}</span>
        {c.stato === 'in_corso' && <span className="cs-badge cs-state cs-state-prog">In corso{c.stato_by ? ` · ${c.stato_by}` : ''}</span>}
        {/* brief stato_automatico: distinguere a colpo d'occhio chiusa-da-sola da chiusa-da-persona */}
        {c.stato === 'fatto' && <span className="cs-badge cs-state cs-state-done">{statoConclusa(c)}</span>}
        {c.canale === 'chat_notifica' && <span className="cs-badge cs-chat">Risposta in Inbox</span>}
        {c.parse_failed && <span className="cs-badge cs-warn">Da rivedere</span>}
        {/* 5.2: si vede gia' dalla coda che questa persona e' su piu' card */}
        {altreAperte(c, convs).length > 0 && <span className="cs-badge cs-altre">Altre {altreAperte(c, convs).length} di questa cliente</span>}
      </div>
    </button>
  );

  // PER TEMA: le 13 categorie nell'ordine del design + "Da confermare" (ai_low/senza categoria)
  const temaGroups = [
    ...CS_CATEGORIES.map((k) => ({ key: k.label, label: k.label, items: list.filter((c) => c.categoria === k.label) })),
    { key: '__daconf__', label: 'Da confermare', items: list.filter((c) => !c.categoria) },
  ].filter((g) => g.items.length > 0);
  const toggleCat = (key: string) => setCollapsed((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });

  return (
    <div className="screen scr-assist">
      {/* UAT 02-08: "Aggiorna" in alto a destra; dalla cornice 3 (22-10) e' l'azione tonda della barra */}
      <AppBar title="Assistenza" actions={
        <button type="button" className={refreshing ? 'exp busy' : 'exp'} onClick={doRefresh} disabled={refreshing} aria-label="Aggiorna" title="Aggiorna"><Icon name="recycle" size={18} /></button>
      } />
      <p className="note appbar-st" role="status">{refreshing ? 'Aggiorno…' : null}</p>
      <header className="cs-hellorow">
        {/* UAT 02-08: via "aiutiamo dei clienti", resta il saluto. */}
        <button onClick={() => setMenu((m) => !m)} type="button" className="cs-identbtn cs-hello" aria-expanded={menu}>
          <Avatar k={ident} size={30} />
          <span>Ciao {IDENTS[ident]?.n ?? ident}</span>
          <Icon name="chevron" size={16} className="chev" />
        </button>
      </header>
      {menu && <IdentMenu ident={ident} setIdent={(k) => { setIdent(k); setMenu(false); }} logout={logout} />}

      {/* UAT 02-08: la riga di conteggi in cima e' sparita. Gli stessi numeri erano gia' sulle tre
          pastiglie di filtro qui sotto: si leggeva due volte la stessa cosa. Gli urgenti non si
          perdono, restano in cima alla coda col loro badge. */}
      <div className="cs-filterbar hscroll">
        {(([['dafare', 'Da iniziare', daf], ['incorso', 'In corso', inc], ['fatte', 'Concluse', fatte], ['tutte', 'Tutte', null]]) as [typeof filtro, string, number | null][]).map(([k, l, n]) => (
          <button key={k} className={'cs-fpill ds-fp' + (filtro === k ? ' on' : '')} onClick={() => setFiltro(k)} type="button">
            {l}{n != null && n > 0 ? <span className="cs-fn">{n}</span> : null}
          </button>
        ))}
      </div>
      <div className="cs-sortrow">
        <span className="cs-sortlbl">Ordina per</span>
        <div className="cs-seg ds-seg">
          {([['tempo', 'Data'], ['tema', 'Tema']] as const).map(([k, l]) => (
            <button key={k} className={'cs-seg-btn' + (codaView === k ? ' on' : '')} onClick={() => setCodaView(k)} type="button">{l}</button>
          ))}
        </div>
      </div>
      {err && <div className="err">{err}</div>}
      {convs === null ? <div className="muted center cs-empty">Carico la coda…</div> :
        list.length === 0 ? <div className="muted center cs-empty">Niente qui: coda pulita</div> :
        codaView === 'tempo' ?
          BUCKETS.map(([bk, label]) => {
            const g = list.filter((c) => bucketOf(c.last_msg_at) === bk);
            if (!g.length) return null;
            return (
              <div key={bk}>
                <div className="cs-sect">{label} <span className="cs-cnt">{g.length}</span></div>
                <div className="ds-group cs-group">{g.map(card)}</div>
              </div>
            );
          })
        :
          temaGroups.map((grp) => {
            const isColl = collapsed.has(grp.key);
            const nurg = grp.items.filter(isUrg).length;
            return (
              <div key={grp.key}>
                <button className="cs-sect cs-secttoggle askhead" type="button" onClick={() => toggleCat(grp.key)} aria-expanded={!isColl}>
                  <span>{grp.label}</span>
                  <span className="cs-cnt">{grp.items.length}</span>
                  {nurg > 0 && <span className="cs-cnt-urg">{nurg} {nurg === 1 ? 'urgente' : 'urgenti'}</span>}
                  <Icon name="chevron" size={16} />
                </button>
                {!isColl && <div className="ds-group cs-group">{grp.items.map(card)}</div>}
              </div>
            );
          })}
      {(filtro === 'fatte' || filtro === 'tutte') && conclusePossibili && (
        <button className="cs-btn cs-ghost" style={{ width: '100%', marginTop: 8 }} onClick={() => { void caricaConcluse(); }} disabled={caricoConcluse} type="button">
          {caricoConcluse ? 'Carico…' : 'Carica le concluse più vecchie'}
        </button>
      )}
      <button className="cs-rumore" onClick={openChatScheda} type="button">
        <span>Chat del sito: orari, promemoria e testi</span>
        <Icon name="chevron" size={18} className="chev" />
      </button>
      <button className="cs-rumore" onClick={openRumore} type="button">
        <span>Rumore nascosto (notifiche Shopify, spam, DMARC){rumCount != null ? `: ${rumCount}` : ''}</span>
        <Icon name="chevron" size={18} className="chev" />
      </button>
      {toast && (
        <div className="cs-toast" role="status">
          <span>{toast.msg}</span>
          {toast.undo && <button type="button" onClick={() => { toast.undo?.(); setToast(null); }}>Annulla</button>}
        </div>
      )}
    </div>
  );
}

function IdentMenu({ ident, setIdent, logout }: { ident: string; setIdent: (k: string) => void; logout: () => void }) {
  return (
    <div className="cs-menu">
      <div className="cs-note cs-menu-h">Chi sono? Firma ogni azione, resta su questo dispositivo.</div>
      {(['B', 'G', 'A'] as const).map((k) => (
        <button key={k} className={'cs-srow' + (ident === k ? ' on' : '')} onClick={() => setIdent(k)} type="button">
          <Avatar k={k} size={30} />
          <span>{IDENTS[k].n}</span>{ident === k && <span className="cs-tag">attiva</span>}
        </button>
      ))}
      <AiSettings ident={ident} />
      <button className="cs-srow cs-logout" onClick={logout} type="button">Esci (logout)</button>
    </div>
  );
}

// "Come deve rispondere l'AI": mostra il motore attivo (Claude/Gemini) + istruzioni del team editabili.
// Le istruzioni guidano TUTTE le bozze; non superano mai la regola anti-invenzione (lato edge).
function AiSettings({ ident }: { ident: string }) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [txt, setTxt] = useState('');
  const [cfg, setCfg] = useState<{ provider: string; model: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');
  const expand = async () => {
    const next = !open; setOpen(next);
    if (next && !loaded) {
      try { const c = await getAiConfig(); setTxt(c.istruzioni); setCfg({ provider: c.provider, model: c.model }); } catch { /* best-effort */ }
      setLoaded(true);
    }
  };
  const save = async () => {
    setSaving(true); setMsg('');
    try { await setAiIstruzioni(txt, ident); setMsg('Salvato ✓'); } catch (e) { setMsg((e as Error).message); }
    setSaving(false);
  };
  return (
    <div className="cs-aiset">
      <button className="cs-aiset-h" type="button" onClick={expand} aria-expanded={open}>⚙️ Come deve rispondere l&#8217;AI <span>{open ? '▾' : '▸'}</span></button>
      {open && (
        <div className="cs-aiset-b">
          {cfg && <div className="cs-note" style={{ marginTop: 0 }}>Motore attivo: <b>{cfg.provider === 'claude' ? 'Claude (' + cfg.model + ')' : 'Gemini (a pagamento)'}</b></div>}
          {!loaded ? <div className="muted" style={{ fontSize: 12 }}>Carico…</div> : (
            <>
              <textarea className="cs-aiset-ta" value={txt} onChange={(e) => setTxt(e.target.value)} rows={7} placeholder="Es. Rispondi sempre calde e gentili, ringrazia, firma Team Amimì…" />
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <button className="cs-btn cs-primary" type="button" onClick={save} disabled={saving}>{saving ? 'Salvo…' : 'Salva istruzioni'}</button>
                {msg && <span className="muted" style={{ fontSize: 12 }}>{msg}</span>}
              </div>
              <div className="cs-note">Guidano tutte le bozze AI. Non superano mai la regola anti-invenzione ([DA VERIFICARE]).</div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
