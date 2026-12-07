// tests/tema_caso44_guardie.mjs — Tema A, decisioni del caso 44 (hub CASI_APERTI, 07-12-2026: Dan "decidi tu, default
// sensati"). Premia non fa piu' cadere l'app con dati incompleti (a), i campi toccati sono a 16 px (b), e le parole e le
// card scelte (d) restano al loro posto.
//   node tests/tema_caso44_guardie.mjs
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(ROOT + p, 'utf8').replace(/\r\n/g, '\n');
let ok = 0, ko = 0;
const t = (n, c, extra = '') => { if (c) { ok++; console.log('  ok  ' + n); } else { ko++; console.log('  KO  ' + n + (extra ? '  <- ' + String(extra).slice(0, 200) : '')); } };

const API = read('web/src/lib/premiaApi.ts');
const APP = read('web/src/App.tsx');

console.log('\n== (a) Premia con dati inattesi ==');
const inizio = API.indexOf('const LISTE'), fine = API.indexOf('return data as PremiaDash;\n}', inizio);
t('1  premiaApi: il controllo della forma c\'e\'', inizio > 0 && fine > inizio);
const blocco = API.slice(inizio, fine + 'return data as PremiaDash;\n}'.length).replace('export function', 'function');
const controlla = new Function(stripTypeScriptTypes('type PremiaDash = any;\n' + blocco) + '\nreturn controllaPremiaDash;')();
const buona = { health: [], kpi_daily: [], pool: [], uplift: [], elementi: [], flags: {}, members: {}, visitatori: {}, second: {}, amica12: {}, vendite: {}, funnel: {} };
const errore = (x) => { try { controlla(x); return ''; } catch (e) { return e.message; } };
t('2  risposta completa: passa e torna la stessa', controlla(buona) === buona);
t('3  senza health: errore che lo nomina (prima `[...d.health]` faceva cadere l\'app)', /manca health/.test(errore({ ...buona, health: undefined })));
t('4  health non lista, flags null, funnel assente: tutti nominati', (() => { const m = errore({ ...buona, health: {}, flags: null, funnel: undefined }); return /health/.test(m) && /flags/.test(m) && /funnel/.test(m); })());
t('5  risposta vuota o null: errore, non un crash', /non leggibili/.test(errore(null)) && /non leggibili/.test(errore('')));
t('6  niente valori di default: una lista vuota direbbe "Tutto in ordine" su un dato che manca (Regola 20a)', !/health:\s*Array\.isArray\(d\.health\)\s*\?/.test(API) && !/\?\? \[\]/.test(blocco));
t('7  fetchPremiaDashboard passa dal controllo', /return controllaPremiaDash\(data\);/.test(API));
t('8  App: Premia e Recensioni dentro un ErrorBoundary (rete per tutto il resto)',
  /<ErrorBoundary titolo="Premia" onBack=\{\(\) => go\('home'\)\}><Premia onBack/.test(APP) && /<ErrorBoundary titolo="Recensioni" onBack=\{\(\) => go\('home'\)\}><Premia onBack=\{\(\) => go\('home'\)\} soloModerazione/.test(APP));

console.log('\n== (d) decisioni di Dan del 07-12 ("decidi tu") ==');
const ORD = read('web/src/pages/Ordini.tsx');
t('9  Ordini: card scura "Pezzi in arrivo" = somma dei pezzi dei fornitori con righe aperte, solo se ce ne sono',
  /<div className="ds-kpi hero">\s*<div className="v">\{inArrivo\.pezzi\}<\/div>\s*<div className="l">Pezzi in arrivo<\/div>/.test(ORD)
  && /pezzi: aperti\.reduce\(\(t, s\) => t \+ s\.pezzi, 0\)/.test(ORD) && /\{inArrivo\.fornitori > 0 && \(/.test(ORD));
t('10 Ordini: il totale e\' calcolato prima dei return anticipati (ordine degli hook)', ORD.indexOf('const inArrivo = useMemo') < ORD.indexOf('if (err) return'));
const INV = read('web/src/pages/Inventory.tsx');
t('11 Riordino: "venduti in 60 gg" e "gg di stock", via "venduti/60g" e "g stock"',
  INV.includes('{p.venduto_60d} venduti in 60 gg</span>') && INV.includes('~{p.giorni_stock} gg di stock</span>') && !INV.includes('venduti/60g') && !/\}g stock/.test(INV));
const SAL = read('web/src/pages/Salute.tsx');
t('12 Salute: numero grande = avvisi + da sistemare, solo con un giro di ce-guard letto',
  /\{health\.day && \(\s*<div className="sal-big"><span className="v">\{warn\.length \+ bad\.length\}<\/span>/.test(SAL));
const NOT = read('web/src/pages/Notifiche.tsx');
t('13 Notifiche: la pillola resta "permesso negato" (gia\' pubblicata, confermata)', NOT.includes('<span className="ds-pill warn">permesso negato</span>'));
const AS = read('web/src/pages/Assistenza.tsx');
t('14 thread: entro/fuori la finestra e\' la card scura, giorni dalla consegna in grande e pillola piena a parole',
  /className=\{`cs-verdict hero \$\{caso\.reso\.verdetto === 'entro' \? 'cs-v-ok' : 'cs-v-no'\}`\}/.test(AS)
  && AS.includes('`entro i ${caso.reso.finestra} giorni`') && AS.includes('`fuori dai ${caso.reso.finestra} giorni`') && !AS.includes('ENTRO i {caso') && !AS.includes('FUORI dai {caso'));
const ASCSS = read('web/src/styles/screens/assistenza.css');
t('15 thread: sulla card scura solo bianco (pillola piena verde o rossa col testo bianco)',
  /\.scr-assist \.cs-verdict\.hero \.ds-pill\.pos \{ background: var\(--positive\); \}/.test(ASCSS) && /\.scr-assist \.cs-verdict\.hero \.ds-pill \{[^}]*color: var\(--surface\)/.test(ASCSS));
const MAT = read('web/src/pages/Materiali.tsx');
t('16 Materie prime: tessere senza foto grigie, si torna ai colori con un solo interruttore',
  /const TINTE_CATEGORIA = false;/.test(MAT) && /if \(!TINTE_CATEGORIA\) return <div className=\{`mat-img mat-segno/.test(MAT) && /TINTA\[cat\]/.test(MAT));
t('17 Materie prime: ogni vista ha la radice scr-materiali e importa materiali.css',
  (MAT.match(/className="screen scr-materiali"/g) || []).length === 6 && !MAT.includes('className="screen"') && MAT.includes("import '../styles/screens/materiali.css';"));

console.log('\n== (b) campi a 16 px sulle schermate toccate ==');
t('18 thread: categoria, bozza, richiesta all\'AI e data di consegna a 16 px',
  /\.scr-assist :is\(\.cs-catchip, \.cs-draft-ta, \.cs-refine-in, \.cs-aiset-ta, \.cs-case-row input\[type="date"\]\) \{ font-size: 16px; \}/.test(ASCSS));

t('19 thread: la categoria a 16 px ha un tetto, cosi\' lo stato resta sulla sua riga (Gate 2)', /\.scr-assist \.cs-chiprow \.cs-catchip \{ max-width: 62%;/.test(ASCSS));

console.log(`\ntema_caso44_guardie: ${ok} ok, ${ko} KO`);
process.exit(ko ? 1 : 0);
