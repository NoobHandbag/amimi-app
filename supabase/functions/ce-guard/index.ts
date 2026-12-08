// ce-guard — la guardia contabile. PIN-gated, gira OGNI ORA al minuto 30 (pg_cron job
// 'ce-guard-daily', schedule '30 * * * *': il nome dice daily, la schedule dice orario) e on-demand.
// Conseguenza da non dimenticare: le chiavi scritte qui DEVONO iniziare per `ce_`: il banner in Home legge solo
// `ce_%` e il prune a fine run (che filtra `k like 'ce_%'`) ripulisce solo quelle; una chiave fuori namespace
// resterebbe in health_log per sempre senza che nessuno la veda.
// Azioni:
//   run          -> esegue TUTTI i check e scrive l'esito in health_log (chiavi ce_*)
//   close_month  -> {year, month, chi} congela il CE del mese (amimi+totale) in ce_snapshots
//   status       -> ritorna i check di oggi
// Check: invarianti MC1/MC2, vendite non risolte, COGS mancanti, giacenze negative,
// categorie spese non valide, DRIFT dei mesi chiusi (vs ce_snapshots), riconciliazione
// ESTERNA con Shopify Admin API (count ordini mese corrente + precedente), collegamento
// app <-> Shopify (sku mismatch / sku non a catalogo / merce senza scheda).
// v5 (2026-09-13, incidente doppioni 12-09): + `ce_shopify_doppioni` (righe ordine oltre i distinti, gruppi di
// righe ripetute, ordini senza righe: vista v_shopify_doppioni, migr 0117), `ce_shopify_sync` (specchio della
// telemetria `shopify_sync` di shopify-sync v7, cosi' un giro fermato arriva al banner e a ntfy) e
// `ce_guard_letture` (letture fallite durante il run: prima un errore di lettura dava data=null -> 0 problemi ->
// check VERDE per finta).
// v7 (2026-09-14, audit gate, guardiano di conservazione): due nuovi check `ce_completezza_spese` (v_ce_completezza:
// ogni euro di spesa approvata di un mese nativo e' in una riga del CE o in un'esclusione dichiarata COGS/PACKAGING)
// e `ce_completezza_ricavi` (v_vendite_orfane: nessuna vendita con periodo NULL/invalido). Nati dall'incidente
// logistica: una categoria senza bucket spariva dal P&L in silenzio. Ora un buco del genere accende subito il banner.
// v6 (2026-09-14, audit gate B13/B60): i verdetti vanno in health_log con UN upsert controllato su (day,k) al posto di
// delete + insert non controllati (un 504 lasciava il giorno vuoto o i check di ieri, e il banner non lo diceva); se
// fallisce -> 500, niente ntfy ne' ceguard_alert_state. Prune controllato (non fatale) delle chiavi ce_* non piu'
// nell'insieme. La risposta di ntfy e' controllata: lo stato si aggiorna SOLO a push consegnata (res.ok), altrimenti
// `ntfy_failed` in risposta e il giro dopo riprova.
// v8 (2026-09-28, brief Bambi 27-09): (a) push anche quando un check ERROR PEGGIORA senza cambiare l'insieme delle
// chiavi: per `ce_giacenze_negative` si ricorda l'elenco dei codici (app_flags.ceguard_alert_detail, JSON) e un codice
// NUOVO manda la push col suo nome; se il numero scende non si manda nulla (come prima). Il 27-09 i negativi erano
// passati da 6 a 7 per una vendita su un codice doppione e la firma, fatta solo di chiavi, non era cambiata: nessuna
// push. (b) nuovo check WARN `ce_codici_doppi`: codici a catalogo con le stesse parole in ordine diverso
// (LEA_BAG_BAMBI_PONY / LEA_BAG_PONY_BAMBI). (c) l'etichetta dei negativi elenca i codici. Blocchi PURE:ceguard-alert
// e PURE:ceguard-doppi, test `node tests/ceguard_alert.mjs`.
// v10 (2026-10-17, PR B delle notifiche native, OK di Dan sul brief): secondo canale per gli avvisi, la notifica dell'app
// via push-api (tema `conti`), dietro app_flags.push_canale_guardie ('ntfy' | 'entrambi' | 'push', nasce 'ntfy'; a
// push_enabled spento vale 'ntfy'). Cosa parte e quando l'avviso conta come consegnato: _shared/push.ts. Decisione,
// titolo e testo invariati; lo stato si salva solo ad avviso consegnato. Guardie in tests/shopify_sync_guardie.mjs.
// v11 (2026-10-18, OK di Dan in chat, proposta A del report _CLAUDE_CODE_INBOX/REPORT_ntfy_429_e_riconciliazione_ordini_
// 2026-10-17.md): `ce_shopify_reconcile` confronta su tutti e due i lati solo gli ordini nati prima dell'ora piena del
// giro. Prima contava Shopify fino ad ADESSO (:30) contro un DB fermo al sync delle :07: ogni ordine nato in quei 23
// minuti accendeva un error per un'ora (34 volte nei primi 17 giorni di ottobre, due avvisi inutili ciascuno). Blocco
// PURE:ceguard-reconcile, test in tests/shopify_sync_guardie.mjs (gira nella CI).
// v12 (2026-10-26, migr 0173): check WARN `ce_tasse_iva_da_dividere` (F24 in TASSE non ancora diviso fra IVA, fuori
// dal CE, e ritenute/diritti, che restano costo). Test `node tests/iva_fuori_ce.mjs`.
// v13 (2026-11-20, migr 0201, CASI_APERTI 63 b): check WARN `ce_resi_shopify_mancanti` (ordini rimborsati su Shopify
// senza reso in `returns`: la giacenza li conta ancora venduti). Test `node tests/resi_shopify_mancanti.mjs`.
// v15 (2026-12-07, audit del caso 44, CASI_APERTI n.44 e): l'upsert in health_log manda `created_at` = ora del giro, su
//   ogni riga ce_*. `ce_guard_letture.created_at` diventa l'ora dell'ultimo giro riuscito: la card di Salute dice "check
//   fermo" dopo 150 minuti senza giri, non piu' solo il giorno dopo. Nessun altro cambio; il watchdog (0181) guarda gia'
//   il cron per ce-guard e resta com'e'.
// v14 (2026-12-07, migr 0222): check WARN `ce_packaging_taratura` (tariffa del packaging da acquisti: salto oltre il 25%
// sul mese prima o 4 mesi senza acquisti PACKAGING). Test `node tests/packaging_tariffa.mjs`.
// v16 (2026-12-08, audit app B18b + A8): (a) invarianti MC1/MC2 su YEAR-1 e YEAR: da gennaio i mesi dell'anno prima
//   ancora da chiudere restano sorvegliati (prima solo l'anno corrente). (b) check B `ce_sku_unmapped_active` salta i
//   codici di `non_product_codici` (GIFT_CARD teneva acceso un warn perenne). (c) `ce_expenses_da_verificare` passa a
//   severity `info`: e' una coda di lavoro, non un allarme; `problems` e `all_green` non contano gli `info`.
//   Test `node tests/anno_2027_guardie.mjs`.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { APP_URL, canaleEffettivo, consegnaAvviso, inviaPush } from '../_shared/push.ts';
import type { Canale, EsitoPush } from '../_shared/push.ts';

// ==== PURE:ceguard-alert BEGIN ====
type AlertCheck = { k: string; label: string; n: number; severity: string };
type AlertDetail = Record<string, string[]>;
// Decide la push ntfy. Si manda se cambia l'insieme delle chiavi ERROR (comportamento v3) OPPURE se un check ERROR
// tracciato per elenco ha un codice che al giro notificato prima non c'era. Un numero che scende non notifica.
// prevDetail null = elenco mai registrato (primo giro dopo il deploy v8): si registra senza dichiarare "nuovo" nulla,
// altrimenti tutti i negativi gia' noti sembrerebbero nuovi.
function decidiAlert(errs: AlertCheck[], prevSig: string, curDetail: AlertDetail, prevDetail: AlertDetail | null) {
  const sig = errs.map((c) => c.k).sort().join(',');
  const nuovi: AlertDetail = {};
  if (prevDetail) {
    for (const [k, codici] of Object.entries(curDetail)) {
      if (!errs.some((c) => c.k === k)) continue;
      const prima = new Set(prevDetail[k] ?? []);
      const add = codici.filter((c) => !prima.has(c));
      if (add.length) nuovi[k] = add;
    }
  }
  return { sig, nuovi, push: sig !== prevSig || Object.keys(nuovi).length > 0 };
}
function messaggioAlert(errs: AlertCheck[], nuovi: AlertDetail): string {
  if (!errs.length) return 'I problemi segnalati sono rientrati.';
  const righeNuovi = Object.entries(nuovi).map(([k, codici]) => `NUOVI in ${k}: ${codici.join(', ')}`);
  return [...righeNuovi, ...errs.map((c) => '- ' + c.label)].join('\n');
}
function leggiDetail(v: unknown): AlertDetail | null {
  if (typeof v !== 'string' || !v.trim()) return null;
  try {
    const o = JSON.parse(v);
    if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
    const out: AlertDetail = {};
    for (const [k, a] of Object.entries(o)) if (Array.isArray(a)) out[k] = a.map(String);
    return out;
  } catch { return null; }
}
// ==== PURE:ceguard-alert END ====

// ==== PURE:ceguard-doppi BEGIN ====
// Gruppi di codici con le STESSE parole in ordine diverso (LEA_BAG_BAMBI_PONY / LEA_BAG_PONY_BAMBI): quasi sempre la
// stessa borsa registrata due volte, con giacenza spezzata fra i due. Case-insensitive; un codice ripetuto identico
// non fa gruppo. Lo "stesso titolo Shopify" NON e' un criterio: i 48 codici dual SC/CC lo condividono per scelta.
function gruppiParoleInvertite(codici: string[]): string[][] {
  const perChiave = new Map<string, Set<string>>();
  for (const c of codici) {
    const n = String(c ?? '').toUpperCase().trim();
    if (!n) continue;
    const k = n.split('_').filter(Boolean).sort().join('_');
    if (!perChiave.has(k)) perChiave.set(k, new Set());
    perChiave.get(k)!.add(n);
  }
  return [...perChiave.values()].filter((s) => s.size > 1).map((s) => [...s].sort()).sort((a, b) => a[0].localeCompare(b[0]));
}
// ==== PURE:ceguard-doppi END ====

// ==== PURE:ceguard-reconcile BEGIN ====
// Finestra di `ce_shopify_reconcile` per il mese (y, m) nel giro delle `now`. cutoff = inizio dell'ora UTC del giro:
// shopify-sync gira alle :07, quindi alle :30 il DB ha di sicuro tutti gli ordini nati prima dell'ora piena, e un
// ammanco vero si vede lo stesso, al giro dopo. API: da inizio mese a min(fine mese, cutoff) MENO UN SECONDO, perche'
// per Shopify `created_at_max` e' incluso mentre il DB conta `created_at_shop < cutoff` (Shopify ha i secondi interi:
// senza il secondo in meno un ordine nato alle HH:00:00 esatte riaccenderebbe l'error). Finestra vuota (il giro delle
// 00:30 del primo del mese): `vuota`, il confronto vale 0 = 0 senza chiamate. year/month di shopify_orders sono UTC.
function finestraReconcile(now: Date, y: number, m: number) {
  const ORA = 3600000;
  const inizio = Date.UTC(y, m - 1, 1);
  const fineMese = Date.UTC(y, m, 1);
  const cutoff = Math.floor(now.getTime() / ORA) * ORA;
  const limite = Math.min(fineMese, cutoff);
  const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
  return { vuota: limite <= inizio, min: iso(inizio), max: iso(limite - 1000), cutoff: iso(cutoff) };
}
// ==== PURE:ceguard-reconcile END ====

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
async function sha256hex(s: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const SHOP = 'amimi-10000';
const N = (x: unknown) => Number(x) || 0;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const body = await req.json().catch(() => ({}));
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

  const { data: cfg } = await sb.from('app_config').select('pin_hash, shopify_token').eq('id', 1).single();
  if (!cfg?.pin_hash || !body.pin || (await sha256hex(String(body.pin))) !== cfg.pin_hash) return json({ error: 'PIN errato' }, 401);
  const action = body.action || 'run';
  const now = new Date();
  const YEAR = now.getUTCFullYear();
  // v5: una lettura fallita NON deve produrre un check verde per finta. Prima ogni `const { data } = await ...`
  // ignorava l'errore: data null -> 0 problemi -> 'ok'. Il 10-09 23:30 e' successo qui (label "db=null" in
  // ce_shopify_reconcile). Ogni lettura che decide un check passa da read(): l'errore viene annotato e a fine
  // run `ce_guard_letture` accende un error con l'elenco.
  const failedReads: string[] = [];
  const read = <T extends { error: { message: string } | null }>(name: string, res: T): T => {
    if (res.error) failedReads.push(`${name}: ${res.error.message.slice(0, 80)}`);
    return res;
  };

  // ---- close_month: congela il CE del mese in ce_snapshots (mai sovrascrive in silenzio) ----
  if (action === 'close_month') {
    const y = Number(body.year || YEAR), m = Number(body.month);
    if (!m || m < 1 || m > 12) return json({ error: 'month mancante' }, 422);
    const out: Record<string, string> = {};
    for (const [ce, view] of [['amimi', 'v_ce_amimi_summary'], ['totale', 'v_ce_totale']] as const) {
      const { data: rows } = await sb.from(view).select('*').eq('year', y).eq('month', m);
      if (!rows?.length) { out[ce] = 'nessun dato'; continue; }
      const { error } = await sb.from('ce_snapshots').insert({ ce, year: y, month: m, snapshot: rows[0], closed_by: body.chi || null });
      out[ce] = error ? (error.message.includes('duplicate') ? 'gia chiuso (non sovrascritto)' : 'ERR ' + error.message) : 'chiuso';
    }
    await sb.from('change_log').insert({ tbl: 'ce_snapshots', row_id: `${y}-${m}`, op: 'close_month', after: out, chi: body.chi || null, source: 'ce-guard' });
    return json({ ok: true, year: y, month: m, ...out });
  }

  if (action === 'status') {
    const { data } = await sb.from('health_log').select('*').like('k', 'ce_%').eq('day', now.toISOString().slice(0, 10)).order('k');
    return json({ ok: true, checks: data });
  }

  // ---- run: tutti i check ----
  const today = now.toISOString().slice(0, 10);
  const checks: { k: string; label: string; n: number; severity: string }[] = [];
  const add = (k: string, label: string, n: number, bad: 'warn' | 'error' = 'error') =>
    checks.push({ k, label, n, severity: n === 0 ? 'ok' : bad });

  // 1) invarianti MC1/MC2 su entrambi i CE (tolleranza 2 cent). v16: anche l'anno prima, perche' a gennaio e febbraio
  // i mesi dell'anno appena finito sono ancora aperti e si chiudono settimane dopo.
  let mcViol = 0; const mcDetails: string[] = [];
  for (const [ce, view] of [['amimi', 'v_ce_amimi_summary'], ['totale', 'v_ce_totale']] as const) {
    const { data: rows } = read(view, await sb.from(view).select('*').in('year', [YEAR - 1, YEAR]));
    for (const r of rows ?? []) {
      // compenso_soci (migr 0154) e' un costo variabile: N() lo vale 0 se la colonna non c'e' ancora
      const mc1c = N(r.omni_netto) + N(r.cogs) + N(r.packaging) + N(r.commissioni) + N(r.logistica_var) + N(r.resi) + N(r.compenso_soci);
      const mc2c = N(r.mc1) + N(r.salari) + N(r.tasse) + N(r.logistica_mag) + N(r.opex) + N(r.eventi) + N(r.marketing);
      if (Math.abs(mc1c - N(r.mc1)) > 0.02) { mcViol++; mcDetails.push(`${ce} ${r.year}-M${r.month} mc1`); }
      if (Math.abs(mc2c - N(r.mc2)) > 0.02) { mcViol++; mcDetails.push(`${ce} ${r.year}-M${r.month} mc2`); }
    }
  }
  add('ce_invarianti_mc', 'Invarianti MC1/MC2 (netto-variabili-fissi)' + (mcDetails.length ? ': ' + mcDetails.join(', ') : ''), mcViol);

  // 2) vendite Qromo non risolte
  const { count: unres } = read('qromo_sales unresolved', await sb.from('qromo_sales').select('*', { count: 'exact', head: true }).eq('resolver_status', 'unresolved'));
  add('ce_qromo_unresolved', 'Vendite Qromo con prodotto non risolto', unres ?? 0);

  // 2bis) FRESCHEZZA del canale Qromo (caso aperto n.15, audit dashboard 06-09). Il check sopra guarda
  // le righe che CI SONO, questo guarda quelle che MANCANO: 32 giorni di buco (30-07 -> 31-08) sono
  // passati inosservati perche' tutto restava verde. Il negozio vende a giorni alterni e chiude in
  // agosto, quindi soglie larghe: warn da 10 giorni, error da 21. n = giorni di silenzio, 0 se sano.
  const { data: lastQ } = read('qromo_sales ultima', await sb.from('qromo_sales').select('data').order('data', { ascending: false }).limit(1));
  const lastQIso = lastQ?.[0]?.data ? String(lastQ[0].data).slice(0, 10) : null;
  const qDays = lastQIso ? Math.floor((now.getTime() - new Date(lastQIso + 'T12:00:00Z').getTime()) / 86400000) : 9999;
  add('ce_qromo_freschezza', `Ultima vendita Qromo ${lastQIso ?? 'mai'}: ${qDays} giorni fa (atteso <10)`, qDays >= 10 ? qDays : 0, qDays >= 21 ? 'error' : 'warn');

  // 3) COGS mancanti su vendite risolte (Shopify righe + Qromo)
  const { count: liNoCogs } = read('shopify_line_items cogs', await sb.from('shopify_line_items').select('*', { count: 'exact', head: true }).not('codice', 'is', null).is('cogs_snapshot', null));
  const { count: qrNoCogs } = read('qromo_sales cogs', await sb.from('qromo_sales').select('*', { count: 'exact', head: true }).not('codice', 'is', null).is('cogs', null).neq('resolver_status', 'unresolved'));
  add('ce_cogs_mancanti', 'Righe vendita risolte senza COGS (Shopify+Qromo)', (liNoCogs ?? 0) + (qrNoCogs ?? 0), 'warn');

  // 4) giacenze negative
  const { data: inv } = read('v_inventory', await sb.from('v_inventory').select('codice, giacenza_attuale, disponibili_da_vendere'));
  const negRows = (inv ?? []).filter((r) => N(r.giacenza_attuale) < 0);
  const neg = negRows.length;
  const negCodici = negRows.map((r) => String(r.codice).toUpperCase()).sort();
  add('ce_giacenze_negative', 'Prodotti con giacenza negativa'
    + (neg ? ': ' + negRows.slice(0, 10).map((r) => `${r.codice} (${N(r.giacenza_attuale)})`).join(', ') + (neg > 10 ? ` e altri ${neg - 10}` : '') : ''), neg);
  // elenco per la push "peggiorato" (v8): solo se la lettura e' riuscita, altrimenti un elenco vuoto per finta
  // farebbe sembrare NUOVI tutti i negativi al giro dopo
  const alertDetail: AlertDetail | null = inv ? { ce_giacenze_negative: negCodici } : null;

  // 4-bis) CODICI DOPPI (v8, WARN): stesse parole in ordine diverso. Il caso Bambi (27-09): la vendita Shopify era
  // finita sul doppione (-1) e l'arrivo sull'altro codice, cosi' il sito esponeva un pezzo in piu' del reale.
  const doppi = gruppiParoleInvertite((inv ?? []).map((r) => String(r.codice)));
  add('ce_codici_doppi', 'Codici doppi a catalogo (stesse parole in ordine diverso)'
    + (doppi.length ? ': ' + doppi.slice(0, 5).map((g) => g.join(' = ')).join(' | ') : ''), doppi.length, 'warn');

  // 5) spese con categoria non valida
  const { count: badCat } = read('expenses categoria', await sb.from('expenses').select('*', { count: 'exact', head: true }).eq('categoria_valid', false));
  add('ce_expenses_categoria', 'Spese con CATEGORIA non valida', badCat ?? 0);

  // 6) spese in coda di revisione (informativo). v16: severity `info`, non `warn`: e' una coda di lavoro sempre piena a
  // fine mese, e un arancio perenne insegnava a non guardare Salute (audit app 2026-12, gap7-1).
  const { count: pend } = read('v_expenses_review', await sb.from('v_expenses_review').select('*', { count: 'exact', head: true }));
  checks.push({ k: 'ce_expenses_da_verificare', label: 'Spese in coda di revisione', n: pend ?? 0, severity: (pend ?? 0) === 0 ? 'ok' : 'info' });

  // 7) DRIFT dei mesi chiusi: i numeri del passato NON devono muoversi
  const { data: drift } = read('v_ce_drift', await sb.from('v_ce_drift').select('*'));
  const drifted = (drift ?? []).filter((r) => Math.abs(N(r.delta_netto)) > 0.01 || Math.abs(N(r.delta_mc2)) > 0.01);
  // l'etichetta deve mostrare il delta che ha fatto scattare il filtro: prima stampava solo netto,
  // nascondendo il drift su mc2 (l'utile) — l'allarme diceva "netto +0" mentre 400 EUR si muovevano (A4).
  const driftLabel = (d: Record<string, unknown>) => {
    const parts: string[] = [];
    if (Math.abs(N(d.delta_netto)) > 0.01) parts.push(`netto ${N(d.delta_netto) >= 0 ? '+' : ''}${d.delta_netto}`);
    if (Math.abs(N(d.delta_mc2)) > 0.01) parts.push(`mc2 ${N(d.delta_mc2) >= 0 ? '+' : ''}${d.delta_mc2}`);
    return `${d.ce} ${d.year}-${d.month} (${parts.join(', ')})`;
  };
  add('ce_drift_mesi_chiusi', 'Mesi CHIUSI i cui numeri sono cambiati' + (drifted.length ? ': ' + drifted.map(driftLabel).join(', ') : ''), drifted.length);

  // 8) riconciliazione ESTERNA Shopify: count ordini mese corrente + precedente vs Admin API, nati prima dell'ora piena (v11)
  let shopifyChecked = 0, shopifyMismatch = 0, shopifyErr = 0; const shopDetails: string[] = [];
  const cm = now.getUTCMonth() + 1;
  const oraPiena = finestraReconcile(now, YEAR, cm).cutoff.slice(11, 16);
  if (cfg.shopify_token) {
    const months: [number, number][] = [];
    months.push([YEAR, cm]);
    months.push(cm === 1 ? [YEAR - 1, 12] : [YEAR, cm - 1]);
    for (const [y, m] of months) {
      const w = finestraReconcile(now, y, m);
      if (w.vuota) { shopifyChecked++; continue; }  // nessun ordine puo' essere nato in una finestra vuota: 0 = 0
      try {
        const r = await fetch(`https://${SHOP}.myshopify.com/admin/api/2024-01/orders/count.json?status=any&created_at_min=${w.min}&created_at_max=${w.max}`,
          { headers: { 'X-Shopify-Access-Token': cfg.shopify_token } });
        if (!r.ok) { shopifyErr++; continue; }  // NON ingoiare: un token morto deve accendere ce_shopify_token (A10)
        const apiCount = (await r.json()).count ?? 0;
        const dbRes = read(`shopify_orders ${y}-${m}`, await sb.from('shopify_orders').select('*', { count: 'exact', head: true }).eq('year', y).eq('month', m).lt('created_at_shop', w.cutoff));
        if (dbRes.error) continue;  // conteggio DB non letto: lo riporta ce_guard_letture; non e' un mismatch (10-09: "db=null") ne' un guasto del token Shopify
        const dbCount = dbRes.count;
        shopifyChecked++;
        if (apiCount !== (dbCount ?? 0)) { shopifyMismatch++; shopDetails.push(`${y}-${m}: api=${apiCount} db=${dbCount}`); }
      } catch { shopifyErr++; }
    }
  } else { shopifyErr = 1; }
  add('ce_shopify_reconcile', `Riconciliazione ordini vs Shopify API (${shopifyChecked} mesi, il corrente fino alle ${oraPiena} UTC)` + (shopDetails.length ? ': ' + shopDetails.join(', ') : ''), shopifyMismatch);
  // token/connessione Shopify: se l'API non risponde o il token e' assente/morto, l'intera pipeline
  // Shopify (sync ordini, stock, autopush) e' cieca ma tutti i cron restano verdi. Questo lo accende.
  add('ce_shopify_token', 'Chiamate Shopify fallite (token assente/scaduto o API giu)', shopifyErr);

  // 9) freschezza sync: se lo stock Shopify non si aggiorna da >2h, un cron/edge e' morto in silenzio (A10)
  const { data: freshRow } = read('shopify_stock synced_at', await sb.from('shopify_stock').select('synced_at').order('synced_at', { ascending: false }).limit(1));
  const lastSync = freshRow?.[0]?.synced_at ? new Date(freshRow[0].synced_at as string).getTime() : 0;
  const staleMin = lastSync ? Math.round((now.getTime() - lastSync) / 60000) : 99999;
  add('ce_sync_freshness', `Ultimo sync stock Shopify: ${staleMin} min fa (atteso <120)`, staleMin > 120 ? staleMin : 0);

  // 10) COLLEGAMENTO app <-> Shopify (3 sentinelle, brief 29-07, caso LEA BAG BLACK & WHITE PONY).
  // Il guasto: una scheda ACTIVE con SKU su un codice DIVERSO ma ancora a catalogo (doppione storico
  // a giacenza 0). In shopify-stock la mappatura va prima per SKU e usa l'alias del titolo SOLO se lo
  // SKU non matcha nessun codice: con uno SKU che matcha un codice vero l'alias non entra mai in gioco,
  // l'autopush spinge la disponibilita' del codice fantasma (0) e il codice vero non ha nemmeno una
  // riga in shopify_stock. Silenzioso da aprile a fine luglio: non e' unmapped, il push riesce, le
  // vendite arrivano corrette dal resolver per NOME di shopify-sync. Qui le sentinelle.
  // SOLO LETTURE: nessun SKU viene corretto da qui (una auto-correzione su un mismatch mal
  // interpretato sposterebbe lo stock del prodotto sbagliato). La correzione e' un gesto umano.
  // La normalizzazione deve restare IDENTICA a quella di shopify-stock (`norm`, riga 8 di quella
  // funzione: s.toUpperCase().replace(/\s+/g,'_')), altrimenti il check e' cieco proprio sui titoli
  // con spazi doppi. Se una cambia, cambiano entrambe.
  const norm = (s: string | null | undefined) => (s ? s.toUpperCase().replace(/\s+/g, '_') : '');
  const { data: stockRows } = read('shopify_stock', await sb.from('shopify_stock').select('codice, shopify_title, shopify_status'));
  const { data: aliasRows } = read('product_aliases', await sb.from('product_aliases').select('shopify_name_norm, codice'));
  // Map e non join SQL: product_aliases ha shopify_name_norm duplicati (14 al 29-07) e un join
  // moltiplicherebbe le righe, gonfiando i conteggi. Una entry per titolo, come fa shopify-stock.
  const aliasByTitle = new Map((aliasRows ?? []).map((r) => [r.shopify_name_norm as string, r.codice as string]));
  const invByNorm = new Map((inv ?? []).map((r) => [norm(r.codice as string), r]));
  // Confronti case-insensitive: gli SKU legacy in Title_Case sono validi per scelta (Regola Ferrea 4,
  // i join passano da codice_norm), quindi una differenza di solo maiuscole NON e' un mismatch.

  // A) sku_mismatch: lo SKU aggancia un codice diverso da quello suggerito dall'alias sul titolo.
  const mism = (stockRows ?? []).filter((s) => {
    const fromTitle = aliasByTitle.get(norm(s.shopify_title as string));
    return !!fromTitle && !!s.codice && norm(fromTitle) !== norm(s.codice as string);
  });
  const mismActive = mism.filter((s) => s.shopify_status === 'active');
  // n = le sole ACTIVE (quelle azionabili): una draft non e' vendibile e non deve tenere acceso un
  // warn perenne, come il bucket `untracked` di shopify-stock. Il totale sta nell'etichetta.
  const mismEx = [...mismActive, ...mism.filter((s) => s.shopify_status !== 'active')].slice(0, 2)
    .map((s) => `"${s.shopify_title}": SKU->${s.codice}, titolo->${aliasByTitle.get(norm(s.shopify_title as string))}`);
  // quante ACTIVE non hanno alias sul titolo: su quelle il check A non puo' pronunciarsi (copertura).
  const noAlias = (stockRows ?? []).filter((s) => s.shopify_status === 'active' && !aliasByTitle.has(norm(s.shopify_title as string))).length;
  add('ce_sku_mismatch',
    `SKU Shopify agganciato al codice sbagliato: ${mism.length} schede, ${mismActive.length} attive`
    + (mismEx.length ? ' · ' + mismEx.join(' | ') : '')
    + (noAlias ? ` (${noAlias} attive senza alias sul titolo: non confrontabili)` : ''),
    mismActive.length, 'warn');

  // B) sku_unmapped_active: scheda ACTIVE il cui codice risolto non esiste a catalogo -> realign_all
  // la mette nel bucket `unmapped` e la SALTA senza alzare severity (giusto per le ~88 draft/archived
  // del vecchio catalogo, sbagliato per una scheda viva: quel prodotto non riceve mai stock).
  // Nota: si guarda il codice RISOLTO, non lo SKU grezzo (shopify_stock non lo conserva). Uno SKU
  // sbagliato ma recuperato dall'alias del titolo finisce sul codice giusto: lo stock va dove deve,
  // quindi non e' un guasto e non compare qui. Per scelta: qui stanno solo le schede che NON ricevono stock.
  // v16: i codici di non_product_codici (GIFT_CARD, ...) non sono merce: una loro scheda attiva non deve ricevere stock.
  // Lettura fallita = nessuna esclusione (il check resta piu' severo, mai piu' muto) e ce_guard_letture lo dice.
  const { data: npcRows } = read('non_product_codici', await sb.from('non_product_codici').select('codice'));
  const nonProdotti = new Set((npcRows ?? []).map((r) => norm(r.codice as string)));
  const unmapped = (stockRows ?? []).filter((s) => s.shopify_status === 'active' && !invByNorm.has(norm(s.codice as string)) && !nonProdotti.has(norm(s.codice as string)));
  add('ce_sku_unmapped_active',
    `Schede Shopify attive con codice non a catalogo (stock mai spinto): ${unmapped.length}`
    + (unmapped.length ? ' · ' + unmapped.slice(0, 2).map((s) => `"${s.shopify_title}" (${s.codice ?? 'nessun codice'})`).join(' | ') : ''),
    unmapped.length, 'warn');

  // C) stock_senza_scheda: merce disponibile che il sito non puo' vendere. INFORMATIVO, mai warn:
  // spesso e' una scelta di catalogo (prodotto mai pubblicato) e un warn qui sarebbe perenne.
  // Unico posto dove n > 0 con severity 'ok' e' voluto: e' un contatore, non un allarme.
  const { data: ignFlag } = read('app_flags ceguard_no_shopify_ignore', await sb.from('app_flags').select('value').eq('key', 'ceguard_no_shopify_ignore').maybeSingle());
  const ignore = new Set(String(ignFlag?.value ?? '').split(',').map((c) => norm(c.trim())).filter(Boolean));
  const stockCodici = new Set((stockRows ?? []).map((s) => norm(s.codice as string)));
  const senzaScheda = (inv ?? []).filter((r) => N(r.disponibili_da_vendere) > 0 && !stockCodici.has(norm(r.codice as string)) && !ignore.has(norm(r.codice as string)));
  const pezzi = senzaScheda.reduce((t, r) => t + N(r.disponibili_da_vendere), 0);
  checks.push({
    k: 'ce_stock_senza_scheda',
    label: `Merce disponibile senza scheda Shopify: ${senzaScheda.length} codici, ${pezzi} pezzi (informativo)`
      + (senzaScheda.length ? ' · es. ' + senzaScheda.slice(0, 2).map((r) => `${r.codice} (${N(r.disponibili_da_vendere)})`).join(', ') : ''),
    n: senzaScheda.length,
    severity: 'ok',
  });

  // 11) DOPPIONI (v5, incidente 12-09 -> 13-09): righe ordine oltre i distinti, gruppi di righe ripetute non
  // distinte da uno shopify_line_id, ordini dal 01-07 senza righe (vista v_shopify_doppioni, migr 0117). Il
  // doppione del 12-09 si e' visto solo di riflesso ("db=180" in ce_shopify_reconcile, giacenze negative 3 -> 49)
  // due giorni dopo l'inizio: questo lo vede al primo giro, e ntfy parte al cambio dell'insieme degli error.
  const { data: dopp } = read('v_shopify_doppioni', await sb.from('v_shopify_doppioni').select('*').single());
  const dExtra = N(dopp?.ordini_righe_extra), dGruppi = N(dopp?.gruppi_righe_ripetute), dSenza = N(dopp?.ordini_senza_righe);
  add('ce_shopify_doppioni', `Doppioni Shopify: ${dExtra} righe ordine oltre i distinti, ${dGruppi} gruppi di righe ripetute, ${dSenza} ordini senza righe`, dExtra + dGruppi + dSenza);

  // 11-bis) CONSERVAZIONE SPESE (2026-09-14, audit gate): nato dall'incidente logistica (una categoria x
  // sottocategoria che non aveva NESSUN bucket nel CE e spariva per mesi in silenzio). v_ce_completezza verifica
  // che, per ogni mese nativo, OGNI euro di spesa approvata sia o in una riga-spesa del CE o in un'esclusione
  // dichiarata (COGS, PACKAGING). `spese_scoperte` != 0 = un euro che non e' ne' contato ne' escluso: un nuovo buco.
  const { data: comp } = read('v_ce_completezza', await sb.from('v_ce_completezza').select('year, month, spese_scoperte'));
  const scoperti = (comp ?? []).filter((r: { spese_scoperte: number }) => Math.abs(N(r.spese_scoperte)) > 0.01);
  add('ce_completezza_spese',
    'Spese non contate nel CE (ne\' escluse): ' + (scoperti.length ? scoperti.map((r: { year: number; month: number; spese_scoperte: number }) => `${r.year}-${r.month}: ${r.spese_scoperte}`).join(', ') : 'nessuna, ogni euro e\' contato o escluso (COGS/PACKAGING/IVA versata)'),
    scoperti.length);
  // 11-ter) IVA VERSATA (v12, 2026-10-26, migr 0173): la quota IVA di un F24 va in TASSE / 'IVA' e resta fuori dal CE
  // (i ricavi sono gia' netti, contarla vorrebbe dire togliere l'IVA due volte). Un F24 non ancora diviso fra IVA,
  // ritenute e diritti lascia MC2 sbagliato finche' non lo si divide con l'email di Sergio: WARN, non ERROR.
  const { data: ivaDiv } = read('v_tasse_iva_da_dividere', await sb.from('v_tasse_iva_da_dividere').select('year, month, costo'));
  add('ce_tasse_iva_da_dividere',
    'F24 in TASSE da dividere fra IVA (fuori CE), ritenute e diritti: ' + ((ivaDiv ?? []).length ? (ivaDiv ?? []).map((r: { year: number; month: number; costo: number }) => `${r.year}-${r.month}: ${r.costo}`).join(', ') : 'nessuno'),
    (ivaDiv ?? []).length, 'warn');
  // 11-quater) RESI SHOPIFY MANCANTI (v13, migr 0201): un rimborso Shopify entra nel CE da solo (refund_amount), ma la
  // giacenza scala la riga come venduta finche' non c'e' un reso in `returns`. Il #1571 e' rimasto cosi' quasi tre mesi.
  // WARN: si chiude registrando il reso (rientra_stock si' o no), non c'e' un euro sbagliato nel CE.
  const { data: resiMancanti } = read('v_resi_shopify_mancanti', await sb.from('v_resi_shopify_mancanti').select('order_id, data_ordine').order('data_ordine'));
  const nResi = (resiMancanti ?? []).length;
  add('ce_resi_shopify_mancanti',
    'Ordini Shopify rimborsati senza reso registrato (la giacenza li conta venduti): '
      + (nResi ? (resiMancanti ?? []).slice(0, 10).map((r: { order_id: string }) => r.order_id).join(', ') + (nResi > 10 ? ` e altri ${nResi - 10}` : '') : 'nessuno'),
    nResi, 'warn');
  // 11-quinquies) TARATURA DEL PACKAGING (v14, migr 0222, decisione di Dan del 07-12): dal 2026-07 il packaging del CE e'
  // tariffa a pezzo = acquisti PACKAGING degli ultimi 12 mesi / pezzi x 1,25. Si guarda l'ultimo mese FINITO in uso:
  // tariffa mossa di oltre il 25% sul mese prima (una spesa sbagliata in PACKAGING, o un grosso ordine di scorta da
  // guardare) oppure 4 o piu' mesi senza acquisti PACKAGING (il packaging finisce in altre categorie e la tariffa si
  // svuota). WARN: il CE non e' sbagliato di un euro preciso, va guardato.
  // Nei primi 20 giorni il mese appena finito di solito non ha ancora le spese caricate (carico mensile, settimane
  // dopo): si guarda quello prima, altrimenti la tariffa senza acquisti accenderebbe un falso WARN (Gate 2 del 07-12).
  const chiaveMese = YEAR * 12 + (now.getUTCMonth() + 1) - (now.getUTCDate() < 20 ? 1 : 0);
  const { data: tarRows } = read('v_ce_packaging_tariffa', await sb.from('v_ce_packaging_tariffa')
    .select('year, month, tariffa, variazione_tariffa, mesi_senza_acquisti').eq('in_uso', true)
    .order('year', { ascending: false }).order('month', { ascending: false }).limit(3));
  const tarUlt = (tarRows ?? []).find((r: { year: number; month: number }) => N(r.year) * 12 + N(r.month) < chiaveMese);
  const tarProblemi: string[] = [];
  if (tarUlt && Math.abs(N(tarUlt.variazione_tariffa)) > 0.25) tarProblemi.push(`tariffa ${tarUlt.tariffa} a pezzo, ${Math.round(N(tarUlt.variazione_tariffa) * 100)}% sul mese prima`);
  if (tarUlt && N(tarUlt.mesi_senza_acquisti) >= 4) tarProblemi.push(`${N(tarUlt.mesi_senza_acquisti)} mesi senza acquisti PACKAGING`);
  add('ce_packaging_taratura',
    'Packaging del CE (acquisti 12 mesi / pezzi x 1,25): ' + (tarUlt
      ? `${tarUlt.year}-${tarUlt.month} ` + (tarProblemi.length ? tarProblemi.join('; ') : `tariffa ${tarUlt.tariffa} a pezzo, stabile`)
      : 'nessun mese finito con la tariffa in uso'),
    tarProblemi.length, 'warn');
  // righe di VENDITA con periodo NULL/invalido: sarebbero invisibili al CE (che raggruppa per year/month), lo
  // stesso rischio dal lato ricavi. v_vendite_orfane conta le righe scoperte su shopify/qromo/gift/b2b.
  const { data: orf } = read('v_vendite_orfane', await sb.from('v_vendite_orfane').select('*').single());
  const nOrfani = N(orf?.totale);
  add('ce_completezza_ricavi', nOrfani ? `${nOrfani} righe di vendita con periodo (year/month) mancante o invalido: invisibili al CE (${N(orf?.shopify)} shopify, ${N(orf?.qromo)} qromo, ${N(orf?.gift)} gift, ${N(orf?.b2b)} b2b)` : 'nessuna riga di vendita con periodo mancante', nOrfani);

  // 12) SYNC ORDINI (v5): shopify-sync v7 scrive la sua telemetria in health_log con chiave `shopify_sync` (una
  // riga al giorno, 'error' = giro FERMATO per lettura fallita o cintura, nessun insert). Il banner rosso in Home
  // legge SOLO le chiavi ce_* (HealthBanner.tsx), e la chiave non puo' chiamarsi ce_* perche' la delete a fine
  // run la cancellerebbe ogni ora: quindi ce-guard la RISPECCHIA qui, e il fermo del sync arriva al banner e a ntfy.
  // Anche un cron FERMO deve accendersi (v7 scrive `created_at` a ogni giro): nessun giro da piu' di 2 ore, oppure
  // nessuna riga oggi dopo le 02:00 UTC (il primo giro del giorno e' alle 00:07), e' un sync morto o in pausa.
  const { data: syncRow } = read('health_log shopify_sync', await sb.from('health_log').select('label, severity, created_at').eq('day', today).eq('k', 'shopify_sync').maybeSingle());
  const syncAgeMin = syncRow?.created_at ? Math.round((now.getTime() - new Date(syncRow.created_at as string).getTime()) / 60000) : null;
  const syncFermo = syncRow ? (syncAgeMin ?? 0) > 120 : now.getUTCHours() >= 2;
  add('ce_shopify_sync',
    syncRow ? `Sync ordini Shopify (${syncAgeMin} min fa${syncFermo ? ', FERMO: atteso ogni ora' : ''}): ${syncRow.label}` : 'Sync ordini Shopify: nessun giro registrato oggi' + (syncFermo ? ' (cron fermo?)' : ''),
    (syncRow?.severity === 'error' || syncFermo) ? 1 : 0);

  // 13) LETTURE FALLITE (v5): un check calcolato su una lettura fallita e' verde per finta; qui si vede.
  add('ce_guard_letture', 'Letture fallite durante il run' + (failedReads.length ? ': ' + failedReads.join(', ') : ''), failedReads.length);

  // scrivi in health_log: UN upsert controllato su (day,k), indice unico health_log_day_k.
  // 2026-09-14 (audit gate, B13): prima delete + insert non controllati: un 504 sulla delete faceva fallire l'insert
  // intero (unique) e un 504 sull'insert lasciava il giorno VUOTO, e il banner mostrava righe vecchie senza dirlo.
  // Scrittura fallita = 500 esplicito e NIENTE ntfy/ceguard_alert_state: i verdetti precedenti restano, meglio di
  // verdetti a meta'. Niente retry: e' una scrittura (Regola Ferrea 20).
  // v15 (07-12): ogni giro riscrive created_at. Prima l'upsert non lo mandava e la riga teneva l'ora del PRIMO giro del
  // giorno (00:30 UTC): chi legge (la card di Salute) non poteva sapere se ce-guard si era fermato a meta' giornata.
  const { error: hlErr } = await sb.from('health_log').upsert(checks.map((c) => ({ day: today, ...c, created_at: now.toISOString() })), { onConflict: 'day,k' });
  if (hlErr) return json({ ok: false, error: 'health_log non scrivibile: ' + hlErr.message, checks }, 500);
  // chiavi ce_* di oggi non piu' nell'insieme corrente (check rinominato o tolto): pulizia controllata, non fatale.
  const { error: staleErr } = await sb.from('health_log').delete().eq('day', today).like('k', 'ce_%').not('k', 'in', `(${checks.map((c) => c.k).join(',')})`);

  const problems = checks.filter((c) => c.severity !== 'ok' && c.severity !== 'info');

  // NOTIFICHE ATTIVE (ntfy, 2026-07-09): al CAMBIO dell'insieme dei problemi ERROR manda una push
  // al topic ntfy del titolare (app sul telefono). "Solo su cambio" = niente spam orario; la firma
  // e' l'insieme delle CHIAVI error (non i conteggi) per non pingare sui flap di conteggio. Il topic
  // vive in app_flags.ntfy_topic (service-role); se assente -> no-op. Mai rompere la guardia.
  // 2026-09-14 (audit gate, B60): la risposta di ntfy non era controllata: un 429/5xx perdeva la push ma lo stato
  // veniva aggiornato come se fosse partita, e quell'allarme non suonava piu' fino al prossimo cambio di insieme.
  // Lo stato si aggiorna SOLO a push consegnata (res.ok); altrimenti `ntfy_failed` in risposta e il giro dopo riprova.
  // v10: secondo canale (push dell'app, tema `conti`) secondo push_canale_guardie; "consegnato" lo decide consegnaAvviso.
  let ntfyFailed: number | null = null; let ntfyError: string | null = null;
  let canale: Canale = 'ntfy'; let esitoPush: EsitoPush | null = null;
  try {
    // topic e interruttore in UNA lettura: e' una whitelist, un flag non elencato qui varrebbe undefined (CONOSCENZA 02-08)
    const { data: tf, error: tfErr } = await sb.from('app_flags').select('key, value').in('key', ['ntfy_topic', 'push_enabled', 'push_canale_guardie']);
    if (tfErr) throw new Error('topic ntfy non leggibile: ' + tfErr.message);
    const flag = (k: string) => (tf ?? []).find((r) => r.key === k)?.value as string | undefined;
    const topic = flag('ntfy_topic');
    canale = canaleEffettivo(flag('push_enabled'), flag('push_canale_guardie'));
    if (topic || canale !== 'ntfy') {
      const errs = checks.filter((c) => c.severity === 'error');
      // lettura fallita = stato precedente vuoto = push spuria o elenco azzerato: si salta la notifica (ntfy_error)
      const { data: lf, error: lfErr } = await sb.from('app_flags').select('key, value').in('key', ['ceguard_alert_state', 'ceguard_alert_detail']);
      if (lfErr) throw new Error('stato notifiche non leggibile: ' + lfErr.message);
      const prev = ((lf ?? []).find((r) => r.key === 'ceguard_alert_state')?.value as string | undefined) ?? '';
      const prevDetail = leggiDetail((lf ?? []).find((r) => r.key === 'ceguard_alert_detail')?.value);
      const dec = decidiAlert(errs, prev, alertDetail ?? {}, alertDetail ? prevDetail : null);
      // l'elenco si salva solo se letto bene; a push non partita si lascia com'era, cosi' il giro dopo riprova
      const detailRow = alertDetail ? [{ key: 'ceguard_alert_detail', value: JSON.stringify(alertDetail) }] : [];
      if (dec.push) {
        const hasProblems = dec.sig !== '';
        const title = hasProblems ? `Amimi: ${errs.length} da controllare` : 'Amimi: tutto a posto';
        const message = messaggioAlert(errs, dec.nuovi);
        // null = ntfy non e' partito (nessun topic). Un errore di rete resta in ntfy_error e conta come non consegnato.
        const mandaNtfy = async (): Promise<boolean | null> => {
          if (!topic) return null;
          try {
            const res = await fetch('https://ntfy.sh', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ topic, title, message, priority: hasProblems ? 4 : 3, tags: [hasProblems ? 'warning' : 'white_check_mark'], click: 'https://noobhandbag.github.io/amimi-app/' }),
            });
            if (!res.ok) ntfyFailed = res.status;
            return res.ok;
          } catch (e) { ntfyError = 'ntfy non raggiungibile: ' + (e instanceof Error ? e.message : String(e)); return false; }
        };
        const av = await consegnaAvviso(canale, mandaNtfy, () => inviaPush({ tema: 'conti', titolo: title, testo: message, url: APP_URL, urgente: hasProblems }));
        esitoPush = av.push;
        if (av.consegnata) {
          const { error: stErr } = await sb.from('app_flags').upsert([{ key: 'ceguard_alert_state', value: dec.sig }, ...detailRow], { onConflict: 'key' });
          if (stErr) ntfyError = 'avviso partito ma stato non salvato (il giro dopo lo ripete): ' + stErr.message;
        }
      } else if (detailRow.length && detailRow[0].value !== JSON.stringify(prevDetail ?? null)) {
        // nessuna push (numero sceso o invariato): si aggiorna l'elenco, cosi' un codice che esce e poi rientra notifica
        const { error: dtErr } = await sb.from('app_flags').upsert(detailRow, { onConflict: 'key' });
        if (dtErr) ntfyError = 'elenco negativi non salvato: ' + dtErr.message;
      }
    }
  } catch (e) { ntfyError = e instanceof Error ? e.message : String(e); /* la notifica non deve mai rompere la guardia contabile */ }

  return json({
    ok: true, all_green: problems.length === 0, checks, problems, canale,
    ...(esitoPush ? { push: esitoPush } : {}),
    ...(staleErr ? { stale_keys_error: staleErr.message } : {}),
    ...(ntfyFailed !== null ? { ntfy_failed: ntfyFailed } : {}),
    ...(ntfyError ? { ntfy_error: ntfyError } : {}),
  });
});
