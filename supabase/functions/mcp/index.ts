// mcp — MCP server for the Amimì app (Streamable HTTP / JSON-RPC). Dal 2026-12-07 ogni tool (letture comprese) vuole
// app_flags.mcp_token; verso write-api e ask-data manda il PIN di servizio (app_flags.server_pin), non piu' 'x'.
// NB 2026-07-31: file riallineato alla v4 LIVE (il repo era rimasto alla v3: fix 'cerca' in-query
// del 06-07 assente) prima di aggiungere delete_rows. Da qui in poi il repo e' la fonte.
// v7 (2026-09-14, audit gate B65): letture controllate. Prima `const { data } = await q` e `data ?? []`
// trasformavano un 504 PostgREST in "magazzino vuoto / niente da riordinare / CE vuoto", letto da Claude
// come dato vero. Ora ogni lettura ritenta una volta e poi FALLISCE CHIUSA: tool result con isError.
// v9 (2026-10-28, migr 0176): ads_summary su tutti i mesi della serie viva (ads-sync), con fonte e ultimo_giorno.
// v10 (2026-12-03, ordine #2245): correct_sale, una vendita battuta col prodotto sbagliato (tutta o in parte) si corregge
// dal telefono. Anteprima sempre per prima; si scrive solo con dry_run:false e conferma = pezzi visti nell'anteprima.
// v12 (2026-12-08, audit app B18b): pnl_summary accetta `year` (default l'anno in corso a Roma, prima getFullYear in UTC):
// da gennaio i mesi dell'anno appena finito restano leggibili. Anno non intero o fuori 2020-2100 = anno in corso.
import { createClient } from 'jsr:@supabase/supabase-js@2';

// ==== PURE:mcp-anno BEGIN ====
function annoRichiesto(v: unknown, ora: Date): number {
  const corrente = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', year: 'numeric' }).format(ora));
  const y = Number(v);
  return v != null && v !== '' && Number.isInteger(y) && y >= 2020 && y <= 2100 ? y : corrente;
}
// ==== PURE:mcp-anno END ====

const SB_URL = Deno.env.get('SUPABASE_URL')!;
const sb = createClient(SB_URL, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type, mcp-session-id, mcp-protocol-version', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };

const rpc = (id: unknown, result: unknown) => ({ jsonrpc: '2.0', id, result });
const rpcErr = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });
const textResult = (obj: unknown) => ({ content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) }] });

// 2026-09-14 (audit gate): una lettura fallita si ritenta UNA volta dopo 1,5 s, poi si dichiara. Mai su
// insert/update/delete (Regola Ferrea 20); qui le scritture passano comunque dalla write-api.
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const retryOnce = async <T extends { error: unknown }>(fn: () => PromiseLike<T>): Promise<T> => {
  const r = await fn();
  if (!r.error) return r;
  await sleep(1500);
  return await fn();
};
// Errore di lettura come tool result del protocollo (isError: true), lo stesso formato degli altri errori dei tool.
const readFailed = (tabella: string, msg: string) => ({ ...textResult(`lettura fallita, riprova: ${tabella}: ${msg}`), isError: true });

const TOOLS = [
  { name: 'list_inventory', description: 'Inventario: giacenza, disponibili-da-vendere, su Shopify, valore. Filtri opzionali.',
    inputSchema: { type: 'object', properties: { filtro: { type: 'string', enum: ['attivi', 'da_riordinare', 'esauriti', 'su_shopify'] }, cerca: { type: 'string' }, limit: { type: 'number' } } } },
  { name: 'what_to_reorder', description: 'Cosa riprodurre: velocità vendite 60 giorni + stock + in arrivo, per urgenza.',
    inputSchema: { type: 'object', properties: { limit: { type: 'number' } } } },
  { name: 'sku_availability', description: 'Disponibilità SKU: acquistabili, in-stock-non-pubblicati, pubblicati-esauriti.',
    inputSchema: { type: 'object', properties: {} } },
  { name: 'pnl_summary', description: 'Conto Economico per mese di un anno (year, default l\'anno in corso a Roma; per i mesi dell\'anno prima passa year): netto, MC1, MC2 e compenso soci (costo variabile, incluso in MC1 e MC2). scope "totale" = intera azienda (default, come le schermate della app), "amimi" = solo brand.',
    inputSchema: { type: 'object', properties: { scope: { type: 'string', enum: ['totale', 'amimi'] }, year: { type: 'number' } } } },
  { name: 'ads_summary', description: "Meta Ads per mese, tutti i mesi in ordine (year, month): spesa, acquisti, valore, ROAS, fonte, ultimo_giorno. Dal 20-06-2026 serie viva da ads-sync (livello ad, aggiornata ogni giorno, fonte 'ads-sync'; ultimo_giorno = ultimo giorno letto del mese); prima la vecchia serie ETL a livello campagna (fonte 'meta_ads_daily'; giugno 2026 = 'misto'). Acquisti e valore sono attribuiti da Meta, NON ordini Shopify. Domande per creativita', campagna o adset e 14 giorni contro i 14 prima: usa ask_data (viste v_ads_swap, v_ads_periodo_14g).",
    inputSchema: { type: 'object', properties: {} } },
  { name: 'ask_data', description: 'Domanda in linguaggio naturale sui dati (NL->SQL, sola lettura).',
    inputSchema: { type: 'object', properties: { domanda: { type: 'string' } }, required: ['domanda'] } },
  { name: 'propose_expense', description: 'Propone una spesa (va in approvazione). categoria: COGS/LOGISTICA/MARKETING/OPEX/PACKAGING/SALARI/TASSE.',
    inputSchema: { type: 'object', properties: { operazione: { type: 'string' }, costo: { type: 'number' }, categoria: { type: 'string' }, amimi: { type: 'boolean' }, data: { type: 'string' } }, required: ['operazione', 'costo', 'categoria'] } },
  { name: 'register_count', description: 'Registra una conta fisica per un CODICE.',
    inputSchema: { type: 'object', properties: { codice: { type: 'string' }, contati: { type: 'number' }, nota: { type: 'string' } }, required: ['codice', 'contati'] } },
  { name: 'delete_rows', description: "Cancella VERAMENTE righe di tabella (write-api row_delete): whitelist tabelle, max 20 id, motivo obbligatorio, before-image in change_log prima della delete. Default dry_run:true (mostra le righe che verrebbero cancellate). Per eseguire: dry_run:false + conferma = il numero di righe visto nel dry-run.",
    inputSchema: { type: 'object', properties: { tabella: { type: 'string', enum: ['purchases', 'supplier_orders', 'gifts_offline', 'returns', 'stock_adjustments', 'qromo_sales', 'b2b_movements', 'expenses'] }, ids: { type: 'array', items: { type: 'string' } }, motivo: { type: 'string' }, dry_run: { type: 'boolean' }, conferma: { type: 'number', description: 'numero righe visto nel dry-run, obbligatorio con dry_run:false' }, force: { type: 'boolean', description: 'righe in mesi chiusi' } }, required: ['tabella', 'ids', 'motivo'] } },
  { name: 'correct_sale', description: "Corregge una vendita (Shopify o Qromo) battuta col prodotto sbagliato. Esempio: ordine 2245 battuto '2 LEA_BAG_RED_PATENT', uscite 1 red e 1 tortoiseshell -> order_id '2245', da 'LEA_BAG_RED_PATENT', a 'LEA_BAG_TORTOISESHELL_PATENT', quantita 1. Se sono TUTTI i pezzi della riga sposta la vendita intera (con il suo COGS); se e' una parte corregge solo la giacenza (+quantita su 'da', -quantita su 'a'). L'ordine su Shopify non si tocca; la giacenza del sito si riallinea al giro dello stock. Default dry_run:true = anteprima (giacenze prima e dopo, correzioni gia' fatte sullo stesso ordine): mostrala all'utente. Per scrivere: dry_run:false + conferma = la quantita' vista nell'anteprima.",
    inputSchema: { type: 'object', properties: { order_id: { type: 'string', description: "numero d'ordine, con o senza #" }, da: { type: 'string', description: 'CODICE battuto per sbaglio' }, a: { type: 'string', description: 'CODICE uscito davvero' }, quantita: { type: 'number', description: 'pezzi da spostare' }, dry_run: { type: 'boolean' }, conferma: { type: 'number', description: "la quantita' vista nell'anteprima, obbligatoria con dry_run:false" }, force: { type: 'boolean', description: 'vendita in un mese chiuso' } }, required: ['order_id', 'da', 'a', 'quantita'] } },
];

// PIN di servizio per le edge chiamate da qui (2026-12-07). Lettura fallita o assente = errore, mai un PIN di ripiego.
async function pinServizio(): Promise<string> {
  const { data, error } = await retryOnce(() => sb.from('app_flags').select('value').eq('key', 'server_pin').maybeSingle());
  if (error) throw new Error('lettura fallita, riprova: app_flags: ' + error.message);
  const v = typeof data?.value === 'string' ? data.value : '';
  if (!v) throw new Error('PIN di servizio non configurato (app_flags.server_pin)');
  return v;
}

async function writeApi(action: string, payload: Record<string, unknown>, chi: string, force = false) {
  const r = await fetch(`${SB_URL}/functions/v1/write-api`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, payload, pin: await pinServizio(), chi, force }) });
  return r.json();
}

async function callTool(name: string, args: Record<string, unknown>) {
  switch (name) {
    case 'list_inventory': {
      let q = sb.from('v_inventory').select('codice,item,variant,giacenza_attuale,disponibili_da_vendere,on_shopify,valore').order('giacenza_attuale');
      const f = args.filtro;
      if (f === 'da_riordinare') q = q.lte('giacenza_attuale', 3);
      else if (f === 'esauriti') q = q.lte('giacenza_attuale', 0);
      else if (f === 'su_shopify') q = q.eq('on_shopify', true);
      // FIX 2026-07-06: 'cerca' ora filtra NELLA query, PRIMA del limit. Prima veniva applicato
      // in memoria DOPO limit(50) ordinato per giacenza crescente: i prodotti oltre le prime 50
      // righe erano invisibili alla ricerca (es. Agata_Bag_FLORAL_LIGHT_BLUE, giacenza 1),
      // facendo credere che non esistessero a catalogo.
      if (args.cerca) {
        const s = String(args.cerca).replace(/[%,()]/g, ' ').trim();
        if (s) q = q.or(`codice.ilike.%${s}%,item.ilike.%${s}%,variant.ilike.%${s}%`);
      }
      const lim = Number(args.limit) || 50;
      const { data, error } = await retryOnce(() => q.limit(lim));
      if (error) return readFailed('v_inventory', error.message);
      return textResult(data ?? []);
    }
    case 'what_to_reorder': {
      const lim = Number(args.limit) || 25;
      const { data, error } = await retryOnce(() => sb.from('v_reorder').select('codice,item,variant,giacenza,disponibili,venduto_60d,in_arrivo,giorni_stock').gt('venduto_60d', 0).order('venduto_60d', { ascending: false }).limit(lim));
      if (error) return readFailed('v_reorder', error.message);
      return textResult(data ?? []);
    }
    case 'sku_availability': {
      const { data, error } = await retryOnce(() => sb.from('v_sku_availability').select('stato,codice,item,variant'));
      if (error) return readFailed('v_sku_availability', error.message);
      const rows = data ?? [];
      const by = (s: string) => rows.filter((r: Record<string, unknown>) => r.stato === s);
      return textResult({ acquistabili: by('acquistabile').length, in_stock_non_pubblicati: by('in_stock_non_pubblicato'), pubblicati_esauriti: by('pubblicato_esaurito') });
    }
    case 'pnl_summary': {
      const scope = args.scope === 'amimi' ? 'amimi' : 'totale';
      const view = scope === 'amimi' ? 'v_ce_amimi_summary' : 'v_ce_totale';
      const year = annoRichiesto(args.year, new Date());
      const { data, error } = await retryOnce(() => sb.from(view).select('month,omni_netto,compenso_soci,mc1,mc2').eq('year', year).order('month'));
      if (error) return readFailed(view, error.message);
      return textResult({ scope, year, mesi: data ?? [] });
    }
    case 'ads_summary': {
      // v9 (28-10, migr 0176): v_ads_mensile legge ads-sync dal 20-06 (prima la serie ETL ferma al 01-07). Tutti i mesi,
      // niente anno scritto a mano (era il 2026 fisso), con fonte e ultimo_giorno per dire da dove viene ogni mese.
      const { data, error } = await retryOnce(() => sb.from('v_ads_mensile').select('year,month,spend,purchases,purchase_value,roas,fonte,ultimo_giorno').order('year').order('month'));
      if (error) return readFailed('v_ads_mensile', error.message);
      return textResult(data ?? []);
    }
    case 'ask_data': {
      const r = await fetch(`${SB_URL}/functions/v1/ask-data`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question: String(args.domanda || ''), pin: await pinServizio() }) });
      return textResult(await r.json());
    }
    case 'propose_expense':
      return textResult(await writeApi('expense_propose', { operazione: args.operazione, costo: args.costo, categoria: args.categoria, amimi: args.amimi === false ? 'no' : 'si', date_paid: args.data }, 'Claude-MCP'));
    case 'register_count':
      return textResult(await writeApi('count', { codice: args.codice, contati: args.contati, nota: args.nota ?? 'via Claude MCP' }, 'Claude-MCP'));
    case 'delete_rows': {
      // Guardia MCP (brief 31-07): per eseguire davvero il chiamante DEVE aver visto il dry-run:
      // serve dry_run:false E conferma = numero righe del dry-run. Cosi' un agente non cancella
      // 200 righe credendo di cancellarne 2. Il dry-run gira comunque per primo a ogni chiamata.
      const base = { tabella: args.tabella, ids: args.ids, motivo: args.motivo };
      const dry = await writeApi('row_delete', { ...base, dry_run: true }, 'Claude-MCP', args.force === true);
      if (args.dry_run !== false) return textResult(dry);
      if (!dry?.ok) return { ...textResult(dry), isError: true };
      const n = Number(dry.righe);
      if (!Number.isFinite(n) || Number(args.conferma) !== n)
        return { ...textResult(`Conferma mancante o sbagliata: il dry-run vede ${n} righe da cancellare (conferma ricevuta: ${args.conferma ?? 'nessuna'}). Rivedi il dry-run e, se e' quello che vuoi, ripeti con conferma:${n}.`), isError: true };
      return textResult(await writeApi('row_delete', { ...base, dry_run: false }, 'Claude-MCP', args.force === true));
    }
    case 'correct_sale': {
      // Come delete_rows: l'anteprima gira SEMPRE per prima e si scrive solo con conferma = quantita' dell'anteprima.
      // sale_swap risponde 409 usa:'sale_correct' quando sono tutti i pezzi della riga: allora si sposta la vendita intera.
      const force = args.force === true;
      const base = { order_id: args.order_id, da: args.da, a: args.a, quantita: args.quantita };
      const dry = await writeApi('sale_swap', { ...base, dry_run: true }, 'Claude-MCP', force);
      const intera = dry?.usa === 'sale_correct';
      const anteprima = intera
        ? { ok: true, dry_run: true, vendita_intera: true, ordine: String(args.order_id), da: args.da, a: args.a, quantita: args.quantita, effetto: `la riga passa tutta da ${args.da} a ${args.a} (vendita, COGS e giacenza)` }
        : dry;
      if (args.dry_run !== false) return dry?.ok || intera ? textResult(anteprima) : { ...textResult(dry), isError: true };
      if (!dry?.ok && !intera) return { ...textResult(dry), isError: true };
      if (Number(args.conferma) !== Number(args.quantita))
        return { ...textResult(`Conferma mancante o sbagliata: l'anteprima sposta ${args.quantita} pezzi (conferma ricevuta: ${args.conferma ?? 'nessuna'}). Rivedi l'anteprima e, se e' giusta, ripeti con conferma:${args.quantita}.`), isError: true };
      const r = intera
        ? await writeApi('sale_correct', { source: dry.source, id: dry.id, new_codice: args.a }, 'Claude-MCP', force)
        : await writeApi('sale_swap', { ...base, dry_run: false }, 'Claude-MCP', force);
      return r?.ok ? textResult(r) : { ...textResult(r), isError: true };
    }
    default:
      return { ...textResult('Tool sconosciuto: ' + name), isError: true };
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method === 'GET') return new Response('event: ping\ndata: {}\n\n', { headers: { ...cors, 'content-type': 'text/event-stream', 'cache-control': 'no-cache' } });

  const wantSSE = (req.headers.get('accept') || '').includes('text/event-stream');
  const respond = (b: unknown) => wantSSE
    ? new Response(`event: message\ndata: ${JSON.stringify(b)}\n\n`, { headers: { ...cors, 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'mcp-session-id': 'amimi' } })
    : new Response(JSON.stringify(b), { headers: { ...cors, 'content-type': 'application/json', 'mcp-session-id': 'amimi' } });

  // 2026-09-14 (audit gate): maybeSingle + error controllato. Token assente = non autenticato (come prima);
  // token NON LEGGIBILE = errore JSON-RPC, non "non autenticato" per finta.
  const { data: flag, error: flagErr } = await retryOnce(() => sb.from('app_flags').select('value').eq('key', 'mcp_token').maybeSingle());
  const token = flag?.value;
  const authed = !!token && (req.headers.get('authorization') || '') === `Bearer ${token}`;

  let msg: { id?: unknown; method?: string; params?: Record<string, unknown> };
  try { msg = await req.json(); } catch { return respond(rpcErr(null, -32700, 'Parse error')); }
  const { id, method, params } = msg;
  if (flagErr) return respond(rpcErr(id, -32000, 'lettura fallita, riprova: app_flags: ' + flagErr.message));

  if (method === 'initialize')
    return respond(rpc(id, { protocolVersion: (params?.protocolVersion as string) || '2025-06-18', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'amimi-app', version: '1.0.2' } }));
  if (typeof method === 'string' && method.startsWith('notifications/')) return new Response(null, { status: 202, headers: cors });
  if (method === 'ping') return respond(rpc(id, {}));
  // 2026-12-07: senza token nessun tool, nemmeno le letture (prima le 6 letture erano aperte a chiunque).
  if (method === 'tools/list') return respond(rpc(id, { tools: authed ? TOOLS : [] }));
  if (method === 'tools/call') {
    const name = String(params?.name || '');
    if (!authed) return respond(rpc(id, { ...textResult('Richiede il token MCP nel connettore (Authorization: Bearer <mcp_token>).'), isError: true }));
    if (!TOOLS.some((t) => t.name === name)) return respond(rpcErr(id, -32602, 'Unknown tool: ' + name));
    try { return respond(rpc(id, await callTool(name, (params?.arguments as Record<string, unknown>) || {}))); }
    catch (e) { return respond(rpc(id, { ...textResult('Errore: ' + (e as Error).message), isError: true })); }
  }
  return respond(rpcErr(id, -32601, 'Method not found: ' + method));
});
