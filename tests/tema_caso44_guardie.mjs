// tests/tema_caso44_guardie.mjs — Tema A, decisioni del caso 44 (hub CASI_APERTI, 07-12-2026: Dan "decidi tu, default
// sensati") e chiusura dell'audit dello stesso giorno. La logica si prova sui blocchi PURE ritagliati dal sorgente
// (forma di Premia, check di Salute, totale di Ordini); il resto sono cinture sul sorgente.
//   node tests/tema_caso44_guardie.mjs
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(ROOT + p, 'utf8').replace(/\r\n/g, '\n');
let ok = 0, ko = 0;
const t = (n, c, extra = '') => { if (c) { ok++; console.log('  ok  ' + n); } else { ko++; console.log('  KO  ' + n + (extra ? '  <- ' + String(extra).slice(0, 200) : '')); } };
// blocco fra "// PURE:<nome> (inizio)" e "// PURE:<nome> (fine)", senza export, eseguito come JS
const pure = (src, nome, prima, torna) => {
  const a = src.indexOf(`// PURE:${nome} (inizio)`), b = src.indexOf(`// PURE:${nome} (fine)`);
  if (a < 0 || b < a) throw new Error(`blocco PURE:${nome} non trovato`);
  return new Function(stripTypeScriptTypes(prima + src.slice(a, b).replace(/^export /gm, '')) + `\nreturn ${torna};`)();
};
const errore = (f) => { try { f(); return ''; } catch (e) { return e.message; } };
const senzaCommenti = (s) => s.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

const API = read('web/src/lib/premiaApi.ts'), APP = read('web/src/App.tsx'), PRE = read('web/src/pages/Premia.tsx');

console.log('\n== (a) Premia con dati inattesi ==');
const controlla = pure(API, 'premia-forma', 'type PremiaDash = any;\n', 'controllaPremiaDash');
const riga = { k: 'loyalty_pool', severity: 'ok', label: 'x', day: '2026-12-07' };
const buona = () => ({ health: [riga], kpi_daily: [], pool: [], uplift: [], elementi: [], flags: {}, members: {}, visitatori: {}, second: {}, amica12: {}, vendite: {}, funnel: {} });
const b0 = buona();
t('1  risposta completa: passa e torna la stessa', controlla(b0) === b0);
t('2  senza health: errore che lo nomina (prima `[...d.health]` faceva cadere l\'app)', /manca health/.test(errore(() => controlla({ ...buona(), health: undefined }))));
t('3  health non lista, flags null, funnel assente: tutti nominati', (() => { const m = errore(() => controlla({ ...buona(), health: {}, flags: null, funnel: undefined })); return /health/.test(m) && /flags/.test(m) && /funnel/.test(m); })());
t('4  risposta vuota, null o lista: errore, non un crash', [null, '', undefined, [], 7].every((x) => /non leggibili/.test(errore(() => controlla(x)))));
t('5  una lista al posto di un oggetto non passa (typeof [] === "object")', /flags/.test(errore(() => controlla({ ...buona(), flags: [] }))) && /members/.test(errore(() => controlla({ ...buona(), members: [] }))));
t('6  una riga di health senza k, senza severity, con k non stringa o nulla non passa (la pagina le ordina per quei campi)', [[{ k: 'x' }], [{ severity: 'ok' }], [{ k: 1, severity: 'ok' }], [null]].every((hh) => /health \(righe\)/.test(errore(() => controlla({ ...buona(), health: hh })))));
t('7  health vuota passa il controllo (la RPC la da\' cosi\' senza righe recenti): e\' la pagina a non dire "Tutto in ordine"', errore(() => controlla({ ...buona(), health: [] })) === '');
t('8  pagina: senza righe di salute lo stato e\' "nessun controllo recente", pillola neutra',
  /const overall = !health\.length \? 'nd' :/.test(PRE) && /overall === 'nd' \? 'nessun controllo recente'/.test(PRE) && PRE.includes("(SEV_CLS[overall] ?? 'nd')")
  && /\.scr-premia \.ds-pill\.nd \{ background: var\(--surface-alt\); color: var\(--ink-muted\); \}/.test(read('web/src/styles/screens/premia.css')));
t('9  niente valori di default nel controllo (Regola 20a)', !/\?\? \[\]|\?\? \{\}/.test(API.slice(API.indexOf('// PURE:premia-forma (inizio)'), API.indexOf('// PURE:premia-forma (fine)'))));
t('10 fetchPremiaDashboard passa dal controllo', /return controllaPremiaDash\(data\);/.test(API));
t('11 App: Premia e Recensioni dentro un ErrorBoundary (rete per tutto il resto)',
  /<ErrorBoundary titolo="Premia" onBack=\{\(\) => go\('home'\)\}><Premia onBack/.test(APP) && /<ErrorBoundary titolo="Recensioni" onBack=\{\(\) => go\('home'\)\}><Premia onBack=\{\(\) => go\('home'\)\} soloModerazione/.test(APP));

console.log('\n== Salute: il numero grande e il check di ce-guard (audit 07-12) ==');
const LIB = read('web/src/lib/api.ts'), SAL = read('web/src/pages/Salute.tsx');
const H = pure(LIB, 'health-latest', 'type HealthRow = any;\n', '{ componiHealth, checkFermo, giorniDaLeggere, giornoPrima, contaHealth, CHIAVE_CE_GUARD }');
const h = (day, k, severity, n = 0) => ({ day, k, label: k, n, severity });
const ms = (iso) => Date.parse(iso);
const G = H.CHIAVE_CE_GUARD;
t('12 la chiave del giro e\' quella che scrive solo ce-guard (ce_drift_live la scrive anche v_health)', G === 'ce_guard_letture' && /add\('ce_guard_letture'/.test(read('supabase/functions/ce-guard/index.ts')));
t('13 senza un giro di ce-guard: nessun dato, nessuna riga, non "fermo"', (() => { const r = H.componiHealth(null, [h('2026-12-06', 'x', 'bad')], ms('2026-12-07T10:00:00Z')); return r.day === null && r.rows.length === 0 && r.fermo === false; })());
// 03:00 UTC del 7: ce-guard ha gia' girato oggi (00:30), v_health no (06:00): le righe di ieri di v_health devono restare
const ieri = [h('2026-12-06', G, 'ok'), h('2026-12-06', 'ce_cogs', 'ok'), h('2026-12-06', 'dup_codice', 'bad', 2), h('2026-12-06', 'lost_sales', 'warn', 1), h('2026-12-06', 'shopify_sync', 'ok')];
const oggiPresto = [h('2026-12-07', G, 'ok'), h('2026-12-07', 'ce_cogs', 'ok'), h('2026-12-07', 'shopify_sync', 'ok')];
t('14 di notte (ce-guard di oggi si\', v_health non ancora): restano le righe rosse e arancio di ieri, il giorno e\' oggi',
  (() => { const r = H.componiHealth('2026-12-07', [...oggiPresto, ...ieri], ms('2026-12-07T03:00:00Z')); const c = H.contaHealth(r.rows); return r.day === '2026-12-07' && !r.fermo && c.bad.length === 1 && c.bad[0].k === 'dup_codice' && c.warn.length === 1 && r.rows.length === 5; })());
t('15 la riga piu\' recente vince, chiave per chiave, qualunque sia l\'ordine d\'arrivo',
  (() => { const r = H.componiHealth('2026-12-07', [h('2026-12-07', 'shopify_sync', 'error', 1), ...ieri, ...oggiPresto.filter((x) => x.k !== 'shopify_sync')], ms('2026-12-07T03:00:00Z')); const a = r.rows.filter((x) => x.k === 'shopify_sync'); return a.length === 1 && a[0].severity === 'error'; })());
t('16 ordine: da sistemare (bad o error), poi avvisi, poi ok; le righe non portano il giorno',
  (() => { const r = H.componiHealth('2026-12-06', [h('2026-12-06', 'c', 'ok'), h('2026-12-06', 'b', 'warn'), h('2026-12-06', 'a', 'error')], ms('2026-12-06T12:00:00Z')).rows; return r.map((x) => x.k).join() === 'a,b,c' && !('day' in r[0]); })());
t('17 conteggi: `error` conta come da sistemare, una severity sconosciuta non conta come ok',
  (() => { const c = H.contaHealth([{ k: 'a', severity: 'error' }, { k: 'b', severity: 'bad' }, { k: 'c', severity: 'warn' }, { k: 'd', severity: 'ok' }, { k: 'e', severity: 'boh' }]); return c.bad.length === 2 && c.warn.length === 1 && c.ok.length === 1; })());
t('18 ce-guard fermo con v_health che scrive ce_drift_live oggi: il giorno resta quello dell\'ultimo giro vero, fermo = true, i suoi verdetti restano',
  (() => { const r = H.componiHealth('2026-12-05', [h('2026-12-05', G, 'ok'), h('2026-12-05', 'ce_shopify_reconcile', 'error', 1), h('2026-12-07', 'ce_drift_live', 'ok'), h('2026-12-07', 'dup_codice', 'ok')], ms('2026-12-07T09:00:00Z')); return r.day === '2026-12-05' && r.fermo === true && r.rows.some((x) => x.k === 'ce_shopify_reconcile' && x.severity === 'error'); })());
t('19 checkFermo: oggi no; ieri no fino alle 01:29 UTC e si\' dalle 01:30; l\'altro ieri si\'; nessun giorno no',
  !H.checkFermo('2026-12-07', ms('2026-12-07T23:59:00Z')) && !H.checkFermo('2026-12-06', ms('2026-12-07T01:29:00Z')) && H.checkFermo('2026-12-06', ms('2026-12-07T01:30:00Z'))
  && H.checkFermo('2026-12-05', ms('2026-12-07T00:05:00Z')) && !H.checkFermo(null, ms('2026-12-07T12:00:00Z')));
t('20 giorni da leggere: ultimo, quello prima e il giorno del giro (anche a cavallo di mese e anno)',
  H.giorniDaLeggere('2026-12-07', '2026-12-07').join() === '2026-12-07,2026-12-06' && H.giorniDaLeggere('2026-12-05', '2026-12-07').join() === '2026-12-07,2026-12-06,2026-12-05'
  && H.giorniDaLeggere('2026-12-07', null).join() === '2026-12-07,2026-12-06' && H.giornoPrima('2027-01-01') === '2026-12-31' && H.giornoPrima('2026-03-01') === '2026-02-28');
t('21 fetch: giro cercato con la chiave di ce-guard, righe lette sui giorni di giorniDaLeggere, ogni lettura fallita torna `errore`',
  /\.eq\('k', CHIAVE_CE_GUARD\)\.order\('day', \{ ascending: false \}\)\.limit\(1\)/.test(LIB) && !/\.like\('k', 'ce_%'\)/.test(LIB.slice(LIB.indexOf('export async function fetchHealthLatest')))
  && /\.in\('day', giorniDaLeggere\(giornoCheck, giornoUltimo\)\)/.test(LIB) && (LIB.match(/if \((check|ultimo)\.error\) return vuoto\(/g) || []).length === 2
  && /if \(error\) return vuoto\(error\.message\);\s*\n\s*return componiHealth\(giornoCheck, \(data \?\? \[\]\) as HealthRiga\[\], Date\.now\(\)\);/.test(LIB));
t('22 pagina: senza check "nessun check letto" o "check non leggibile"; con ce-guard fermo mai "Tutto in ordine"; numero, barra e legenda solo col check',
  /const overall = !health\.day \? 'nd' : bad\.length \? 'bad' : warn\.length \|\| health\.fermo \? 'warn' : 'ok';/.test(SAL)
  && /health\.errore \? 'check non leggibile' : !health\.day \? 'nessun check letto'/.test(SAL) && /health\.fermo \? 'check fermo' : 'Tutto in ordine'/.test(SAL)
  && /const \{ bad, warn, ok \} = contaHealth\(health\.rows\);/.test(SAL)
  && /\{health\.day && \(\s*<div className="sal-big"><span className="v">\{warn\.length \+ bad\.length\}<\/span>/.test(SAL) && /\{health\.day && <>\s*<div className="ds-hbar">/.test(SAL));
t('23 pagina: il check fermo si legge anche nella nota, in arancio on-dark; i KPI contano dalle stesse righe della card',
  /\{health\.fermo && <p className="note sal-fermo">/.test(SAL) && /\.scr-salute \.card\.hero \.note\.sal-fermo \{ color: var\(--warning-on-dark\); opacity: 1; \}/.test(read('web/src/styles/screens/salute.css'))
  && !/dan_health_|dan_ce_bad/.test(SAL) && /const ceBad = ceRows\.filter\(\(r\) => r\.severity === 'bad' \|\| r\.severity === 'error'\)\.length;/.test(SAL));

console.log('\n== Ordini: "Pezzi in arrivo" ==');
const ORD = read('web/src/pages/Ordini.tsx');
const totale = pure(ORD, 'ordini-totale', '', 'totaleInArrivo');
t('24 somma dei pezzi e dei fornitori', (() => { const r = totale([{ pezzi: 20, contate: 2, wip: 0 }, { pezzi: 4, contate: 1, wip: 1 }]); return r.pezzi === 24 && r.fornitori === 2 && r.contate === 3 && r.wip === 1; })());
t('25 solo righe a quantita\' da definire: contate = 0 (la card mostra "?", mai uno zero)', (() => { const r = totale([{ pezzi: 0, contate: 0, wip: 2 }]); return r.contate === 0 && r.wip === 2; })());
t('26 le righe wip stanno fuori dalla somma del fornitore; card e riga mostrano "?" senza righe contate',
  /const contate = aperte\.filter\(\(l\) => !l\.wip\);/.test(ORD) && /pezzi: contate\.reduce\(\(s, l\) => s \+ Number\(l\.mancano \|\| 0\), 0\)/.test(ORD)
  && ORD.includes("<div className=\"v\">{inArrivo.contate > 0 ? inArrivo.pezzi : '?'}</div>") && ORD.includes("{s.contate > 0 ? s.pezzi : '?'}<small> pz</small>")
  && /const inArrivo = useMemo\(\(\) => \{\s*const aperti = byForn\.filter\(\(s\) => s\.aperte > 0\);\s*return totaleInArrivo\(aperti\);/.test(ORD)
  && ORD.includes("{s.wip > 0 && <span className=\"r\">{s.wip} a quantità da definire</span>}"));
t('27 card scura solo con righe aperte; il totale e\' un hook prima di ogni return del componente',
  /\{inArrivo\.fornitori > 0 && \(\s*<div className="kpis">\s*<div className="ds-kpi hero">/.test(ORD)
  && (() => { const comp = ORD.slice(ORD.indexOf('export default function Ordini(')); const iHook = comp.indexOf('const inArrivo = useMemo'); return iHook > 0 && !/\n  if \([^\n]*\) return/.test(comp.slice(0, iHook)); })());

console.log('\n== le altre decisioni ==');
const INV = read('web/src/pages/Inventory.tsx');
t('28 Riordino: "venduti in 60 gg" e "gg di stock", via "venduti/60g" e "g stock"',
  INV.includes('{p.venduto_60d} venduti in 60 gg</span>') && INV.includes('~{p.giorni_stock} gg di stock</span>') && !INV.includes('venduti/60g') && !/\}g stock/.test(INV));
t('29 Notifiche: la pillola resta "permesso negato"', read('web/src/pages/Notifiche.tsx').includes('<span className="ds-pill warn">permesso negato</span>'));
const AS = read('web/src/pages/Assistenza.tsx'), ASCSS = read('web/src/styles/screens/assistenza.css');
t('30 thread: entro/fuori la finestra e\' la card scura, pillola piena a parole, niente emoji',
  /className=\{`cs-verdict hero \$\{caso\.reso\.verdetto === 'entro' \? 'cs-v-ok' : 'cs-v-no'\}`\}/.test(AS)
  && AS.includes('`entro i ${caso.reso.finestra} giorni`') && AS.includes('`fuori dai ${caso.reso.finestra} giorni`') && !AS.includes('ENTRO i {caso') && !AS.includes('FUORI dai {caso'));
t('31 thread: con un difetto sospetto il verdetto della finestra resta chiaro e non dice "rifiuto" (audit 07-12)',
  (() => {
    const i = AS.indexOf('&& caso.reso.difetto_sospetto ? ('), j = AS.indexOf('className={`cs-verdict hero');
    if (i < 0 || j < i) return false;
    const ramo = senzaCommenti(AS.slice(i, j));
    return /className=\{`cs-verdict \$\{/.test(ramo) && !/\bhero\b/.test(ramo) && !/Rifiuto/.test(ramo) && ramo.includes('vale la riga sul difetto') && ramo.includes('caso.reso.giorni != null ?');
  })());
t('32 thread: i giorni si mostrano solo se ci sono (giorni e\' number | null)', AS.includes('{caso.reso.giorni != null && <span className="cs-vfin-n">'));
t('33 thread: sulla card scura solo bianco (pillola piena verde o rossa col testo bianco)',
  /\.scr-assist \.cs-verdict\.hero \.ds-pill\.pos \{ background: var\(--positive\); \}/.test(ASCSS) && /\.scr-assist \.cs-verdict\.hero \.ds-pill\.neg \{ background: var\(--negative\); \}/.test(ASCSS) && /\.scr-assist \.cs-verdict\.hero \.ds-pill \{[^}]*color: var\(--surface\)/.test(ASCSS));
const MAT = read('web/src/pages/Materiali.tsx');
t('34 Materie prime: tessere senza foto grigie, si torna ai colori con un solo interruttore',
  /const TINTE_CATEGORIA = false;/.test(MAT) && /if \(!TINTE_CATEGORIA\) return <div className=\{`mat-img mat-segno/.test(MAT) && /TINTA\[cat\]/.test(MAT));
t('35 Materie prime: ogni vista ha la radice scr-materiali e importa materiali.css',
  (MAT.match(/className="screen scr-materiali"/g) || []).length === 6 && !MAT.includes('className="screen"') && MAT.includes("import '../styles/screens/materiali.css';"));

console.log('\n== (b) campi a 16 px sulle schermate toccate ==');
t('36 thread: categoria, bozza, richiesta all\'AI e data di consegna a 16 px',
  /\.scr-assist :is\(\.cs-catchip, \.cs-draft-ta, \.cs-refine-in, \.cs-case-row input\[type="date"\]\) \{ font-size: 16px; \}/.test(ASCSS));
t('37 impostazioni della chat (orari, chiusure, promemoria) a 16 px; "Come deve rispondere l\'AI" lo era gia\'',
  /\.scr-assist \.cs-chatset :is\(input:not\(\[type="checkbox"\]\), select, textarea\) \{ font-size: 16px; \}/.test(ASCSS) && (ASCSS.match(/\.cs-aiset-ta/g) || []).length === 1 && /\.scr-assist \.cs-aiset-ta \{ font-size: 16px; \}/.test(ASCSS));
t('39 impostazioni della chat: la riga va a capo e i numeri hanno una larghezza loro (a 16 px usciva dalla card)', /\.scr-assist \.cs-chatset \.cs-case-row \{ flex-wrap: wrap; \}/.test(ASCSS) && /\.scr-assist \.cs-chatset \.cs-case-row input\[type="number"\] \{ width: 5\.5em; min-width: 0; \}/.test(ASCSS));
t('38 thread: la categoria a 16 px ha un tetto, cosi\' lo stato resta sulla sua riga', /\.scr-assist \.cs-chiprow \.cs-catchip \{ max-width: 62%;/.test(ASCSS));

console.log(`\ntema_caso44_guardie: ${ok} ok, ${ko} KO`);
process.exit(ko ? 1 : 0);
