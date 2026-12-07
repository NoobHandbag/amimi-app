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
const H = pure(LIB, 'health-latest', 'type HealthRow = any;\n', '{ componiHealth, checkFermo, quandoCheck, giorniDaLeggere, giornoPrima, contaHealth, statoHealth, CHIAVE_CE_GUARD }');
const h = (day, k, severity, n = 0) => ({ day, k, label: k, n, severity });
const ms = (iso) => Date.parse(iso);
const G = H.CHIAVE_CE_GUARD;
t('12 la chiave del giro e\' quella che scrive solo ce-guard (ce_drift_live la scrive anche v_health)', G === 'ce_guard_letture' && /add\('ce_guard_letture'/.test(read('supabase/functions/ce-guard/index.ts')));
t('13 senza un giro di ce-guard: nessun dato, nessuna riga, non "fermo"', (() => { const r = H.componiHealth(null, [h('2026-12-06', 'x', 'bad')], ms('2026-12-07T10:00:00Z')); return r.day === null && r.rows.length === 0 && r.fermo === false; })());
// 03:00 UTC del 7: ce-guard ha gia' girato oggi (00:30), v_health no (06:00): le righe di ieri di v_health devono restare
const ieri = [h('2026-12-06', G, 'ok'), h('2026-12-06', 'ce_cogs', 'ok'), h('2026-12-06', 'dup_codice', 'bad', 2), h('2026-12-06', 'lost_sales', 'warn', 1), h('2026-12-06', 'shopify_sync', 'ok')];
const oggiPresto = [h('2026-12-07', G, 'ok'), h('2026-12-07', 'ce_cogs', 'ok'), h('2026-12-07', 'shopify_sync', 'ok')];
t('14 di notte (ce-guard di oggi si\', v_health non ancora): restano le righe rosse e arancio di ieri, il giorno e\' oggi',
  (() => { const r = H.componiHealth('2026-12-07', [...oggiPresto, ...ieri], ms('2026-12-07T03:00:00Z')); const c = H.contaHealth(r.rows, ms('2026-12-07T03:00:00Z')); return r.day === '2026-12-07' && !r.fermo && c.bad.length === 1 && c.bad[0].k === 'dup_codice' && c.warn.length === 1 && r.rows.length === 5; })());
t('15 la riga piu\' recente vince, chiave per chiave, qualunque sia l\'ordine d\'arrivo',
  (() => { const r = H.componiHealth('2026-12-07', [h('2026-12-07', 'shopify_sync', 'error', 1), ...ieri, ...oggiPresto.filter((x) => x.k !== 'shopify_sync')], ms('2026-12-07T03:00:00Z')); const a = r.rows.filter((x) => x.k === 'shopify_sync'); return a.length === 1 && a[0].severity === 'error'; })());
t('16 ordine: da sistemare (bad o error), poi avvisi, poi ok; ogni riga porta il suo giorno',
  (() => { const r = H.componiHealth('2026-12-06', [h('2026-12-06', 'c', 'ok'), h('2026-12-06', 'b', 'warn'), h('2026-12-06', 'a', 'error')], ms('2026-12-06T12:00:00Z')).rows; return r.map((x) => x.k).join() === 'a,b,c' && r[0].day === '2026-12-06'; })());
t('17 conteggi: `error` conta come da sistemare, una severity sconosciuta non conta come ok',
  (() => { const c = H.contaHealth([{ k: 'a', severity: 'error' }, { k: 'b', severity: 'bad' }, { k: 'c', severity: 'warn' }, { k: 'd', severity: 'ok' }, { k: 'e', severity: 'boh' }], ms('2026-12-07T12:00:00Z')); return c.bad.length === 2 && c.warn.length === 1 && c.ok.length === 1; })());
t('18 ce-guard fermo con v_health che scrive ce_drift_live oggi: il giorno resta quello dell\'ultimo giro vero, fermo = true, i suoi verdetti restano',
  (() => { const r = H.componiHealth('2026-12-05', [h('2026-12-05', G, 'ok'), h('2026-12-05', 'ce_shopify_reconcile', 'error', 1), h('2026-12-07', 'ce_drift_live', 'ok'), h('2026-12-07', 'dup_codice', 'ok')], ms('2026-12-07T09:00:00Z')); return r.day === '2026-12-05' && r.fermo === true && r.rows.some((x) => x.k === 'ce_shopify_reconcile' && x.severity === 'error'); })());
t('19 checkFermo: oggi no; ieri no fino alle 01:29 UTC e si\' dalle 01:30; l\'altro ieri si\'; nessun giorno no',
  !H.checkFermo('2026-12-07', ms('2026-12-07T23:59:00Z')) && !H.checkFermo('2026-12-06', ms('2026-12-07T01:29:00Z')) && H.checkFermo('2026-12-06', ms('2026-12-07T01:30:00Z'))
  && H.checkFermo('2026-12-05', ms('2026-12-07T00:05:00Z')) && !H.checkFermo(null, ms('2026-12-07T12:00:00Z')));
t('19b checkFermo con l\'ora del giro e l\'orologio del server (ce-guard v15): fermo oltre 150 minuti, anche nello stesso giorno',
  !H.checkFermo('2026-12-07', ms('2026-12-07T12:00:00Z'), '2026-12-07T11:30:02.123+00:00', ms('2026-12-07T11:59:00Z')) && !H.checkFermo('2026-12-07', ms('2026-12-07T14:01:00Z'), '2026-12-07T11:30:00Z', ms('2026-12-07T14:00:00Z'))
  && H.checkFermo('2026-12-07', ms('2026-12-07T14:01:00Z'), '2026-12-07T11:30:00Z', ms('2026-12-07T14:00:01Z')) && H.checkFermo('2026-12-06', ms('2026-12-07T00:10:00Z'), '2026-12-06T20:30:00Z', ms('2026-12-07T00:09:00Z'))
  && !H.checkFermo('2026-12-06', ms('2026-12-07T00:10:00Z'), '2026-12-06T23:30:00Z', ms('2026-12-07T00:09:00Z')));
t('19b2 un telefono con l\'ora sbagliata non cambia il verdetto: tre ore avanti su un sistema sano non e\' fermo, tre ore indietro su un fermo vero lo e\'',
  !H.checkFermo('2026-12-07', ms('2026-12-07T15:00:00Z'), '2026-12-07T11:30:00Z', ms('2026-12-07T12:00:00Z')) && H.checkFermo('2026-12-07', ms('2026-12-07T12:00:00Z'), '2026-12-07T11:30:00Z', ms('2026-12-07T15:00:00Z')));
t('19b3 tace tutto health_log (giro e orologio del server fermi insieme): fermo dopo 6 ore sull\'orologio del telefono, non prima',
  !H.checkFermo('2026-12-07', ms('2026-12-07T17:30:00Z'), '2026-12-07T11:30:00Z', ms('2026-12-07T11:35:00Z')) && H.checkFermo('2026-12-07', ms('2026-12-07T17:36:00Z'), '2026-12-07T11:30:00Z', ms('2026-12-07T11:35:00Z')));
t('19b4 senza orologio del server valgono i 150 minuti del telefono; con un\'ora illeggibile o assente la regola a giorni, nei due versi',
  H.checkFermo('2026-12-07', ms('2026-12-07T14:00:01Z'), '2026-12-07T11:30:00Z') && !H.checkFermo('2026-12-07', ms('2026-12-07T14:00:00Z'), '2026-12-07T11:30:00Z', null)
  && ['boh', null, undefined].every((o) => !H.checkFermo('2026-12-07', ms('2026-12-07T23:00:00Z'), o) && H.checkFermo('2026-12-05', ms('2026-12-07T12:00:00Z'), o) && H.checkFermo('2026-12-06', ms('2026-12-07T01:30:00Z'), o) && !H.checkFermo('2026-12-06', ms('2026-12-07T01:29:00Z'), o))
  && !H.checkFermo(null, ms('2026-12-07T12:00:00Z'), '2026-12-01T00:00:00Z', ms('2026-12-07T12:00:00Z')));
t('19c componiHealth porta l\'ora del giro e usa come orologio del server la scrittura piu\' recente fra le righe',
  (() => {
    const righe = (ultima) => [{ ...h('2026-12-07', G, 'ok'), created_at: '2026-12-07T11:30:00Z' }, { ...h('2026-12-07', 'cs_sync', 'ok'), created_at: ultima }, h('2026-12-07', 'senza_ora', 'ok')];
    const vivo = H.componiHealth('2026-12-07', righe('2026-12-07T11:58:00Z'), ms('2026-12-07T20:00:00Z'), '2026-12-07T11:30:00Z'), morto = H.componiHealth('2026-12-07', righe('2026-12-07T14:10:00Z'), ms('2026-12-07T14:11:00Z'), '2026-12-07T11:30:00Z');
    return vivo.ora === '2026-12-07T11:30:00Z' && morto.fermo && morto.day === '2026-12-07' && !('created_at' in morto.rows[0]) && vivo.fermo === true /* telefono 8 ore avanti e server fermo alle 11:58: tace tutto */
      && !H.componiHealth('2026-12-07', righe('2026-12-07T11:58:00Z'), ms('2026-12-07T15:00:00Z'), '2026-12-07T11:30:00Z').fermo;
  })());
t('19c2 giorno e ora del check dallo stesso istante, in ora di Roma: il giro delle 23:30 UTC del 7 e\' "8 dic, 00:30" (d\'estate 22:30 UTC = 00:30)',
  (() => { const a = H.quandoCheck('2026-12-07', '2026-12-07T23:30:03.458241+00:00'), b = H.quandoCheck('2026-07-10', '2026-07-10T22:30:00Z'), c = H.quandoCheck('2026-12-07', '2026-12-07T19:30:00Z'), d = H.quandoCheck('2026-12-07', null), e = H.quandoCheck(null, 'boh');
    return a.giorno === '8 dic' && a.ora === '00:30' && b.giorno === '11 lug' && b.ora === '00:30' && c.giorno === '7 dic' && c.ora === '20:30' && d.giorno === '7 dic' && d.ora === null && e.giorno === null && e.ora === null; })());
t('19d ce-guard riscrive created_at a ogni giro (senza, l\'ora resterebbe quella del primo giro del giorno e la card direbbe "fermo" a torto)',
  /upsert\(checks\.map\(\(c\) => \(\{ day: today, \.\.\.c, created_at: now\.toISOString\(\) \}\)\), \{ onConflict: 'day,k' \}\)/.test(read('supabase/functions/ce-guard/index.ts')));
t('20 giorni da leggere: ultimo, quello prima e il giorno del giro (anche a cavallo di mese e anno)',
  H.giorniDaLeggere('2026-12-07', '2026-12-07').join() === '2026-12-07,2026-12-06' && H.giorniDaLeggere('2026-12-05', '2026-12-07').join() === '2026-12-07,2026-12-06,2026-12-05'
  && H.giorniDaLeggere('2026-12-07', null).join() === '2026-12-07,2026-12-06' && H.giornoPrima('2027-01-01') === '2026-12-31' && H.giornoPrima('2026-03-01') === '2026-02-28');
t('21 fetch: giro cercato con la chiave di ce-guard, righe lette sui giorni di giorniDaLeggere, ogni lettura fallita torna `errore`',
  /\.select\('day,created_at'\)\.eq\('k', CHIAVE_CE_GUARD\)\.order\('day', \{ ascending: false \}\)\.limit\(1\)/.test(LIB) && !/\.like\('k', 'ce_%'\)/.test(LIB.slice(LIB.indexOf('export async function fetchHealthLatest')))
  && /\.select\('day,k,label,n,severity,created_at'\)\.in\('day', giorniDaLeggere\(giornoCheck, giornoUltimo\)\)/.test(LIB) && (LIB.match(/if \((check|ultimo)\.error\) return vuoto\(/g) || []).length === 2
  && /if \(error\) return vuoto\(error\.message\);\s*\n\s*return componiHealth\(giornoCheck, \(data \?\? \[\]\) as HealthRiga\[\], Date\.now\(\), ultimoGiro\?\.created_at \?\? null\);/.test(LIB));
const hl = (day, rows, extra = {}) => ({ day, rows, fermo: false, ...extra });
const mezzogiorno = ms('2026-12-07T12:00:00Z');
t('22 una riga ok rimasta a ieri dopo le 07:00 UTC non e\' un ok di oggi; prima delle 07:00 si\'; rosse e arancio di ieri restano contate',
  (() => {
    const rows = [{ k: 'a', severity: 'ok', day: '2026-12-06' }, { k: 'b', severity: 'ok', day: '2026-12-07' }, { k: 'c', severity: 'bad', day: '2026-12-06' }, { k: 'd', severity: 'warn', day: '2026-12-06' }];
    const tardi = H.contaHealth(rows, mezzogiorno), presto = H.contaHealth(rows, ms('2026-12-07T06:59:00Z'));
    return tardi.ok.length === 1 && tardi.nonAggiornate.length === 1 && tardi.nonAggiornate[0].k === 'a' && tardi.bad.length === 1 && tardi.warn.length === 1 && presto.ok.length === 2 && presto.nonAggiornate.length === 0;
  })());
t('23 stato della card, i sette casi: mai "Tutto in ordine" senza un check vivo',
  (() => {
    const st = (h) => H.statoHealth(h, mezzogiorno);
    const ok1 = [{ k: 'a', severity: 'ok', day: '2026-12-07' }], rosso = [{ k: 'a', severity: 'error', day: '2026-12-07' }], arancio = [{ k: 'a', severity: 'warn', day: '2026-12-07' }];
    const casi = [
      [st(hl(null, [], { errore: 'x' })), 'nd', 'check non leggibile', false],
      [st(hl(null, [])), 'nd', 'nessun check letto', false],
      [st(hl('2026-12-07', rosso)), 'bad', 'Da sistemare', true],
      [st(hl('2026-12-07', arancio)), 'warn', 'Da tenere d’occhio', true],
      [st(hl('2026-12-07', ok1)), 'ok', 'Tutto in ordine', true],
      [st(hl('2026-12-05', ok1, { fermo: true })), 'warn', 'check fermo', false],
      [st(hl('2026-12-05', rosso, { fermo: true })), 'bad', 'check fermo', false],
    ];
    return casi.every(([r, o, l, a]) => r.overall === o && r.label === l && r.affidabile === a);
  })());
t('24 nel blocco ore e giorni solo in UTC, e ogni data mostrata dichiara il fuso di Roma (una variante in ora locale passerebbe i check su un PC in UTC)',
  (() => { const b = LIB.slice(LIB.indexOf('// PURE:health-latest (inizio)'), LIB.indexOf('// PURE:health-latest (fine)')); return (b.match(/getUTCHours\(\) \* 60 \+ d\.getUTCMinutes\(\)/g) || []).length === 2 && /MINUTI_FERMO = 150;/.test(b) && !/getHours|getMinutes|getDate\(/.test(b) && (b.match(/toLocale(Date|Time)String\(/g) || []).length === (b.match(/timeZone: 'Europe\/Rome'/g) || []).length; })());
t('25 pagina: stato, conteggi e "vivo" vengono dalle funzioni provate qui sopra; numero, barra, legenda e i due KPI solo col check vivo',
  /const \{ bad, warn, ok, nonAggiornate \} = contaHealth\(health\.rows, adesso\);/.test(SAL) && /const \{ overall, label: overallLabel, affidabile: vivo \} = statoHealth\(health, adesso\);/.test(SAL)
  && /\{vivo && \(\s*<div className="sal-big"><span className="v">\{warn\.length \+ bad\.length\}<\/span>/.test(SAL) && /\{vivo && <>\s*<div className="ds-hbar">/.test(SAL)
  && SAL.includes("value={vivo ? `${num(ok.length)}/${num(warn.length)}/${num(bad.length)}` : '?'}") && SAL.includes("value={vivo ? num(ceBad) : '?'}") && SAL.includes("tone={!vivo ? 'accent' : ceBad > 0 ? 'red' : 'green'}")
  && (SAL.match(/\{vivo \? `[^`]*da sistemare` : overallLabel\}<\/h3>/g) || []).length === 2 && !/'Tutto in ordine'/.test(SAL) && !/health\.day \?/.test(SAL.slice(SAL.indexOf('const renderDetail') > 0 ? SAL.indexOf('const renderDetail') : 0).replace(/const healthDay = health\.day \?/, '')));
t('26a pagina: giorno e ora del check da quandoCheck', /const \{ giorno: healthDay, ora: healthOra \} = quandoCheck\(health\.day, health\.ora\);/.test(SAL) && !/new Date\(health\.(day|ora)\)/.test(SAL));
t('26 pagina: il check fermo si legge nella card (arancio on-dark) e nei due dettagli; le righe vecchie portano la data; i KPI non leggono piu\' v_digest_persone',
  /\{health\.fermo && <p className="note sal-fermo">/.test(SAL) && (SAL.match(/\{health\.fermo && <p className="note">Il check contabile \(ce-guard\) non gira dal/g) || []).length === 2
  && /\.scr-salute \.card\.hero \.note\.sal-fermo \{ color: var\(--warning-on-dark\); opacity: 1; \}/.test(read('web/src/styles/screens/salute.css'))
  && (SAL.match(/\{delGiorno\(r\)\}<\/li>/g) || []).length === 3 && /nonAggiornate\.length > 0 && <span>/.test(SAL)
  && !/dan_health_|dan_ce_bad/.test(SAL) && /const ceBad = ceRows\.filter\(\(r\) => r\.severity === 'bad' \|\| r\.severity === 'error'\)\.length;/.test(SAL));

console.log('\n== Ordini: "Pezzi in arrivo" ==');
const ORD = read('web/src/pages/Ordini.tsx');
const O = pure(ORD, 'ordini-totale', '', '{ totaleInArrivo, contaAperte }');
const L = (mancano, extra = {}) => ({ completo: false, wip: false, mancano, ...extra });
t('27 righe di un fornitore: le chiuse non contano, le wip stanno fuori dalla somma e si contano a parte',
  (() => { const r = O.contaAperte([L(20), L('3'), L(0, { wip: true }), L(9, { wip: true }), L(5, { completo: true }), L(null)]); return r.aperte === 5 && r.contate === 3 && r.wip === 2 && r.pezzi === 23; })());
t('28 solo righe a quantita\' da definire: contate = 0 (card e riga mostrano "?", mai uno zero)',
  (() => { const f = O.contaAperte([L(0, { wip: true }), L(0, { wip: true })]); const r = O.totaleInArrivo([f]); return f.contate === 0 && f.wip === 2 && f.pezzi === 0 && r.contate === 0 && r.wip === 2 && r.fornitori === 1; })());
t('29 totale: somma di pezzi, righe contate, wip e fornitori',
  (() => { const r = O.totaleInArrivo([O.contaAperte([L(20), L(4)]), O.contaAperte([L(4), L(0, { wip: true })])]); return r.pezzi === 28 && r.fornitori === 2 && r.contate === 3 && r.wip === 1; })());
t('30 pagina: byForn e la card usano le due funzioni provate; "?" senza righe contate, sulla card e sulla riga; la riga dice quante sono da definire',
  /return \{ fornitore, lines, \.\.\.contaAperte\(lines\) \};/.test(ORD)
  && /const inArrivo = useMemo\(\(\) => \{\s*const aperti = byForn\.filter\(\(s\) => s\.aperte > 0\);\s*return totaleInArrivo\(aperti\);/.test(ORD)
  && ORD.includes("<div className=\"v\">{inArrivo.contate > 0 ? inArrivo.pezzi : '?'}</div>") && ORD.includes("{s.contate > 0 ? s.pezzi : '?'}<small> pz</small>")
  && ORD.includes("{s.wip > 0 && <span className=\"r\">{s.wip} a quantità da definire</span>}"));
t('31 card scura solo con righe aperte; il totale e\' un hook prima di ogni return del componente',
  /\{inArrivo\.fornitori > 0 && \(\s*<div className="kpis">\s*<div className="ds-kpi hero">/.test(ORD)
  && (() => { const comp = ORD.slice(ORD.indexOf('export default function Ordini(')); const iHook = comp.indexOf('const inArrivo = useMemo'); return iHook > 0 && !/\n  if \([^\n]*\) return/.test(comp.slice(0, iHook)); })());

console.log('\n== le altre decisioni ==');
const INV = read('web/src/pages/Inventory.tsx');
t('32 Riordino: "venduti in 60 gg" e "gg di stock", via "venduti/60g" e "g stock"',
  INV.includes('{p.venduto_60d} venduti in 60 gg</span>') && INV.includes('~{p.giorni_stock} gg di stock</span>') && !INV.includes('venduti/60g') && !/\}g stock/.test(INV));
t('33 Notifiche: la pillola resta "permesso negato"', read('web/src/pages/Notifiche.tsx').includes('<span className="ds-pill warn">permesso negato</span>'));
const AS = read('web/src/pages/Assistenza.tsx'), ASCSS = read('web/src/styles/screens/assistenza.css');
t('34 thread: entro/fuori la finestra e\' la card scura, pillola piena a parole, niente emoji',
  /className=\{`cs-verdict hero \$\{caso\.reso\.verdetto === 'entro' \? 'cs-v-ok' : 'cs-v-no'\}`\}/.test(AS)
  && AS.includes('`entro i ${caso.reso.finestra} giorni`') && AS.includes('`fuori dai ${caso.reso.finestra} giorni`') && !AS.includes('ENTRO i {caso') && !AS.includes('FUORI dai {caso'));
t('35 thread: con un difetto sospetto il verdetto della finestra resta chiaro e non dice "rifiuto" (audit 07-12)',
  (() => {
    const i = AS.indexOf('&& caso.reso.difetto_sospetto ? ('), j = AS.indexOf('className={`cs-verdict hero');
    if (i < 0 || j < i) return false;
    const ramo = senzaCommenti(AS.slice(i, j));
    return /className=\{`cs-verdict \$\{/.test(ramo) && !/\bhero\b/.test(ramo) && !/Rifiuto/.test(ramo) && ramo.includes('vale la riga sul difetto') && ramo.includes('caso.reso.giorni != null ?');
  })());
t('36 thread: i giorni si mostrano solo se ci sono (giorni e\' number | null)', AS.includes('{caso.reso.giorni != null && <span className="cs-vfin-n">'));
t('37 thread: sulla card scura solo bianco (pillola piena verde o rossa col testo bianco)',
  /\.scr-assist \.cs-verdict\.hero \.ds-pill\.pos \{ background: var\(--positive\); \}/.test(ASCSS) && /\.scr-assist \.cs-verdict\.hero \.ds-pill\.neg \{ background: var\(--negative\); \}/.test(ASCSS) && /\.scr-assist \.cs-verdict\.hero \.ds-pill \{[^}]*color: var\(--surface\)/.test(ASCSS));
const MAT = read('web/src/pages/Materiali.tsx');
t('38 Materie prime: tessere senza foto grigie, si torna ai colori con un solo interruttore',
  /const TINTE_CATEGORIA = false;/.test(MAT) && /if \(!TINTE_CATEGORIA\) return <div className=\{`mat-img mat-segno/.test(MAT) && /TINTA\[cat\]/.test(MAT));
t('39 Materie prime: ogni vista ha la radice scr-materiali e importa materiali.css',
  (MAT.match(/className="screen scr-materiali"/g) || []).length === 6 && !MAT.includes('className="screen"') && MAT.includes("import '../styles/screens/materiali.css';"));

console.log('\n== (b) campi a 16 px sulle schermate toccate ==');
t('40 thread: categoria, bozza, richiesta all\'AI e data di consegna a 16 px',
  /\.scr-assist :is\(\.cs-catchip, \.cs-draft-ta, \.cs-refine-in, \.cs-case-row input\[type="date"\]\) \{ font-size: 16px; \}/.test(ASCSS));
t('41 impostazioni della chat (orari, chiusure, promemoria) a 16 px; "Come deve rispondere l\'AI" lo era gia\'',
  /\.scr-assist \.cs-chatset :is\(input:not\(\[type="checkbox"\]\), select, textarea\) \{ font-size: 16px; \}/.test(ASCSS) && (ASCSS.match(/\.cs-aiset-ta/g) || []).length === 1 && /\.scr-assist \.cs-aiset-ta \{ font-size: 16px; \}/.test(ASCSS));
t('42 impostazioni della chat: la riga va a capo e i numeri hanno una larghezza loro (a 16 px usciva dalla card)', /\.scr-assist \.cs-chatset \.cs-case-row \{ flex-wrap: wrap; \}/.test(ASCSS) && /\.scr-assist \.cs-chatset \.cs-case-row input\[type="number"\] \{ width: 5\.5em; min-width: 0; \}/.test(ASCSS));
t('43 thread: la categoria a 16 px ha un tetto, cosi\' lo stato resta sulla sua riga', /\.scr-assist \.cs-chiprow \.cs-catchip \{ max-width: 62%;/.test(ASCSS));

console.log(`\ntema_caso44_guardie: ${ok} ok, ${ko} KO`);
process.exit(ko ? 1 : 0);
