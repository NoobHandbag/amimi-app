// ads-sync — pull READ-ONLY di Meta Ads a livello ad/creativita' nel replica Supabase.
// Additivo e isolato: scrive SOLO meta_ads_creative_daily / meta_ad_creative / meta_product_set_map (migr 0128),
// meta_ad_freq7 (migr 0132), meta_ads_window_reach (migr 0175) e la propria riga health_log 'ads_sync'.
// NON tocca meta_ads_daily (livello campagna, storica) ne' altre tabelle.
//
// Token Meta in app_config.meta_token (service-role only), come shopify_token. Se manca: NON pulla,
// scrive health_log 'ads_sync' warn e ritorna ok (no-op sicuro). PIN-gated come le altre edge.
// Idempotente: upsert su (date,ad_id), (ad_id), (product_set_id,retailer_id) e (level,object_id,window_key).
//
// Sorgente: Meta Graph v25.0 (dalla v1.7; prima v21.0), account act_686034712784477, catalogo 916048904718661 ("catalogo Amimi Shopify").
// Il mapping creativita'->prodotto e' via catalogo: creative.product_set_id -> prodotti del set ->
// retailer_id -> codice_norm dell'app (best-effort in v1, vedi resolveCodice_).
//
// v1 (2026-09-18), audit gate Gate 2 con revisore indipendente, finding chiusi qui dentro:
//  A1 il token viaggia SOLO in header (authorization Bearer), mai in querystring, e ogni messaggio che finisce in
//     health_log (leggibile da anon) passa da redact_; B3 gli errori sull'anagrafica creative sono contati e pesano
//     sulla severity; B4 l'health check legge il nodo singolo dell'account (metaGetOne_); B5 un pull troncato a
//     maxPages e' un errore dichiarato, non un giorno parziale; B6 dedup prima di ogni upsert (un doppione in una
//     risposta Meta farebbe saltare l'intero giorno); B7 date di Roma con Intl e aritmetica su mezzanotte UTC.
//  A2 (Regola Ferrea 20) le letture di products/product_aliases da cui dipende COSA si scrive sono controllate:
//     un 504 di PostgREST ferma il giro invece di sbiancare codice_norm. Guardie: tests/ads_sync_guardie.mjs e
//     tests/letture_controllate_guardie.mjs.
// v1.4 (2026-10-28, card del Cruscotto "quando cambiare una creativita'"): sul daily anche video_3s_views (actions
//  'video_view', visualizzazioni da 3 secondi) e thruplays (video_thruplay_watched_actions); sul giro corrente 8
//  chiamate in piu' (finestre cur14/prev14 x livelli account/campaign/adset/ad) con reach e frequency deduplicate
//  sulla finestra -> meta_ads_window_reach. Secondaria come freq7: warn, mai fail.
//  Gate 2 (28-10): un solo orologio per giro, `now` passato a ogni romeDate_ (C2: un giro a cavallo della mezzanotte
//  di Roma calcolava i daily su D e freq7/finestre su D+1); le cause degli errori di daily (la prima), finestre e
//  freq7 restano nella label finale e nei due ritorni anticipati (C3, X7: 'errori daily N' senza causa).
// v1.5 (2026-11-27): il giro del cron rilegge gli ultimi 7 giorni chiusi invece del solo ieri (RUN_DAYS), con lo
//  stesso upsert idempotente su (date, ad_id): un giro saltato non lascia piu' un giorno senza spesa.
// v1.6 (2026-12-07, migr 0223): insights chiede anche le finestre di attribuzione e ogni riga del daily porta
//  `purchases_click` e `purchase_value_click` (acquisti da click entro 7 giorni); la differenza col totale sono gli
//  acquisti "solo visti" (visualizzazione entro 1 giorno). Servono alla card mensile della pagina Ads (regola di Dan
//  del 07-12: le ads si giudicano anche col ROAS dei soli click).
// v1.7 (2026-12-08, audit B19): Graph v25.0 al posto di v21.0, che Meta toglie il 21-01-2027 e che gia' aggiornava
//  d'ufficio a v25.0 (header di risposta del 07-12): stessi campi, stesso comportamento. Ogni fetch verso Meta ha un
//  tetto di META_FETCH_MS, come beh-sync: una connessione appesa chiude il giro in errore invece di tenerlo aperto.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { utenteTeam } from '../_shared/accesso.ts';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const norm = (s: string | null | undefined) => (s ? s.toUpperCase().replace(/\s+/g, '_') : '');
async function sha256hex(s: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
// Letture Supabase: un solo ritentativo dopo 1,5s (PostgREST risponde 504 al 4% delle chiamate, caso aperto #19).
const retryOnce = async <T extends { error: unknown }>(fn: () => PromiseLike<T>): Promise<T> => {
  const r = await fn();
  if (!r.error) return r;
  await sleep(1500);
  return await fn();
};
// Cap di PostgREST sulle select senza range (come shopify-sync): a 1.000 righe la risposta e' TRONCATA in silenzio.
const POSTGREST_CAP = 1000;
// A1: il token non deve mai finire in un messaggio loggato. Viaggia in header, ma paging.next di Meta puo'
// riportarlo in querystring e un rigetto di fetch cita l'URL intero: si redige sempre, prima di scrivere.
const redact_ = (s: string) => String(s ?? '').replace(/access_token=[^&\s)]*/gi, 'access_token=***');

const GRAPH = 'https://graph.facebook.com/v25.0';
const AD_ACCOUNT = 'act_686034712784477';
const META_FETCH_MS = 30000;
// v1.5: giorni riletti dal giro del cron. Con 1 (solo ieri) un giro saltato lasciava quel giorno senza spesa per sempre
// (03-11: il giro del 04-11 non e' partito col blocco di quota Supabase). 7 come beh-sync: un fermo fino a 6 giorni si
// recupera da solo, e gli acquisti che Meta attribuisce nei giorni dopo (finestra di 7 giorni dal click) si aggiornano.
const RUN_DAYS = 7;
const CATALOG_ID = '916048904718661'; // assunto: unico catalogo del business (C3), non letto dal set
// Nomi "actions" di Meta -> nostre colonne. Meta espone la stessa conversione anche come omni_* e
// offsite_conversion.fb_pixel_*: tutte le forme mappano sulla stessa colonna e parseActions_ tiene il valore
// MASSIMO (stesso evento visto da piu' attribuzioni: non si sommano). Cosi' nessuna forma resta a zero (C10).
const ACTION_MAP: Record<string, string> = {
  landing_page_view: 'landing_page_views', omni_landing_page_view: 'landing_page_views',
  view_content: 'view_content', omni_view_content: 'view_content', 'offsite_conversion.fb_pixel_view_content': 'view_content',
  add_to_cart: 'add_to_cart', omni_add_to_cart: 'add_to_cart', 'offsite_conversion.fb_pixel_add_to_cart': 'add_to_cart',
  initiate_checkout: 'initiate_checkout', omni_initiated_checkout: 'initiate_checkout', 'offsite_conversion.fb_pixel_initiate_checkout': 'initiate_checkout',
  add_payment_info: 'add_payment_info', omni_add_payment_info: 'add_payment_info', 'offsite_conversion.fb_pixel_add_payment_info': 'add_payment_info',
  purchase: 'purchases', omni_purchase: 'purchases', 'offsite_conversion.fb_pixel_purchase': 'purchases',
};
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

function parseActions_(arr: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!Array.isArray(arr)) return out;
  for (const it of arr as Array<{ action_type?: string; value?: unknown }>) {
    const mapped = ACTION_MAP[it.action_type ?? ''] ?? it.action_type ?? '';
    if (!mapped) continue;
    const v = num(it.value);
    if (!(mapped in out) || v > out[mapped]) out[mapped] = v;
  }
  return out;
}
// v1.6 (07-12): le stesse azioni lette da una finestra di attribuzione (action_attribution_windows), per esempio
// '7d_click': con le finestre chieste ogni azione porta, oltre a `value` (il totale dell'impostazione delle campagne,
// oggi 7 giorni click + 1 giorno visualizzazione), un campo per finestra. Stessa mappa e stesso massimo fra le forme.
function parseActionsWin_(arr: unknown, win: string): Record<string, number> {
  const out: Record<string, number> = {};
  if (!Array.isArray(arr)) return out;
  for (const it of arr as Array<Record<string, unknown>>) {
    const tipo = String(it.action_type ?? '');
    const mapped = ACTION_MAP[tipo] ?? tipo;
    if (!mapped) continue;
    const v = num(it[win]);
    if (!(mapped in out) || v > out[mapped]) out[mapped] = v;
  }
  return out;
}
// Gate 2 del 07-12: una riga con acquisti ma senza nessun campo di finestra sulle azioni d'acquisto vuol dire finestre
// non arrivate (parametro ignorato o cambiato in Meta): la parte da click e' "non letta" (null), mai uno zero muto
const finestreLette_ = (arr: unknown): boolean => Array.isArray(arr) && (arr as Array<Record<string, unknown>>)
  .some((it) => ACTION_MAP[String(it.action_type ?? '')] === 'purchases' && ('7d_click' in it || '1d_view' in it));
// Finestre chieste a insights: il totale (`value`) resta quello dell'impostazione delle campagne, verificato il 07-12
// sui mesi di ottobre e novembre (value = 7d_click + 1d_view per campagna, stessi acquisti salvati prima della v1.6)
const ATTR_WINDOWS = encodeURIComponent(JSON.stringify(['7d_click', '1d_view']));

// GET Meta con paginazione: token in header (A1), segue paging.next, throw su errore Meta e su troncamento (B5):
// una pagina mancante scriverebbe un giorno parziale che l'upsert tratterebbe come completo.
async function metaGetAll_(token: string, firstUrl: string, maxPages = 25): Promise<Record<string, any>[]> {
  const rows: Record<string, any>[] = [];
  const H = { accept: 'application/json', authorization: `Bearer ${token}` };
  let url: string | null = firstUrl;
  let page = 0;
  while (url && page++ < maxPages) {
    const resp = await fetch(url, { headers: H, signal: AbortSignal.timeout(META_FETCH_MS) });
    const bodyTxt = await resp.text();
    if (!resp.ok) throw new Error(`HTTP ${resp.status} — ${redact_(bodyTxt).slice(0, 300)}`);
    const jd = JSON.parse(bodyTxt);
    if (jd.error) throw new Error(`Meta API: ${jd.error.message} (code ${jd.error.code})`);
    for (const r of jd.data ?? []) rows.push(r);
    url = jd.paging?.next ?? null;
    if (url) await sleep(250); // gentile col rate limit Meta
  }
  if (url) throw new Error(`troncato a ${maxPages} pagine su ${firstUrl.split('?')[0]}: dati incompleti`);
  return rows;
}
// Nodo singolo (B4): /act_xxx?fields=... ritorna un oggetto, non {data:[...]}.
async function metaGetOne_(token: string, url: string): Promise<Record<string, any>> {
  const resp = await fetch(url, { headers: { accept: 'application/json', authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(META_FETCH_MS) });
  const txt = await resp.text();
  if (!resp.ok) throw new Error(`HTTP ${resp.status} — ${redact_(txt).slice(0, 300)}`);
  const jd = JSON.parse(txt);
  if (jd.error) throw new Error(`Meta API: ${jd.error.message} (code ${jd.error.code})`);
  return jd;
}
// B7: data di Roma con Intl (come write-api lib.todayRome e shipping-status-sync), aritmetica sui giorni ancorata
// alla mezzanotte UTC (ogni giorno = 86.400.000 ms): il cambio ora non salta ne' duplica un giorno.
const todayRome_ = (now: Date = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(now);
const romeDate_ = (offsetDays: number, now: Date) =>
  new Date(Date.parse(todayRome_(now) + 'T00:00:00Z') - offsetDays * 86400000).toISOString().slice(0, 10);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const body = await req.json().catch(() => ({} as Record<string, any>));
  const now = new Date(); // C2: l'unico orologio del giro, per ogni romeDate_ (daily, freq7, finestre)
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const today = () => new Date().toISOString().slice(0, 10); // chiave health in UTC, come shopify-sync (C11)
  const health = async (label: string, n: number, severity: 'ok' | 'warn' | 'error') => {
    const { error } = await retryOnce(() => sb.from('health_log').upsert({ day: today(), k: 'ads_sync', label: redact_(label).slice(0, 500), n, severity, created_at: new Date().toISOString() }, { onConflict: 'day,k' }));
    return !error;
  };
  const fail = async (step: string, msg: string, status = 500) => {
    if (!body.dryRun) await health(`ads-sync FERMATO (${step}): ${redact_(msg)}`, 1, 'error');
    return json({ error: `${step}: ${redact_(msg)}` }, status);
  };

  // ---- auth: PIN + token Meta da app_config (come shopify-sync) ----
  const { data: cfg, error: cfgErr } = await retryOnce(() => sb.from('app_config').select('pin_hash, meta_token').eq('id', 1).single());
  if (cfgErr) return fail('app_config', cfgErr.message);
  // 2026-12-07: PIN di servizio (cron, strumenti) oppure il login del team (la PWA, _shared/accesso.ts)
  const pinOk = !!cfg?.pin_hash && !!body.pin && (await sha256hex(String(body.pin))) === cfg.pin_hash;
  if (!pinOk && !(await utenteTeam(req))) return json({ error: 'PIN errato' }, 401);
  const token = (cfg.meta_token ?? '').trim();
  if (!token) {
    // no-op dichiarato: nessun token, nessun pull. NON e' un errore, non deve accendere il banner rosso.
    await health('meta_token mancante in app_config: nessun pull (metti il token, vedi SETUP_GUIDE_System_User_Token.md)', 0, 'warn');
    return json({ ok: true, skipped: 'no_token' });
  }

  // ---- health check: il token vede l'account? (nodo singolo, B4) ----
  if (body.action === 'health') {
    try {
      const acct = await metaGetOne_(token, `${GRAPH}/${AD_ACCOUNT}?fields=name,currency,account_status`);
      if (!acct?.name) return fail('health', 'account non leggibile col token corrente', 502);
      await health(`token ok, account ${acct.name} (${acct.currency ?? '?'}, status ${acct.account_status ?? '?'})`, 0, 'ok');
      return json({ ok: true, account: { name: acct.name, currency: acct.currency, account_status: acct.account_status } });
    } catch (e) {
      return fail('health', (e as Error).message, 502);
    }
  }

  // ---- date da pullare: il giro del cron rilegge gli ultimi RUN_DAYS giorni di Roma chiusi, fino a ieri (v1.5).
  // Backfill a blocchi di max 30 giorni per invocazione (C6, wall-clock edge): action='backfill', days<=30, offset =
  // giorni da saltare per il blocco successivo (risposta: next_offset). ----
  const isBackfill = body.action === 'backfill';
  const days = isBackfill ? Math.min(30, Math.max(1, Number(body.days) || 14)) : RUN_DAYS;
  const startOffset = isBackfill ? Math.max(0, Number(body.offset) || 0) : 0;
  const dates: string[] = [];
  for (let i = startOffset + days; i >= startOffset + 1; i--) dates.push(romeDate_(i, now));

  const insightFields = [
    'ad_id', 'ad_name', 'adset_id', 'adset_name', 'campaign_id', 'campaign_name', 'objective',
    'spend', 'impressions', 'reach', 'frequency', 'clicks', 'inline_link_clicks', 'ctr', 'cpc', 'cpm',
    'actions', 'action_values', 'video_thruplay_watched_actions',
  ].join(',');

  let dailyRows = 0, dailyErr = 0, dailyWarn = '';
  let dateInCorso = ''; // v1.5: con 7 giorni per giro, il fermo dice quale giorno non e' stato letto
  try {
    for (const date of dates) {
      dateInCorso = date;
      const tr = encodeURIComponent(JSON.stringify({ since: date, until: date }));
      const url = `${GRAPH}/${AD_ACCOUNT}/insights?level=ad&time_range=${tr}&fields=${insightFields}&action_attribution_windows=${ATTR_WINDOWS}&limit=200`;
      const ins = await metaGetAll_(token, url);
      const rows = ins.map((r) => {
        const a = parseActions_(r.actions);
        const av = parseActions_(r.action_values);
        // v1.6: la parte da click (7 giorni) degli stessi acquisti; il resto del totale e' "solo visto" (1 giorno)
        const aClick = parseActionsWin_(r.actions, '7d_click');
        const avClick = parseActionsWin_(r.action_values, '7d_click');
        const thru = parseActions_(r.video_thruplay_watched_actions);
        const spend = num(r.spend);
        const purchases = a['purchases'] || 0;
        const purchaseValue = av['purchases'] || 0; // action_values 'purchase' (e forme omni/offsite) -> 'purchases'
        return {
          date, account_id: AD_ACCOUNT,
          campaign_id: r.campaign_id ?? null, campaign_name: r.campaign_name ?? null, campaign_objective: r.objective ?? null,
          adset_id: r.adset_id ?? null, adset_name: r.adset_name ?? null,
          ad_id: String(r.ad_id ?? ''), ad_name: r.ad_name ?? null,
          ad_status: null, creative_id: null, // riservati: insights level=ad non li espone (C4); stato in meta_ad_creative
          spend, impressions: num(r.impressions), reach: num(r.reach), frequency: num(r.frequency),
          clicks: num(r.clicks), link_clicks: num(r.inline_link_clicks), ctr: num(r.ctr), cpc: num(r.cpc), cpm: num(r.cpm),
          landing_page_views: a['landing_page_views'] || 0, view_content: a['view_content'] || 0,
          add_to_cart: a['add_to_cart'] || 0, initiate_checkout: a['initiate_checkout'] || 0, add_payment_info: a['add_payment_info'] || 0,
          purchases, purchase_value: purchaseValue,
          // v1.6: null = riga letta prima della v1.6 (la RPC ads_mese la dichiara, mai come 0)
          purchases_click: purchases > 0 && !finestreLette_(r.actions) ? null : aClick['purchases'] || 0,
          purchase_value_click: purchaseValue > 0 && !finestreLette_(r.action_values) ? null : avClick['purchases'] || 0,
          // v1.4: 'video_view' non e' in ACTION_MAP, parseActions_ lo tiene col suo nome. 0 sulle foto, null = riga pre-v1.4
          video_3s_views: a['video_view'] || 0, thruplays: thru['video_view'] || 0,
          cpa: purchases > 0 ? spend / purchases : null, roas: spend > 0 ? purchaseValue / spend : null,
          pulled_at: new Date().toISOString(), source: 'ads-sync',
        };
      }).filter((r) => r.ad_id);
      if (rows.length) {
        // B6: un ad ripetuto nella stessa risposta (Meta pagina su dati vivi) manderebbe in 21000 l'intero upsert
        const dedup = [...new Map(rows.map((r) => [r.ad_id, r])).values()];
        const { error } = await sb.from('meta_ads_creative_daily').upsert(dedup, { onConflict: 'date,ad_id' });
        // X7: la prima causa resta per la label (edge prima della migr 0175 = PGRST204 su video_3s_views)
        if (error) { dailyErr++; if (!dailyWarn) dailyWarn = redact_(error.message); } else dailyRows += dedup.length;
      }
      await sleep(200);
    }
  } catch (e) {
    return fail('insights', `${dateInCorso}: ${(e as Error).message}`, 502);
  }

  // ---- frequency VERA a 7 giorni (punto 6): UNA chiamata insights sul 7d con reach DEDUPLICATA, non la somma dei
  // giornalieri (la media della giornaliera resta ~1-2 e non vede la fatica reale). Tabella "stato corrente" per ad,
  // sovrascritta a ogni giro. Secondaria: se fallisce warn, i daily sono gia' scritti. Errore redatto via health().
  // Solo sul giro corrente o sul PRIMO blocco di backfill (offset 0): e' sempre lo stato 7d CORRENTE, ripullarlo a
  // ogni blocco di un backfill sarebbe spreco (gate efficiency). Errore di upsert -> warn, come l'eccezione.
  let freqRows = 0, freqErr = 0, freqWarn = '';
  if (!isBackfill || startOffset === 0) {
    try {
      const since7 = romeDate_(7, now), until7 = romeDate_(1, now);
      const tr7 = encodeURIComponent(JSON.stringify({ since: since7, until: until7 }));
      const f = await metaGetAll_(token, `${GRAPH}/${AD_ACCOUNT}/insights?level=ad&time_range=${tr7}&fields=ad_id,frequency,reach,impressions&limit=200`);
      const frows = f.map((r) => ({ ad_id: String(r.ad_id ?? ''), day: until7, freq_7d: num(r.frequency), reach_7d: num(r.reach), impressions_7d: num(r.impressions), updated_at: new Date().toISOString() })).filter((r) => r.ad_id);
      if (frows.length) {
        const dedup = [...new Map(frows.map((r) => [r.ad_id, r])).values()];
        const { error } = await sb.from('meta_ad_freq7').upsert(dedup, { onConflict: 'ad_id' });
        if (error) { freqErr++; freqWarn = `upsert: ${error.message}`; await health(`daily ${dailyRows}, freq7 upsert FALLITO: ${error.message}`, 1, 'warn'); }
        else freqRows = dedup.length;
      }
    } catch (e) {
      freqErr++; freqWarn = `insights: ${(e as Error).message}`;
      await health(`daily ${dailyRows}, freq7 FALLITA: ${(e as Error).message}`, 1, 'warn');
    }
  }

  // ---- reach e frequency DEDUPLICATE sulle finestre di 14 giorni (v1.4): la reach di un periodo non e' la somma
  // delle giornaliere, la si chiede a Meta per la finestra intera. 2 finestre x 4 livelli = 8 chiamate, gate come
  // freq7 (giro corrente o primo blocco di backfill: e' sempre lo stato CORRENTE). Ogni riga porta since/until e la
  // vista la usa solo se coincidono con la sua finestra. Per livello si chiede solo il suo id (account: nessuno, e'
  // l'account). Secondaria: chiamata o upsert falliti = warn, mai fail, e l'errore resta nella label finale.
  let winRows = 0, winErr = 0, winWarn = '';
  if (!isBackfill || startOffset === 0) {
    const finestre = [
      { key: 'cur14', since: romeDate_(14, now), until: romeDate_(1, now) },
      { key: 'prev14', since: romeDate_(28, now), until: romeDate_(15, now) },
    ];
    const livelli = ['account', 'campaign', 'adset', 'ad'] as const;
    const wrows: Array<Record<string, string | number>> = [];
    for (const w of finestre) {
      const trw = encodeURIComponent(JSON.stringify({ since: w.since, until: w.until }));
      for (const level of livelli) {
        const campi = (level === 'account' ? '' : `${level}_id,`) + 'reach,frequency,impressions,spend';
        try {
          const ins = await metaGetAll_(token, `${GRAPH}/${AD_ACCOUNT}/insights?level=${level}&time_range=${trw}&fields=${campi}&limit=200`);
          for (const r of ins) {
            const objectId = level === 'account' ? AD_ACCOUNT : String(r[`${level}_id`] ?? '');
            if (!objectId) continue;
            wrows.push({ level, object_id: objectId, window_key: w.key, since: w.since, until: w.until, reach: num(r.reach), impressions: num(r.impressions), frequency: num(r.frequency), spend: num(r.spend), updated_at: new Date().toISOString() });
          }
        } catch (e) {
          winErr++; winWarn = `${w.key}/${level}: ${(e as Error).message}`;
        }
        await sleep(200);
      }
    }
    if (wrows.length) {
      const dedup = [...new Map(wrows.map((r) => [`${r.level}|${r.object_id}|${r.window_key}`, r])).values()];
      const { error } = await sb.from('meta_ads_window_reach').upsert(dedup, { onConflict: 'level,object_id,window_key' });
      if (error) { winErr++; winWarn = `upsert: ${error.message}`; } else winRows = dedup.length;
    }
    if (winErr) await health(`daily ${dailyRows}, finestre 14g FALLITE (${winErr}): ${winWarn}`, 1, 'warn');
  }
  // C3/X7: le cause di daily, finestre e freq7 vanno in ogni label scritta dopo (finale e ritorni anticipati):
  // health_log e' un upsert su (day,k) e resta solo l'ultima. 150 caratteri l'una, health redige e taglia a 500.
  const cause_ = () => (dailyWarn ? ` (daily: ${dailyWarn.slice(0, 150)})` : '') + (winWarn ? ` (finestre ${winWarn.slice(0, 150)})` : '') + (freqWarn ? ` (freq7 ${freqWarn.slice(0, 150)})` : '');

  // ---- anagrafica creative: ads + creative (product_set_id, destinazione, thumbnail + immagine grande). Errori contati (B3). ----
  let creativeRows = 0, creativeErr = 0, framesResolved = 0, framesTried = 0; const setIds = new Set<string>();
  try {
    // frame_url: fotogramma GRANDE del video (owner 2026-09-20). Le foto danno image_url grande, i video solo
    // thumbnail_url 64px (renderizza ma minuscolo). Il poster del video (object_story_spec.video_data.image_url, o
    // asset_feed_spec.videos per gli ad a catalogo/Advantage+) e' grande come una foto: lo prendo di qui. Se manca ma
    // c'e' un video_id, lo risolvo dal nodo video sotto.
    const creativeSub = 'creative{id,object_type,thumbnail_url,image_url,url_tags,product_set_id,object_story_spec{link_data{link,name},video_data{video_id,image_url}},asset_feed_spec{videos{video_id,thumbnail_url}}}';
    const ads = await metaGetAll_(token, `${GRAPH}/${AD_ACCOUNT}/ads?fields=id,name,adset_id,campaign_id,effective_status,${creativeSub}&limit=100`);
    const items = ads.map((ad) => {
      const c = ad.creative ?? {};
      const psid = c.product_set_id ?? null;
      if (psid) setIds.add(String(psid));
      const vd = c.object_story_spec?.video_data ?? null;
      const afv = c.asset_feed_spec?.videos?.[0] ?? null;
      const isVideo = (c.object_type ?? '') === 'VIDEO' || !!vd || !!afv;
      const poster = isVideo ? (vd?.image_url ?? afv?.thumbnail_url ?? null) : null; // grande, come una foto
      return {
        row: {
          ad_id: String(ad.id), creative_id: c.id ?? null, ad_name: ad.name ?? null,
          adset_id: ad.adset_id ?? null, campaign_id: ad.campaign_id ?? null,
          object_type: c.object_type ?? null, title: c.object_story_spec?.link_data?.name ?? null,
          thumbnail_url: c.thumbnail_url ?? null, image_url: c.image_url ?? null, frame_url: poster,
          link: c.object_story_spec?.link_data?.link ?? null,
          url_tags: c.url_tags ?? null, product_set_id: psid, catalog_id: psid ? CATALOG_ID : null,
          effective_status: ad.effective_status ?? null, last_seen: new Date().toISOString(), updated_at: new Date().toISOString(),
        },
        videoId: isVideo ? (vd?.video_id ?? afv?.video_id ?? null) : null,
        needsFrame: isVideo && !poster,
      };
    });
    // video senza poster: prendo il thumbnail piu' grande (o quello preferito) dal nodo video. Le URL fbcdn scadono,
    // quindi si ririsolve a ogni giro come thumbnail_url/image_url. Opzionale: se fallisce, frame_url resta null e il
    // frontend ripiega sul thumbnail 64px. Cap difensivo a 20 chiamate per non far esplodere il giro.
    for (const it of items) {
      if (!it.needsFrame || !it.videoId || framesTried >= 20) continue;
      framesTried++;
      try {
        const v = await metaGetOne_(token, `${GRAPH}/${it.videoId}?fields=picture,thumbnails{uri,width,height,is_preferred}`);
        const ths = (v.thumbnails?.data ?? []) as Array<{ uri?: string; width?: number; is_preferred?: boolean }>;
        const pref = ths.find((t) => t.is_preferred && t.uri) ?? [...ths].filter((t) => t.uri).sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0];
        const chosen = pref?.uri ?? (typeof v.picture === 'string' ? v.picture : null);
        if (chosen) { it.row.frame_url = chosen; framesResolved++; }
      } catch (_e) { /* fotogramma opzionale: il frontend ripiega sul thumbnail 64px */ }
      await sleep(150);
    }
    const anag = items.map((it) => it.row);
    if (!anag.length) creativeErr++; // 0 ad = token senza ads_read o account vuoto: non e' "tutto ok"
    for (let i = 0; i < anag.length; i += 200) {
      const { error } = await sb.from('meta_ad_creative').upsert(anag.slice(i, i + 200), { onConflict: 'ad_id' });
      if (error) creativeErr++; else creativeRows += Math.min(200, anag.length - i);
    }
  } catch (e) {
    // l'anagrafica e' secondaria: se Meta fallisce qui, i daily sono gia' scritti. Warn, non fermare tutto.
    await health(`daily ${dailyRows}, errori daily ${dailyErr} finestre ${winErr} freq7 ${freqErr}, anagrafica creative FALLITA: ${String((e as Error).message).slice(0, 150)}` + cause_(), 1 + dailyErr + winErr + freqErr, 'warn');
    return json({ ok: true, dailyRows, dailyErr, winErr, freqErr, creativeWarn: redact_((e as Error).message) });
  }

  // ---- mappa product_set -> retailer_id -> codice_norm (best-effort v1). A2: le letture da cui dipende COSA si
  // scrive sono controllate e fail-closed: un 504 su products/product_aliases FERMA il giro invece di sbiancare
  // codice_norm su tutte le righe (stessa regola 1 di shopify-sync v7). ----
  let mapRows = 0, mapErr = 0;
  const { data: al, error: alErr } = await retryOnce(() => sb.from('product_aliases').select('shopify_name_norm, codice'));
  if (alErr) return fail('product_aliases', alErr.message);
  const { data: pr, error: prErr } = await retryOnce(() => sb.from('products').select('codice, codice_norm'));
  if (prErr) return fail('products', prErr.message);
  if (!pr?.length) return fail('products', 'anagrafica vuota: nessun prodotto letto');
  if ((al ?? []).length >= POSTGREST_CAP || (pr ?? []).length >= POSTGREST_CAP) return fail('cap PostgREST', `anagrafica a ${POSTGREST_CAP}+ righe: la lettura e' troncata, serve la paginazione`);
  // v1.1: il retailer_id del catalogo Meta (sync Shopify) e' il variant id Shopify -> shopify_stock.variant_id -> codice:
  // risoluzione PRIMARIA, il nome resta il fallback (primo backfill: per nome solo 59% di 517 righe risolte).
  const { data: sk, error: skErr } = await retryOnce(() => sb.from('shopify_stock').select('variant_id, codice'));
  if (skErr) return fail('shopify_stock', skErr.message);
  if ((sk ?? []).length >= POSTGREST_CAP) return fail('cap PostgREST', `shopify_stock a ${POSTGREST_CAP}+ righe: la lettura e' troncata, serve la paginazione`);
  try {
    const aliasMap = new Map((al ?? []).map((r: any) => [r.shopify_name_norm, r.codice]));
    const codiceByNorm = new Map((pr ?? []).map((r: any) => [r.codice_norm, r.codice]));
    const variantMap = new Map((sk ?? []).filter((r: any) => r.variant_id && r.codice).map((r: any) => [String(r.variant_id), String(r.codice)]));
    // Risoluzione per nome prodotto normalizzato sull'anagrafica app (products/alias), come il resolver di
    // shopify-sync; retailer_id e nome restano salvati grezzi per un match migliore dopo.
    const resolveCodice_ = (name: string, retailer: string): string | null => {
      const byVariant = variantMap.get(retailer);
      if (byVariant) return norm(byVariant);
      const n1 = norm(name);
      if (aliasMap.has(n1)) return norm(aliasMap.get(n1)!);
      if (codiceByNorm.has(n1)) return n1;
      const nr = norm(retailer);
      if (codiceByNorm.has(nr)) return nr;
      return null;
    };
    for (const setId of setIds) {
      const prods = await metaGetAll_(token, `${GRAPH}/${setId}/products?fields=retailer_id,name,availability&limit=100`, 10);
      const rows = prods.map((p) => {
        const retailer = String(p.retailer_id ?? '');
        const codice = resolveCodice_(String(p.name ?? ''), retailer);
        return { product_set_id: setId, catalog_id: CATALOG_ID, retailer_id: retailer, codice_norm: codice, product_name: p.name ?? null, availability: p.availability ?? null, last_seen: new Date().toISOString() };
      }).filter((r) => r.retailer_id);
      if (rows.length) {
        const dedupMap = [...new Map(rows.map((r) => [`${r.product_set_id}|${r.retailer_id}`, r])).values()];
        const { error } = await sb.from('meta_product_set_map').upsert(dedupMap, { onConflict: 'product_set_id,retailer_id' });
        if (error) mapErr++; else mapRows += dedupMap.length;
      }
      await sleep(200);
    }
  } catch (e) {
    await health(`daily ${dailyRows}, creative ${creativeRows}, errori daily ${dailyErr} creative ${creativeErr} finestre ${winErr} freq7 ${freqErr}, product_set map FALLITA: ${String((e as Error).message).slice(0, 150)}` + cause_(), 1 + dailyErr + creativeErr + winErr + freqErr, 'warn');
    return json({ ok: true, dailyRows, dailyErr, creativeRows, creativeErr, winErr, freqErr, mapWarn: redact_((e as Error).message) });
  }

  // v1.4: gli errori di finestre e freq7 pesano sulla label finale (stessa chiave day,k: senza, il warn sopra verrebbe
  // sovrascritto dall'ok del riepilogo, e una freq7 fallita resterebbe invisibile fino al giorno dopo)
  const sev = dailyErr || mapErr || creativeErr || winErr || freqErr ? 'warn' : 'ok';
  await health(`pull ${dates.length}g (${dates[0]} -> ${dates[dates.length - 1]}): ${dailyRows} righe ad-day, ${creativeRows} creative (frame ${framesResolved}/${framesTried}), ${freqRows} freq7, ${winRows} finestre 14g, ${mapRows} righe set-map, set ${setIds.size}` + (dailyErr || mapErr || creativeErr || winErr || freqErr ? `, errori daily ${dailyErr} creative ${creativeErr} map ${mapErr} finestre ${winErr} freq7 ${freqErr}` + cause_() : ''), dailyErr + mapErr + creativeErr + winErr + freqErr, sev as 'ok' | 'warn');
  return json({ ok: true, dates: dates.length, from: dates[0], to: dates[dates.length - 1], dailyRows, dailyErr, creativeRows, creativeErr, framesResolved, framesTried, freqRows, freqErr, winRows, winErr, mapRows, mapErr, sets: setIds.size, next_offset: isBackfill ? startOffset + days : undefined });
});
