// ask-data — FLOW 6. Natural-language question -> SQL (Claude) -> guarded SELECT (ask_select RPC).
// Anthropic key = Edge Functions secret ANTHROPIC_API_KEY (server-only). PIN-gated. Read-only, capped at 200 rows.
// v9 (2026-11-27, decisione di Dan in chat): Claude claude-sonnet-5-5 al posto di gemini-flash-lite-latest, con la
// chiave della chat del sito e dell'assistente (stesso credito, stesso limite di spesa). Prompt e guardie invariati.
// v5 (2026-09-14, audit gate B65): letture controllate. Prima un 504 su app_config diventava "PIN errato"
// e un 504 sulla RPC ask_select tornava 200 "Esecuzione fallita" come se fosse la query sbagliata.
// Ora ogni lettura (RPC compresa) ritenta una volta e poi risponde 503 esplicito (Regola Ferrea 20).
// v8 (2026-10-28, migr 0176): lo schema nomina le viste Ads vive (v_ads_mensile su ads-sync, v_ads_periodo_14g, v_ads_swap),
// con un solo livello per query su v_ads_periodo_14g e i rapporti ricalcolati dalle somme (Gate 2 G2-ADS-1/2).
// v10 (2026-12-07, migr 0224): lo schema nomina v_ce_anno_prima (ogni voce del CE accanto allo stesso mese dell'anno prima,
// il 2025 da ce_storico). Solo testo del prompt: guardie, modello e chiamate invariati.
// v12 (2026-12-08, audit app B18b): niente piu' "Current year 2026" nel prompt: la data di oggi a Roma arriva con la
// domanda e un mese senza anno e' la sua ultima occorrenza fino a oggi (la regola di assistant). Guardie e modello invariati.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { utenteTeam } from '../_shared/accesso.ts';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
// 2026-09-14 (audit gate): una lettura fallita si ritenta UNA volta dopo 1,5 s, poi si dichiara. Mai su scritture (qui non ce ne sono).
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const retryOnce = async <T extends { error: unknown }>(fn: () => PromiseLike<T>): Promise<T> => {
  const r = await fn();
  if (!r.error) return r;
  await sleep(1500);
  return await fn();
};
const readFailed = (tabella: string, msg: string) => json({ error: `lettura fallita, riprova: ${tabella}: ${msg}` }, 503);
// Un errore SQL della query generata (SQLSTATE 22 dati, 42 sintassi/nomi, 0A, P0 = guardie di ask_select,
// 57 = statement_timeout 5 s) e' un esito della DOMANDA, non della lettura: niente retry, risposta di prima.
// Tutto il resto (504 senza codice, 08 connessione, 53 risorse, PGRST) e' lettura fallita.
type AskErr = { message: string; code?: string };
type AskRes = { data: unknown; error: AskErr | null; sqlError?: AskErr | null };
const isSqlErr = (e: AskErr) => /^(22|42|0A|P0|57)/.test(String(e.code ?? ''));
const askSelect = (sb: ReturnType<typeof createClient>, q: string) => async (): Promise<AskRes> => {
  const r = await sb.rpc('ask_select', { q });
  return r.error && isSqlErr(r.error) ? { data: null, error: null, sqlError: r.error } : { data: r.data, error: r.error };
};
async function sha256hex(s: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const SCHEMA = `
Postgres (Italian handbag business "Amimì"). Answer with ONE read-only SELECT.
Key relations:
- v_inventory(codice, item, variant, categoria, giacenza_attuale, disponibili_da_vendere, valore, retail_price, cogs, last_sale, on_shopify, shopify_sold, qromo_sold, b2b_venduto)
- v_ce_amimi_summary(year, month, omni_netto, online_netto, offline_netto, b2b_netto, cogs, compenso_soci, base_compenso_soci, mc1, mc2)  -- Amimì brand P&L (ONLY when asked for the brand / "solo Amimì"); sales start month 2
- v_ce_totale(year, month, omni_netto, online_netto, offline_netto, cogs, compenso_soci, base_compenso_soci, mc1, mc2)  -- whole-business P&L, native/live, incl. January (NOT the old seed). DEFAULT for any P&L / conto economico / margini question. Costs are NEGATIVE; compenso_soci (partner compensation = rate from table ce_compensi_soci x base_compenso_soci) is a variable cost already INSIDE mc1 and mc2; base_compenso_soci = net sales ex VAT, net of refunds, WITHOUT the historical sales collected outside official revenue (gifts_offline kind 'vendita_fuori_fatturato', Jan-Sep 2026), which omni_netto of this view does contain; gifts have price 0.
- v_ce_anno_prima(year, month, voce, valore, fonte, anno_prima, fonte_anno_prima, delta, delta_pct, mese_in_corso, confronto_parziale)  -- year-over-year: ONE ROW per month and P&L line (voce = a column name of v_ce_totale, e.g. 'online_lordo', 'omni_netto', 'mc1', 'mc2', 'marketing', plus 'online_ordini' = orders not fully refunded), with the same month one year earlier. confronto_parziale = true (Jan and Feb 2026 online_lordo/online_pezzi/online_ordini: the old store's online sales of those months are not in the app) has delta NULL: say the comparison is not available, never compute one. Use it for every "vs anno scorso / stesso mese del 2025 / year over year" question (filter by voce, never sum different voci). 2025 comes from fonte_anno_prima = 'ce_storico' (closing of the old Google Sheet, whole business, monthly only; no b2b and no compenso_soci lines in 2025, so 2026 mc1/mc2 also carry compenso_soci that 2025 did not have). mese_in_corso = true means the month is partial: say so, the comparison is not same-days.
- qromo_sales(data date, codice, item, variant, quantita, prezzo, year, month)  -- offline/POS sales
- shopify_orders(order_id, created_at_shop, gross_total, net_total, discount_total, year, month)
- shopify_line_items(order_id, codice, lineitem_name, quantita, price, year, month)  -- online sales lines
- purchases(data date, codice, item, variant, quantita, costo_unitario, costo_totale, fornitore)
- supplier_orders(fornitore, codice, item, variant, qty_ordered, qty_arrived, data_ordine, data_consegna)
- expenses(date_paid date, operazione, costo, categoria, amimi boolean, status, year, month)  -- costo is NEGATIVE
- gifts_offline(year, month, data date, codice, quantita, prezzo, cogs, kind)  -- offline rows outside Qromo/Shopify; prezzo and cogs are ROW totals (do not multiply by quantita), prezzo VAT-inclusive; kind = 'gift' (price 0), 'vendita_manuale' (manual sale), 'vendita_fuori_fatturato' (historical sale collected outside official revenue), 'rettifica' (stock out, no sale)
- products(codice, item, variant, categoria, retail_price, cogs, verificato)
- suppliers(name), negozi(name)
- v_ads_mensile(year, month, spend, impressions, clicks, purchases, purchase_value, roas, fonte, ultimo_giorno)  -- Meta Ads per month, all months: fonte 'ads-sync' = live series from 2026-06-20 (updated daily), 'meta_ads_daily' = old campaign-level series before, 'misto' = a month with days from both (June 2026); ultimo_giorno = last day with data in the month
- v_ads_periodo_14g(level, window_key, since, until, object_name, campaign_name, adset_name, spend, impressions, reach, frequency, link_clicks, link_ctr, cpm, lpv_rate, atc_rate, purchases, purchase_value, roas, cpa, hook_rate)  -- Meta Ads last 14 days vs the 14 before; level 'account'/'campaign'/'adset'/'ad', window_key 'cur14' (last 14 days) or 'prev14'; link_ctr, lpv_rate, atc_rate, hook_rate in %; rows of different levels repeat the same spend and value: ALWAYS filter exactly one level (level='account' for the account total, 'campaign' + campaign_name for a campaign, 'adset' + adset_name, 'ad' + object_name for a creative) and select level and window_key; never sum or average across levels
- v_ads_swap(ad_name, campaign_name, adset_name, stato, motivo, freq_7g, link_ctr_7, ctr_var_pct, cpm_7, spend_14, purchases_14, cpa_14, roas_14, hook_7)  -- one row per active ad (or with spend in the last 14 days); stato 'cambia' (change the creative), 'osserva', 'nuova', 'ok', 'senza_consegna', 'in_pausa'; motivo = why, in Italian
Meta Ads questions use v_ads_mensile, v_ads_periodo_14g, v_ads_swap; purchases and purchase_value there are Meta-attributed (not Shopify orders); never meta_ads_daily; for more than one row compute ROAS = SUM(purchase_value)/SUM(spend), CPA = SUM(spend)/SUM(purchases), CTR = SUM(link_clicks)/SUM(impressions); never AVG of the ratio columns.
Rules: prices are VAT-inclusive (netto = lordo/1.22, IVA 22%). expenses.costo is negative. Money is EUR. Customers' personal data (names, surnames, emails) is NOT readable: never select it; if asked for it, answer with counts or totals instead.
products.categoria values are exactly: BAG, PELLE, TESSUTO, ACCESSORI, ALTRO (BAG = le borse). Do NOT ILIKE '%borsa%'.
For "quante borse / pezzi in magazzino" use SUM(giacenza_attuale) from v_inventory (optionally where categoria='BAG').
For best-sellers / units sold per product, prefer v_inventory columns shopify_sold + qromo_sold + b2b_venduto (no need to re-aggregate the sales tables).
Today's date (Europe/Rome) is given with the question. A month named without a year means its most recent occurrence up to today (the current month included). Use ILIKE for free-text names. Prefer the views. One SELECT only, no semicolons, no comments.
Return ONLY the SQL, no markdown, no explanation.`;

const MODEL = 'claude-sonnet-5-5';
// v12: la data di oggi a Roma arriva con ogni domanda (prima "Current year 2026" fisso nel prompt: dal 1 gennaio
// "vendite di novembre" avrebbe filtrato il 2027). Stessa formula di assistant (oggiRoma).
function oggiRoma(ora: Date): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(ora);
}

function cleanSql(t: string): string {
  let s = (t || '').trim();
  // v9: con un blocco ```sql``` vale solo il suo contenuto, anche se dopo c'e' una nota
  const f = s.match(/```(?:sql)?\s*([\s\S]*?)```/i);
  if (f) s = f[1];
  s = s.replace(/^```(sql)?/i, '').replace(/```$/,'').trim();
  s = s.replace(/;+\s*$/, '').trim();
  return s;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const body = await req.json().catch(() => ({}));
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

  // 2026-09-14 (audit gate, B65): app_config non letto usciva come "PIN errato". Ora 503 esplicito.
  const { data: cfg, error: cfgErr } = await retryOnce(() => sb.from('app_config').select('pin_hash').eq('id', 1).single());
  if (cfgErr) return readFailed('app_config', cfgErr.message);
  // 2026-12-07: PIN di servizio (cron, strumenti) oppure il login del team (la PWA, _shared/accesso.ts)
  const pinOk = !!cfg?.pin_hash && !!body.pin && (await sha256hex(String(body.pin))) === cfg.pin_hash;
  if (!pinOk && !(await utenteTeam(req))) return json({ error: 'PIN errato' }, 401);

  const question = String(body.question || '').trim();
  if (!question) return json({ error: 'domanda mancante' }, 422);

  const key = (Deno.env.get('ANTHROPIC_API_KEY') || '').trim();
  if (!key) return json({ error: 'Claude non configurato: manca il segreto delle Edge Functions ANTHROPIC_API_KEY.', needs_key: true }, 200);

  // 1) NL -> SQL via Claude
  let sql = '';
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: MODEL, max_tokens: 1024, system: SCHEMA,
        messages: [{ role: 'user', content: `Oggi e' ${oggiRoma(new Date())} (Europe/Rome).\nDomanda: ${question}\nSQL:` }],
      }),
    });
    const rj = await r.json();
    if (!r.ok) return json({ error: 'Claude ' + r.status, detail: JSON.stringify(rj).slice(0, 300) }, 502);
    const parts = Array.isArray(rj?.content) ? rj.content : [];
    sql = cleanSql(parts.filter((p: { type?: string }) => p.type === 'text').map((p: { text?: string }) => String(p.text ?? '')).join(''));
  } catch (e) { return json({ error: 'Claude non raggiungibile: ' + (e as Error).message }, 502); }

  if (!/^\s*select\b/i.test(sql)) return json({ error: 'La domanda non ha prodotto una query valida.', sql }, 200);

  // 2) run it through the guarded executor
  // 2026-09-14 (audit gate, B65): un errore SQL della query generata (sintassi, guardie di ask_select, timeout) e'
  // un esito della DOMANDA -> 200 con il SQL, come prima; un 504/connessione e' lettura fallita -> retryOnce e 503.
  const { data, error, sqlError } = await retryOnce(askSelect(sb, sql));
  if (sqlError) return json({ error: 'Esecuzione fallita: ' + sqlError.message, sql }, 200);
  if (error) return readFailed('ask_select', error.message);
  return json({ ok: true, sql, rows: data ?? [] });
});
