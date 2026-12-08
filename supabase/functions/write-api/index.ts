// write-api — the ONLY write path into the replica.
// Public anon key is read-only (writes revoked). PIN-gated; uses the service-role key to write,
// logging every change to change_log. Handles inserts + the special flows (arrival, multi-order,
// product verification, expenses, sale correction).
//
// v26 (2026-09-14, audit gate blocco 1): i valori numerici di soldi/stock passano tutti dall'helper puro num()
// (Number(null)/''/[]  valeva 0: count azzerava un codice, arrival_set scriveva un acquisto negativo, finding A5);
// le date passano da isoDate() e year/month da ymFromIso (new Date(x) le leggeva col fuso, B4/B18/B39); today e'
// todayRome(). return: l'aggiustamento del sostituto e' controllato e su errore il reso viene annullato (A4).
// gift/b2b dall'app: il server ignora year/month del client e mette il COGS da products (era NULL: CE a costo 0, A2).
// product dall'insert generico: il CODICE lo deriva il server col tok v2 (B43). expense_approve legge sempre la riga
// e blocca un reject su spesa approvata in mese chiuso (B2); categoria da VALID_CATEGORIE (B3). force vale solo
// se === true e una scrittura forzata porta forced/motivo in change_log (B5). Helper puri in ./lib.ts.
//
// v27 (2026-10-04): arrival_set accetta `attesi` (opzionale), il totale arrivato che il client aveva a schermo:
// se a DB e' un altro risponde 409 `riga_cambiata` senza scrivere, e l'update della riga ordine e' un
// compare-and-set su quel valore. Senza `attesi` il comportamento e' quello della v26.
//
// v28 (2026-10-13, migr 0156): `gift` accetta solo kind 'gift' (default) o 'vendita_manuale' e lo scrive sempre
// (la colonna e' NOT NULL); un omaggio con prezzo > 0 prende 422 leggibile invece dell'errore del vincolo Postgres.
//
// v29 (2026-10-16, rivista il 17-10, migr 0164): Paillettes del Villaggio. `villaggio_presenza` (una presenza al giorno
// della giocatrice, idempotente sulla PK), `villaggio_conta_completa` (una conta completa registrata al mese, idempotente
// sulla PK) e `fornitore_verifica` (date di consegna delle righe aperte di un laboratorio + registro della verifica).
// Tutte e tre 409 a flag villaggio_paillettes_enabled spento. logp accetta un `before` opzionale.
//
// v30 (2026-10-18, migr 0167, Villaggio fase 3): `fornitore_verifica` accetta `righe[].chiudi` ("non arriva piu'": chiude
// il residuo di una riga aperta, change_log op order_close, `chiusa: true` in vil_verifiche.righe). Azione nuova
// `order_update`: corregge quantita', costo, nota e consegna di una riga senza arrivi e non WIP, invece di cancella e rifai.
//
// v31 (2026-12-03): `sale_swap`, parte dei pezzi di una vendita era un altro prodotto: due aggiustamenti gemelli, dry_run default.
//
// v32 (2026-12-07, migr 0224): modulo storico, due azioni nuove e additive. `clienti_storico_load` (clienti del vecchio
// store ami-milano.com, email solo in hash) e `ce_storico_load` (CE consuntivo per mese e voce fino al 2025): dry_run
// default, tutto o niente, upsert sulla chiave naturale, change_log senza hash. Validazione pura in ./lib.ts.
//
// v34 (2026-12-08, audit B9): `expenses_bulk` legge solo le spese nelle date del carico (non piu' tutta la tabella,
// troncata a 1.000 righe), rifiuta con 409 un carico la cui maggioranza e' gia' presente salvo `consenti_duplicati:
// true`, e segnala in `avviso` un change_log non scritto. dry_run resta il default. Blocco PURE:expenses-bulk.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { utenteTeam } from '../_shared/accesso.ts';
import { num, isoDate, todayRome, ymFromIso, tok, cnorm, VALID_CATEGORIE, validaClienteStorico, validaCeStorico } from './lib.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

// 2026-09-13 (sweep incidente doppioni): PostgREST risponde 504 anche su letture banali (~4% delle chiamate REST
// delle edge, il 90% nei secondi :00-:03 di ogni minuto). Una lettura e' idempotente: UN solo ritentativo dopo
// 1,5 s prima di dichiarare il fermo. Mai piu' di uno e MAI sugli insert/update/delete di dati (Regola Ferrea 20).
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const retryOnce = async <T extends { error: unknown }>(fn: () => PromiseLike<T>): Promise<T> => {
  const r = await fn();
  if (!r.error) return r;
  await sleep(1500);
  return await fn();
};
// 2026-09-13 (sweep incidente doppioni): lettura fallita = guardia a vuoto. Le guardie condivise (closedMonth,
// arriviOggiAltrove) lanciano questo errore e Deno.serve lo traduce in 503 fail-closed: i siti di chiamata non cambiano.
class GuardReadError extends Error {}

// ==== PURE:expenses-bulk BEGIN ====
// v34 (B9): la logica pura del dedup di expenses_bulk, ritagliata e provata da tests/write_api_expenses_bulk.mjs.
// Tetto di righe di PostgREST (supabase/config.toml max_rows): una lettura che lo raggiunge puo' essere troncata
// senza errore (Regola 20 b), quindi il dedup la tratta come non valutabile.
const EXPENSES_LETTURA_MAX = 1000;
// confronto descrizioni: minuscole, accenti piegati, ogni non-alfanumerico -> spazio
const dnormSpesa = (s: unknown) => String(s ?? '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
  .replace(/[^a-z0-9]+/g, ' ').trim();
// le date (ISO, gia' validate) del carico, senza doppioni: la lettura del dedup si limita a quelle
const dateDelCarico = (isos: (string | null)[]) => [...new Set(isos.filter((d): d is string => !!d))].sort();
// chiave naturale: stessa data + stesso importo + descrizione normalizzata uguale o contenuta l'una nell'altra.
// Regola volutamente prevedibile: nessuna soglia di similarita'.
type SpesaEsistente = { id: unknown; date_paid: unknown; costo: unknown; operazione: unknown };
const trovaDuplicato = (exist: SpesaEsistente[], iso: string, costo: number, descrizione: string) => {
  const dn = dnormSpesa(descrizione);
  return exist.find((e) => e.date_paid === iso && Math.abs(Number(e.costo) - costo) < 0.005
    && (() => { const en = dnormSpesa(e.operazione); return en === dn || en.includes(dn) || dn.includes(en); })());
};
// carico in gran parte gia' presente (file rimandato dopo che il primo invio e' stato scritto): piu' della meta' delle righe valide ha un doppione
const maggioranzaDuplicati = (valide: number, duplicati: number) => valide > 0 && duplicati * 2 > valide;
// override esplicito a livello di carico, solo il booleano true (come force)
const consentiDuplicati = (raw: unknown) => raw === true;
// ==== PURE:expenses-bulk END ====

async function sha256hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const TABLES: Record<string, string> = {
  purchase: 'purchases', gift: 'gifts_offline', b2b: 'b2b_movements',
  product: 'products',
};
const noSpaces = (s: unknown) => typeof s === 'string' && s.length > 0 && !/\s/.test(s);
const giftKind = (k: unknown) => (k == null || k === '' ? 'gift' : String(k));

// tok v2 e cnorm sono ora in ./lib.ts (condivisi con i test). 'order' e 'count' non passano piu' da validate():
// 'order' e' disabilitato (400 sotto) e 'count' ha il suo blocco dedicato, quindi qui restano solo i rami vivi
// dell'insert generico. num()/isoDate() rifiutano null/''/[] e le date non ISO invece di coercerle (finding A5/B4).
function validate(action: string, p: Record<string, unknown>): string[] {
  const e: string[] = [];
  const codice = p.codice as string | undefined;
  const reqCodice = () => {
    if (!codice) e.push('CODICE mancante');
    else if (!noSpaces(codice)) e.push('CODICE contiene spazi — usa underscore');
  };
  const reqQty = () => { if (num(p.quantita, { integer: true, min: 1 }) == null) e.push('quantità deve essere > 0'); };
  if (action === 'purchase') {
    reqCodice();
    reqQty();
    if (p.costo_unitario != null && p.costo_unitario !== '' && num(p.costo_unitario, { min: 0 }) == null) e.push('costo unitario non valido');
    if (!p.data) e.push('data mancante');
    else if (isoDate(p.data) == null) e.push('data non valida: atteso YYYY-MM-DD');
  } else if (action === 'gift') {
    reqCodice();
    reqQty();
    if (p.prezzo != null && p.prezzo !== '' && num(p.prezzo, { min: 0 }) == null) e.push('prezzo non valido');
    // migr 0156 (13-10): da qui entrano solo omaggi e vendite manuali; 'vendita_fuori_fatturato' e 'rettifica' sono storico
    // (la prima esce dalla base del compenso soci). Un omaggio non ha prezzo: il vincolo c'e' anche nel database, qui il
    // messaggio e' leggibile invece dell'errore Postgres.
    const kindG = giftKind(p.kind);
    if (!['gift', 'vendita_manuale'].includes(kindG)) e.push(`tipo non valido: ${kindG} (ammessi gift, vendita_manuale)`);
    else if (kindG === 'gift' && (num(p.prezzo, { min: 0 }) ?? 0) > 0) e.push('Un regalo non ha prezzo: se sono entrati soldi usa Vendita manuale');
  } else if (action === 'b2b') {
    reqCodice();
    reqQty();
    if (!['invio', 'reso', 'venduto'].includes(String(p.tipo_movimento))) e.push('tipo_movimento non valido');
    if (!['conto_vendita', 'wholesale'].includes(String(p.modello))) e.push('modello non valido');
    if (p.prezzo_retail != null && p.prezzo_retail !== '' && num(p.prezzo_retail, { min: 0 }) == null) e.push('prezzo retail non valido');
    // B42: la quota negozio e' una frazione [0,1] (0,5 = 50%); 50 al posto di 0,5 = ricavo enormemente negativo.
    if (String(p.tipo_movimento) === 'venduto' && num(p.perc_negozio, { min: 0, max: 1 }) == null) e.push('% negozio deve stare fra 0 e 1 (es. 0,5 = 50%)');
  } else if (action === 'product') {
    // B43: il CODICE lo deriva il server da model/item + variant; qui bastano i nomi (il codice del client e' ignorato).
    if (!String(p.item ?? p.model ?? '').trim()) e.push('modello mancante');
    if (!String(p.variant ?? '').trim()) e.push('variante mancante');
    if (p.retail_price != null && p.retail_price !== '' && num(p.retail_price, { min: 0 }) == null) e.push('prezzo non valido');
    if (p.cogs != null && p.cogs !== '' && num(p.cogs, { min: 0 }) == null) e.push('COGS non valido');
  }
  return e;
}

Deno.serve(async (req) => {
  // 2026-09-13 (sweep incidente doppioni): una guardia non valutabile (GuardReadError) chiude la porta con 503
  try { return await handle(req); } catch (e) {
    if (e instanceof GuardReadError) return json({ error: e.message, guard_unavailable: true }, 503);
    throw e;
  }
});

async function handle(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  let body: { action?: string; payload?: Record<string, unknown>; pin?: string; chi?: string; force?: boolean; motivo?: string; ctx?: string };
  try { body = await req.json(); } catch { return json({ error: 'JSON non valido' }, 400); }
  const { action = '', payload = {}, pin = '', chi = '' } = body;
  // B5 (audit gate 14-09): force vale SOLO se === true. Prima era truthy, quindi la stringa 'false' (che arriva
  // dai chiamanti che serializzano i JSON da template) scavalcava le guardie mesi chiusi in silenzio.
  const force = body.force === true;
  const motivo = typeof body.motivo === 'string' && body.motivo.trim() ? body.motivo.trim().slice(0, 300) : (typeof (payload as Record<string, unknown>).motivo === 'string' ? String((payload as Record<string, unknown>).motivo).trim().slice(0, 300) : null);
  // fix i (31-07): identificativo di CONTESTO accanto a chi. Su iOS l'app in home e la stessa app in
  // Safari hanno localStorage separati e possono firmare chi diversi: il ctx (uuid per contesto,
  // generato dal client) rende distinguibile "da quale istanza e' arrivata questa scrittura".
  const ctx = typeof body.ctx === 'string' && body.ctx.trim() ? body.ctx.trim().slice(0, 64) : null;

  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

  const { data: cfg } = await sb.from('app_config').select('pin_hash').eq('id', 1).single();
  // 2026-12-07: PIN di servizio (cron, strumenti) oppure il login del team (la PWA, _shared/accesso.ts)
  const ok = (cfg?.pin_hash && pin && (await sha256hex(String(pin))) === cfg.pin_hash) || !!(await utenteTeam(req));
  if (!ok) return json({ error: 'PIN errato' }, 401);

  // B4/B39 (audit gate 14-09): la data di riferimento e' quella di Roma, non UTC. A cavallo di mezzanotte una
  // scrittura senza data esplicita finiva nel giorno (e il primo del mese nel mese) sbagliato.
  const today = todayRome();
  // B5: quando force ha scavalcato una guardia, il change_log di quella richiesta porta forced:true e il motivo
  // (se dato), cosi' una scrittura forzata resta diagnosticabile (il drift di maggio non lo era).
  const logp = (tbl: string, row_id: string, op: string, after: unknown, before?: unknown) =>
    sb.from('change_log').insert({
      tbl, row_id, op,
      ...(before !== undefined ? { before } : {}),
      after: (after && typeof after === 'object' && !Array.isArray(after))
        ? { ...(after as Record<string, unknown>), ...(ctx ? { ctx } : {}), ...(force ? { forced: true, ...(motivo ? { motivo } : {}) } : {}) }
        : after,
      chi: chi || null, source: 'write-api',
    });

  // Protezione mesi chiusi (audit 2026-07-06, A3): una scrittura datata in un mese gia' congelato
  // in ce_snapshots fa derivare in silenzio un P&L che l'owner ha gia' comunicato. Blocca, a meno
  // di force esplicito (con motivo consigliato). Il mese corrente non e' mai chiuso -> le operazioni
  // quotidiane non sono toccate; scatta solo su scritture retrodatate in gen-giu.
  const closedMonth = async (y: unknown, m: unknown): Promise<boolean> => {
    const yy = Number(y), mm = Number(m);
    if (!yy || !mm) return false;
    // 2026-09-13 (sweep incidente doppioni): lettura fallita = mese chiuso visto come aperto (Regola 11 a vuoto)
    const { data, error } = await retryOnce(() => sb.from('ce_snapshots').select('id').eq('year', yy).eq('month', mm).limit(1));
    if (error) throw new GuardReadError(`guardia mesi chiusi non valutabile (ce_snapshots non leggibile: ${error.message}): scrittura rifiutata, riprova`);
    return !!(data && data.length);
  };
  const closedErr = (y: unknown, m: unknown) =>
    json({ error: `Mese ${Number(m)}/${Number(y)} CHIUSO: i numeri sono congelati. Riaprilo o passa force:true (con motivo) per scrivere comunque.`, closed_month: true, year: Number(y), month: Number(m) }, 409);
  // fix h (31-07): variante su data ISO, per le azioni che portano una data e non year/month
  const closedDate = (d: string) => closedMonth(d.slice(0, 4), d.slice(5, 7));

  // fix a (31-07, doppio conteggio COCCO/TOASTED): un arrivo REGISTRATO OGGI (ts server di
  // change_log, robusto agli arrivi retrodatati) su un'ALTRA riga ordine dello stesso codice e'
  // il segnale del doppione. Si SEGNALA e si chiede conferma esplicita (confirm_duplicato:true),
  // non si vieta: il secondo arrivo legittimo nello stesso giorno esiste. La correzione sulla
  // STESSA riga (caso AGATA, target 3 -> 5) non scatta mai: la riga propria e' esclusa.
  const arriviOggiAltrove = async (codice: string, oid: string): Promise<Record<string, unknown>[]> => {
    // 2026-09-13 (sweep incidente doppioni): lettura fallita = "nessun arrivo oggi" = guardia anti-doppione a vuoto
    const { data, error } = await retryOnce(() => sb.from('change_log')
      .select('row_id, ts, chi, after')
      .eq('tbl', 'supplier_orders').in('op', ['arrival', 'arrival_set'])
      .gte('ts', today + 'T00:00:00Z').neq('row_id', oid)
      .order('ts', { ascending: false }).limit(50));
    if (error) throw new GuardReadError(`guardia anti-doppione non valutabile (change_log non leggibile: ${error.message}): arrivo rifiutato, riprova`);
    return (data ?? []).filter((r: Record<string, unknown>) => {
      const a = (r.after ?? {}) as Record<string, unknown>;
      return cnorm(a.codice) === cnorm(codice) && Number(a.qty ?? a.delta ?? 0) > 0;
    }).map((r: Record<string, unknown>) => {
      const a = (r.after ?? {}) as Record<string, unknown>;
      return { ordine: r.row_id, ora: String(r.ts).slice(11, 16), chi: r.chi, pezzi: Number(a.qty ?? a.delta ?? 0) };
    });
  };
  const dupErr = (codice: string, dup: Record<string, unknown>[]) =>
    json({ error: `Attenzione: OGGI ${dup.length === 1 ? "e' gia' stato registrato un arrivo" : `sono gia' stati registrati ${dup.length} arrivi`} di ${codice} su un'altra riga ordine (${dup.map((d) => `${d.pezzi} pz alle ${d.ora} da ${d.chi ?? '?'}`).join(', ')}). Controlla di non star contando due volte le stesse borse; se e' davvero un ALTRO arrivo, ripeti con conferma.`, duplicato_possibile: true, arrivi_oggi: dup }, 409);

  // --- FLOW 1: mark an arrival against a supplier order (date editable) ---
  if (action === 'arrival') {
    const oid = payload.order_id as string;
    const qty = num(payload.qty, { integer: true, min: 1 });
    const arrDate = payload.data != null && payload.data !== '' ? isoDate(payload.data) : today;
    if (!oid || qty == null) return json({ error: 'arrivo non valido (serve order_id e quantità intera > 0)' }, 422);
    if (arrDate == null) return json({ error: 'data non valida: atteso YYYY-MM-DD' }, 422);
    const { data: ord } = await sb.from('supplier_orders').select('*').eq('id', oid).single();
    if (!ord) return json({ error: 'ordine non trovato' }, 404);
    // fix h (31-07): un arrivo datato in un mese chiuso muove giacenze e COGS congelati
    if (!force && await closedDate(arrDate)) return closedErr(arrDate.slice(0, 4), arrDate.slice(5, 7));
    // fix a (31-07): guardia anti-duplicato, si supera solo con conferma esplicita
    if (payload.confirm_duplicato !== true) {
      const dup = await arriviOggiAltrove(String(ord.codice), String(oid));
      if (dup.length) return dupErr(String(ord.codice), dup);
    }
    // fix c (31-07): il costo non deve mai risolvere a NULL in silenzio (= carico a costo zero nel
    // CE): se l'ordine non lo porta, fallback su products.cogs (Regola 17: poi fa fede l'acquisto).
    let costoEff: number | null = ord.costo_unitario != null ? Number(ord.costo_unitario) : null;
    let costoDaCogs = false;
    if (costoEff == null) {
      // 2026-09-13 (sweep incidente doppioni): lettura fallita = acquisto scritto a costo NULL in silenzio
      const { data: pr, error: pre } = await retryOnce(() => sb.from('products').select('cogs').eq('codice_norm', cnorm(ord.codice)).maybeSingle());
      if (pre) return json({ error: `lettura costo prodotto fallita (${pre.message}): arrivo NON registrato, riprova` }, 502);
      if (pr?.cogs != null && Number(pr.cogs) > 0) { costoEff = Number(pr.cogs); costoDaCogs = true; }
    }
    const newArr = Number(ord.qty_arrived) + qty;
    const { error: ue } = await sb.from('supplier_orders').update({ qty_arrived: newArr, data_ultimo_arrivo: arrDate }).eq('id', oid);
    if (ue) return json({ error: ue.message }, 400);
    // fix f (31-07): INSERT controllato. Se l'acquisto non entra, l'ordine viene RIPORTATO com'era:
    // prima tornava ok:true con qty_arrived aggiornato e zero purchases (stock sballato in silenzio).
    const { data: pur, error: pe } = await sb.from('purchases').insert({
      codice: ord.codice, item: ord.item, variant: ord.variant, categoria: 'BAG',
      tipologia: 'Prodotto Finito', unita_misura: 'Pezzi', quantita: qty, data: arrDate,
      costo_unitario: costoEff, fornitore: ord.fornitore, source: 'app-arrivo', chi: chi || null,
    }).select().single();
    if (pe) {
      await sb.from('supplier_orders').update({ qty_arrived: ord.qty_arrived, data_ultimo_arrivo: ord.data_ultimo_arrivo }).eq('id', oid);
      return json({ error: `acquisto NON registrato (${pe.message}): arrivo annullato, riprova` }, 400);
    }
    // fix g (31-07): l'id della riga purchases creata finisce in change_log (forensics immediata)
    await logp('supplier_orders', String(oid), 'arrival', { codice: ord.codice, qty, arrived: newArr, data: arrDate, purchase_id: pur?.id ?? null, ...(costoDaCogs ? { costo_da_cogs: costoEff } : {}) });
    return json({ ok: true, arrived: newArr, ordered: ord.qty_ordered, purchase_id: pur?.id });
  }

  // --- FLOW 1b: SET the arrived total (edit/correct a registered arrival). Adjusts stock by the delta. ---
  if (action === 'arrival_set') {
    const oid = payload.order_id as string;
    const target = num(payload.qty, { integer: true, min: 0 });
    const arrDate = payload.data != null && payload.data !== '' ? isoDate(payload.data) : today;
    if (!oid || target == null) return json({ error: 'valore arrivo non valido (intero >= 0)' }, 422);
    if (arrDate == null) return json({ error: 'data non valida: atteso YYYY-MM-DD' }, 422);
    const { data: ord } = await sb.from('supplier_orders').select('*').eq('id', oid).single();
    if (!ord) return json({ error: 'ordine non trovato' }, 404);
    const current = Number(ord.qty_arrived) || 0;
    // v27 (04-10): `attesi` = il totale arrivato che il client aveva a schermo quando ha calcolato `qty` (il
    // pannello Ordini manda gia' arrivati + arrivati adesso). Se a DB il totale e' un altro, quel `qty` e'
    // costruito su un numero superato: salvarlo annullerebbe o raddoppierebbe l'arrivo registrato nel frattempo.
    // Opzionale: chi non lo manda (client vecchi, Cowork) passa come prima.
    const haAttesi = payload.attesi != null && payload.attesi !== '';
    const attesi = haAttesi ? num(payload.attesi, { integer: true, min: 0 }) : null;
    if (haAttesi && attesi == null) return json({ error: 'attesi non valido (intero >= 0)' }, 422);
    if (attesi != null && attesi !== current) {
      return json({ error: `Questa riga e' cambiata: ora risultano ${current} arrivati, tu ne vedevi ${attesi}. Niente e' stato salvato: controlla i numeri aggiornati e ripeti.`, riga_cambiata: true, arrived: current }, 409);
    }
    const delta = target - current;
    // fix h (31-07): mesi chiusi sulla data dell'arrivo (solo se la scrittura muove qualcosa)
    if (delta !== 0 && !force && await closedDate(arrDate)) return closedErr(arrDate.slice(0, 4), arrDate.slice(5, 7));
    // fix a (31-07): guardia anti-duplicato SOLO sugli aumenti (una correzione al ribasso o un
    // semplice edit di costo non e' mai un doppio arrivo)
    if (delta > 0 && payload.confirm_duplicato !== true) {
      const dup = await arriviOggiAltrove(String(ord.codice), String(oid));
      if (dup.length) return dupErr(String(ord.codice), dup);
    }
    // costo opzionale all'arrivo (feedback 06-07 item 18): su una riga WIP il costo si scopre quando
    // le borse arrivano; se passato, aggiorna anche la riga ordine.
    const costo = payload.costo_unitario != null && payload.costo_unitario !== '' ? num(payload.costo_unitario, { min: 0 }) : null;
    if (payload.costo_unitario != null && payload.costo_unitario !== '' && costo == null) return json({ error: 'costo unitario non valido' }, 422);
    const updOrd: Record<string, unknown> = { qty_arrived: target, data_ultimo_arrivo: arrDate };
    if (costo != null) updOrd.costo_unitario = costo;
    // riga WIP: quantita' ordinata ignota; l'arrivo la RISOLVE (ordinato = arrivato totale)
    if (ord.wip && target > 0) { updOrd.qty_ordered = target; updOrd.wip = false; }
    // fix c (31-07): mai un acquisto a costo NULL in silenzio; fallback su products.cogs
    let costoEff: number | null = (updOrd.costo_unitario as number | undefined) ?? (ord.costo_unitario != null ? Number(ord.costo_unitario) : null);
    let costoDaCogs = false;
    if (delta !== 0 && costoEff == null) {
      // 2026-09-13 (sweep incidente doppioni): lettura fallita = acquisto scritto a costo NULL in silenzio
      const { data: pr, error: pre } = await retryOnce(() => sb.from('products').select('cogs').eq('codice_norm', cnorm(ord.codice)).maybeSingle());
      if (pre) return json({ error: `lettura costo prodotto fallita (${pre.message}): arrivo NON registrato, riprova` }, 502);
      if (pr?.cogs != null && Number(pr.cogs) > 0) { costoEff = Number(pr.cogs); costoDaCogs = true; }
    }
    // v27: con `attesi` l'update e' un compare-and-set sul totale visto dal client. Il confronto qui sopra legge
    // e poi scrive: se un'altra scrittura passa nel mezzo, questo update non tocca nessuna riga e ci si ferma
    // PRIMA dell'acquisto (due telefoni nello stesso secondo: il secondo non scrive niente).
    const updQ = sb.from('supplier_orders').update(updOrd).eq('id', oid);
    const { data: toccate, error: ue } = attesi != null ? await updQ.eq('qty_arrived', attesi).select('id') : await updQ;
    if (ue) return json({ error: ue.message }, 400);
    if (attesi != null && (toccate ?? []).length !== 1) {
      return json({ error: `Questa riga e' stata modificata da un altro dispositivo proprio adesso. Niente e' stato salvato: controlla i numeri aggiornati e ripeti.`, riga_cambiata: true }, 409);
    }
    // fix f (31-07): INSERT controllato + rollback della riga ordine se l'acquisto non entra
    // (prima tornava ok:true con qty_arrived gia' aggiornato e nessun purchases: stock sballato).
    let purchaseId: string | null = null;
    if (delta !== 0) {
      const { data: pur, error: pe } = await sb.from('purchases').insert({
        codice: ord.codice, item: ord.item, variant: ord.variant, categoria: 'BAG',
        tipologia: 'Prodotto Finito', unita_misura: 'Pezzi', quantita: delta, data: arrDate,
        costo_unitario: costoEff,
        fornitore: ord.fornitore, source: 'app-arrivo-edit', chi: chi || null,
      }).select('id').single();
      if (pe) {
        // v27: con `attesi` anche l'annullamento e' condizionato: riporta indietro solo il totale scritto qui
        // sopra, non quello di un'altra scrittura arrivata nel frattempo
        const undoQ = sb.from('supplier_orders').update({ qty_arrived: current, data_ultimo_arrivo: ord.data_ultimo_arrivo, costo_unitario: ord.costo_unitario, qty_ordered: ord.qty_ordered, wip: ord.wip }).eq('id', oid);
        await (attesi != null ? undoQ.eq('qty_arrived', target) : undoQ);
        return json({ error: `acquisto NON registrato (${pe.message}): arrivo annullato, riprova` }, 400);
      }
      purchaseId = pur?.id ?? null;
    }
    // fix g (31-07): purchase_id nel change_log (l'indagine del 31-07 ne ha sofferto l'assenza)
    await logp('supplier_orders', String(oid), 'arrival_set', { codice: ord.codice, target, delta, data: arrDate, costo: updOrd.costo_unitario ?? null, wip_resolved: !!(ord.wip && target > 0), purchase_id: purchaseId, ...(attesi != null ? { attesi } : {}), ...(costoDaCogs ? { costo_da_cogs: costoEff } : {}) });
    return json({ ok: true, arrived: target, ordered: (updOrd.qty_ordered as number | undefined) ?? ord.qty_ordered });
  }

  // --- NEW (feedback 06-07 item 10): delete a supplier-order line ---
  // Sicurezza: se ha arrivi registrati serve PRIMA azzerarli (arrival_set 0, che scrive il purchase
  // negativo e riporta lo stock a posto), poi eliminare. #4 (audit 09-07): niente bypass force qui,
  // force NON cancella gli acquisti gia' scritti dall'arrivo -> lascerebbe stock fantasma permanente.
  if (action === 'order_delete') {
    const oid = payload.order_id as string;
    if (!oid) return json({ error: 'order_id mancante' }, 422);
    const { data: ord } = await sb.from('supplier_orders').select('*').eq('id', oid).single();
    if (!ord) return json({ error: 'ordine non trovato' }, 404);
    // fix h (31-07): cancellare una riga ordine datata in un mese chiuso senza force
    if (!force && ord.data_ordine && await closedDate(String(ord.data_ordine))) return closedErr(String(ord.data_ordine).slice(0, 4), String(ord.data_ordine).slice(5, 7));
    if (Number(ord.qty_arrived) > 0) {
      return json({ error: `Questa riga ha ${ord.qty_arrived} pezzi gia' registrati come arrivati (gli acquisti restano a magazzino): prima azzera gli arrivi salvando "0" come totale arrivato, poi elimina.`, has_arrivals: true }, 409);
    }
    const { error: de } = await sb.from('supplier_orders').delete().eq('id', oid);
    if (de) return json({ error: de.message }, 400);
    await logp('supplier_orders', String(oid), 'order_delete', { codice: ord.codice, qty_ordered: ord.qty_ordered, qty_arrived: ord.qty_arrived, fornitore: ord.fornitore });

    // Reap dello stub orfano (simmetria con order_multi, che CREA lo stub prodotto): se questa era
    // l'ULTIMA riga d'ordine per il codice e il prodotto e' ancora uno stub app-ordine MAI toccato
    // (non verificato, zero movimenti di magazzino), cancellalo. Senza questo lo stub resterebbe per
    // sempre nella lista "da verificare" anche se l'ordine che l'ha generato non esiste piu'.
    let stub_reaped: string | null = null;
    let stub_reap_error: string | null = null;
    const { data: prod } = await sb.from('products')
      .select('id, codice, source, verificato').eq('codice', ord.codice).maybeSingle();
    if (prod && prod.verificato === false && prod.source === 'app-ordine') {
      // 2026-09-13 (sweep incidente doppioni): conteggio/lettura falliti = "zero ordini, zero movimenti" = stub
      // cancellato anche con storico; su errore il reap si SALTA (la riga ordine e' gia' cancellata) e si segnala
      const { count: otherOrders, error: oce } = await retryOnce(() => sb.from('supplier_orders')
        .select('*', { count: 'exact', head: true }).eq('codice', ord.codice));
      if (oce) stub_reap_error = `conteggio ordini fallito: ${oce.message}`;
      else if (!otherOrders) {
        const { data: inv, error: ive } = await retryOnce(() => sb.from('v_inventory')
          .select('qty_purchased, shopify_sold, qromo_sold, gift_sold, b2b_venduto, resi_rientrati, aggiustamenti')
          .eq('codice', ord.codice).maybeSingle());
        const touched = !!inv && [inv.qty_purchased, inv.shopify_sold, inv.qromo_sold, inv.gift_sold,
          inv.b2b_venduto, inv.resi_rientrati, inv.aggiustamenti].some((v) => Number(v) !== 0);
        if (ive) stub_reap_error = `lettura giacenza fallita: ${ive.message}`;
        else if (!touched) {
          const { error: pde } = await sb.from('products').delete().eq('id', prod.id);
          if (!pde) {
            stub_reaped = prod.codice;
            await logp('products', String(prod.id), 'stub_reaped_on_order_delete',
              { codice: prod.codice, motivo: 'stub app-ordine mai toccato; ultima riga ordine cancellata' });
          }
        }
      }
    }
    return json({ ok: true, deleted: oid, stub_reaped, ...(stub_reap_error ? { stub_reap_error } : {}) });
  }

  // --- ORDER_UPDATE (v30, 2026-10-18): corregge una riga d'ordine invece di cancellarla e rifarla ---
  // Ginni correggeva gli ordini cancellando e rifacendo (18 order_delete in 90 giorni, tutti su righe senza arrivi e a meno
  // di 30 minuti da un ordine): si perdevano lo storico della riga e le paillettes dell'ordine, e nascevano e sparivano stub.
  // Solo righe senza arrivi e non WIP: il costo di una riga arrivata e' gia' nei purchases (CE), e una WIP ha quantita' e
  // costo che si decidono all'arrivo. Codice e fornitore non si cambiano (toccano stub e anagrafica): per quelli resta
  // cancella e rifai. Nessun effetto su CE e giacenze (i purchases nascono dagli arrivi), quindi niente guardia mesi chiusi;
  // una persona sola, quindi niente compare-and-set. Campo assente = invariato; null o '' = tolto (la quantita' no).
  if (action === 'order_update') {
    const CAMPI = ['qty_ordered', 'costo_unitario', 'note', 'data_consegna'];
    const id = String(payload.id ?? '').trim().toLowerCase();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) return json({ error: 'id della riga ordine mancante o non valido' }, 422);
    const estranei = Object.keys(payload).filter((k) => k !== 'id' && !CAMPI.includes(k));
    if (estranei.length) return json({ error: `Campi non modificabili: ${estranei.join(', ')}. Si cambiano quantita', costo, nota e consegna; per codice o fornitore elimina la riga e rifalla.`, campi_non_ammessi: estranei }, 422);
    const chiesti = CAMPI.filter((k) => payload[k] !== undefined);
    if (!chiesti.length) return json({ error: 'niente da modificare' }, 422);
    const vuoto = (v: unknown) => v === null || v === '';
    const nuovo: Record<string, unknown> = {};
    if (payload.qty_ordered !== undefined) {
      nuovo.qty_ordered = num(payload.qty_ordered, { integer: true, min: 1 });
      if (nuovo.qty_ordered == null) return json({ error: "quantita' ordinata non valida (intero > 0)" }, 422);
    }
    if (payload.costo_unitario !== undefined) {
      nuovo.costo_unitario = vuoto(payload.costo_unitario) ? null : num(payload.costo_unitario, { min: 0 });
      if (!vuoto(payload.costo_unitario) && nuovo.costo_unitario == null) return json({ error: 'costo unitario non valido' }, 422);
    }
    if (payload.note !== undefined) {
      if (!vuoto(payload.note) && typeof payload.note !== 'string') return json({ error: 'nota non valida' }, 422);
      nuovo.note = vuoto(payload.note) ? null : String(payload.note).trim() || null;
    }
    if (payload.data_consegna !== undefined) {
      nuovo.data_consegna = vuoto(payload.data_consegna) ? null : isoDate(payload.data_consegna);
      if (!vuoto(payload.data_consegna) && nuovo.data_consegna == null) return json({ error: `data di consegna non valida (${String(payload.data_consegna)}): atteso YYYY-MM-DD` }, 422);
    }
    const { data: riga, error: re } = await retryOnce(() => sb.from('supplier_orders')
      .select('id, codice, fornitore, qty_ordered, qty_arrived, costo_unitario, note, data_consegna, data_ordine, wip').eq('id', id).maybeSingle());
    if (re) return json({ error: `riga ordine non leggibile (${re.message}): niente salvato, riprova` }, 503);
    if (!riga) return json({ error: 'riga ordine non trovata' }, 404);
    if ((num(riga.qty_arrived) ?? 0) > 0) return json({ error: `Questa riga ha gia' ${riga.qty_arrived} pezzi arrivati e non si modifica: il costo e' gia' negli acquisti. Correggi l'arrivo, oppure fai una riga nuova.`, has_arrivals: true }, 409);
    if (riga.wip === true) return json({ error: "Riga da definire (WIP): quantita' e costo si decidono all'arrivo, non si modifica.", wip: true }, 409);
    // solo cio' che cambia davvero: il before e l'after del change_log dicono quali campi sono stati toccati
    const prima: Record<string, unknown> = {}, dopo: Record<string, unknown> = {};
    for (const k of chiesti) {
      const ora = k === 'qty_ordered' || k === 'costo_unitario' ? num(riga[k]) : (riga[k] ?? null);
      if (ora !== nuovo[k]) { prima[k] = ora; dopo[k] = nuovo[k]; }
    }
    if (!Object.keys(dopo).length) return json({ ok: true, id, cambiati: [] });
    // una consegna nuova non precede l'ordine (come in order_multi); una data vecchia storta non blocca gli altri campi
    if (typeof dopo.data_consegna === 'string' && riga.data_ordine && dopo.data_consegna < String(riga.data_ordine).slice(0, 10)) return json({ error: `La consegna (${dopo.data_consegna}) viene prima dell'ordine (${String(riga.data_ordine).slice(0, 10)}).` }, 422);
    const { error: ue } = await sb.from('supplier_orders').update(dopo).eq('id', id);
    if (ue) return json({ error: `riga ordine non salvata (${ue.message}), riprova` }, 400);
    await logp('supplier_orders', id, 'order_update', { codice: riga.codice, fornitore: riga.fornitore, ...dopo }, prima);
    return json({ ok: true, id, cambiati: Object.keys(dopo) });
  }

  // --- NEW (brief 2026-07-14): elimina una riga di anagrafica prodotto, guardrailed ---
  // Canale sanzionato per cancellare un doppione/stub da `products` con gli stessi standard delle altre
  // azioni (PIN, chi, audit change_log). UN codice per chiamata (stop-loss Regola 2). NON tocca MAI
  // product_aliases (rete di sicurezza del resolver/sync). Se il codice ha movimenti storici la delete
  // richiede add_to_non_product:true -> il codice entra in non_product_codici (pattern Vendita_Generica,
  // remediation 06-07) cosi' i detector (qromo_orphan ecc.) non si accendono e le vendite passate
  // tengono il loro COGS snapshot (il CE non cambia: e' calcolato dalle vendite, non dai prodotti).
  if (action === 'product_delete') {
    const codice = String(payload.codice || '');
    if (!codice) return json({ error: 'CODICE mancante' }, 422);
    if (!noSpaces(codice)) return json({ error: 'CODICE contiene spazi' }, 422);
    const { data: prod } = await sb.from('products').select('*').eq('codice', codice).maybeSingle();
    if (!prod) return json({ error: `Prodotto ${codice} non trovato` }, 404);

    // giacenza / conto vendita devono essere a zero: prima si porta a zero con una conta, poi si cancella.
    // 2026-09-13 (sweep incidente doppioni): lettura fallita = giacenza 0 = guardia a vuoto
    const { data: invRow, error: ive } = await retryOnce(() => sb.from('v_inventory')
      .select('giacenza_attuale, in_conto_vendita').eq('codice', codice).maybeSingle());
    if (ive) return json({ error: `guardia giacenza non valutabile (v_inventory non leggibile: ${ive.message}): eliminazione rifiutata, riprova` }, 503);
    const giac = Number(invRow?.giacenza_attuale ?? 0);
    const conto = Number(invRow?.in_conto_vendita ?? 0);
    if (giac !== 0 || conto !== 0)
      return json({ error: `Giacenza ${giac} / conto vendita ${conto}: porta a 0 con una conta prima di eliminare.`, giacenza: giac, in_conto_vendita: conto }, 409);

    // ordini fornitore ancora agganciati: eliminarli/smistarli prima (non orfanare righe d'ordine).
    // 2026-09-13 (sweep incidente doppioni): conteggio fallito = 0 righe ordine = guardia a vuoto
    const { count: ordCount, error: oce } = await retryOnce(() => sb.from('supplier_orders')
      .select('*', { count: 'exact', head: true }).eq('codice', codice));
    if (oce) return json({ error: `guardia ordini fornitore non valutabile (supplier_orders non leggibile: ${oce.message}): eliminazione rifiutata, riprova` }, 503);
    if (ordCount) return json({ error: `Ci sono ${ordCount} righe ordine fornitore su ${codice}: elimina o smista prima quelle.`, supplier_orders: ordCount }, 409);

    // aggancio Shopify: una riga shopify_stock su questo codice diventerebbe unmapped per l'autopush.
    // Blocco senza force (owner decide, brief): con force si procede e si segnala nel warning.
    // 2026-09-13 (sweep incidente doppioni): conteggio fallito = "non su Shopify" = guardia a vuoto
    const { count: shopCount, error: sce } = await retryOnce(() => sb.from('shopify_stock')
      .select('*', { count: 'exact', head: true }).eq('codice', codice));
    if (sce) return json({ error: `guardia Shopify non valutabile (shopify_stock non leggibile: ${sce.message}): eliminazione rifiutata, riprova` }, 503);
    if (shopCount && !force)
      return json({ error: `${codice} e' agganciato a Shopify (mirror shopify_stock): eliminarlo lo renderebbe unmapped per l'autopush. Passa force:true se e' voluto.`, on_shopify: true }, 409);

    // movimenti storici: se esistono, delete consentita SOLO con add_to_non_product:true.
    const histTables = ['purchases', 'qromo_sales', 'shopify_line_items', 'gifts_offline', 'b2b_movements', 'returns', 'counts', 'stock_adjustments'];
    const movimenti: Record<string, number> = {};
    for (const t of histTables) {
      // 2026-09-13 (sweep incidente doppioni): conteggio fallito = "nessun movimento" = delete senza non_product_codici
      const { count, error: hce } = await retryOnce(() => sb.from(t).select('*', { count: 'exact', head: true }).eq('codice', codice));
      if (hce) return json({ error: `guardia movimenti storici non valutabile (${t} non leggibile: ${hce.message}): eliminazione rifiutata, riprova` }, 503);
      if (count) movimenti[t] = count;
    }
    const hasHistory = Object.keys(movimenti).length > 0;
    const addNP = payload.add_to_non_product === true;
    if (hasHistory && !addNP)
      return json({ error: `${codice} ha movimenti storici (${Object.entries(movimenti).map(([k, v]) => `${k}:${v}`).join(', ')}): per non accendere i detector e tenere il COGS delle vendite passate, richiama con add_to_non_product:true.`, movimenti, needs_non_product: true }, 409);

    // esecuzione: prima entra in non_product_codici (se richiesto), poi si cancella la riga prodotto.
    if (addNP) await sb.from('non_product_codici').upsert({ codice }, { onConflict: 'codice', ignoreDuplicates: true });
    const { error: de } = await sb.from('products').delete().eq('id', prod.id);
    if (de) return json({ error: de.message }, 400);
    await sb.from('change_log').insert({
      tbl: 'products', row_id: String(prod.id), op: 'product_delete',
      before: { ...prod, motivo: (payload.motivo as string) ?? null, non_product_added: addNP, movimenti, on_shopify_forced: !!shopCount },
      chi: chi || null, source: 'write-api',
    });
    return json({ ok: true, deleted: codice, non_product_added: addNP, movimenti, ...(shopCount ? { warning: `Eliminato ma era agganciato a Shopify (${shopCount} righe mirror): ora unmapped per l'autopush.` } : {}) });
  }

  // --- NEW (brief 2026-07-31): row_delete, cancellazione VERA di righe, guardrailed ---
  // L'owner ha rifiutato gli storni compensativi (arrival_set a target 0) perche' lasciano lo
  // storico illeggibile: questo e' il canale sanzionato per cancellare righe sbagliate. La
  // contropartita che rende accettabile una delete su un DB senza RLS e' la before-image COMPLETA
  // in change_log PRIMA della delete (op='row_delete', before=riga intera, after=null): ogni
  // cancellazione resta ricostruibile a mano.
  if (action === 'row_delete') {
    // whitelist: le tabelle-ledger dell'app. FUORI di proposito: products (product_delete ha le
    // sue guardie), shopify_orders/shopify_line_items (specchio di Shopify: cancellarle
    // desincronizza), change_log/health_log (audit), ce_snapshots/app_flags/app_config (config
    // e mesi congelati).
    const ALLOWED = ['purchases', 'supplier_orders', 'gifts_offline', 'returns', 'stock_adjustments', 'qromo_sales', 'b2b_movements', 'expenses'];
    const tabella = String(payload.tabella || '');
    const idsRaw = Array.isArray(payload.ids) ? payload.ids : [];
    const ids = [...new Set(idsRaw.map((x) => String(x).trim()).filter(Boolean))];
    const motivo = String(payload.motivo || '').trim();
    // default DRY RUN, come expenses_bulk: si cancella solo con dry_run false esplicito
    const dryRaw = payload.dry_run;
    const dryRun = !(dryRaw === false || dryRaw === 'false');
    if (!ALLOWED.includes(tabella)) return json({ error: `tabella non ammessa: "${tabella}" (ammesse: ${ALLOWED.join(', ')})` }, 422);
    if (!ids.length) return json({ error: 'ids mancanti (array di id riga)' }, 422);
    if (ids.length > 20) return json({ error: `troppe righe: ${ids.length} (max 20 per chiamata, Regola 2)` }, 422);
    if (!motivo) return json({ error: "motivo obbligatorio: ogni cancellazione deve dire perche'" }, 422);

    const { data: found, error: se } = await sb.from(tabella).select('*').in('id', ids);
    if (se) return json({ error: 'lettura righe fallita: ' + se.message }, 400);
    const rows = found ?? [];
    const foundIds = new Set(rows.map((r: { id: unknown }) => String(r.id)));
    const missing = ids.filter((i) => !foundIds.has(i));

    // guardia mesi chiusi DA SUBITO (Regola 11): decide la data della riga. year/month dove la
    // tabella li ha, altrimenti la colonna data (purchases.data, supplier_orders.data_ordine,
    // stock_adjustments.data, expenses.date_paid).
    const rowYM = (r: Record<string, unknown>): [number, number] => {
      const d = String(r.data ?? r.data_ordine ?? r.date_paid ?? '');
      return [Number(r.year ?? d.slice(0, 4)), Number(r.month ?? d.slice(5, 7))];
    };
    // 2026-09-13 (sweep incidente doppioni): lettura fallita = closedSet vuoto = delete in mese chiuso senza force
    const { data: snaps, error: sne } = await retryOnce(() => sb.from('ce_snapshots').select('year, month'));
    if (sne) return json({ error: `guardia mesi chiusi non valutabile (ce_snapshots non leggibile: ${sne.message}): cancellazione rifiutata, riprova` }, 503);
    const closedSet = new Set((snaps ?? []).map((s: { year: number; month: number }) => `${s.year}-${s.month}`));
    const inChiuso = rows.filter((r: Record<string, unknown>) => {
      const [y, m] = rowYM(r);
      return y && m && closedSet.has(`${y}-${m}`);
    });
    if (inChiuso.length && !force) {
      const mesi = [...new Set(inChiuso.map((r: Record<string, unknown>) => { const [y, m] = rowYM(r); return `${m}/${y}`; }))];
      return json({ error: `${inChiuso.length} righe cadono in mesi CHIUSI (${mesi.join(', ')}): i numeri sono congelati. force:true per cancellare comunque.`, closed_month: true, righe_chiuse: inChiuso.map((r: { id: unknown }) => String(r.id)) }, 409);
    }

    // orfani: cancellando righe supplier_orders, gli acquisti generati dai loro arrivi restano
    // senza ordine di origine (arrival/arrival_set non salvano il link ordine->purchase). Match:
    // stesso codice + fornitore + source app-arrivo*; la data NON entra nel match di proposito
    // (gli arrivi parziali di un ordine cadono su date diverse) ma e' nell'output, chi opera vede
    // cosa resta scollegato e decide.
    let orphan_purchases: Record<string, unknown>[] = [];
    if (tabella === 'supplier_orders' && rows.length) {
      const codici = [...new Set(rows.map((r: Record<string, unknown>) => String(r.codice)))];
      const fornitori = [...new Set(rows.map((r: Record<string, unknown>) => String(r.fornitore)))];
      const { data: orp } = await sb.from('purchases')
        .select('id, codice, quantita, costo_unitario, data, fornitore, source, chi')
        .in('codice', codici).in('fornitore', fornitori).like('source', 'app-arrivo%');
      orphan_purchases = orp ?? [];
    }

    if (dryRun) {
      return json({ ok: true, dry_run: true, tabella, righe: rows.length, da_cancellare: rows, ...(missing.length ? { non_trovate: missing } : {}), ...(orphan_purchases.length ? { orphan_purchases } : {}) });
    }

    if (!rows.length) return json({ error: 'nessuna riga trovata: niente da cancellare', non_trovate: missing }, 404);

    // before-image PRIMA della delete: se il log fallisce, la delete NON parte.
    const { error: le } = await sb.from('change_log').insert(rows.map((r: Record<string, unknown>) => ({
      tbl: tabella, row_id: String(r.id), op: 'row_delete',
      before: { ...r, motivo }, after: null, chi: chi || null, source: 'write-api',
    })));
    if (le) return json({ error: 'change_log non scrivibile, delete ANNULLATA: ' + le.message }, 400);
    const { data: del, error: de } = await sb.from(tabella).delete().in('id', [...foundIds]).select('id');
    if (de) return json({ error: de.message + " (before-image gia' in change_log)" }, 400);
    return json({ ok: true, dry_run: false, tabella, righe: (del ?? []).length, deleted: (del ?? []).map((r: { id: unknown }) => String(r.id)), motivo, ...(missing.length ? { non_trovate: missing } : {}), ...(orphan_purchases.length ? { orphan_purchases } : {}) });
  }

  // --- NEW (feedback 06-07 item 20): archivio riordino (nasconde dal riordino, ripristinabile) ---
  if (action === 'reorder_archive') {
    const codice = String(payload.codice || '');
    const archived = payload.archived !== false;
    if (!codice) return json({ error: 'CODICE mancante' }, 422);
    const { data, error } = await sb.from('products').update({ riordino_archiviato: archived }).eq('codice', codice).select('id, codice').single();
    if (error) return json({ error: error.message }, 400);
    await logp('products', String(data.id), 'reorder_archive', { codice, archived });
    return json({ ok: true, codice, archived });
  }

  // --- FLOW 1: create a multi-bag supplier order (one gruppo, N lines) ---
  // v21 (brief 23-07 A): il CODICE torna "generated, never typed". Precedenza per riga:
  // (1) il codice del client norm-matcha un prodotto esistente -> RIORDINO col codice canonico
  //     del DB, MAI ri-derivato (29/181 legacy hanno item/variant segnaposto che derivano garbage);
  // (2) altrimenti, con Modello+Variante -> codice DERIVATO server-side (tok v2) e ri-match per
  //     norm: un riordino scritto "quasi uguale" (spazi, maiuscole, trattini) NON crea uno stub;
  // (3) niente match e niente Modello+Variante -> 422 esplicito. Mai derivare da campi vuoti.
  if (action === 'order_multi') {
    const fornitore = String(payload.fornitore || '').trim();
    const righe = (payload.righe as Record<string, unknown>[]) || [];
    const dataOrdine = payload.data_ordine != null && payload.data_ordine !== '' ? isoDate(payload.data_ordine) : today;
    if (!fornitore) return json({ error: 'fornitore mancante' }, 422);
    if (!righe.length) return json({ error: 'nessuna riga' }, 422);
    if (dataOrdine == null) return json({ error: 'data ordine non valida: atteso YYYY-MM-DD' }, 422);
    // fix h (31-07): niente ordini retrodatati in un mese chiuso senza force
    if (!force && await closedDate(dataOrdine)) return closedErr(dataOrdine.slice(0, 4), dataOrdine.slice(5, 7));
    // A5 (audit gate 14-09): costo_unitario, se dato, deve essere un numero >= 0 (negativo/non numerico = 422 sulla riga).
    const costoErrs = righe.filter((r) => r.costo_unitario != null && r.costo_unitario !== '' && num(r.costo_unitario, { min: 0 }) == null)
      .map((r) => `"${r.codice || r.item || '?'}": costo unitario non valido`);
    if (costoErrs.length) return json({ error: 'Righe non valide: ' + costoErrs.join(' · '), righe_non_valide: costoErrs }, 422);
    // v30: data_consegna, se data, e' una data vera e non precede l'ordine. Prima arrivava a Postgres com'era (un '' o
    // '30/11/2026' tornavano come 400 grezzo); il modulo d'ordine lo controlla gia', una chiamata diretta (Cowork) no.
    const consegnaErrs = righe.filter((r) => r.data_consegna != null && r.data_consegna !== '' && !((isoDate(r.data_consegna) ?? '') >= dataOrdine))
      .map((r) => `"${r.codice || r.item || '?'}": consegna prevista non valida (${String(r.data_consegna)}): atteso YYYY-MM-DD, non prima dell'ordine`);
    if (consegnaErrs.length) return json({ error: 'Righe non valide: ' + consegnaErrs.join(' · '), righe_non_valide: consegnaErrs }, 422);
    const raw = righe.map((r) => ({
      codice: String(r.codice || ''), item: (r.item as string) ?? null, variant: (r.variant as string) ?? null,
      // riga WIP (feedback 06-07 item 18): quantita'/costo ancora ignoti (es. affinamento pelle);
      // qty_ordered resta 0 e si risolve alla registrazione dell'arrivo.
      wip: r.wip === true,
      qty_ordered: r.wip === true ? 0 : (num(r.qty_ordered, { integer: true, min: 1 }) ?? 0),
      nuovo_riordino: (r.nuovo_riordino as string) ?? null,
      costo_unitario: r.costo_unitario != null && r.costo_unitario !== '' ? num(r.costo_unitario, { min: 0 }) : null,
      data_consegna: r.data_consegna != null && r.data_consegna !== '' ? isoDate(r.data_consegna) : null, note: (r.note as string) ?? null,
    })).filter((r) => (r.codice || (r.item && r.variant)) && (r.qty_ordered > 0 || r.wip));
    if (!raw.length) return json({ error: 'righe non valide (CODICE o Modello+Variante, più quantità)' }, 422);

    const { data: prods, error: pe } = await sb.from('products').select('codice, codice_norm');
    if (pe) return json({ error: 'lettura catalogo fallita: ' + pe.message }, 400);
    const byNorm = new Map((prods || []).map((p: { codice: string; codice_norm: string }) => [p.codice_norm, p.codice]));

    const resolved: (typeof raw[number] & { nuovo: boolean })[] = [];
    const errs: string[] = [];
    for (const r of raw) {
      const hit = r.codice ? byNorm.get(cnorm(r.codice)) : undefined;
      if (hit) { resolved.push({ ...r, codice: hit, nuovo: false }); continue; }
      if (r.item && r.variant) {
        const derived = `${tok(r.item)}_${tok(r.variant)}`;
        if (derived.length > 1 && !/^_|_$/.test(derived)) {
          const hit2 = byNorm.get(cnorm(derived));
          resolved.push({ ...r, codice: hit2 ?? derived, nuovo: !hit2 });
          continue;
        }
      }
      if (r.item && !r.variant) {
        // borsa nuova senza variante: codice PROVVISORIO col trailing '_' (lo finalizza Benny)
        const prov = `${tok(r.item)}_`;
        if (prov.length > 1) {
          const hitP = byNorm.get(cnorm(prov));
          resolved.push({ ...r, codice: hitP ?? prov, nuovo: !hitP });
          continue;
        }
      }
      errs.push(`"${r.codice || r.item || '?'}": non a catalogo e senza Modello+Variante per derivare il codice`);
    }
    if (errs.length) return json({ error: 'Righe non risolvibili: ' + errs.join(' · '), righe_non_valide: errs }, 422);
    // coerenza gruppo (era l'origine del caso Rita: 2 colori sotto 1 codice): stesso codice
    // con varianti diverse nello stesso ordine -> errore, ogni variante ha il suo codice.
    const seenVar = new Map<string, string>();
    for (const r of resolved) {
      const k = cnorm(r.codice);
      const v = cnorm(r.variant ?? '');
      const prev = seenVar.get(k);
      if (prev != null && prev !== v) return json({ error: `Due righe con codice ${r.codice} ma varianti diverse: separale, ogni variante ha il suo codice.` }, 422);
      seenVar.set(k, v);
    }

    // Stub PRIMA delle righe ordine, con errore CONTROLLATO (A.3): se l'anagrafica fallisce
    // l'ordine NON viene scritto (un errore dopo il commit farebbe duplicare le righe al retry).
    // onConflict su codice_norm: e' la UNIQUE che scattava davvero (audit use case 3, prima
    // l'errore veniva ingoiato). Niente status (deprecato, C.3) e niente categoria fissa 'BAG'
    // (C.1: la categoria la da' la tabella models via modello).
    const seen = new Set<string>();
    const stubs = resolved.filter((r) => r.nuovo && !seen.has(cnorm(r.codice)) && !!seen.add(cnorm(r.codice))).map((r) => ({
      codice: r.codice, item: r.item ? r.item.toUpperCase() : null, model: r.item ? r.item.toUpperCase() : null,
      variant: r.variant ? r.variant.toUpperCase() : null,
      verificato: false, source: 'app-ordine', chi: chi || null,
    }));
    if (stubs.length) {
      const { error: se } = await sb.from('products').upsert(stubs, { onConflict: 'codice_norm', ignoreDuplicates: true });
      if (se) return json({ error: `Anagrafica non creata (${se.message}). Ordine NON salvato: riprova o segnala.`, stub_error: se.message }, 400);
      // se un concorrente ha creato lo stesso norm un attimo prima (DO NOTHING), le righe
      // ordine devono comunque puntare al codice canonico gia' a catalogo
      const { data: after } = await sb.from('products').select('codice, codice_norm').in('codice_norm', stubs.map((s) => cnorm(s.codice)));
      const canon = new Map((after || []).map((p: { codice: string; codice_norm: string }) => [p.codice_norm, p.codice]));
      for (const r of resolved) { const c = canon.get(cnorm(r.codice)); if (c) r.codice = c; }
    }

    const gruppo = crypto.randomUUID();
    const rows = resolved.map((r) => ({
      gruppo, fornitore, data_ordine: dataOrdine,
      codice: r.codice, item: r.item, variant: r.variant, wip: r.wip,
      qty_ordered: r.qty_ordered, qty_arrived: 0,
      nuovo_riordino: r.nuovo_riordino ?? (r.nuovo ? 'Nuovo' : 'Riordino'),
      costo_unitario: r.costo_unitario, data_consegna: r.data_consegna, note: r.note,
      source: 'app', chi: chi || null,
    }));
    const { data, error } = await sb.from('supplier_orders').insert(rows).select();
    if (error) return json({ error: error.message, ...(stubs.length ? { note: "anagrafica gia' creata, righe ordine no: riprova l'ordine" } : {}) }, 400);
    await logp('supplier_orders', gruppo, 'order_multi', { fornitore, righe: rows.length, gruppo, stubs: stubs.length, riordini: resolved.filter((r) => !r.nuovo).length });
    return json({ ok: true, gruppo, lines: data?.length ?? 0, stubs: stubs.length });
  }

  // --- FLOW 2: verify / complete a product's details (Benny) ---
  // v21 (brief 23-07 B): la completezza E' il segnale. Bloccanti (model, variant, prezzo>0,
  // COGS>0) sulla TRANSIZIONE a verificato: un edit su prodotto GIA' verificato (es. correzione
  // COGS dal catalogo) passa sempre. Il rename usa i Modello+Variante FINALI (dal DB se il
  // payload non li porta): il codice provvisorio non resta mai per una UI che non li rimanda.
  if (action === 'product_verify') {
    const codice = String(payload.codice || '');
    if (!codice) return json({ error: 'CODICE mancante' }, 422);
    const { data: cur } = await sb.from('products').select('id, codice, verificato, cogs, retail_price, item, variant, source').eq('codice', codice).single();
    if (!cur) return json({ error: 'prodotto non trovato' }, 404);
    const upd: Record<string, unknown> = { updated_at: new Date().toISOString() };
    // `model` (CASI_APERTI 51 d, Dan 26-11): nome esteso letto da ugc-publish (`custom.modello`), puo' differire da
    // `item` (LEA BAG X RITA, PORTA CARTE): si scrive solo se nel payload, mai derivato da item, e non entra nel codice.
    for (const f of ['item', 'variant', 'model', 'categoria', 'image_url', 'description', 'seo_title']) {
      if (payload[f] != null && String(payload[f]).trim() !== '') upd[f] = payload[f];
    }
    // nomi in MAIUSCOLO (decisione call 06-07): difesa server-side, qualunque client scriva
    if (typeof upd.item === 'string') upd.item = (upd.item as string).toUpperCase();
    if (typeof upd.model === 'string') upd.model = (upd.model as string).trim().toUpperCase();
    if (typeof upd.variant === 'string') upd.variant = (upd.variant as string).toUpperCase();
    // A5 (audit gate 14-09): prezzo e COGS, se dati, devono essere numeri > 0 ('12,50' o '' o negativo = 422; prima
    // Number('12,50') dava NaN, serializzato a null, che AZZERAVA il COGS di un prodotto verificato).
    if (payload.retail_price != null && payload.retail_price !== '') {
      const rp = num(payload.retail_price, { min: 0, nonZero: true });
      if (rp == null) return json({ error: 'prezzo non valido (numero maggiore di 0)' }, 422);
      upd.retail_price = rp;
    }
    // COGS editabile dal catalogo (2026-07-04): cambia i margini FUTURI; le vendite passate
    // tengono il loro snapshot cogs — nessun ricalcolo retroattivo.
    if (payload.cogs != null && payload.cogs !== '') {
      const cg = num(payload.cogs, { min: 0, nonZero: true });
      if (cg == null) return json({ error: 'COGS non valido (numero maggiore di 0)' }, 422);
      upd.cogs = cg;
    }

    // Stato FINALE = payload sovrapposto al DB. COGS 0 NON verifica (#8 audit 09-07, tenuto:
    // le vendite future non devono snapshottare un costo nullo che sottostima il CE).
    const finalItem = ((upd.item as string) ?? (cur.item ? String(cur.item).toUpperCase() : '')).trim();
    const finalVariant = ((upd.variant as string) ?? (cur.variant ? String(cur.variant).toUpperCase() : '')).trim();
    const finalPrice = upd.retail_price != null ? Number(upd.retail_price) : (cur.retail_price != null ? Number(cur.retail_price) : null);
    const finalCogs = upd.cogs != null ? Number(upd.cogs) : (cur.cogs != null ? Number(cur.cogs) : null);
    const mancanti: string[] = [];
    if (!finalItem) mancanti.push('model');
    if (!finalVariant) mancanti.push('variant');
    if (!(finalPrice != null && finalPrice > 0)) mancanti.push('retail_price');
    if (!(finalCogs != null && finalCogs > 0)) mancanti.push('cogs');
    // confirm:true = "Verifica e salva" dal pannello: incompleto -> 4xx con la lista (B.1).
    // Senza confirm (editor di campo) si salva comunque, ma verificato scatta solo se completo.
    if (payload.confirm === true && mancanti.length) {
      return json({ error: 'Verifica incompleta, mancano: ' + mancanti.join(', '), mancanti }, 422);
    }
    // verificato non retrocede mai (timbro audit, C.3); diventa true solo a anagrafica completa
    upd.verificato = cur.verificato === true ? true : mancanti.length === 0;

    // CODICE DEFINITIVO alla verifica di Benny (decisione owner 06-07): si rigenera dai
    // Modello+Variante FINALI finche' il prodotto non e' mai stato verificato o il codice resta
    // provvisorio (termina con '_'). Le verifiche successive non lo toccano piu'.
    let newCodice: string | null = null;
    let renameSkipped: string | null = null;
    if ((!cur.verificato || /_$/.test(cur.codice)) && finalItem && finalVariant) {
      const derived = `${tok(finalItem)}_${tok(finalVariant)}`;
      if (derived && !/^_|_$/.test(derived) && derived !== cur.codice) {
        // guardia B.4: codice gia' nel mirror Shopify (QUALSIASI status, bozze incluse) -> niente
        // rename: la cascata non tocca shopify_stock (Regola 15) e lo SKU divergerebbe in silenzio.
        // 2026-09-13 (sweep incidente doppioni): lettura fallita = "non su Shopify" = rename con lo SKU Shopify che
        // punta a un codice sparito; su errore si tratta come agganciato (niente rename, verifica salvata comunque)
        const { data: shopRows, error: she } = await retryOnce(() => sb.from('shopify_stock').select('codice'));
        const onShop = !!she || (shopRows || []).some((r: { codice: string }) => cnorm(r.codice) === cnorm(cur.codice));
        // guardia B.4-bis: sui legacy non-app (etl/qromo-sale) item/variant a DB possono essere
        // segnaposto del seed -> il rename da DB vale solo per gli stub app-ordine; per gli altri
        // serve l'intento esplicito (item+variant ri-digitati nel payload).
        const explicitNames = payload.item != null && String(payload.item).trim() !== '' && payload.variant != null && String(payload.variant).trim() !== '';
        if (onShop) {
          renameSkipped = she
            ? `mirror Shopify non leggibile (${she.message}): salvato senza rinomina per prudenza (coordinare a mano se serve)`
            : `${cur.codice} e' gia' agganciato a Shopify: salvato senza rinomina (coordinare a mano se serve)`;
        } else if (cur.source === 'app-ordine' || explicitNames) {
          const { data: clash } = await sb.from('products').select('id').eq('codice_norm', cnorm(derived)).neq('id', cur.id).maybeSingle();
          if (clash) {
            // #9 (audit 09-07): se il codice attuale e' ancora provvisorio (termina con _), finalizzarlo
            // e' impossibile perche' un ALTRO prodotto ha gia' il codice definitivo. Blocca, con la
            // via d'uscita che FUNZIONA (il product_delete manuale verrebbe 409 per le righe ordine).
            if (/_$/.test(cur.codice)) {
              return json({ error: `Esiste gia' ${derived}: e' quasi certamente la stessa borsa. Elimina la riga ordine di questo stub e ricreala come RIORDINO su ${derived} (lo stub sparisce da solo), oppure correggi Modello/Variante. Verifica non salvata.`, clash_codice: derived }, 409);
            }
            renameSkipped = `codice ${derived} gia' esistente: verifica salvata senza rinomina`;
          } else newCodice = derived;
        }
      }
    }
    if (newCodice) upd.codice = newCodice;

    const { data, error } = await sb.from('products').update(upd).eq('id', cur.id).select().single();
    if (error) return json({ error: error.message }, 400);

    // cascata: le righe gia' scritte col codice provvisorio seguono il codice definitivo
    const cascata: Record<string, number> = {};
    // 2026-09-13 (sweep incidente doppioni): errore per-tabella ingoiato = righe rimaste sotto il vecchio codice
    // (giacenza spezzata su due codici) senza che nessuno lo sapesse. Le tabelle fallite si riportano in risposta
    // e in change_log come cascata_fallita. Niente retry: e' un update (Regola Ferrea 20).
    const cascata_fallita: Record<string, string> = {};
    if (newCodice) {
      // #cascade (v17): b2b_movements + product_aliases inclusi, altrimenti un rename orfana le vendite B2B / gli alias.
      for (const t of ['supplier_orders', 'purchases', 'qromo_sales', 'shopify_line_items', 'gifts_offline', 'returns', 'counts', 'stock_adjustments', 'b2b_movements', 'product_aliases']) {
        const { count, error: ce } = await sb.from(t).update({ codice: newCodice }, { count: 'exact' }).eq('codice', cur.codice);
        if (ce) cascata_fallita[t] = ce.message;
        else if (count) cascata[t] = count;
      }
    }
    const cascataKo = Object.keys(cascata_fallita).length > 0;
    await logp('products', String(data.id), 'product_verify', { ...upd, ...(newCodice ? { codice_da: cur.codice, codice_a: newCodice, cascata, ...(cascataKo ? { cascata_fallita } : {}) } : {}) });
    const warn = renameSkipped || (mancanti.length ? `Salvato. Mancano: ${mancanti.join(', ')} — non risulta ancora verificato e resta in lista.` : null);
    return json({ ok: true, codice: newCodice ?? codice, renamed: !!newCodice, verificato: upd.verificato === true, ...(mancanti.length ? { mancanti } : {}), ...(warn ? { warning: warn } : {}), ...(cascataKo ? { cascata_fallita, warning: `ATTENZIONE: rinominato in ${newCodice} ma la cascata e' FALLITA su ${Object.keys(cascata_fallita).join(', ')}: quelle righe restano sotto ${cur.codice}, da riallineare a mano.${warn ? ' ' + warn : ''}` } : {}) });
  }

  // --- FLOW 4/5: expenses (manual=approved, proposta=pending, approve/reject) ---
  if (action === 'expense_manual' || action === 'expense_propose') {
    const costoRaw = num(payload.costo, { nonZero: true });
    if (costoRaw == null) return json({ error: 'importo non valido (numero diverso da 0)' }, 422);
    const categoria = String(payload.categoria || '').toUpperCase();
    // B3 (audit gate 14-09): categoria obbligatoria e in VALID_CATEGORIE (prima la lista era dichiarata e mai usata:
    // una categoria sbagliata sparisce da ogni riga del CE).
    if (!VALID_CATEGORIE.includes(categoria)) return json({ error: `categoria non valida: "${payload.categoria}" (ammesse: ${VALID_CATEGORIE.join(', ')})` }, 422);
    const datePaid = payload.date_paid != null && payload.date_paid !== '' ? isoDate(payload.date_paid) : today;
    if (datePaid == null) return json({ error: 'data non valida: atteso YYYY-MM-DD' }, 422);
    const ym = ymFromIso(datePaid);
    const row = {
      year: ym.year, month: ym.month, date_reported: datePaid, date_paid: datePaid,
      operazione: String(payload.operazione || '').trim() || 'Spesa', costo: -Math.abs(costoRaw),
      categoria, sottocategoria: (payload.sottocategoria as string) ?? null,
      amimi_raw: (payload.amimi === true || payload.amimi === 'si') ? 'si' : 'No',
      note: (payload.note as string) ?? null, source: 'app', chi: chi || null,
      status: action === 'expense_manual' ? 'approved' : 'pending',
      proposed_by: chi || null, approved_by: action === 'expense_manual' ? (chi || null) : null,
    };
    // una spesa APPROVATA (expense_manual) datata in un mese chiuso ne sposta il CE: blocca.
    // le proposte (expense_propose) restano pending e non toccano il CE finche' non approvate.
    if (action === 'expense_manual' && !force && await closedMonth(row.year, row.month)) return closedErr(row.year, row.month);
    const { data, error } = await sb.from('expenses').insert(row).select().single();
    if (error) return json({ error: error.message }, 400);
    await logp('expenses', String(data.id), action, data);
    return json({ ok: true, id: data.id, status: row.status });
  }
  if (action === 'expense_approve') {
    const id = String(payload.id || '');
    const decision = String(payload.status || 'approved');
    if (!id) return json({ error: 'id mancante' }, 422);
    const edits = (payload.edits as Record<string, unknown>) || {};
    // approvare una spesa datata in un mese chiuso ne muove il CE (fu questo + una ricategorizzazione
    // a far derivare giugno). Blocca l'approvazione verso un mese chiuso (il reject e' sempre ok).
    // ECCEZIONE (feedback 06-07 item 1): confermare SENZA cambiare nulla di contabile (solo nota,
    // spesa GIA' approved) non muove il CE — era il caso delle 3 spese storiche "DA VERIFICARE" che
    // non si confermavano mai (il 409 veniva pure ingoiato dal client senza messaggio).
    const movesCE = edits.categoria != null || edits.costo != null || edits.amimi != null || edits.sottocategoria != null;
    // B3 (audit gate 14-09): se si cambia categoria in approvazione, deve essere valida.
    if (edits.categoria != null && !VALID_CATEGORIE.includes(String(edits.categoria).toUpperCase()))
      return json({ error: `categoria non valida: "${edits.categoria}" (ammesse: ${VALID_CATEGORIE.join(', ')})` }, 422);
    // 2026-09-13 (sweep incidente doppioni): lettura fallita = controllo mese chiuso saltato e approvazione scritta.
    // B2 (audit gate 14-09): la riga si legge SEMPRE, non solo su approvazione: un reject su una spesa GIA' approvata
    // e datata in un mese chiuso ne toglie il costo dal CE congelato, e prima saltava del tutto la guardia.
    // maybeSingle, non single: con single una riga assente e' un errore PGRST116 che retryOnce ritenterebbe a vuoto.
    const { data: exRow, error: exe } = await retryOnce(() => sb.from('expenses').select('year, month, status, categoria').eq('id', id).maybeSingle());
    if (exe) return json({ error: `spesa non leggibile (${exe.message}): approvazione rifiutata, riprova` }, 503);
    if (!exRow) return json({ error: 'spesa non trovata' }, 404);
    if (!force && await closedMonth(exRow.year, exRow.month)) {
      if (decision === 'rejected') {
        // una pending non e' ancora nel CE: rifiutarla non muove un mese chiuso. Una gia' approved si'.
        if (exRow.status === 'approved') return closedErr(exRow.year, exRow.month);
      } else {
        // approvazione/modifica: blocca, salvo la conferma di una spesa gia' approved senza cambi contabili (noteOnly)
        const noteOnly = !movesCE && exRow.status === 'approved';
        if (!noteOnly) return closedErr(exRow.year, exRow.month);
      }
    }
    const upd: Record<string, unknown> = { status: decision === 'rejected' ? 'rejected' : 'approved', approved_by: chi || null };
    for (const f of ['operazione', 'categoria', 'sottocategoria', 'note']) if (edits[f] != null) upd[f] = edits[f];
    if (upd.categoria != null) upd.categoria = String(upd.categoria).toUpperCase();
    if (edits.costo != null) {
      const c = num(edits.costo, { nonZero: true });
      if (c == null) return json({ error: 'importo non valido (numero diverso da 0)' }, 422);
      upd.costo = -Math.abs(c);
    }
    if (edits.amimi != null) { upd.amimi_raw = (edits.amimi === true || edits.amimi === 'si') ? 'si' : 'No'; }
    const { data, error } = await sb.from('expenses').update(upd).eq('id', id).select().single();
    if (error) return json({ error: error.message }, 400);
    await logp('expenses', id, 'expense_approve', upd);
    return json({ ok: true, id, status: upd.status });
  }

  // --- FLOW 4-bis: expenses_bulk — carico mensile delle spese da xlsx (brief 29-07) ---
  // Sostituisce la scrittura sul Foglio Master del task expenses-master-upload-mensile (vietata dalla
  // Regola Ferrea 12): il task ora produce solo l'xlsx normalizzato e le righe entrano da qui.
  // Principio: la VALIDAZIONE e' per riga (le buone passano, le cattive tornano col motivo, mai
  // tutto-o-niente); l'INSERT delle valide e' una sola chiamata, quindi un errore a livello DB non
  // lascia meta' carico dentro. dry_run e' il DEFAULT: si scrive solo con dry_run:false esplicito.
  if (action === 'expenses_bulk') {
    const b = body as unknown as Record<string, unknown>;
    const rowsIn = (Array.isArray(b.rows) ? b.rows : (payload.rows as unknown[]) ?? []) as Record<string, unknown>[];
    // Si SCRIVE solo con dry_run false esplicito (booleano o la stringa "false", che arriva dai
    // chiamanti che serializzano i JSON da template). Qualunque altro valore resta dry-run: su un
    // carico che muove il CE il default deve sbagliare verso il non-scrivere (Regola 2).
    const dryRaw = b.dry_run ?? payload.dry_run;
    const dryRun = !(dryRaw === false || dryRaw === 'false');
    if (!Array.isArray(rowsIn) || !rowsIn.length) return json({ error: 'nessuna riga: passa rows: [{data, descrizione, costo, categoria, amimi}]' }, 422);
    if (rowsIn.length > 200) return json({ error: `troppe righe: ${rowsIn.length} (max 200 per payload, una mensilita' sta ampiamente sotto)` }, 422);

    // Le 8 categorie vive in expenses (VALID_CATEGORIE, ./lib.ts), condivise con expense_manual/approve (B3).
    // EVENTI e' una categoria vera (riga `eventi` in entrambi i CE); la colonna generata categoria_valid NON si
    // scrive (Regola 14): si valida l'input.
    const VALID = VALID_CATEGORIE;
    const consenti = consentiDuplicati(b.consenti_duplicati ?? payload.consenti_duplicati);

    // mesi chiusi e spese esistenti: una lettura sola per tutto il carico, non una per riga
    // 2026-09-13 (sweep incidente doppioni): lettura fallita = closedSet vuoto = spese approvate in mesi chiusi;
    // dedup cieco = segnale duplicati muto. In entrambi i casi il carico si rifiuta (vale anche in dry_run).
    const { data: snaps, error: sne } = await retryOnce(() => sb.from('ce_snapshots').select('year, month'));
    if (sne) return json({ error: `guardia mesi chiusi non valutabile (ce_snapshots non leggibile: ${sne.message}): carico rifiutato, riprova` }, 503);
    const closedSet = new Set((snaps ?? []).map((s) => `${s.year}-${s.month}`));
    // v34 (B9): solo le spese nelle date del carico (prima l'intera tabella, che PostgREST tronca a 1.000 righe
    // in silenzio). Il dedup confronta solo date uguali, quindi il filtro non cambia il risultato.
    const dateCarico = dateDelCarico(rowsIn.map((r) => isoDate(String(r.data ?? r.date_paid ?? '').trim())));
    let exist: SpesaEsistente[] = [];
    if (dateCarico.length) {
      const { data: ex, error: exe } = await retryOnce(() => sb.from('expenses').select('id, date_paid, costo, operazione').in('date_paid', dateCarico));
      if (exe) return json({ error: `dedup non valutabile (expenses non leggibile: ${exe.message}): carico rifiutato, riprova` }, 502);
      exist = (ex ?? []) as SpesaEsistente[];
      if (exist.length >= EXPENSES_LETTURA_MAX) return json({ error: `dedup non valutabile (${exist.length} spese nelle date del carico, lettura forse troncata): carico rifiutato, dividilo` }, 503);
    }

    type Esito = { i: number; esito: 'inserita' | 'valida' | 'respinta'; descrizione?: string; motivo?: string; duplicato?: string; id?: string };
    const esiti: Esito[] = [];
    const daInserire: { i: number; row: Record<string, unknown> }[] = [];

    rowsIn.forEach((r, i) => {
      const push = (esito: Esito['esito'], extra: Partial<Esito> = {}) =>
        esiti.push({ i, esito, descrizione: String(r.descrizione ?? r.operazione ?? '').trim() || undefined, ...extra });

      // Data SOLO in ISO YYYY-MM-DD, di proposito: `new Date('07/08/2026')` sarebbe l'8 luglio per il
      // parser e il 7 agosto per un italiano. Su dati contabili un'ambiguita' del genere sposta una
      // spesa di mese in silenzio, quindi il formato non ISO si respinge invece di indovinare.
      const dataRaw = String(r.data ?? r.date_paid ?? '').trim();
      const iso = isoDate(dataRaw);
      if (iso == null) {
        return push('respinta', { motivo: `data non valida: "${dataRaw}" (atteso YYYY-MM-DD)` });
      }
      const { year, month } = ymFromIso(iso);

      const descrizione = String(r.descrizione ?? r.operazione ?? '').trim();
      if (!descrizione) return push('respinta', { motivo: 'descrizione mancante (una spesa senza descrizione non e\' verificabile nel CE)' });

      const costoRaw = num(r.costo, { nonZero: true });  // A5: come expense_manual, num() rifiuta ''/null/'12,50'
      if (costoRaw == null) return push('respinta', { motivo: `importo non valido: "${r.costo}"` });
      const costo = -Math.abs(costoRaw);  // come expense_manual: il COSTO in expenses e' sempre negativo

      const categoria = String(r.categoria ?? '').trim().toUpperCase();
      if (!VALID.includes(categoria)) return push('respinta', { motivo: `categoria non valida: "${r.categoria}" (ammesse: ${VALID.join(', ')})` });

      // mese chiuso: respinta di default, override per riga (Regola 11: il CE comunicato non si muove
      // di nascosto). force_closed_month e' PER RIGA e non c'e' un force globale, di proposito.
      if (closedSet.has(`${year}-${month}`) && r.force_closed_month !== true) {
        return push('respinta', { motivo: `mese ${month}/${year} CHIUSO (ce_snapshots): passa force_closed_month:true su questa riga per scrivere comunque` });
      }

      // dedup per riga: SEGNALA, non blocca (le commissioni bancarie uguali nello stesso giorno sono vere).
      // Il blocco e' sul carico intero, sotto (maggioranzaDuplicati).
      const dup = trovaDuplicato(exist, iso, costo, descrizione);

      const row = {
        year, month, date_reported: iso, date_paid: iso,
        operazione: descrizione, costo, categoria,
        sottocategoria: (r.sottocategoria as string) ?? null,
        amimi_raw: (r.amimi === true || String(r.amimi).toLowerCase() === 'si') ? 'si' : 'No',
        note: (r.note as string) ?? null,
        source: String(r.fonte ?? 'bulk'), chi: chi || null,
        status: 'approved', proposed_by: chi || null, approved_by: chi || null,
      };
      daInserire.push({ i, row });
      push('valida', dup ? { duplicato: String(dup.id) } : {});
    });

    const totali = {
      ricevute: rowsIn.length,
      valide: daInserire.length,
      respinte: esiti.filter((e) => e.esito === 'respinta').length,
      duplicati: esiti.filter((e) => e.duplicato).length,
      inserite: 0,
    };

    const maggioranza = maggioranzaDuplicati(totali.valide, totali.duplicati);
    if (dryRun) return json({ ok: true, dry_run: true, totali, righe: esiti, duplicati_maggioranza: maggioranza });

    // v34 (B9): un carico rimandato dopo che il primo invio e' gia' stato scritto raddoppiava un mese di costi nel
    // CE. Se la maggioranza delle righe valide ha gia' un doppione si rifiuta tutto, salvo override. Non copre due
    // invii contemporanei ne' i doppioni dentro lo stesso carico. L'override inserisce TUTTE le righe valide, doppioni
    // compresi: per questo il messaggio chiede prima di togliere le righe di `duplicati`.
    if (maggioranza && !consenti) {
      return json({
        error: `carico rifiutato: ${totali.duplicati} righe valide su ${totali.valide} sono gia' presenti (stessa data, importo e descrizione). Togli dal carico le righe elencate in duplicati (indice i) e rimanda solo le altre. Usa consenti_duplicati: true solo se quelle righe sono spese vere ripetute: l'override le inserisce tutte, doppioni compresi`,
        dry_run: false, duplicati_maggioranza: true, totali,
        duplicati: esiti.filter((e) => e.duplicato).map((e) => ({ i: e.i, duplicato: e.duplicato })),
      }, 409);
    }

    let avviso: string | undefined;
    if (daInserire.length) {
      const { data: ins, error } = await sb.from('expenses').insert(daInserire.map((x) => x.row)).select();
      if (error) return json({ error: error.message, dry_run: false, totali, righe: esiti }, 400);
      // PostgREST restituisce le righe nell'ordine di inserimento: rimappa per indice e verifica
      // l'accoppiamento sulla descrizione prima di dichiarare inserita una riga.
      (ins ?? []).forEach((rec, k) => {
        const src = daInserire[k];
        const e = esiti.find((x) => x.i === src.i);
        if (e && rec.operazione === src.row.operazione) { e.esito = 'inserita'; e.id = String(rec.id); }
      });
      totali.inserite = esiti.filter((e) => e.esito === 'inserita').length;
      // le spese sono gia' scritte: un log fallito non le annulla, ma non resta muto
      const { error: lge } = await sb.from('change_log').insert((ins ?? []).map((rec) => ({
        tbl: 'expenses', row_id: String(rec.id), op: 'expenses_bulk', after: rec, chi: chi || null, source: 'write-api',
      })));
      if (lge) avviso = `spese inserite ma change_log non scritto (${lge.message}): manca la traccia di questo carico`;
    }
    return json({ ok: true, dry_run: false, totali, righe: esiti, ...(avviso ? { avviso } : {}) });
  }

  // --- SECOND FLOW: reassign a sale to the real product (inventory follows automatically) ---
  if (action === 'sale_correct') {
    const src = String(payload.source || '');
    const id = String(payload.id || '');
    const newCodice = String(payload.new_codice || '');
    if (!id || !newCodice) return json({ error: 'vendita o prodotto mancante' }, 422);
    const isShop = src === 'shopify';
    const tbl = isShop ? 'shopify_line_items' : 'qromo_sales';
    const { data: before } = await sb.from(tbl).select('*').eq('id', id).single();
    if (!before) return json({ error: 'vendita non trovata' }, 404);
    // ripuntare una vendita di un mese chiuso ne cambia il COGS/CE: blocca senza force.
    if (!force && await closedMonth(before.year, before.month)) return closedErr(before.year, before.month);
    // qromo_sales has item/variant columns; shopify_line_items does not (only codice + lineitem_name)
    // Ri-snapshotta il COGS dal prodotto di destinazione (audit B17): prima cambiava solo il codice e
    // il CE teneva il COGS del prodotto SBAGLIATO. Il codice_norm di prodotti/righe e' generato.
    const nc = newCodice.toUpperCase().replace(/\s+/g, '_');
    // 2026-09-13 (sweep incidente doppioni): lettura fallita = vendita ripuntata come 'unresolved' con COGS NULL
    const { data: np, error: npe } = await retryOnce(() => sb.from('products').select('cogs, item, variant').eq('codice_norm', nc).maybeSingle());
    if (npe) return json({ error: `lettura prodotto di destinazione fallita (${npe.message}): vendita NON ripuntata, riprova` }, 502);
    // #7 (audit 09-07): non ripuntare a un codice inesistente come se fosse risolto. Se il target non
    // e' a catalogo, la vendita resta ORFANA: shopify resolved=false, qromo resolver_status='unresolved'
    // (entra in qromo_orphan / Correggi vendita), invece di sparire con COGS nullo.
    const resolved = !!np;
    const upd: Record<string, unknown> = isShop
      ? { codice: newCodice, resolved, cogs_snapshot: np?.cogs ?? null }
      : {
          codice: newCodice,
          item: (payload.new_item as string) ?? np?.item ?? before.item ?? null,
          variant: (payload.new_variant as string) ?? np?.variant ?? before.variant ?? null,
          cogs: np?.cogs ?? before.cogs ?? null,
          resolver_status: resolved ? 'resolved' : 'unresolved',
        };
    const { error } = await sb.from(tbl).update(upd).eq('id', id);
    if (error) return json({ error: error.message }, 400);
    await logp(tbl, id, 'sale_correct', { from: before.codice, to: newCodice, cogs: np?.cogs ?? null, resolved });
    return json({ ok: true, from: before.codice, to: newCodice, resolved, shopify_stock_pending: true, ...(resolved ? {} : { warning: `Il codice ${newCodice} non e' a catalogo: vendita segnata da risolvere (Correggi vendita).` }) });
  }

  // v31 (2026-12-03, ordine #2245): sale_swap, una PARTE di una vendita era un altro prodotto ("2 red" battuti, uscite
  // 1 red e 1 tortoiseshell). sale_correct sposta la riga intera; qui la riga resta com'e' (specchio di Shopify, i resi
  // automatici la ritrovano per shopify_line_id) e la giacenza si corregge con due aggiustamenti gemelli: +q sul codice
  // battuto, -q su quello uscito davvero. Il CE non cambia: se i due COGS sono diversi lo si dice nel warning.
  // dry_run DEFAULT true; nel dry-run anche le correzioni gia' fatte sullo stesso ordine (un doppio invio si vede).
  if (action === 'sale_swap') {
    const oidRaw = String(payload.order_id ?? '').trim().replace(/^#/, '');
    const da = cnorm(String(payload.da ?? '').trim());
    const a = cnorm(String(payload.a ?? '').trim());
    const q = num(payload.quantita, { integer: true, min: 1 });
    if (!oidRaw || !da || !a) return json({ error: 'servono order_id, da (codice battuto) e a (codice uscito davvero)' }, 422);
    if (da === a) return json({ error: 'da e a sono lo stesso codice' }, 422);
    if (q == null) return json({ error: 'quantita deve essere un intero > 0' }, 422);
    const dryRaw = payload.dry_run;
    const dryRun = !(dryRaw === false || dryRaw === 'false');

    const { data: shopRows, error: se } = await retryOnce(() => sb.from('shopify_line_items')
      .select('id, order_id, codice, quantita, year, month').eq('order_id', '#' + oidRaw).eq('codice_norm', da));
    if (se) return json({ error: `lettura vendita fallita (${se.message}): niente scritto, riprova` }, 502);
    let righe = (shopRows ?? []).map((r) => ({ ...r, fonte: 'shopify' }));
    if (!righe.length) {
      const { data: qrRows, error: qe } = await retryOnce(() => sb.from('qromo_sales')
        .select('id, order_id, codice, quantita, year, month').eq('order_id', oidRaw).eq('codice_norm', da));
      if (qe) return json({ error: `lettura vendita fallita (${qe.message}): niente scritto, riprova` }, 502);
      righe = (qrRows ?? []).map((r) => ({ ...r, fonte: 'qromo' }));
    }
    if (!righe.length) return json({ error: `Nell'ordine ${oidRaw} non c'e' una riga ${da}.` }, 404);
    const venduti = righe.reduce((s, r) => s + (num(r.quantita, { integer: true, min: 0 }) ?? 0), 0);
    if (q > venduti) return json({ error: `L'ordine ${oidRaw} ha ${venduti} pezzi di ${da}: non se ne possono spostare ${q}.` }, 422);
    if (!force && await closedMonth(righe[0].year, righe[0].month)) return closedErr(righe[0].year, righe[0].month);

    const { data: prods, error: pe } = await retryOnce(() => sb.from('products').select('codice, codice_norm, cogs').in('codice_norm', [da, a]));
    if (pe) return json({ error: `lettura prodotti fallita (${pe.message}): niente scritto, riprova` }, 502);
    const pDa = (prods ?? []).find((p) => p.codice_norm === da);
    const pA = (prods ?? []).find((p) => p.codice_norm === a);
    if (!pDa || !pA) return json({ error: `Non a catalogo: ${[!pDa ? da : null, !pA ? a : null].filter(Boolean).join(', ')}.` }, 404);
    // tutti i pezzi di UNA riga: e' il caso di sale_correct (sposta anche il COGS). Con piu' righe dello stesso codice
    // nello stesso ordine si resta qui: sale_correct ne sposterebbe una sola. Dopo mesi chiusi e catalogo (Gate 2 03-12):
    // l'anteprima della vendita intera non deve dire ok su un codice inesistente o su un mese congelato.
    if (q === venduti && righe.length === 1)
      return json({ error: `Sono tutti i pezzi della riga: usa sale_correct (Correggi vendita), che sposta la vendita intera su ${pA.codice}.`, usa: 'sale_correct', id: righe[0].id, source: righe[0].fonte }, 409);
    const { data: inv, error: ie } = await retryOnce(() => sb.from('v_inventory').select('codice, giacenza_attuale').in('codice', [pDa.codice, pA.codice]));
    if (ie) return json({ error: `lettura giacenze fallita (${ie.message}): niente scritto, riprova` }, 502);
    const giac = (c: string) => Number((inv ?? []).find((r) => r.codice === c)?.giacenza_attuale ?? 0);
    const marca = `ordine #${oidRaw}`;
    const { data: prec, error: pre } = await retryOnce(() => sb.from('stock_adjustments')
      .select('id, codice, qty_delta, data, chi').eq('motivo', `vendita corretta: ${marca}`));
    if (pre) return json({ error: `lettura correzioni precedenti fallita (${pre.message}): niente scritto, riprova` }, 502);
    const warning = Number(pDa.cogs) !== Number(pA.cogs)
      ? `COGS diversi (${pDa.codice} ${pDa.cogs}, ${pA.codice} ${pA.cogs}): la giacenza torna, il COGS del CE resta quello di ${pDa.codice}.`
      : null;
    const anteprima = {
      ordine: marca, fonte: righe[0].fonte, riga: { codice: pDa.codice, quantita: venduti },
      movimenti: [
        { codice: pDa.codice, qty_delta: q, giacenza_prima: giac(pDa.codice), giacenza_dopo: giac(pDa.codice) + q },
        { codice: pA.codice, qty_delta: -q, giacenza_prima: giac(pA.codice), giacenza_dopo: giac(pA.codice) - q },
      ],
      gia_corretti: prec ?? [],
      ...(warning ? { warning } : {}),
    };
    if (dryRun) return json({ ok: true, dry_run: true, ...anteprima });

    const base = { motivo: `vendita corretta: ${marca}`, data: today, chi: chi || null, source: 'app' };
    const { data: a1, error: e1 } = await sb.from('stock_adjustments').insert({ ...base, codice: pDa.codice, qty_delta: q }).select('id').single();
    if (e1) return json({ error: `aggiustamento NON scritto (${e1.message}): niente cambiato, riprova` }, 502);
    const { data: a2, error: e2 } = await sb.from('stock_adjustments').insert({ ...base, codice: pA.codice, qty_delta: -q }).select('id').single();
    if (e2) {
      const { error: undoErr } = await sb.from('stock_adjustments').delete().eq('id', a1.id);
      if (undoErr) {
        await logp('stock_adjustments', String(a1.id), 'sale_swap_failed', { ...anteprima, adj_error: e2.message, undo_error: undoErr.message });
        return json({ error: `Scritto +${q} su ${pDa.codice} ma NON -${q} su ${pA.codice} (${e2.message}), e l'annullo e' fallito (${undoErr.message}): da sistemare a mano (stock_adjustments ${a1.id}).` }, 500);
      }
      return json({ error: `aggiustamento NON scritto (${e2.message}): niente cambiato, riprova` }, 502);
    }
    await logp('stock_adjustments', String(a1.id), 'sale_swap', { ...anteprima, adjustment_ids: [a1.id, a2.id] });
    return json({ ok: true, dry_run: false, ...anteprima, adjustment_ids: [a1.id, a2.id], shopify_stock_pending: true });
  }

  // #5 (audit 09-07): annulla un reso e reverte l'aggiustamento del sostituto collegato (return_id).
  if (action === 'return_delete') {
    const rid = String(payload.id || '');
    if (!rid) return json({ error: 'id reso mancante' }, 422);
    const { data: r } = await sb.from('returns').select('*').eq('id', rid).single();
    if (!r) return json({ error: 'reso non trovato' }, 404);
    if (!force && await closedMonth(r.year, r.month)) return closedErr(r.year, r.month);
    // 2026-09-13 (sweep incidente doppioni): delete degli aggiustamenti fallita ma reso cancellato comunque = stock
    // del sostituto scalato per sempre; ora ci si ferma PRIMA di cancellare il reso (niente retry: e' una delete)
    const { data: adjs, error: ae } = await sb.from('stock_adjustments').delete().eq('return_id', rid).select('id');
    if (ae) return json({ error: `aggiustamenti del sostituto NON revertiti (${ae.message}): reso NON cancellato, riprova` }, 400);
    const { error: de } = await sb.from('returns').delete().eq('id', rid);
    if (de) return json({ error: de.message }, 400);
    await logp('returns', rid, 'return_delete', { codice: r.codice, adjustments_reverted: (adjs || []).length });
    return json({ ok: true, deleted: rid, adjustments_reverted: (adjs || []).length });
  }

  // --- NEW: returns & exchanges (records money + stock effect) ---
  if (action === 'return') {
    const codice = String(payload.codice || '');
    const qty = num(payload.quantita, { integer: true, min: 1 });
    if (!codice) return json({ error: 'CODICE mancante' }, 422);
    if (!noSpaces(codice)) return json({ error: 'CODICE contiene spazi' }, 422);
    if (qty == null) return json({ error: 'quantità deve essere un intero > 0' }, 422);
    const dt = payload.data != null && payload.data !== '' ? isoDate(payload.data) : today;
    if (dt == null) return json({ error: 'data non valida: atteso YYYY-MM-DD' }, 422);
    const ymR = ymFromIso(dt);
    // importo CON SEGNO (feedback 06-07 item 5): positivo = rimborso al cliente; NEGATIVO = il
    // cliente ha pagato la differenza (cambio con borsa piu' cara). num() accetta anche negativo e 0.
    const impRaw = payload.importo_rimborsato != null && payload.importo_rimborsato !== '' ? num(payload.importo_rimborsato) : 0;
    if (impRaw == null) return json({ error: 'importo rimborsato non valido' }, 422);
    const row = {
      data: dt, year: ymR.year, month: ymR.month,
      codice, item: (payload.item as string) ?? null, variant: (payload.variant as string) ?? null,
      quantita: qty, canale: (payload.canale as string) ?? null,
      importo_rimborsato: impRaw,
      rientra_stock: payload.rientra_stock !== false,
      motivo: (payload.motivo as string) ?? null, sostituito_con: (payload.sostituito_con as string) ?? null,
      note: (payload.note as string) ?? null, source: 'app', chi: chi || null,
    };
    if (!force && await closedMonth(row.year, row.month)) return closedErr(row.year, row.month);
    const { data, error } = await sb.from('returns').insert(row).select().single();
    if (error) return json({ error: error.message }, 400);
    // Cambio merce (audit A9): la borsa resa rientra (rientra_stock) ma il RIMPIAZZO e' uscito dal
    // negozio. Prima nessuno scalava il sostituto -> il suo stock restava gonfiato per sempre. Registra
    // un aggiustamento di -qty sul codice sostituto (ledger, tracciabile).
    let sostituzione_id: string | null = null;
    let sostituto_warning: string | null = null;
    const sost = String(payload.sostituito_con || '').trim();
    if (sost) {
      // #5 (audit 09-07): quantita' del sostituto esplicita (default = qty resa; un cambio puo' essere
      // 1:N); valida che il sostituto sia a catalogo (altrimenti l'aggiustamento e' invisibile in
      // giacenza) e collega l'aggiustamento al reso via return_id per poterlo revertire (return_delete).
      const qtySost = num(payload.qty_sostituto, { integer: true, min: 1 }) ?? qty;
      const sostNorm = cnorm(sost);
      const { data: sp } = await sb.from('products').select('id').eq('codice_norm', sostNorm).maybeSingle();
      if (!sp) sostituto_warning = `Il sostituto ${sost} non e' a catalogo: l'aggiustamento di stock resta ma non si vede in giacenza finche' il prodotto non esiste.`;
      // A4 (audit gate 14-09): l'insert dell'aggiustamento del sostituto scartava l'errore: su un 504 il reso restava,
      // la rettifica -qty non esisteva, e la risposta era ok:true con la borsa data in cambio ancora in giacenza per
      // sempre. Ora su errore si ANNULLA il reso appena inserito e si risponde 4xx; se anche l'annullo fallisce, lo si
      // dice a chiare lettere e si lascia una riga in change_log (da sistemare a mano).
      const { data: adj, error: adjErr } = await sb.from('stock_adjustments').insert({
        codice: sost, qty_delta: -qtySost, motivo: 'cambio (sostituto uscito)', data: dt, chi: chi || null, source: 'app', return_id: data.id,
      }).select('id').single();
      if (adjErr) {
        const { error: undoErr } = await sb.from('returns').delete().eq('id', data.id);
        if (undoErr) {
          await logp('returns', String(data.id), 'return_sostituto_failed', { codice, sostituito_con: sost, adj_error: adjErr.message, undo_error: undoErr.message });
          return json({ error: `Aggiustamento del sostituto NON scritto (${adjErr.message}) e reso ${data.id} NON annullato (${undoErr.message}): la borsa data in cambio resta in giacenza, da sistemare a mano.`, sostituto_adjustment_failed: true, return_id: data.id }, 500);
        }
        return json({ error: `Aggiustamento del sostituto NON scritto (${adjErr.message}): reso annullato, riprova.`, sostituto_adjustment_failed: true }, 502);
      }
      sostituzione_id = adj?.id ?? null;
    }
    await logp('returns', String(data.id), 'return', { ...data, sostituzione_adjustment: sostituzione_id });
    return json({ ok: true, id: data.id, rientra_stock: row.rientra_stock, sostituzione_id, ...(sostituto_warning ? { warning: sostituto_warning } : {}) });
  }

  // --- Qromo forward: a resolved DB_QROMO row pushed from the Apps Script sync (idempotent on sale_id) ---
  if (action === 'qromo_sale') {
    const codice = String(payload.codice || '');
    const qty = num(payload.quantita, { integer: true, min: 1 });
    const saleId = (payload.sale_id as string) || null;
    if (!codice) return json({ error: 'CODICE mancante' }, 422);
    if (qty == null) return json({ error: 'quantità deve essere un intero > 0' }, 422);
    const prezzo = payload.prezzo != null && payload.prezzo !== '' ? num(payload.prezzo, { min: 0 }) : null;
    if (payload.prezzo != null && payload.prezzo !== '' && prezzo == null) return json({ error: 'prezzo non valido' }, 422);
    const cogsIn = payload.cogs != null && payload.cogs !== '' ? num(payload.cogs, { min: 0 }) : null;
    if (payload.cogs != null && payload.cogs !== '' && cogsIn == null) return json({ error: 'COGS non valido' }, 422);
    if (saleId) {
      const { data: ex } = await sb.from('qromo_sales').select('id').eq('sale_id', saleId).limit(1);
      if (ex && ex.length) return json({ ok: true, skipped: true, sale_id: saleId });
    }
    const dt = payload.data != null && payload.data !== '' ? isoDate(payload.data) : today;
    if (dt == null) return json({ error: 'data non valida: atteso YYYY-MM-DD' }, 422);
    const ymQ = ymFromIso(dt);
    const row = {
      sale_id: saleId, order_id: (payload.order_id as string) ?? null, data: dt,
      year: ymQ.year, month: ymQ.month,
      nome: (payload.nome as string) ?? null, cognome: (payload.cognome as string) ?? null,
      codice, item: (payload.item as string) ?? null, variant: (payload.variant as string) ?? null,
      quantita: qty, payment_method: (payload.payment_method as string) ?? null,
      prezzo,
      cogs: cogsIn,
      resolver_status: (payload.resolver_status as string) ?? 'forwarded',
      source: 'qromo-forward', note: (payload.note as string) ?? null,
    };
    // #7 (audit 09-07): risolvi il prodotto per codice_norm. Se NON esiste (e non e' un non-prodotto
    // tipo Gift Card), la vendita e' ORFANA (ricavo sì, stock no, COGS nullo): marcala 'unresolved'
    // cosi' entra nel detector qromo_orphan/ce_qromo_unresolved (banner Home) e nella lista "Correggi
    // vendita", invece di passare liscia. Se esiste, fallback COGS dal listino (il forwarder non sempre
    // lo manda; trovato dalla ce-guard 03-07: 5 vendite di luglio senza COGS).
    if (codice) {
      const cn = codice.toUpperCase().replace(/\s+/g, '_');
      // 2026-09-13 (sweep incidente doppioni): lettura fallita = vendita corretta marcata 'unresolved' senza COGS;
      // il forwarder dedupa su sale_id (indice qromo_sales_live_saleid_uq), quindi il replay dopo il 502 e' sicuro
      const { data: pr, error: pre } = await retryOnce(() => sb.from('products').select('cogs').eq('codice_norm', cn).maybeSingle());
      if (pre) return json({ error: `lettura prodotto fallita (${pre.message}): vendita NON registrata, riprova` }, 502);
      if (pr) {
        if (row.cogs == null && pr.cogs != null) row.cogs = Number(pr.cogs);
      } else if (payload.resolver_status == null) {
        const { data: npc, error: npe } = await retryOnce(() => sb.from('non_product_codici').select('codice'));
        if (npe) return json({ error: `lettura non_product_codici fallita (${npe.message}): vendita NON registrata, riprova` }, 502);
        const isNonProd = (npc || []).some((n: { codice: string }) => String(n.codice).toUpperCase().replace(/\s+/g, '_') === cn);
        if (!isNonProd) row.resolver_status = 'unresolved';
      }
    }
    // #1 (audit 09-07): come return/sale_correct, blocca una vendita datata in un mese gia' chiuso
    // (ce_snapshots) senza force -> un forward tardivo altrimenti droga un CE congelato in silenzio.
    // La dedup su sale_id resta sopra, quindi un replay legittimo non prende il 409.
    if (!force && await closedMonth(row.year, row.month)) return closedErr(row.year, row.month);
    const { data, error } = await sb.from('qromo_sales').insert(row).select().single();
    if (error) return json({ error: error.message }, 400);
    await logp('qromo_sales', String(data.id), 'qromo_sale', { sale_id: saleId, codice, qty, resolver_status: row.resolver_status });
    return json({ ok: true, id: data.id, resolver_status: row.resolver_status });
  }

  // --- COUNT: a physical count is applied as a stock rectification (Approccio 1) ---
  // The count row stays the audit log; if it differs from the live giacenza we write an
  // adjustment of exactly (contati - giacenza_live), so v_inventory shows == contati.
  if (action === 'count') {
    const codice = String(payload.codice || '');
    // A5 (audit gate 14-09): Number(null)/''/[]  valeva 0 e la guardia respingeva solo NaN e negativi, quindi
    // contati:'' azzerava lo stock del codice (delta = -giacenza) e l'autopush lo portava a 0 sul sito. num()
    // accetta solo un intero >= 0.
    const contati = num(payload.contati, { integer: true, min: 0 });
    if (!codice || !noSpaces(codice)) return json({ error: 'CODICE mancante o con spazi' }, 422);
    if (contati == null) return json({ error: 'pezzi contati non validi (intero >= 0)' }, 422);
    const dt = payload.data_conta != null && payload.data_conta !== '' ? isoDate(payload.data_conta) : today;
    if (dt == null) return json({ error: 'data non valida: atteso YYYY-MM-DD' }, 422);
    // fix h (31-07): una conta retrodatata in un mese chiuso scrive un aggiustamento in quel mese
    if (!force && await closedDate(dt)) return closedErr(dt.slice(0, 4), dt.slice(5, 7));
    // recompute the delta SERVER-SIDE against the live giacenza (which already includes prior
    // adjustments) — never trust the client snapshot, so re-counts converge instead of stacking.
    // NB: a failed read MUST abort, otherwise giacLive would silently fall back to 0 for an
    // existing product and write a bogus full-stock adjustment. null-with-no-error = genuinely
    // new product (baseline 0). No per-codice lock: assumes counts of the same SKU aren't truly
    // concurrent (single shop + UI busy-guard); a later re-count self-heals any double-apply.
    const { data: invRow, error: re } = await sb.from('v_inventory').select('giacenza_attuale, in_conto_vendita').eq('codice', codice).maybeSingle();
    if (re) return json({ error: 'lettura giacenza fallita: ' + re.message }, 400);
    // #6 (audit 09-07): la conta e' "a scaffale" (pezzi fisicamente in negozio). I pezzi fuori in
    // conto-vendita NON sono a scaffale: si confronta contro (giacenza - conto_vendita), cosi' il
    // totale torna contati + conto_vendita. Senza, contando col conto-vendita attivo si
    // scomputerebbero come persi i pezzi dai rivenditori. (Oggi in_conto_vendita=0 ovunque: no-op.)
    const inConto = Number(invRow?.in_conto_vendita ?? 0);
    const giacLive = Number(invRow?.giacenza_attuale ?? 0) - inConto;
    const delta = contati - giacLive;
    const { data: cnt, error: ce } = await sb.from('counts').insert({
      codice, modello: (payload.modello as string) ?? null, variante: (payload.variante as string) ?? null,
      contati, giac_snapshot: giacLive, delta, data_conta: dt,
      nota: (payload.nota as string) ?? null, stato: delta === 0 ? 'combacia' : 'applicata',
      source: 'app', chi: chi || null,
    }).select().single();
    if (ce) return json({ error: ce.message }, 400);
    let adjustment_id: string | null = null;
    if (delta !== 0) {
      const { data: a, error: ae } = await sb.from('stock_adjustments').insert({
        codice, qty_delta: delta, motivo: 'conta', count_id: cnt.id, data: dt, chi: chi || null, source: 'app',
      }).select('id').single();
      if (ae) return json({ error: ae.message }, 400);
      adjustment_id = a.id;
    }
    await logp('counts', String(cnt.id), 'count_apply', { codice, contati, giac_prima: giacLive, delta, adjustment_id });
    return json({ ok: true, id: cnt.id, contati, giac_prima: giacLive, delta, giac_dopo: contati, adjustment_id });
  }

  // --- PAILLETTES (v29, migr 0164): la gamification del Villaggio ---
  // I punti non si scrivono: il client li calcola da v_villaggio_eventi. Qui entrano solo gli eventi che il database
  // non registra gia' (la presenza, la conta completa del mese e la verifica col fornitore). Semplice per scelta di Dan
  // (16-10): niente compare-and-set sulle date (le tocca solo Ginni) e niente op_id (i tetti dei punti rendono innocuo
  // un doppio invio).
  if (action === 'villaggio_presenza' || action === 'villaggio_conta_completa' || action === 'fornitore_verifica') {
    // Regola 20 a: un flag non leggibile non e' "acceso", ci si ferma
    const { data: flags, error: fe } = await retryOnce(() => sb.from('app_flags').select('key, value')
      .in('key', ['villaggio_paillettes_enabled', 'villaggio_paillettes_chi']));
    if (fe) return json({ error: `impostazioni Paillettes non leggibili (${fe.message}): niente salvato, riprova` }, 503);
    const flag = (k: string) => (flags ?? []).find((f: { key: string; value: string | null }) => f.key === k)?.value ?? null;
    if (flag('villaggio_paillettes_enabled') !== 'true') return json({ error: 'paillettes spente' }, 409);

    if (action === 'villaggio_presenza') {
      // solo Ginni gioca: per gli altri la presenza non si scrive e non e' un errore
      if (!chi || chi !== flag('villaggio_paillettes_chi')) return json({ ok: true, nuova: false, ignorata: true });
      // la PK (chi, giorno) rende la presenza idempotente: un secondo invio dello stesso giorno non torna righe
      const { data: ins, error: pe } = await sb.from('vil_presenze')
        .upsert({ chi, giorno: today }, { onConflict: 'chi,giorno', ignoreDuplicates: true }).select('giorno');
      if (pe) return json({ error: pe.message }, 400);
      return json({ ok: true, nuova: (ins ?? []).length > 0 });
    }

    if (action === 'villaggio_conta_completa') {
      const codici = num(payload.codici, { integer: true, min: 0 });
      if (codici == null) return json({ error: 'codici contati non validi (intero >= 0)' }, 422);
      if (!chi || chi !== flag('villaggio_paillettes_chi')) return json({ ok: true, nuova: false, ignorata: true });
      // una al mese: la PK (chi, mese) tiene la prima del mese, un secondo invio non torna righe e non cambia i codici
      const { data: ins, error: ke } = await sb.from('vil_conte_complete')
        .upsert({ chi, mese: today.slice(0, 7), codici }, { onConflict: 'chi,mese', ignoreDuplicates: true }).select('mese');
      if (ke) return json({ error: ke.message }, 400);
      return json({ ok: true, nuova: (ins ?? []).length > 0 });
    }

    const fornitore = String(payload.fornitore ?? '').trim();
    const righeIn = Array.isArray(payload.righe) ? (payload.righe as Record<string, unknown>[]) : [];
    if (!fornitore) return json({ error: 'fornitore mancante' }, 422);
    if (!righeIn.length) return json({ error: 'nessuna riga da verificare' }, 422);
    // vil_verifiche.chi e' NOT NULL: chi scrive la verifica deve essere noto prima di toccare le date
    if (!chi) return json({ error: 'chi mancante: scegli chi sei prima di salvare la verifica' }, 422);
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const chieste = new Map<string, { confermata: boolean; data: string | null; chiudi: boolean }>();
    for (const r of righeIn) {
      const vuota = r?.data_consegna == null || r.data_consegna === '';
      const data = vuota ? null : isoDate(r.data_consegna);
      if (!vuota && data == null) return json({ error: `data di consegna non valida (${String(r.data_consegna)}): atteso YYYY-MM-DD` }, 422);
      // un id che non e' un uuid farebbe fallire la lettura intera: e' un id sconosciuto, si ignora come gli altri.
      // In minuscolo: Postgres risponde gli uuid in minuscolo, e la mappa si rilegge con l'id che torna dalla lettura
      const id = String(r?.id ?? '').trim().toLowerCase();
      if (UUID.test(id)) chieste.set(id, { confermata: r.confermata === true, data, chiudi: r.chiudi === true });
    }
    // le righe che non tornano (altro fornitore, id sconosciuto) o gia' chiuse (tutto arrivato) si ignorano: si verifica
    // solo cio' che il laboratorio sta ancora lavorando. Se non ne resta nessuna non c'e' verifica.
    const { data: lette, error: le } = chieste.size
      ? await retryOnce(() => sb.from('supplier_orders').select('id, codice, data_consegna, qty_ordered, qty_arrived, wip').in('id', [...chieste.keys()]).eq('fornitore', fornitore))
      : { data: [], error: null };
    if (le) return json({ error: `righe di ${fornitore} non leggibili (${le.message}): niente salvato, riprova` }, 503);
    type Letta = { id: string; codice: string | null; data_consegna: string | null; qty_ordered: number | string | null; qty_arrived: number | string | null; wip: boolean | null };
    const aperte = ((lette ?? []) as Letta[]).filter((r) => r.wip === true || (num(r.qty_arrived) ?? 0) < (num(r.qty_ordered) ?? 0));
    if (!aperte.length) return json({ error: `nessuna delle righe inviate e' una riga aperta di ${fornitore}: verifica non salvata` }, 422);

    const righe: Record<string, unknown>[] = [];
    let cambiate = 0, chiuse = 0;
    for (const r of aperte) {
      const ch = chieste.get(String(r.id))!;
      const prima = r.data_consegna ?? null;
      if (ch.chiudi) {
        // v30, "non arriva piu'": ordinato = arrivato e wip spento, cosi' v_ordini_arrivo la da' completa (non wip e
        // arrivati >= ordinati) e il riordino non la conta piu' in arrivo; una WIP senza arrivi si chiude a 0. Nessun effetto
        // su CE e giacenze: i purchases nascono solo dagli arrivi. La data resta quella che era: una riga chiusa non prende
        // anche una data (ne' i punti di una data aggiunta), e chiudere vale quanto spostare una data.
        const arrivati = num(r.qty_arrived) ?? 0;
        const { error: xe } = await sb.from('supplier_orders').update({ qty_ordered: arrivati, wip: false }).eq('id', r.id);
        if (xe) return json({ error: `riga ${r.codice ?? r.id} non chiusa (${xe.message}): ${cambiate} date cambiate e ${chiuse} righe chiuse prima di questa, verifica non registrata, riprova` }, 400);
        await logp('supplier_orders', String(r.id), 'order_close', { codice: r.codice, fornitore, qty_ordered: arrivati, qty_arrived: arrivati, wip: false }, { qty_ordered: num(r.qty_ordered), wip: r.wip === true });
        chiuse++;
        righe.push({ id: r.id, codice: r.codice, confermata: ch.confermata, data_prima: prima, data_dopo: prima, chiusa: true });
        continue;
      }
      // la verifica mette o corregge una data, non la toglie: una data vuota su una riga che ce l'ha si ignora
      const dopo = ch.data ?? prima;
      if (prima !== dopo) {
        const { error: ue } = await sb.from('supplier_orders').update({ data_consegna: dopo }).eq('id', r.id);
        if (ue) return json({ error: `data di ${r.codice ?? r.id} non salvata (${ue.message}): ${cambiate} date gia' cambiate, verifica non registrata, riprova` }, 400);
        await logp('supplier_orders', String(r.id), 'order_date', { codice: r.codice, fornitore, data_consegna: dopo }, { data_consegna: prima });
        cambiate++;
      }
      righe.push({ id: r.id, codice: r.codice, confermata: ch.confermata, data_prima: prima, data_dopo: dopo });
    }
    const nota = typeof payload.nota === 'string' && payload.nota.trim() ? payload.nota.trim().slice(0, 1000) : null;
    const { data: chk, error: ce } = await sb.from('vil_verifiche')
      .insert({ giorno: today, fornitore, chi, righe, nota }).select('id').single();
    if (ce) return json({ error: `verifica non registrata (${ce.message}); date cambiate: ${cambiate}, righe chiuse: ${chiuse}`, date_cambiate: cambiate, righe_chiuse: chiuse }, 400);
    return json({ ok: true, check_id: chk.id, date_cambiate: cambiate, righe_chiuse: chiuse });
  }

  // v21: l'insert generico 'order' bypassava derivazione e anti-doppione (codice testo libero,
  // nessuno stub). Nel client web e' dead code (OrderForm non e' montato): disabilitato, si passa
  // da order_multi anche per una riga sola.
  if (action === 'order') return json({ error: "azione 'order' disabilitata: usa order_multi (il CODICE lo deriva/risolve il server)" }, 400);

  // v32 (2026-12-07, migr 0224): modulo storico. Caricamento UNA TANTUM di cio' che l'app non ha mai avuto: le clienti
  // del vecchio store (email SOLO in hash) e il CE consuntivo per mese fino al 2025. dry_run e' il DEFAULT (Regola
  // Ferrea 2: prima l'anteprima, poi si scrive con dry_run:false esplicito); tutto o niente (una riga respinta respinge
  // il carico, prima di qualunque scrittura); upsert sulla chiave naturale (Regola 20: un secondo invio non duplica).
  // change_log: per i clienti SOLO conteggi e firma del carico, mai gli hash (change_log e' leggibile da anon); per il
  // CE le righe scritte e, in before, i valori che c'erano.
  if (action === 'clienti_storico_load' || action === 'ce_storico_load') {
    const clienti = action === 'clienti_storico_load';
    const tabella = clienti ? 'clienti_storico' : 'ce_storico';
    const dryRaw = payload.dry_run;
    const dryRun = !(dryRaw === false || dryRaw === 'false');
    if (!chi) return json({ error: 'chi mancante: un caricamento storico deve avere un nome' }, 422);
    const fonte = typeof payload.fonte === 'string' ? payload.fonte.trim() : '';
    if (fonte.length < 3 || fonte.length > 200) return json({ error: 'fonte mancante: 3-200 caratteri (file e data)' }, 422);
    const MAX = clienti ? 5000 : 1000;
    const righeIn = Array.isArray(payload.righe) ? payload.righe : null;
    if (!righeIn || righeIn.length === 0) return json({ error: 'righe mancanti' }, 422);
    if (righeIn.length > MAX) return json({ error: `troppe righe: ${righeIn.length} (massimo ${MAX} per chiamata)` }, 422);
    const chiave = (p: Record<string, unknown>) => (clienti ? String(p.email_hash) : `${p.year}-${p.month}-${p.voce}`);
    const respinte: { i: number; motivo: string }[] = [];
    const pulite: Record<string, unknown>[] = [];
    const chiavi = new Set<string>();
    righeIn.forEach((r: unknown, i: number) => {
      const v = clienti ? validaClienteStorico(r) : validaCeStorico(r);
      if ('motivo' in v) { respinte.push({ i, motivo: v.motivo }); return; }
      const riga = v.riga as Record<string, unknown>;
      const k = chiave(riga);
      if (chiavi.has(k)) { respinte.push({ i, motivo: 'riga doppia nel carico (stessa chiave di una riga precedente)' }); return; }
      chiavi.add(k);
      pulite.push(riga);
    });
    if (respinte.length) {
      return json({ error: `${respinte.length} righe respinte su ${righeIn.length}: il carico non e' stato scritto`, dry_run: dryRun, respinte: respinte.slice(0, 50) }, 422);
    }
    // righe gia' presenti (diventano aggiornamenti): letture a pezzi sulle sole chiavi del carico, mai la tabella
    // intera (Regola 20 b); una lettura fallita ferma tutto (a); una lettura si ritenta una volta (d)
    const esistenti = new Map<string, Record<string, unknown>>();
    if (clienti) {
      // 100 chiavi per lettura: 100 hash da 64 caratteri stanno sotto gli 8 KB di URL dei proxy (Gate 2 C11)
      const hs = pulite.map((p) => String(p.email_hash));
      for (let i = 0; i < hs.length; i += 100) {
        const { data, error } = await retryOnce(() => sb.from('clienti_storico').select('email_hash').in('email_hash', hs.slice(i, i + 100)));
        if (error) return json({ error: `lettura di clienti_storico fallita: ${error.message}`, guard_unavailable: true }, 503);
        for (const d of data ?? []) esistenti.set(String(d.email_hash), d);
      }
    } else {
      const anni = [...new Set(pulite.map((p) => Number(p.year)))];
      for (const anno of anni) {
        // un anno ha al massimo 12 x 25 = 300 righe: sotto il tetto di 1.000 di PostgREST, e lo si verifica
        const { data, error } = await retryOnce(() => sb.from('ce_storico').select('year, month, voce, importo, fonte, chi, caricato_at').eq('year', anno).range(0, 999));
        if (error) return json({ error: `lettura di ce_storico fallita: ${error.message}`, guard_unavailable: true }, 503);
        if ((data ?? []).length > 300) return json({ error: `ce_storico ha ${(data ?? []).length} righe per il ${anno}: piu' di 12 mesi x 25 voci, lettura non affidabile` }, 503);
        for (const d of data ?? []) esistenti.set(chiave(d), d);
      }
    }
    const aggiornate = [...chiavi].filter((k) => esistenti.has(k)).length;
    // l'upsert non cancella: righe gia' in tabella che il carico non contiene restano (un file corretto che toglie una
    // cliente la lascia). Si dichiarano nell'anteprima (Gate 2 C2); per i clienti col conteggio head:true della tabella.
    let assenti = 0;
    if (clienti) {
      const { count, error } = await retryOnce(() => sb.from('clienti_storico').select('email_hash', { count: 'exact', head: true }));
      if (error || count == null) return json({ error: `conteggio di clienti_storico fallito: ${error?.message ?? 'nessun conteggio'}`, guard_unavailable: true }, 503);
      assenti = count - aggiornate;
    } else {
      assenti = [...esistenti.keys()].filter((k) => !chiavi.has(k)).length;
    }
    const firma = (await sha256hex(JSON.stringify(pulite))).slice(0, 16);
    const riepilogo: Record<string, unknown> = { tabella, righe: pulite.length, nuove: pulite.length - aggiornate, aggiornate, gia_in_tabella_non_nel_carico: assenti, fonte, firma };
    if (clienti) {
      riepilogo.ordini = pulite.reduce((s, p) => s + Number(p.n_ordini), 0);
      riepilogo.ordini_validi = pulite.reduce((s, p) => s + Number(p.n_ordini_validi), 0);
      riepilogo.lordo = Math.round(pulite.reduce((s, p) => s + Number(p.lordo), 0) * 100) / 100;
      riepilogo.clienti_con_2_ordini = pulite.filter((p) => Number(p.n_ordini) >= 2).length;
      riepilogo.dal = pulite.map((p) => String(p.primo_ordine)).sort()[0];
      riepilogo.al = pulite.map((p) => String(p.ultimo_ordine)).sort().slice(-1)[0];
    } else {
      // anteprima leggibile: per anno e voce il totale dell'anno e quanti mesi ci sono
      const per: Record<string, Record<string, { totale: number; mesi: number }>> = {};
      for (const p of pulite) {
        const a = String(p.year), vo = String(p.voce);
        per[a] ??= {};
        per[a][vo] ??= { totale: 0, mesi: 0 };
        per[a][vo].totale = Math.round((per[a][vo].totale + Number(p.importo)) * 100) / 100;
        per[a][vo].mesi += 1;
      }
      riepilogo.per_anno = per;
    }
    if (dryRun) return json({ ok: true, dry_run: true, ...riepilogo });

    // UN solo upsert per tutto il carico (al massimo 5.000 righe, circa 1 MB): un'istruzione sola, quindi tutto o niente
    // anche in scrittura (Gate 2 C1: a pezzi un errore a meta' lasciava dentro una parte del carico).
    const ora = new Date().toISOString();
    const tutte = pulite.map((p) => ({ ...p, fonte, chi, caricato_at: ora }));
    const { error: errUp } = await sb.from(tabella).upsert(tutte, { onConflict: clienti ? 'email_hash' : 'year,month,voce' });
    if (errUp) {
      await logp(tabella, `load:${firma}`, `${action}_fallito`, { ...riepilogo, errore: errUp.message });
      return json({ error: `scrittura fallita, niente scritto: ${errUp.message} (ripetere lo stesso carico e' sicuro: upsert)` }, 500);
    }
    const scritte = tutte.length;
    const prima = clienti ? undefined : { righe: [...esistenti.values()].filter((d) => chiavi.has(chiave(d))) };
    const dopo = clienti ? riepilogo : { ...riepilogo, righe: pulite };
    const { error: errLog } = await logp(tabella, `load:${firma}`, action, dopo, prima);
    return json({ ok: true, dry_run: false, ...riepilogo, scritte, audit: errLog ? `change_log non scritto: ${errLog.message}` : 'change_log ok' });
  }

  // --- generic insert (purchase/gift/b2b/product) ---
  const table = TABLES[action];
  if (!table) return json({ error: 'azione sconosciuta: ' + action }, 400);

  const errs = validate(action, payload);
  if (errs.length) return json({ error: errs.join(' · '), validation: errs }, 422);

  // B9 (audit gate 14-09): non si spargono chiavi arbitrarie del client su colonne di audit/derivate. Si parte da un
  // oggetto pulito (id/created_at/source/chi/codice_norm/verificato/year/month/cogs li mette il server) e ogni azione
  // aggiunge i suoi campi controllati.
  const p = payload as Record<string, unknown>;
  const STRIP = new Set(['id', 'created_at', 'source', 'chi', 'codice_norm', 'verificato', 'year', 'month', 'cogs']);
  const row: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) if (!STRIP.has(k)) row[k] = v;
  row.source = 'app'; row.chi = chi || null;
  let logExtra: Record<string, unknown> = {};

  if (action === 'purchase') {
    const dt = isoDate(p.data);
    if (dt == null) return json({ error: 'data non valida: atteso YYYY-MM-DD' }, 422);
    if (!force && await closedDate(dt)) return closedErr(dt.slice(0, 4), dt.slice(5, 7));
    row.data = dt;
    row.quantita = num(p.quantita, { integer: true, min: 1 });
    row.costo_unitario = p.costo_unitario != null && p.costo_unitario !== '' ? num(p.costo_unitario, { min: 0 }) : null;
  } else if (action === 'gift' || action === 'b2b') {
    // A2/B9 (audit gate 14-09): il server IGNORA year/month del client (li derivava il client dal fuso) e li ricava
    // dalla data ISO. Il COGS lo mette il server dal listino: prima gift/vendite manuali e B2B dall'app entravano con
    // cogs NULL e il CE li contava a costo 0. row.cogs e' il TOTALE di riga (SCHEMA.md sez. 3: le viste sommano
    // gifts_offline.cogs / b2b_movements.cogs senza moltiplicare per la quantita').
    const qtyG = num(p.quantita, { integer: true, min: 1 })!;
    const dtG = p.data != null && p.data !== '' ? isoDate(p.data) : today;
    if (dtG == null) return json({ error: 'data non valida: atteso YYYY-MM-DD' }, 422);
    const ymG = ymFromIso(dtG);
    row.data = dtG; row.year = ymG.year; row.month = ymG.month; row.quantita = qtyG;
    let cogsUnit: number | null = null;
    let cogsDaCatalogo = false;
    if (p.cogs != null && p.cogs !== '') {
      cogsUnit = num(p.cogs, { min: 0 });
      if (cogsUnit == null) return json({ error: 'COGS non valido' }, 422);
    } else {
      const { data: pr, error: pre } = await retryOnce(() => sb.from('products').select('cogs').eq('codice_norm', cnorm(p.codice)).maybeSingle());
      if (pre) return json({ error: `lettura costo prodotto fallita (${pre.message}): non registrato, riprova` }, 502);
      cogsUnit = pr?.cogs != null ? Number(pr.cogs) : null;
      cogsDaCatalogo = true;
    }
    if (cogsUnit == null || !(cogsUnit > 0)) return json({ error: `Prodotto ${p.codice} senza COGS a catalogo: completa l'anagrafica (Verifica prodotto) prima di registrare, oppure passa un cogs esplicito.`, needs_cogs: true }, 422);
    row.cogs = Math.round(cogsUnit * qtyG * 100) / 100;
    logExtra = { cogs_unitario: cogsUnit, cogs_da_catalogo: cogsDaCatalogo };
    if (action === 'b2b') {
      if (p.prezzo_retail != null && p.prezzo_retail !== '') row.prezzo_retail = num(p.prezzo_retail, { min: 0 });
      if (String(p.tipo_movimento) === 'venduto') row.perc_negozio = num(p.perc_negozio, { min: 0, max: 1 });
    } else {
      row.kind = giftKind(p.kind);
      if (p.prezzo != null && p.prezzo !== '') row.prezzo = num(p.prezzo, { min: 0 });
    }
    if (!force && await closedMonth(ymG.year, ymG.month)) return closedErr(ymG.year, ymG.month);
  } else if (action === 'product') {
    // B43 (audit gate 14-09): il CODICE lo deriva il server col tok v2 (come order_multi), non il client: due punti
    // d'ingresso col vecchio tokenizer davano due codici per lo stesso Modello+Variante. item/model e variant
    // obbligatori (validate), in MAIUSCOLO; il codice del client, se diverso, e' ignorato e tracciato in change_log.
    const item = String(p.item ?? p.model ?? '').trim().toUpperCase();
    const variant = String(p.variant ?? '').trim().toUpperCase();
    const derived = `${tok(item)}_${tok(variant)}`;
    if (!derived || /^_|_$/.test(derived)) return json({ error: 'Modello/Variante non validi per derivare il CODICE' }, 422);
    if (p.codice != null && cnorm(p.codice) !== derived) logExtra = { codice_client: p.codice };
    row.codice = derived; row.item = item; row.model = item; row.variant = variant; row.verificato = false;
    if (p.retail_price != null && p.retail_price !== '') row.retail_price = num(p.retail_price, { min: 0, nonZero: true });
    if (p.cogs != null && p.cogs !== '') row.cogs = num(p.cogs, { min: 0, nonZero: true });
  }

  const { data, error } = await sb.from(table).insert(row).select().single();
  if (error) return json({ error: error.message }, 400);

  await logp(table, String(data.id), 'insert', { ...data, ...logExtra });
  return json({ ok: true, id: data.id, row: data });
}
