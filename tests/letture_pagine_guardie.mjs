// tests/letture_pagine_guardie.mjs: le letture che passano 1.000 righe si leggono a pagine (07-12-2026, CASI_APERTI n.66 b)
//   node tests/letture_pagine_guardie.mjs   (Node 24 strippa i tipi TS all'import)
//
// PostgREST restituisce al massimo 1.000 righe SENZA errore (Regola Ferrea 20 b). Al 07-12 v_clienti_rfm aveva 1.217
// righe e la pagina Clienti, i conteggi dei segmenti e l'export CSV per Klaviyo si fermavano a 1.000 in silenzio;
// v_margine_ordine del 2026 ne aveva 1.314 e Margini (e la card degli sconti del Report) perdeva i 314 ordini piu'
// vecchi. Qui: (1) l'helper puro leggiTutto di web/src/lib/helpers.ts provato contro un PostgREST finto in memoria
// (pagine, errore di una pagina, db-max-rows piu' basso, riga che scivola fra due pagine, server che ignora l'offset);
// (2) sul sorgente, che ogni lettura delle viste in PAGINATE in web/src porti il suo range dentro leggiTutto, con
// l'ordine stabile e la chiave giusta; (3) un'autoprova: il controllo (2) applicato alla lettura vecchia diventa rosso.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { leggiTutto, PAGINA_LETTURA } from '../web/src/lib/helpers.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(ROOT + p, 'utf8').replace(/\r\n/g, '\n');
let ok = 0, ko = 0;
const t = (n, c, extra = '') => { if (c) { ok++; console.log('  ok  ' + n); } else { ko++; console.log('  KO  ' + n + (extra ? '  <- ' + String(extra).slice(0, 200) : '')); } };

// ---------------------------------------------------------------- (1) leggiTutto contro un PostgREST finto
const righe = (n, pref = 'c') => Array.from({ length: n }, (_, i) => ({ k: `${pref}${String(i).padStart(5, '0')}` }));
// server finto: applica range(from, to) come PostgREST, con un tetto per risposta (db-max-rows) e un registro delle richieste
function server(dati, { maxRows = 1000, erroreAlla = -1, ignoraOffset = false, primaDi = null } = {}) {
  const richieste = [];
  const pagina = (from, to) => {
    const n = richieste.length;
    richieste.push([from, to]);
    if (primaDi) primaDi(n, dati);
    if (n === erroreAlla) return Promise.resolve({ data: null, error: { message: 'canceling statement due to statement timeout' } });
    const da = ignoraOffset ? 0 : from;
    const quante = Math.min(to - from + 1, maxRows);
    return Promise.resolve({ data: dati.slice(da, da + quante), error: null });
  };
  return { pagina, richieste };
}
const chiave = (r) => r.k;
const unici = (xs) => new Set(xs.map(chiave)).size === xs.length;

console.log('\n== leggiTutto: pagine, fine, errori ==');
t('la pagina e\' da 1.000 righe (il tetto di PostgREST)', PAGINA_LETTURA === 1000);
{
  const dati = righe(1217), s = server(dati);
  const out = await leggiTutto(s.pagina, chiave);
  t('1.217 righe (v_clienti_rfm al 07-12): le legge tutte, nell\'ordine del server', out.length === 1217 && out.every((r, i) => r.k === dati[i].k));
  t('tre richieste: 0-999, 1000-1999, poi quella vuota da 1217 che chiude', JSON.stringify(s.richieste) === JSON.stringify([[0, 999], [1000, 1999], [1217, 2216]]), JSON.stringify(s.richieste));
}
{
  const s = server(righe(1000));
  const out = await leggiTutto(s.pagina, chiave);
  t('esattamente 1.000 righe: 1.000, e la seconda pagina (vuota) e\' chiesta', out.length === 1000 && s.richieste.length === 2);
}
{
  const s = server([]);
  const out = await leggiTutto(s.pagina, chiave);
  t('vista vuota: lista vuota con una richiesta sola', out.length === 0 && s.richieste.length === 1);
}
{
  const s = server(righe(2500));
  t('2.500 righe: tutte, uniche', await leggiTutto(s.pagina, chiave).then((o) => o.length === 2500 && unici(o)));
}
{
  // db-max-rows a 500: ogni pagina torna corta. Fermarsi sulla pagina corta (o avanzare di 1.000) perderebbe righe.
  const s = server(righe(1217), { maxRows: 500 });
  const out = await leggiTutto(s.pagina, chiave);
  t('db-max-rows a 500: legge lo stesso tutte le 1.217 righe (si ferma solo sulla pagina vuota)', out.length === 1217 && unici(out), `${out.length} righe`);
  t('e l\'offset avanza delle righe ricevute: 0, 500, 1000, 1217', JSON.stringify(s.richieste.map((r) => r[0])) === JSON.stringify([0, 500, 1000, 1217]), JSON.stringify(s.richieste));
}
{
  const s = server(righe(1217), { erroreAlla: 1 });
  let preso = null, out = null;
  try { out = await leggiTutto(s.pagina, chiave); } catch (e) { preso = e; }
  t('errore della seconda pagina: lancia col messaggio del server, niente lista a meta\'', out === null && preso instanceof Error && /statement timeout/.test(preso.message));
}
{
  const s = server(righe(1217), { erroreAlla: 0 });
  t('errore della prima pagina: lancia', await leggiTutto(s.pagina, chiave).then(() => false, () => true));
}
{
  // un ordine nuovo arriva in cima fra la prima e la seconda pagina: tutto scivola di uno, la riga 999 torna nella seconda
  const dati = righe(1217);
  const s = server(dati, { primaDi: (n, d) => { if (n === 1) d.unshift({ k: 'nuovo' }); } });
  const out = await leggiTutto(s.pagina, chiave);
  t('riga che scivola alla pagina dopo: letta una volta sola, nessuna persa', out.length === 1217 && unici(out) && righe(1217).every((r) => out.some((o) => o.k === r.k)), `${out.length} righe`);
}
{
  // limite noto (Gate 2 del 07-12, C1): una riga gia' letta che SPARISCE fra due pagine fa scivolare indietro la
  // successiva, che si perde. Il caso fissa il comportamento dichiarato nel commento di leggiTutto: se un giorno si passa
  // al keyset questa riga diventa rossa e va aggiornata insieme al commento.
  const dati = righe(1217);
  const s = server(dati, { primaDi: (n, d) => { if (n === 1) d.shift(); } });
  const out = await leggiTutto(s.pagina, chiave);
  t('limite noto: una riga gia\' letta che sparisce fra due pagine fa perdere la prima della pagina dopo (c01000)', out.length === 1216 && unici(out) && !out.some((o) => o.k === 'c01000'), `${out.length} righe`);
}
{
  // C2: chiave doppia dentro la stessa pagina = la vista non ha una chiave unica (v_margine_sku con un codice_norm doppio
  // in products). Prima della paginazione il doppione si vedeva; scartarlo in silenzio sarebbe peggio: lancia.
  const dati = [...righe(10), { k: 'c00003' }, ...righe(5, 'z')];
  const s = server(dati);
  let preso = null;
  try { await leggiTutto(s.pagina, chiave); } catch (e) { preso = e; }
  t('chiave doppia nella stessa pagina: lancia (non tiene una riga in silenzio)', preso instanceof Error && /chiave doppia nella stessa pagina \(c00003\)/.test(preso.message));
}
{
  const s = server(righe(1217), { ignoraOffset: true });
  let preso = null;
  try { await leggiTutto(s.pagina, chiave, 1000, 5); } catch (e) { preso = e; }
  t('server che ignora l\'offset: lancia dopo maxPagine invece di girare per sempre', preso instanceof Error && /5 pagine/.test(preso.message) && s.richieste.length === 5);
}
{
  const out = await leggiTutto(() => Promise.resolve({ data: null, error: null }), chiave);
  t('data null senza errore = pagina vuota', Array.isArray(out) && out.length === 0);
}

// ---------------------------------------------------------------- (2) sul sorgente: ogni lettura di queste viste e' a pagine
// vista -> frammento atteso (ordine stabile che finisce sulla chiave unica, range dentro leggiTutto, chiave per i doppioni)
const PAGINATE = {
  v_clienti_rfm: "leggiTutto<ClienteRfm>((from, to) => supabase.from('v_clienti_rfm').select('*').order('email').range(from, to), (r) => r.email);",
  v_clienti_coorti: "leggiTutto<Coorte>((from, to) => supabase.from('v_clienti_coorti').select('*').order('coorte').range(from, to), (r) => String(r.coorte));",
  v_margine_ordine: "leggiTutto<MargOrdine>((from, to) => supabase.from('v_margine_ordine').select('*').eq('year', anno)\n    .order('created_at_shop', { ascending: false }).order('order_id').range(from, to), (r) => String(r.order_id));",
  v_margine_sku: "leggiTutto<MargSku>((from, to) => supabase.from('v_margine_sku').select('*').eq('year', anno)\n    .order('month').order('codice_norm').order('canale').range(from, to), (r) => `${r.month}|${r.codice_norm}|${r.canale}`);",
};
// ogni `.from('<vista>')` nel testo, con qualunque virgoletta e spazi (Gate 2 del 07-12, C3): l'istruzione (fino al
// primo `;`) deve avere `.range(from, to)` ed essere dentro leggiTutto
function lettureSenzaPagine(src, vista) {
  const male = [];
  const ago = new RegExp(`\\.from\\(\\s*['"\`]${vista}['"\`]\\s*\\)`, 'g');
  for (const m of src.matchAll(ago)) {
    const i = m.index;
    const fine = src.indexOf(';', i);
    const istr = src.slice(i, fine < 0 ? undefined : fine);
    const prima = src.slice(Math.max(0, i - 160), i);
    if (!istr.includes('.range(from, to)') || !/leggiTutto<\w+>\(\(from, to\) => supabase$/.test(prima)) male.push(istr.split('\n')[0].slice(0, 140));
  }
  return male;
}
const fileWeb = [];
(function giro(dir) {
  for (const f of readdirSync(ROOT + dir)) {
    const p = `${dir}/${f}`;
    if (statSync(ROOT + p).isDirectory()) giro(p);
    else if (/\.(ts|tsx)$/.test(f)) fileWeb.push(p);
  }
})('web/src');

console.log('\n== sorgente: le letture delle viste lunghe sono a pagine ==');
const API = read('web/src/lib/api.ts');
for (const [vista, frammento] of Object.entries(PAGINATE)) {
  t(`${vista}: lettura a pagine con ordine stabile e chiave (api.ts)`, API.includes(frammento));
  const male = fileWeb.flatMap((p) => lettureSenzaPagine(read(p), vista).map((m) => `${p}: ${m}`));
  t(`${vista}: nessuna lettura senza range in web/src`, male.length === 0, male.join(' | '));
}
t('api.ts importa leggiTutto dal modulo puro', /^import \{ nowYear, (finestraMtd, )?leggiTutto \} from '\.\/helpers';$/m.test(API));
t('Clienti in ordine di spesa dopo la lettura (le pagine vanno per email)',
  API.includes(".sort((a, b) => b.monetary - a.monetary || (a.email < b.email ? -1 : a.email > b.email ? 1 : 0));"));

// ---------------------------------------------------------------- (3) autoprova: la lettura vecchia fa diventare rosso il controllo
console.log('\n== autoprova ==');
const VECCHIA = "  const { data, error } = await supabase.from('v_clienti_rfm').select('*').order('monetary', { ascending: false });\n";
t('la lettura del 07-12 (senza range) e\' segnalata', lettureSenzaPagine(VECCHIA, 'v_clienti_rfm').length === 1);
const apiVecchia = API.replace(PAGINATE.v_clienti_rfm, "await supabase.from('v_clienti_rfm').select('*').order('email');");
t('api.ts con la lettura di Clienti rimessa senza range: rosso', apiVecchia !== API && lettureSenzaPagine(apiVecchia, 'v_clienti_rfm').length === 1);
const apiLimit = API.replace(".order('order_id').range(from, to)", ".order('order_id').limit(5000)");
t('api.ts coi margini a limit invece che a pagine: rosso', apiLimit !== API && lettureSenzaPagine(apiLimit, 'v_margine_ordine').length === 1);
t('la lettura vecchia con le virgolette doppie e\' segnalata', lettureSenzaPagine(VECCHIA.replace("'v_clienti_rfm'", '"v_clienti_rfm"'), 'v_clienti_rfm').length === 1);
const fuoriHelper = "const { data } = await supabase.from('v_margine_sku').select('*').range(from, to);";
t('un range fuori da leggiTutto (una pagina sola) e\' segnalato', lettureSenzaPagine(fuoriHelper, 'v_margine_sku').length === 1);

console.log(`\n${ko === 0 ? 'OK' : 'KO'}: ${ok} ok, ${ko} ko`);
process.exit(ko === 0 ? 0 : 1);
