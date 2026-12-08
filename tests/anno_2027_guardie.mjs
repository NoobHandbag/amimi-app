// tests/anno_2027_guardie.mjs — cambio d'anno lato edge (audit app 2026-12, azione B18b) e ce_expenses_da_verificare a
// info (azione A8, parte ce-guard). Nessuna rete, nessun DB.
//   node tests/anno_2027_guardie.mjs
//
// Perche' esiste. Dal 1 gennaio 2027: ce-guard guardava gli invarianti MC1/MC2 solo sull'anno corrente (i mesi 2026
// ancora aperti senza controllo), ask-data aveva "Current year 2026" scritto nel prompt ("vendite di novembre" sul 2027),
// mcp pnl_summary leggeva solo l'anno in corso in UTC. Qui i pezzi che lo correggono, fissati sul sorgente, e la scelta
// dell'anno di pnl_summary provata con date finte a cavallo di Capodanno (ora di Roma).
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(`${ROOT}${p}`, 'utf8').replace(/\r\n/g, '\n');
const G = read('supabase/functions/ce-guard/index.ts');
const ASK = read('supabase/functions/ask-data/index.ts');
const MCP = read('supabase/functions/mcp/index.ts');
const FEAT = read('tests/features.mjs');

let ok = 0, ko = 0;
const t = (n, c, extra = '') => { if (c) { ok++; console.log('  ok  ' + n); } else { ko++; console.log('  KO  ' + n + (extra ? '  <- ' + JSON.stringify(extra) : '')); } };
const rotto = (src, da, a) => { if (!src.includes(da)) throw new Error('autocontrollo: frammento non trovato: ' + da); return src.replace(da, a); };

// ---- ce-guard
const invariantiDueAnni = (s) => /\.select\('\*'\)\.in\('year', \[YEAR - 1, YEAR\]\)/.test(s) && /\$\{ce\} \$\{r\.year\}-M\$\{r\.month\} mc1/.test(s) && /\$\{ce\} \$\{r\.year\}-M\$\{r\.month\} mc2/.test(s);
const checkBSenzaNonProdotti = (s) => /sb\.from\('non_product_codici'\)\.select\('codice'\)/.test(s)
  && /const unmapped = [^\n]*!invByNorm\.has\(norm\(s\.codice as string\)\) && !nonProdotti\.has\(norm\(s\.codice as string\)\)/.test(s)
  && /read\('non_product_codici'/.test(s);
const speseInfo = (s) => /checks\.push\(\{ k: 'ce_expenses_da_verificare', [^\n]*severity: \(pend \?\? 0\) === 0 \? 'ok' : 'info' \}\)/.test(s)
  && !/add\('ce_expenses_da_verificare'/.test(s);
const problemiSenzaInfo = (s) => /const problems = checks\.filter\(\(c\) => c\.severity !== 'ok' && c\.severity !== 'info'\);/.test(s);

console.log('== ce-guard v16 ==');
t('1  invarianti MC1/MC2 su YEAR-1 e YEAR, con l\'anno nell\'etichetta', invariantiDueAnni(G));
t('2  check B (ce_sku_unmapped_active) salta i codici di non_product_codici, letti con read()', checkBSenzaNonProdotti(G));
t('3  ce_expenses_da_verificare: severity info (ok a zero), non piu\' warn', speseInfo(G));
t('4  problems e all_green non contano gli info', problemiSenzaInfo(G));
t('5  la push resta solo sugli error', /const errs = checks\.filter\(\(c\) => c\.severity === 'error'\);/.test(G));
t('6  intestazione v16', /\/\/ v16 \(2026-12-08, audit app B18b \+ A8\)/.test(G));

// ---- ask-data
console.log('\n== ask-data v12 ==');
const schemaDi = (s) => (s.match(/const SCHEMA = `([\s\S]*?)`;/) ?? [null, ''])[1];
const askOk = (s) => schemaDi(s).length > 1000 && !/Current year 20\d\d/.test(schemaDi(s))
  && /content: `Oggi e' \$\{oggiRoma\(new Date\(\)\)\} \(Europe\/Rome\)\.\\nDomanda: \$\{question\}\\nSQL:`/.test(s)
  && /timeZone: 'Europe\/Rome', year: 'numeric', month: '2-digit', day: '2-digit'/.test(s)
  && /A month named without a year means its most recent occurrence up to today/.test(s);
t('7  nessun anno fisso nel prompt, data di Roma nella domanda, regola del mese senza anno', askOk(ASK));
t('8  nessun 2026 scritto nel testo dello SCHEMA', !/2026/.test(schemaDi(ASK).replace(/Jan-Sep 2026|Jan and Feb 2026|from 2026-06-20|June 2026|2026 mc1\/mc2/g, '')));

// ---- mcp
console.log('\n== mcp v12: pnl_summary con year ==');
const B = '// ==== PURE:mcp-anno BEGIN ====', E = '// ==== PURE:mcp-anno END ====';
const a = MCP.indexOf(B), b = MCP.indexOf(E);
if (a < 0 || b < 0) { console.error('marcatori PURE:mcp-anno non trovati in mcp'); process.exit(1); }
const TMP = `${ROOT}tests/_anno_2027.tmp.ts`;
writeFileSync(TMP, `${MCP.slice(a + B.length, b).trim()}\nexport { annoRichiesto };\n`, 'utf8');
let annoRichiesto;
try { ({ annoRichiesto } = await import(pathToFileURL(TMP).href)); } finally { try { unlinkSync(TMP); } catch { /* niente */ } }
const CAPODANNO = new Date('2026-12-31T23:30:00Z');   // a Roma e' gia' il 2027
const GENNAIO = new Date('2027-01-03T10:00:00Z');
t('9  default: anno in corso a Roma (31-12 23:30 UTC = 2027)', annoRichiesto(undefined, CAPODANNO) === 2027, annoRichiesto(undefined, CAPODANNO));
t('10 il 3 gennaio 2027 senza year: 2027', annoRichiesto(undefined, GENNAIO) === 2027);
t('11 year 2026 passato a gennaio 2027: 2026', annoRichiesto(2026, GENNAIO) === 2026);
t('12 year come stringa numerica', annoRichiesto('2026', GENNAIO) === 2026);
t('13 year non valido (testo, decimale, fuori 2020-2100, vuoto, null): anno in corso',
  [ 'abc', 2026.5, 1999, 3000, '', null ].every((v) => annoRichiesto(v, GENNAIO) === 2027));
t('14 pnl_summary usa annoRichiesto e lo schema dichiara year',
  /const year = annoRichiesto\(args\.year, new Date\(\)\);/.test(MCP) && /scope: \{ type: 'string', enum: \['totale', 'amimi'\] \}, year: \{ type: 'number' \}/.test(MCP)
  && !/new Date\(\)\.getFullYear\(\)/.test(MCP));

// ---- features.mjs
console.log('\n== tests/features.mjs ==');
const featOk = (s) => /const ANNO = Number\(new Intl\.DateTimeFormat\('en-GB', \{ timeZone: 'Europe\/Rome', year: 'numeric' \}\)\.format\(new Date\(\)\)\);/.test(s)
  && /get\(`\/\$\{view\}\?year=in\.\(\$\{ANNO - 1\},\$\{ANNO\}\)&select=year,month,/.test(s) && /-aliq\(r\.year, r\.month\)/.test(s)
  && !/\$\{view\}\?year=eq\.20\d\d/.test(s);
t('15 invarianti del CE sull\'anno in corso a Roma e sul precedente, niente 2026 fisso', featOk(FEAT));

// ---- autocontrollo
console.log('\n== autocontrollo: i controlli vedono un sorgente rotto ==');
t('16 invarianti tornati al solo anno corrente -> KO', !invariantiDueAnni(rotto(G, ".in('year', [YEAR - 1, YEAR])", ".eq('year', YEAR)")));
t('17 check B senza esclusione -> KO', !checkBSenzaNonProdotti(rotto(G, ' && !nonProdotti.has(norm(s.codice as string))', '')));
t('18 spese tornate warn -> KO', !speseInfo(rotto(G, "'ok' : 'info' })", "'ok' : 'warn' })")));
t('19 problems che conta gli info -> KO', !problemiSenzaInfo(rotto(G, " && c.severity !== 'info');", ');')));
t('20 anno fisso rimesso in ask-data -> KO', !askOk(rotto(ASK, "Today's date (Europe/Rome) is given with the question.", 'Current year 2026.')));
t('21 features.mjs col 2026 fisso -> KO', !featOk(rotto(FEAT, '?year=in.(${ANNO - 1},${ANNO})', '?year=eq.2026')));

console.log(`\n${ok} ok, ${ko} KO`);
process.exit(ko ? 1 : 0);
