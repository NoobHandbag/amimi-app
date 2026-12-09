// loyalty-proxy v17 — punti fedelta' + stato di Mimi con identita' Shopify via App Proxy (niente secondo login).
// v17 (2026-12-09, Natale 2026 "Mimi' sotto la neve"): `state` porta anche `natale` (boolean) dal flag a valore
//    loyalty_xmas_enabled, solo prima del 7 gennaio 2027 di Roma. Additivo: una pagina che non lo legge non cambia.
// v16 (2026-11-04): i parametri che Shopify aggiunge e firma (`logged_in_customer_id`, `path_prefix`, `shop`,
//    `timestamp`) devono comparire una volta sola. Una richiesta firmata con uno di questi ripetuto risponde 401
//    `repeated_param` prima di leggerne il valore, e conta nella riga del giorno `health_log` k `loyalty_proxy_param`
//    (solo i nomi delle chiavi, mai valori). Blocco PURE:proxy-param-unici, test in tests/loyalty_guardie.mjs. Le azioni
//    non cambiano una riga.
// v15 (2026-10-12, decisione owner: recensioni +20 e foto del look +30, migr 0153). Tre azioni NUOVE e additive, le altre
//    non cambiano una riga. ORDINE DI DEPLOY: migr 0153, poi loyalty-page, poi questa edge (prima della 0153 le RPC non
//    esistono, ma senza la riga del flag `ugc` risponde off e la pagina non mostra la sezione).
//    `ugc` (GET)         : flag a valore loyalty_ugc_enabled; acceso = punti per tipo, testo del consenso, invii della
//                          cliente (senza foto) e borse a catalogo per il look (RPC loyalty_ugc_info). Spento = {state:'off'}.
//    `ugc_upload` (POST {n, tipo}) : fino a 3 link firmati per caricare foto nel bucket PRIVATO loyalty-ugc, su percorsi
//                          decisi QUI (<cliente>/<giorno>-<uuid>.<ext>), dopo i posti del giorno (RPC loyalty_ugc_slot,
//                          tetto 12 al giorno). Il client non sceglie mai dove scrivere.
//    `ugc_submit` (POST) : recensione o look -> RPC loyalty_ugc_submit (controlli e idempotenza a DB). Nessun punto qui:
//                          li da' l'approvazione del team dall'app (loyalty_ugc_decide, login @amimi.it).
// v14 (2026-10-11, call del 09-10: pagina a soli punti con percorso, migr 0150). Tutto additivo:
//    rotta `club`   : serve la pagina nuova con `?anteprima=1`, con `?evento=` (QR) oppure a flag loyalty_page_v2 =
//                     'true'; altrimenti la pagina di sempre. Flag non leggibile = pagina di sempre. Rollback = flag.
//    ORDINE DI DEPLOY: prima la migr 0150, poi loyalty-page, poi questa edge. `rewards` chiama una RPC della 0150
//                     anche per la pagina di prima: senza la migrazione risponderebbe 503 a tutte.
//    `rewards`      : lo storico riscatti arriva dalla RPC loyalty_redemptions_for (fino a 60, con valore del premio e
//                     `used_at` = data dell'ordine in cui il codice compare). Stessa forma di prima, campi in piu'.
//    `deck` (GET)   : foto vere di borse per il memory (RPC loyalty_memory_deck). Solo lettura, nessun punto.
//    `checkin` (POST {code}) : presenza a un evento dal QR (RPC loyalty_checkin: una per cliente per evento, finestra
//                     oraria, tetto, flag loyalty_checkin_enabled). I punti li decide la riga dell'evento, mai il client.
//    `nanna` e `wear` restano ma la pagina nuova non le chiama piu'.
// v13 (2026-09-27, dashboard Premia Fase 2, migr 0146): azione NUOVA e additiva `track` (POST {events:[{e, el}]}) ->
//    RPC loyalty_track (flag loyalty_track_enabled, liste chiuse, tetti). Le altre azioni non cambiano una riga.
// v12 (2026-09-22, brief M4b "profilo + compleanno, tier sui punti cumulati, bonus seconda borsa", migr 0141):
//    due azioni NUOVE e additive, le altre non cambiano una riga:
//    `profile` (GET)       : stato del profilo (giorno/mese, materiale, consenso, completo), compleanno oggi e premio gia'
//                            dato, punti cumulati + tier cumulato, finestra del bonus seconda borsa; piu' i tre flag.
//                            RPC loyalty_profile_state (una sola lettura). Flag OFF = campi a null, la pagina non mostra la card.
//    `profile_save` (POST) : {birth_day, birth_month, materiale, consenso} -> RPC loyalty_profile_save (atomica: +10 una
//                            sola volta a profilo completo, data bloccata dopo il primo salvataggio). Gated da
//                            loyalty_profile_enabled ({state:'off'} senza scritture). Il client non decide mai i punti.
//    Flag a VALORE (readFlagFor): 'true' = tutti, 'false' = nessuno, lista di customer id = solo loro (prova sull'account
//    di test senza accendere per il pubblico). I giri +20 compleanno e +50 seconda borsa NON stanno qui: sono funzioni SQL
//    su pg_cron (loyalty_birthday_run 06:20 UTC, loyalty_bonus_second_run 06:25 UTC), vedi migr 0141 e LOYALTY_RUNBOOK.
// v11 (2026-09-21, quest audit Area Membri, Fase 6 bundle C):
//    T1  freschezza della firma: il `timestamp` firmato da Shopify deve stare entro MAX_SKEW_SEC, altrimenti 401
//        stale_signature (una richiesta firmata catturata non e' piu' rigiocabile all'infinito);
//    L3  coccola/memory_win via RPC loyalty_award_daily (migr 0136): cancello "1 al giorno" e accredito nella STESSA
//        transazione (due tap concorrenti = un solo premio); la RPC e' idempotente per giorno, quindi ha il retryOnce;
//    T9  `rewards` legge catalogo e storico con errori controllati: 503, mai un catalogo vuoto spacciato per vero;
//    flag letti con retryOnce e 503 su errore (prima: errore di lettura = "off" silenzioso);
//    S1  guardaroba dal DB (loyalty_order_credits.order_name -> shopify_line_items -> shopify_stock) invece di una
//        REST per ogni caricamento pagina; ripiego Admin API GraphQL pinnata API_VERSION SOLO per un membro senza
//        accrediti (T20: la 2024-01 era ritirata); T33 chiave capo = codice_norm (oggi identica a codice);
//    `wardrobe: null` (non leggibile) distinto da `[]` (nessun capo) + `wardrobe_source` per l'osservabilita';
//    visite in loyalty_visits (RPC loyalty_visit, migr 0137), mai bloccante.
// v10 (2026-09-20): rotta /club (pagina Area Membri via loyalty-page), rewards/redeem (Premia Fase 3, migr 0135).
// v6 (2026-09-13, sweep incidente doppioni): letture con retryOnce e fail-closed 503 prima di ogni scrittura;
//    insert audit su loyalty_events segnalato (warning + change_log) invece di ignorato. Happy path invariato.
// Brief v1: _CLAUDE_CODE_INBOX/done/2026-07-23_CLAUDE_CODE_BRIEF_loyalty_app_proxy.md
// Brief v5: _CLAUDE_CODE_INBOX/2026-07-24_CLAUDE_CODE_BRIEF_mimi_profilo_fase1.md (Mimi/Profilo, Fase 1+2)
//
// Sottosistema NON-core, ADDITIVO, gated. `verify_jwt=false` (pubblica ma PROTETTA da HMAC App Proxy):
// Shopify firma le richieste proxate con il CLIENT SECRET dell'app; la edge ricostruisce l'HMAC dei
// query param (ordinati, esclusa `signature`) e confronta timing-safe. Solo con firma valida legge
// `logged_in_customer_id` FIRMATO (mai dal body) e scrive col service_role. RLS nega ogni accesso
// diretto (anon/authenticated) alle tabelle loyalty_* e mimi_state: il canale di scrittura e' SOLO questa edge.
//
// Segreto: `app_flags.shopify_app_proxy_secret`, fallback env `SHOPIFY_APP_PROXY_SECRET`.
//   Assente => `{state:'needs_secret'}` 200.
//
// Azione dedotta dal path (App Proxy `/apps/premia/<azione>` -> `/loyalty-proxy/<azione>`) o da `?action=`:
//   - `club`       : GET, pagina HTML dell'Area Membri (edge loyalty-page), servita PRIMA della firma (e' pubblica).
//   - `balance`    : {points} del cliente loggato (0 se assente). INVARIATA (retro-compat pagina clicker).
//   - `add`        : clicker "Amimi Click". Dal v5 GATED dietro `app_flags.loyalty_click_enabled`
//                    (default 'false' => `{state:'off'}` senza scritture). Acceso: comportamento IDENTICO a prima.
//   - `state`      : UN giro per disegnare il profilo (punti, nanna, disponibilita' del giorno, worn, guardaroba).
//   - `coccola`    : +5, MAX 1 volta al giorno (Europe/Rome).
//   - `memory_win` : +5, MAX 1 volta al giorno (Europe/Rome). E' il gioco pubblico al posto del clicker.
//   - `nanna`      : POST {value:boolean} -> persiste lo stato "Mimi nel sacchettino".
//   - `wear`       : POST {codice} -> veste Mimi con un capo REALMENTE acquistato dal cliente, altrimenti 409.
//   - `rewards`    : catalogo premi attivi + ultimi riscatti del cliente (gated da loyalty_redeem_enabled).
//   - `redeem`     : POST {reward, idemp} -> detrae i punti (RPC atomica) e consegna un codice dal pool.
//   - `track`      : POST {events:[{e, el}]} -> eventi di interfaccia (v13), gated da loyalty_track_enabled nella RPC.
//   - `deck`       : GET, foto di borse a catalogo per il memory (v14).
//   - `checkin`    : POST {code} -> presenza a un evento dal QR (v14), gated da loyalty_checkin_enabled nella RPC.
//   - `ugc`, `ugc_upload`, `ugc_submit` : recensioni e foto del look (v15), gated da loyalty_ugc_enabled.
//
// SCELTE DI PROGETTO (dichiarate come chiede il brief):
//  * GIORNO = Europe/Rome per le azioni nuove (clientela italiana). `add` resta su UTC per non
//    cambiare il comportamento del clicker gia' in produzione (criterio 6 = retro-compat).
//  * PREMI FISSI decisi qui dentro (mai importi dal client). Il client dichiara solo "ho vinto":
//    accettato dall'owner perche' il premio e' fisso, piccolo e 1/giorno.
//  * coccola/memory NON passano dal DAILY_CAP del clicker: hanno un cancello piu' stretto (1/giorno
//    ciascuna, +5). I loro delta restano pero' su loyalty_events, quindi CONSUMANO il cap giornaliero
//    del clicker se l'owner lo riaccende. Scelta conservativa: mai piu' punti del previsto.
//  * GUARDAROBA (v11) dal DB: gli ordini del cliente sono quelli accreditati da loyalty-orders
//    (loyalty_order_credits.order_name, dopo il retroattivo = TUTTI gli ordini pagati), poi le nostre tabelle per
//    codice/titolo/immagine. Zero chiamate Admin API per caricamento pagina; il bucket REST resta alle edge core.
//    Ripiego (membro senza accrediti, es. primo ordine non ancora passato dal giro): Admin API GraphQL
//    `orders(query:"customer_id:<id>")`. Mai dati di altri clienti: si parte dall'id firmato e non si allarga il filtro.
import { createClient } from 'jsr:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

// 2026-09-13 (sweep incidente doppioni): PostgREST risponde 504 su ~4% delle letture delle edge. Una lettura o
// una riga di telemetria sono idempotenti: UN solo ritentativo dopo 1,5 s, poi ci si ferma (Regola Ferrea 20).
// Mai sugli upsert/insert di punti ed eventi (le RPC idempotenti per costruzione, come loyalty_award_daily, si').
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const retryOnce = async <T extends { error: unknown }>(fn: () => PromiseLike<T>): Promise<T> => {
  const r = await fn();
  if (!r.error) return r;
  await sleep(1500);
  return await fn();
};

// anti-abuso clicker (design brief v1)
const CAP_PER_GAME = 100;     // punti massimi da una singola partita
const DAILY_CAP = 200;        // punti massimi per cliente al giorno
const RATE_LIMIT_SEC = 30;    // 1 partita ogni 30s per cliente

// premi fissi Mimi (design brief v5, decisioni owner 24-07)
const PREMIO_COCCOLA = 5;
const PREMIO_MEMORY = 5;
// v17: ultimo giorno della veste di Natale = il giorno prima di questa data (romeToday, YYYY-MM-DD)
const NATALE_FINO = '2027-01-07';

const SHOP = 'amimi-10000';
const API_VERSION = '2026-07';   // Admin API (solo ripiego guardaroba): stabile fino al 2027-07, ripinnare ogni trimestre (LOYALTY_RUNBOOK §10)
const MAX_SKEW_SEC = 300;        // T1: eta' massima di una firma App Proxy (Shopify firma anche `timestamp`)

// --- HMAC App Proxy: hex(HMAC-SHA256(secret, join_ordinato_dei_query_param_esclusa_signature)) ---
// I valori multipli per la stessa chiave si uniscono con ','; le coppie key=value si concatenano SENZA
// separatore. (Algoritmo App Proxy Shopify; distinto dall'HMAC base64 dei webhook.)
async function appProxyHmacHex(params: URLSearchParams, secret: string): Promise<string> {
  const grouped = new Map<string, string[]>();
  for (const [k, v] of params) {
    if (k === 'signature') continue;
    (grouped.get(k) ?? grouped.set(k, []).get(k)!).push(v);
  }
  const message = [...grouped.keys()].sort().map((k) => `${k}=${grouped.get(k)!.join(',')}`).join('');
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message)));
  return [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
}
// confronto a tempo costante su stringhe esadecimali (evita timing oracle sulla firma)
function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ==== PURE:proxy-param-unici BEGIN ====
// v16: i parametri che Shopify aggiunge a ogni richiesta del proxy, una volta ciascuno. Si rifiuta la RIPETIZIONE, non
// l'assenza: per chi non ha fatto l'accesso Shopify manda `logged_in_customer_id` vuoto, e un parametro mancante ha gia'
// la sua risposta piu' sotto (login_required, stale_signature). I parametri del client (es. `extra=1&extra=2`) restano liberi.
const PARAM_SHOPIFY_UNICI = ['logged_in_customer_id', 'path_prefix', 'shop', 'timestamp'];
function paramRipetuti(params: URLSearchParams): string[] {
  return PARAM_SHOPIFY_UNICI.filter((k) => params.getAll(k).length > 1);
}
// ==== PURE:proxy-param-unici END ====

// Giorno civile italiano in formato YYYY-MM-DD. 'en-CA' rende gia' ISO; il timeZone fa il lavoro
// vero (l'ora legale la gestisce Intl, non noi). Confronto tra date = confronto tra stringhe ISO.
function romeToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  // Area Membri (Premia): pagina HTML servita dalla edge separata loyalty-page, same-origin su
  // amimi.it/apps/premia/club cosi' le fetch a /apps/premia/* portano il login. Rotta ISOLATA in
  // early-return: NON tocca secret / firma / identita' / azioni sottostanti. Aggiunta 2026-09-20 (B1).
  {
    const _u = new URL(req.url);
    const _p = _u.pathname.split('/').filter(Boolean);
    if (req.method === 'GET' && (_p[_p.length - 1] ?? '') === 'club') {
      // v14: quale pagina. `?anteprima=1` = la nuova per chi ha il link (l'HTML e' pubblico, i dati chiedono comunque il
      // login). Anche `?evento=` porta sempre alla nuova: la pagina di prima non sa cosa sia un QR e lo ignorerebbe in
      // silenzio. Altrimenti decide il flag loyalty_page_v2, letto con un ritentativo (le letture delle edge prendono
      // un 504 ogni tanto); se resta illeggibile si serve la pagina di sempre: questa lettura sceglie solo un file
      // statico, non decide nessuna scrittura.
      let _v2 = _u.searchParams.get('anteprima') === '1' || _u.searchParams.has('evento');
      if (!_v2) {
        try {
          const _sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
          const { data: _f, error: _fErr } = await retryOnce(() => _sb.from('app_flags').select('value').eq('key', 'loyalty_page_v2').maybeSingle());
          _v2 = !_fErr && String(_f?.value ?? '').trim().toLowerCase() === 'true';
        } catch (_e) { _v2 = false; }
      }
      try {
        const _r = await fetch('https://imszbjeyplaiovylhkgl.supabase.co/functions/v1/loyalty-page' + (_v2 ? '?v=2' : ''));
        const _ct = _r.headers.get('content-type') || 'application/liquid; charset=utf-8';
        return new Response(await _r.text(), { status: 200, headers: { ...cors, 'Content-Type': _ct } });
      } catch (_e) {
        return new Response('Area Membri non disponibile, riprova.', { status: 503, headers: { ...cors, 'Content-Type': 'text/plain; charset=utf-8' } });
      }
    }
  }

  const url = new URL(req.url);
  const params = url.searchParams;
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

  // --- segreto (app_flags -> env). Assente => needs_secret (deployabile prima della config Shopify) ---
  let secret = '';
  try {
    const { data } = await sb.from('app_flags').select('value').eq('key', 'shopify_app_proxy_secret').maybeSingle();
    secret = (data?.value ?? '').trim();
  } catch { /* ignora: fallback env sotto */ }
  if (!secret) secret = (Deno.env.get('SHOPIFY_APP_PROXY_SECRET') ?? '').trim();
  if (!secret) return json({ state: 'needs_secret' });

  // --- verifica firma App Proxy ---
  const signature = params.get('signature') ?? '';
  if (!signature) return json({ error: 'missing_signature' }, 401);
  const expected = await appProxyHmacHex(params, secret);
  if (!timingSafeEqualHex(signature.toLowerCase(), expected)) return json({ error: 'bad_signature' }, 401);

  // --- v11 (T1): freschezza della firma. `timestamp` (secondi Unix) e' fra i param firmati: manometterlo rompe la
  //     firma, quindi qui e' affidabile. Una richiesta firmata catturata vale al massimo MAX_SKEW_SEC.
  const ts = Number(params.get('timestamp'));
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > MAX_SKEW_SEC) return json({ error: 'stale_signature' }, 401);

  // --- v16: un parametro di Shopify ripetuto = 401, prima di leggere l'identita'. Dopo firma e freschezza, cosi' a
  //     health_log arrivano solo richieste passate da Shopify negli ultimi MAX_SKEW_SEC (un URL firmato rigiocato dopo
  //     non conta piu'; un `timestamp` ripetuto si ferma comunque qui o allo stale_signature). Conteggio del giorno con i
  //     soli NOMI delle chiavi (health_log e' leggibile da anon). La telemetria non blocca mai il rifiuto: lettura fallita
  //     = niente scrittura, si logga. Conteggio letto e riscritto (non atomico) e cancellato dal refresh_health_log delle
  //     06:00 UTC come le altre chiavi non ce_*: rinuncia della Gate 3 del 04-11, e' telemetria, il 401 non ne dipende.
  const ripetuti = paramRipetuti(params);
  if (ripetuti.length) {
    try {
      const day = new Date().toISOString().slice(0, 10);
      const { data: hl, error: hlErr } = await retryOnce(() => sb.from('health_log').select('n').eq('day', day).eq('k', 'loyalty_proxy_param').maybeSingle());
      if (hlErr) console.error('loyalty-proxy: lettura health_log fallita', hlErr.message);
      else {
        const { error: upErr } = await sb.from('health_log').upsert({
          day, k: 'loyalty_proxy_param', n: (Number(hl?.n) || 0) + 1, severity: 'warn', created_at: new Date().toISOString(),
          label: `loyalty-proxy: richieste firmate con un parametro di Shopify ripetuto, rifiutate con 401 (ultima: ${ripetuti.join(', ')})`,
        }, { onConflict: 'day,k' });
        if (upErr) console.error('loyalty-proxy: scrittura health_log fallita', upErr.message);
      }
    } catch (e) { console.error('loyalty-proxy: health_log', String(e)); }
    return json({ error: 'repeated_param' }, 401);
  }

  // --- identita': SOLO da params firmati, mai dal body ---
  const customerId = (params.get('logged_in_customer_id') ?? '').trim();
  if (!customerId) return json({ state: 'login_required' });

  // --- azione: path (App Proxy) o ?action=, default per metodo ---
  const segs = url.pathname.split('/').filter(Boolean);
  const last = segs[segs.length - 1] ?? '';
  const pathAction = last && last !== 'loyalty-proxy' ? last : '';
  const action = (params.get('action') || pathAction || (req.method === 'POST' ? 'add' : 'balance')).toLowerCase();

  // 2026-09-13 (sweep incidente doppioni): lettura fallita = saldo 0 e l'upsert 0+delta azzerava il cliente. Ora null = fermarsi.
  const readPoints = async (): Promise<number | null> => {
    const { data, error } = await retryOnce(() => sb.from('loyalty_points').select('points').eq('shopify_customer_id', customerId).maybeSingle());
    if (error) return null;
    return data?.points ?? 0;
  };

  type MimiState = { nanna: boolean; last_coccola: string | null; last_memory: string | null; worn: string | null };
  // 2026-09-13 (sweep incidente doppioni): lettura fallita = guardia "1 volta al giorno" a vuoto. Ora null = fermarsi.
  const readMimi = async (): Promise<MimiState | null> => {
    const { data, error } = await retryOnce(() => sb.from('mimi_state')
      .select('nanna, last_coccola, last_memory, worn').eq('shopify_customer_id', customerId).maybeSingle());
    if (error) return null;
    return {
      nanna: Boolean(data?.nanna ?? false),
      last_coccola: (data?.last_coccola as string | null) ?? null,
      last_memory: (data?.last_memory as string | null) ?? null,
      worn: (data?.worn as string | null) ?? null,
    };
  };
  const saveMimi = async (patch: Record<string, unknown>): Promise<boolean> => {
    const { error } = await sb.from('mimi_state')
      .upsert({ shopify_customer_id: customerId, ...patch, updated_at: new Date().toISOString() },
        { onConflict: 'shopify_customer_id' });
    return !error;
  };

  // v11: flag letti con retryOnce; null = non leggibile (il chiamante risponde 503), mai "off" per un errore di rete.
  const readFlag = async (key: string): Promise<boolean | null> => {
    const { data, error } = await retryOnce(() => sb.from('app_flags').select('value').eq('key', key).maybeSingle());
    if (error) return null;
    return String(data?.value ?? 'false').trim().toLowerCase() === 'true';
  };
  // v12: flag a valore per il cliente loggato. 'true' = tutti; 'false' o vuoto = nessuno; altrimenti lista di
  // shopify_customer_id separati da virgola = acceso solo per loro. null = non leggibile (503), mai "off" per un errore.
  const readFlagFor = async (key: string): Promise<boolean | null> => {
    const { data, error } = await retryOnce(() => sb.from('app_flags').select('value').eq('key', key).maybeSingle());
    if (error) return null;
    const v = String(data?.value ?? 'false').trim().toLowerCase();
    if (v === 'true') return true;
    if (v === '' || v === 'false') return false;
    return v.split(',').map((s) => s.trim()).includes(customerId);
  };

  // 2026-09-13 (sweep incidente doppioni): insert audit su loyalty_events ignorato = rate-limit e cap giornaliero
  // sottostimati nelle chiamate successive, con punti gia' accreditati. Niente retry sull'insert (non idempotente):
  // si segnala in risposta (warning) e su change_log, cosi' il buco resta visibile.
  let eventInsertFailed = false;
  const noteEventFailed = async (delta: number, source: string, msg: string): Promise<void> => {
    eventInsertFailed = true;
    console.error('loyalty-proxy: insert loyalty_events fallito', { customerId, delta, source, msg });
    try {
      await retryOnce(() => sb.from('change_log').insert({
        tbl: 'loyalty_events', row_id: customerId, op: 'event_insert_failed',
        after: { delta, source, error: msg }, chi: 'loyalty-proxy', source: 'loyalty-proxy',
      }));
    } catch { /* telemetria: non deve mai bloccare un accredito gia' fatto */ }
  };

  // --- GUARDAROBA (v11): solo gli acquisti del cliente loggato, dal DB ---
  // items: null = non leggibile (503 dove serve decidere, "non disponibile" in pagina); [] = nessun capo.
  type Ward = { items: Array<Record<string, unknown>> | null; source: 'db' | 'api' | 'none' | 'error' };
  const wardrobe = async (): Promise<Ward> => {
    const { data: creds, error: cErr } = await retryOnce(() => sb.from('loyalty_order_credits').select('order_name').eq('shopify_customer_id', customerId).not('order_name', 'is', null));
    if (cErr) return { items: null, source: 'error' };
    let names = [...new Set((creds ?? []).map((c) => String(c.order_name ?? '')).filter(Boolean))];
    let source: Ward['source'] = 'db';
    let dataOrdine = new Map<string, string>();
    if (names.length) {
      const { data: ords, error: oErr } = await retryOnce(() => sb.from('shopify_orders').select('order_id, created_at_shop').in('order_id', names));
      if (oErr) return { items: null, source: 'error' };
      dataOrdine = new Map((ords ?? []).map((o) => [String(o.order_id), String(o.created_at_shop ?? '').slice(0, 10)]));
    } else {
      // ripiego: membro senza accrediti (es. primo ordine non ancora passato dal giro di loyalty-orders)
      source = 'api';
      const { data: cfg, error: kErr } = await retryOnce(() => sb.from('app_config').select('shopify_token').eq('id', 1).single());
      if (kErr) return { items: null, source: 'error' };
      const token = String(cfg?.shopify_token ?? '');
      if (!token) return { items: [], source: 'none' };
      let orders: Array<{ name?: string; createdAt?: string }> = [];
      try {
        const r = await fetch(`https://${SHOP}.myshopify.com/admin/api/${API_VERSION}/graphql.json`, {
          method: 'POST', headers: { 'X-Shopify-Access-Token': token, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            query: 'query($q: String!) { orders(first: 250, query: $q, sortKey: CREATED_AT, reverse: true) { nodes { name createdAt } } }',
            variables: { q: `customer_id:${customerId}` },
          }),
        });
        if (!r.ok) return { items: null, source: 'error' };
        const j = await r.json();
        if (j?.errors?.length) return { items: null, source: 'error' };
        orders = (j?.data?.orders?.nodes ?? []) as Array<{ name?: string; createdAt?: string }>;
      } catch { return { items: null, source: 'error' }; }
      names = orders.map((o) => String(o.name ?? '')).filter(Boolean);
      if (!names.length) return { items: [], source: 'none' };
      dataOrdine = new Map(orders.map((o) => [String(o.name ?? ''), String(o.createdAt ?? '').slice(0, 10)]));
    }

    // `shopify_line_items.order_id` tiene il NOME dell'ordine ('#1582'), non l'id numerico.
    const { data: items, error: iErr } = await retryOnce(() => sb.from('shopify_line_items')
      .select('order_id, lineitem_name, codice, codice_norm').in('order_id', names));
    if (iErr) return { items: null, source: 'error' };
    if (!items?.length) return { items: [], source };

    const codeOf = (i: Record<string, unknown>) => String(i.codice_norm || i.codice || '');   // T33: la chiave canonica e' codice_norm
    const codici = [...new Set(items.map(codeOf).filter(Boolean))];
    const imgs = new Map<string, { img: string | null; titolo: string | null }>();
    if (codici.length) {
      const { data: stock, error: sErr } = await retryOnce(() => sb.from('shopify_stock')
        .select('codice, image_url, shopify_title').in('codice', codici));
      if (sErr) return { items: null, source: 'error' };
      for (const s of stock ?? []) {
        imgs.set(String(s.codice), { img: (s.image_url as string | null) ?? null, titolo: (s.shopify_title as string | null) ?? null });
      }
    }

    // un capo per codice (il piu' recente), niente doppioni nel guardaroba
    const perCodice = new Map<string, Record<string, unknown>>();
    for (const i of items) {
      const codice = codeOf(i);
      if (!codice) continue;                                   // riga non risolta: non finisce nel guardaroba
      const data = dataOrdine.get(String(i.order_id)) ?? null;
      const prev = perCodice.get(codice);
      if (prev && String(prev.data ?? '') >= String(data ?? '')) continue;
      perCodice.set(codice, {
        codice,
        titolo: imgs.get(codice)?.titolo ?? String(i.lineitem_name ?? ''),
        img: imgs.get(codice)?.img ?? null,
        data,
        canale: 'online',
      });
    }
    return { items: [...perCodice.values()].sort((a, b) => String(b.data ?? '').localeCompare(String(a.data ?? ''))), source };
  };

  if (action === 'balance') {
    const points = await readPoints();
    // 2026-09-13 (sweep incidente doppioni): saldo non letto = 503, non un finto 0
    if (points === null) return json({ error: 'read_failed' }, 503);
    return json({ points });
  }

  if (action === 'state') {
    const oggi = romeToday();
    // v11: visita registrata in loyalty_visits (idempotente per cliente e giorno, migr 0137): telemetria, mai bloccante
    const visit = sb.rpc('loyalty_visit', { p_customer: customerId, p_day: oggi }).then(() => null, () => null);
    // v17 (Natale 2026, 09-12): veste natalizia della pagina dietro il flag a valore loyalty_xmas_enabled ('true', 'false'
    // o una lista di shopify_customer_id per provarla prima). Solo grafica: illeggibile = spenta, mai un 503; dal
    // 2027-01-07 di Roma spenta anche a flag acceso. La pagina rifa' lo stesso controllo di data.
    const xmas = oggi < NATALE_FINO ? readFlagFor('loyalty_xmas_enabled').catch(() => null) : Promise.resolve(false);
    const [points, mimi, ward, , natale] = await Promise.all([readPoints(), readMimi(), wardrobe(), visit, xmas]);
    // 2026-09-13 (sweep incidente doppioni): saldo o stato Mimi non letti = 503, non un profilo finto (0 punti, tutto disponibile)
    if (points === null || mimi === null) return json({ error: 'read_failed' }, 503);
    return json({
      natale: natale === true,
      points,
      nanna: mimi.nanna,
      coccola_disponibile: mimi.last_coccola !== oggi,
      memory_disponibile: mimi.last_memory !== oggi,
      worn: mimi.worn,
      wardrobe: ward.items,
      wardrobe_source: ward.source,
    });
  }

  if (action === 'coccola' || action === 'memory_win') {
    const oggi = romeToday();
    const kind = action === 'coccola' ? 'coccola' : 'memory';
    const delta = kind === 'coccola' ? PREMIO_COCCOLA : PREMIO_MEMORY;
    // v11 (L3): cancello "1 volta al giorno" e accredito nella STESSA transazione (RPC loyalty_award_daily, migr 0136):
    // due tap concorrenti non producono piu' due premi. Il premio resta fisso e deciso qui, mai dal client. La RPC e'
    // idempotente per giorno (seconda chiamata = done_today), quindi il retryOnce e' sicuro anche se la prima e' passata.
    const { data: aw, error: awErr } = await retryOnce(() => sb.rpc('loyalty_award_daily', { p_customer: customerId, p_kind: kind, p_delta: delta, p_day: oggi }));
    if (awErr) return json({ error: 'write_failed' }, 500);
    const a = (aw ?? {}) as { ok?: boolean; done_today?: boolean; points?: number; added?: number; reason?: string };
    if (!a.ok) return json({ error: a.reason ?? 'write_failed' }, 400);
    if (a.done_today) return json({ done_today: true, points: a.points ?? 0 });
    return json({ points: a.points, added: a.added ?? delta });
  }

  if (action === 'nanna') {
    const body = await req.json().catch(() => ({}));
    const value = (body as { value?: unknown }).value;
    if (typeof value !== 'boolean') return json({ error: 'invalid_value' }, 400);
    if (!await saveMimi({ nanna: value })) return json({ error: 'write_failed' }, 500);
    return json({ nanna: value });
  }

  if (action === 'wear') {
    const body = await req.json().catch(() => ({}));
    const codice = String((body as { codice?: unknown }).codice ?? '').trim();
    if (!codice) return json({ error: 'invalid_codice' }, 400);
    const ward = await wardrobe();
    if (ward.items === null) return json({ error: 'read_failed' }, 503);   // possesso non verificabile = niente scrittura
    const posseduti = new Set(ward.items.map((w) => String(w.codice)));
    if (!posseduti.has(codice)) return json({ error: 'not_owned', codice }, 409);
    if (!await saveMimi({ worn: codice })) return json({ error: 'write_failed' }, 500);
    return json({ worn: codice });
  }

  if (action === 'add') {
    // Clicker in RISERVA: spento per il pubblico finche' l'owner non accende il flag (decisione 24-07).
    const on = await readFlag('loyalty_click_enabled');
    if (on === null) return json({ error: 'read_failed' }, 503);
    if (!on) return json({ state: 'off' });

    const body = await req.json().catch(() => ({}));
    const rawScore = Number((body as { score?: unknown }).score);
    if (!Number.isFinite(rawScore)) return json({ error: 'invalid_score' }, 400);
    const requested = Math.max(0, Math.floor(rawScore));       // quanto chiesto (post-arrotondamento)
    const score = Math.min(CAP_PER_GAME, requested);            // clamp a punteggio-partita
    const points = await readPoints();
    // 2026-09-13 (sweep incidente doppioni): saldo non letto = 503 prima di ogni scrittura (prima: upsert di 0+added)
    if (points === null) return json({ error: 'read_failed' }, 503);

    // rate-limit: ultimo evento del cliente entro RATE_LIMIT_SEC => niente scrittura
    // 2026-09-13 (sweep incidente doppioni): lettura fallita = rate-limit a vuoto; ora la guardia non valutabile rifiuta
    const { data: lastEv, error: lastErr } = await retryOnce(() => sb.from('loyalty_events')
      .select('created_at').eq('shopify_customer_id', customerId)
      .order('created_at', { ascending: false }).limit(1).maybeSingle());
    if (lastErr) return json({ error: 'read_failed' }, 503);
    if (lastEv?.created_at) {
      const ageSec = (Date.now() - new Date(lastEv.created_at as string).getTime()) / 1000;
      if (ageSec < RATE_LIMIT_SEC) return json({ capped: true, reason: 'rate', points });
    }

    // cap giornaliero: somma dei delta positivi di oggi (UTC: comportamento storico del clicker)
    const dayStart = new Date(); dayStart.setUTCHours(0, 0, 0, 0);
    // 2026-09-13 (sweep incidente doppioni): lettura fallita = cap giornaliero a vuoto; ora la guardia non valutabile rifiuta
    const { data: todayEv, error: todayErr } = await retryOnce(() => sb.from('loyalty_events')
      .select('delta').eq('shopify_customer_id', customerId).gte('created_at', dayStart.toISOString()));
    if (todayErr) return json({ error: 'read_failed' }, 503);
    const todaySum = (todayEv ?? []).reduce((s, e) => s + Math.max(0, (e.delta as number) ?? 0), 0);
    const remaining = Math.max(0, DAILY_CAP - todaySum);
    const added = Math.min(score, remaining);
    if (added <= 0) return json({ capped: true, reason: remaining <= 0 ? 'daily' : 'zero', points });

    const newPoints = points + added;
    const { error: upErr } = await sb.from('loyalty_points')
      .upsert({ shopify_customer_id: customerId, points: newPoints, updated_at: new Date().toISOString() }, { onConflict: 'shopify_customer_id' });
    if (upErr) return json({ error: 'write_failed' }, 500);
    // 2026-09-13 (sweep incidente doppioni): insert audit ignorato = cap/rate-limit sottostimati; ora segnalato
    const { error: evErr } = await sb.from('loyalty_events').insert({ shopify_customer_id: customerId, delta: added, source: 'game_click', meta: { score: requested } });
    if (evErr) await noteEventFailed(added, 'game_click', evErr.message);

    // capped = abbiamo accreditato MENO di quanto chiesto (per clamp-partita o cap giornaliero)
    return json({ points: newPoints, added, capped: added < requested, ...(eventInsertFailed ? { warning: 'event_insert_failed' } : {}) });
  }

  // --- RISCATTO (Premia Fase 3): punti -> premio. Modulo isolato (Regola 19), gated da
  // loyalty_redeem_enabled (default OFF => {state:'off'}). Consegna SCOPE-FREE: pesca un codice sconto
  // pre-generato dall'owner (pool loyalty_reward_codes). Pool vuoto => redemption 'pending' (evasione
  // manuale). Migr 0135: loyalty_rewards/redemptions/reward_codes + RPC atomiche loyalty_redeem/claim_code;
  // migr 0136: claim idempotente (mai un secondo codice) e ramo 'already' solo per il proprietario dell'idemp.
  if (action === 'rewards' || action === 'redeem') {
    const on = await readFlag('loyalty_redeem_enabled');
    if (on === null) return json({ error: 'read_failed' }, 503);
    if (!on) return json({ state: 'off' });

    if (action === 'rewards') {
      const [{ data: cat, error: catErr }, { data: mine, error: mineErr }, points] = await Promise.all([
        retryOnce(() => sb.from('loyalty_rewards').select('key, label, cost_points, kind, value, sort').eq('active', true).order('sort')),
        // v14: storico dalla RPC (fino a 60 riscatti del SOLO cliente loggato, con valore del premio e used_at)
        retryOnce(() => sb.rpc('loyalty_redemptions_for', { p_customer: customerId })),
        readPoints(),
      ]);
      // v11 (T9): una lettura fallita del catalogo o dello storico non diventa un "nessun premio" / "nessun riscatto"
      if (catErr || mineErr || points === null) return json({ error: 'read_failed' }, 503);
      if (!Array.isArray(mine)) return json({ error: 'read_failed' }, 503);   // la RPC risponde sempre un array, anche vuoto
      return json({ points, rewards: cat ?? [], redemptions: mine });
    }

    // action === 'redeem' (POST {reward, idemp})
    const rbody = await req.json().catch(() => ({}));
    const rewardKey = String((rbody as { reward?: unknown }).reward ?? '').trim();
    const idemp = String((rbody as { idemp?: unknown }).idemp ?? '').trim();
    if (!rewardKey || idemp.length < 8) return json({ error: 'invalid_request' }, 400);

    // detrazione atomica + record idempotente (Regola 20). Il client NON decide mai i punti.
    const { data: red, error: rErr } = await sb.rpc('loyalty_redeem', { p_customer: customerId, p_reward_key: rewardKey, p_idemp: idemp });
    if (rErr) return json({ error: 'redeem_failed' }, 500);
    const r = red as { ok?: boolean; reason?: string; status?: string; code?: string | null; new_balance?: number; redemption_id?: number; cost?: number };
    if (!r?.ok) {
      const pts = await readPoints();
      return json({ ok: false, reason: r?.reason ?? 'error', points: pts ?? undefined }, r?.reason === 'insufficient' ? 409 : 400);
    }
    if (r.reason === 'already') {                                  // doppio invio: stato esistente, nessun doppio addebito
      const pts = await readPoints();
      return json({ ok: true, already: true, status: r.status, code: r.code ?? null, points: pts ?? undefined });
    }

    // consegna: pesca un codice libero dal pool (se presente); altrimenti la redemption resta 'pending'.
    // La claim e' idempotente (migr 0136): richiamarla restituisce lo stesso codice, mai un secondo.
    let code: string | null = null;
    try {
      const { data: c } = await sb.rpc('loyalty_claim_code', { p_reward_key: rewardKey, p_customer: customerId, p_redemption_id: r.redemption_id });
      code = (c as string | null) ?? null;
    } catch { /* pool non disponibile: pending, l'owner la evade */ }

    return json({ ok: true, status: code ? 'fulfilled' : 'pending', code, points: r.new_balance, cost: r.cost });
  }

  // --- TRACCIAMENTO UI (v13, migr 0146): eventi di interfaccia della pagina, in lotti. Telemetria pura: nessun punto,
  // nessun effetto sul resto. Flag, liste chiuse e tetti (20 per chiamata, 300 per cliente al giorno) stanno nella RPC
  // loyalty_track: qui solo metodo, dimensione del body e identita' firmata. Nessun retry (insert, Regola 20d); un
  // errore torna {ok:false} con 200 perche' la pagina non deve mai gestirlo. Flag spento = {state:'off'}, la pagina smette.
  if (action === 'track') {
    if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    const raw = await req.text().catch(() => '');
    if (raw.length > 4000) return json({ error: 'too_large' }, 413);
    let tb: Record<string, unknown> = {};
    try { tb = (JSON.parse(raw || '{}') ?? {}) as Record<string, unknown>; } catch { return json({ error: 'invalid_value' }, 400); }
    if (!Array.isArray(tb.events)) return json({ error: 'invalid_value' }, 400);
    const { data: tr, error: trErr } = await sb.rpc('loyalty_track', { p_customer: customerId, p_events: tb.events.slice(0, 20) });
    if (trErr) { console.error('loyalty-proxy: track fallito', { msg: trErr.message }); return json({ ok: false }); }
    const tv = (tr ?? {}) as { ok?: boolean; reason?: string; inserted?: number; capped?: boolean };
    if (tv.reason === 'off') return json({ state: 'off' });
    return json({ ok: Boolean(tv.ok), inserted: tv.inserted ?? 0, capped: Boolean(tv.capped) });
  }

  // --- PROFILO + COMPLEANNO, TIER CUMULATO, BONUS SECONDA BORSA (v12, brief M4b 22-09, migr 0141) ---
  // Rami additivi: leggono i tre flag a valore e la RPC loyalty_profile_state; `profile_save` scrive SOLO via RPC atomica
  // (gate a DB: +10 una volta, data bloccata). I giri +20/+50 girano su pg_cron, non qui.
  if (action === 'profile') {
    const [profOn, tierOn, bonusOn] = await Promise.all([
      readFlagFor('loyalty_profile_enabled'), readFlagFor('loyalty_tier_lifetime_enabled'), readFlagFor('loyalty_bonus_second_enabled'),
    ]);
    if (profOn === null || tierOn === null || bonusOn === null) return json({ error: 'read_failed' }, 503);
    // v14: la pagina mostra la regola "agli eventi" solo se le presenze sono accese per questo cliente
    const checkinOn = await readFlagFor('loyalty_checkin_enabled');
    if (checkinOn === null) return json({ error: 'read_failed' }, 503);
    const { data: st, error: stErr } = await retryOnce(() => sb.rpc('loyalty_profile_state', { p_customer: customerId, p_today: romeToday() }));
    if (stErr) return json({ error: 'read_failed' }, 503);   // stato non letto = 503, mai una card vuota spacciata per vera
    const s = (st ?? {}) as Record<string, unknown>;
    return json({
      profile_enabled: profOn, tier_lifetime_enabled: tierOn, bonus_second_enabled: bonusOn, checkin_enabled: checkinOn,
      profile: profOn ? (s.profile ?? null) : null,
      birthday_today: profOn ? Boolean(s.birthday_today) : false,
      birthday_awarded: profOn ? Boolean(s.birthday_awarded) : false,
      punti_cumulati: Number(s.punti_cumulati ?? 0),
      tier_cumulato: (s.tier_cumulato as string | null) ?? null,
      bonus_second: bonusOn ? (s.bonus_second ?? null) : null,
    });
  }

  if (action === 'profile_save') {
    const on = await readFlagFor('loyalty_profile_enabled');
    if (on === null) return json({ error: 'read_failed' }, 503);
    if (!on) return json({ state: 'off' });
    const pb = ((await req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;   // body `null` = vuoto, non un crash
    const num = (x: unknown): number | null => (x === null || x === undefined || x === '') ? null : Number(x);
    const day = num(pb.birth_day), month = num(pb.birth_month);
    // intero nel suo intervallo (la RPC ricontrolla il calendario, es. 31/02): qui si evita un 500 su valori assurdi
    if ((day !== null && (!Number.isInteger(day) || day < 1 || day > 31)) || (month !== null && (!Number.isInteger(month) || month < 1 || month > 12))) return json({ error: 'bad_date' }, 400);
    const materiale = (pb.materiale === null || pb.materiale === undefined) ? null : String(pb.materiale).trim().slice(0, 40);
    if (typeof pb.consenso !== 'boolean') return json({ error: 'invalid_value' }, 400);
    // nessun retry: la RPC e' idempotente ma e' una scrittura (Regola 20d); un errore torna 500 e la pagina dice "riprova"
    const { data: saved, error: svErr } = await sb.rpc('loyalty_profile_save', { p_customer: customerId, p_day: day, p_month: month, p_materiale: materiale, p_consenso: pb.consenso });
    if (svErr) return json({ error: 'write_failed' }, 500);
    const sv = (saved ?? {}) as { ok?: boolean; reason?: string; awarded?: boolean; added?: number; points?: number; birthday_locked?: boolean };
    if (!sv.ok) return json({ error: sv.reason ?? 'write_failed' }, 400);
    return json({ ok: true, awarded: Boolean(sv.awarded), added: sv.added ?? 0, points: sv.points ?? 0, birthday_locked: Boolean(sv.birthday_locked) });
  }

  // --- MEMORY CON LE FOTO VERE (v14, migr 0150): mazzo di borse a catalogo. Sola lettura, nessun punto: il premio
  // resta deciso da `memory_win`. Errore = 503 e la pagina gioca col mazzo di riserva.
  if (action === 'deck') {
    const { data: dk, error: dkErr } = await retryOnce(() => sb.rpc('loyalty_memory_deck', { p_n: 6 }));
    if (dkErr || !Array.isArray(dk)) return json({ error: 'read_failed' }, 503);
    return json({ cards: dk });
  }

  // --- PRESENZA A UN EVENTO DAL QR (v14, migr 0150): amimi.it/apps/premia/club?evento=<CODICE>. Flag, finestra oraria,
  // tetto e "una per cliente per evento" stanno nella RPC loyalty_checkin, atomica e idempotente per PK (per questo il
  // retryOnce, come loyalty_award_daily). Qui solo metodo, forma del codice e identita' firmata.
  if (action === 'checkin') {
    if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    const cb = ((await req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
    const code = String(cb.code ?? '').trim().toUpperCase();
    if (!/^[A-Z0-9_-]{4,40}$/.test(code)) return json({ ok: false, reason: 'unknown_event' });
    const { data: ck, error: ckErr } = await retryOnce(() => sb.rpc('loyalty_checkin', { p_customer: customerId, p_code: code }));
    if (ckErr) return json({ error: 'write_failed' }, 500);
    const c = (ck ?? {}) as { ok?: boolean; reason?: string; already?: boolean; added?: number; points?: number; label?: string | null };
    if (c.reason === 'off') return json({ state: 'off' });
    if (!c.ok) return json({ ok: false, reason: c.reason ?? 'error', label: c.label ?? null });
    return json({ ok: true, already: Boolean(c.already), added: c.added ?? 0, points: c.points ?? 0, label: c.label ?? null });
  }

  // --- RECENSIONI E FOTO DELLE BORSE (v15, migr 0153). La cliente invia, il team approva dall'app: i punti li da'
  // loyalty_ugc_decide, mai questa edge. Il flag si legge qui per `ugc` e dentro le RPC per le scritture.
  if (action === 'ugc') {
    const on = await readFlagFor('loyalty_ugc_enabled');
    if (on === null) return json({ error: 'read_failed' }, 503);
    if (!on) return json({ state: 'off' });
    const { data: inf, error: infErr } = await retryOnce(() => sb.rpc('loyalty_ugc_info', { p_customer: customerId }));
    if (infErr || !inf || typeof inf !== 'object' || !Array.isArray((inf as { mine?: unknown }).mine)) return json({ error: 'read_failed' }, 503);
    return json({ enabled: true, ...(inf as Record<string, unknown>) });
  }

  if (action === 'ugc_upload') {
    if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    const ub = ((await req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
    const n = Number(ub.n);
    const ext = ub.tipo === 'image/jpeg' ? 'jpg' : ub.tipo === 'image/webp' ? 'webp' : '';
    if (!Number.isInteger(n) || n < 1 || n > 3 || !ext) return json({ error: 'invalid_value' }, 400);
    // posti del giorno (al massimo 12 foto): RPC atomica col flag dentro. Nessun retry: e' una scrittura (Regola 20d).
    const { data: sl, error: slErr } = await sb.rpc('loyalty_ugc_slot', { p_customer: customerId, p_n: n });
    if (slErr) return json({ error: 'write_failed' }, 500);
    const s = (sl ?? {}) as { ok?: boolean; reason?: string };
    if (s.reason === 'off') return json({ state: 'off' });
    if (!s.ok) return json({ ok: false, reason: s.reason ?? 'error' });
    // il percorso lo decide questa edge: cartella della cliente firmata, giorno di Roma, uuid. La RPC di invio accetta
    // solo questa forma, nella cartella di chi invia.
    const day = romeToday().replaceAll('-', '');
    const uploads: Array<{ path: string; url: string }> = [];
    for (let i = 0; i < n; i++) {
      const path = `${customerId}/${day}-${crypto.randomUUID()}.${ext}`;
      const { data: up, error: upErr } = await sb.storage.from('loyalty-ugc').createSignedUploadUrl(path);
      if (upErr || !up?.signedUrl) return json({ error: 'write_failed' }, 500);
      uploads.push({ path, url: up.signedUrl });
    }
    return json({ ok: true, uploads });
  }

  if (action === 'ugc_submit') {
    if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    const raw = await req.text().catch(() => '');
    if (raw.length > 6000) return json({ error: 'too_large' }, 413);
    let b: Record<string, unknown> = {};
    try { b = (JSON.parse(raw || '{}') ?? {}) as Record<string, unknown>; } catch { return json({ error: 'invalid_value' }, 400); }
    const foto = Array.isArray(b.foto) ? b.foto.slice(0, 4).map((x) => String(x ?? '')) : [];
    const rating = (b.rating === null || b.rating === undefined || b.rating === '') ? null : Number(b.rating);
    if (rating !== null && !Number.isInteger(rating)) return json({ error: 'invalid_value' }, 400);
    // la RPC controlla tutto (tipo, borsa comprata, foto caricate davvero, tetto) ed e' idempotente sull'idemp: per questo
    // il retryOnce, come checkin. Un invio ripetuto risponde already con la stessa riga.
    const { data: sv, error: svErr } = await retryOnce(() => sb.rpc('loyalty_ugc_submit', {
      p_customer: customerId, p_kind: String(b.kind ?? ''), p_codice: String(b.codice ?? ''), p_rating: rating,
      p_testo: b.testo == null ? null : String(b.testo).slice(0, 700), p_firma: b.firma == null ? null : String(b.firma).slice(0, 60),
      p_foto: foto, p_consenso: b.consenso === true, p_idemp: String(b.idemp ?? ''),
    }));
    if (svErr) return json({ error: 'write_failed' }, 500);
    const r = (sv ?? {}) as Record<string, unknown>;
    if (r.reason === 'off') return json({ state: 'off' });
    if (!r.ok) return json({ ok: false, reason: r.reason ?? 'error' });
    return json({ ok: true, already: Boolean(r.already), id: r.id ?? null, status: r.status ?? 'in_revisione', punti: r.punti ?? null });
  }

  return json({ error: 'unknown_action', action }, 422);
});
