// tests/packaging_tariffa.mjs — guardie sul SORGENTE per il packaging del CE a tariffa (migr 0222, 07-12-2026).
//   node tests/packaging_tariffa.mjs
//
// Decisione di Dan del 07-12: dal luglio 2026 il packaging del CE e' acquisti PACKAGING degli ultimi 12 mesi / pezzi
// venduti negli stessi 12 mesi, x 1,25 di margine di prudenza; i mesi chiusi gen-giu tengono 3,71 a pezzo + 1,00 a
// ordine. La regola vive in cinque posti che devono restare d'accordo: la vista della tariffa, la funzione, le due viste
// CE, le due viste dei margini, ce-guard e lo schermo del CE.
import { readFileSync } from 'node:fs';

const MIG = readFileSync(new URL('../supabase/migrations/0222_packaging_tariffa_da_acquisti.sql', import.meta.url), 'utf8');
const GUARD = readFileSync(new URL('../supabase/functions/ce-guard/index.ts', import.meta.url), 'utf8');
const API = readFileSync(new URL('../web/src/lib/api.ts', import.meta.url), 'utf8');
const CE = readFileSync(new URL('../web/src/pages/CeDetail.tsx', import.meta.url), 'utf8');

let fail = 0;
const ok = (name, cond) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}`); if (!cond) fail++; };

// vista della tariffa
ok('tariffa: acquisti = solo spese PACKAGING approvate, col segno girato',
  /-sum\(costo\) as acquisti\s+from public\.expenses\s+where status = 'approved' and categoria = 'PACKAGING'/.test(MIG));
ok('tariffa: pezzi come il CE Totale (Shopify senza GIFT_CARD + Qromo + gifts_offline)',
  /codice_norm is distinct from 'GIFT_CARD'/.test(MIG) && /from public\.qromo_sales where year is not null/.test(MIG)
  && /from public\.gifts_offline where year is not null/.test(MIG));
ok('tariffa: finestra di 12 mesi che finisce nel mese stesso, anche con mesi vuoti (range sulla chiave anno*12+mese)',
  /order by b\.year \* 12 \+ b\.month range between 11 preceding and current row/.test(MIG));
ok('tariffa: base = acquisti 12 mesi / pezzi 12 mesi, margine 1,25, in uso da luglio 2026',
  /win\.acquisti_12m \/ nullif\(win\.pezzi_12m, 0\)/.test(MIG) && /1\.25::numeric as margine/.test(MIG)
  && /round\(tar\.tariffa_base \* 1\.25, 2\) as tariffa/.test(MIG) && /\(tar\.year \* 12 \+ tar\.month\) >= \(2026 \* 12 \+ 7\) as in_uso/.test(MIG));
ok('tariffa: segnali di taratura (variazione sul mese prima, mesi senza acquisti)',
  /lag\(tar\.tariffa_base\) over o/.test(MIG) && /as mesi_senza_acquisti/.test(MIG));
ok('tariffa: leggibile da chi legge il CE (anon, authenticated, ask_ro)',
  /grant select on public\.v_ce_packaging_tariffa to anon, authenticated, service_role, ask_ro/.test(MIG));

// funzione e viste
ok('funzione: tariffa x pezzi dove in uso, altrimenti 3,71 x pezzi + 1,00 x ordini',
  /t\.tariffa \* coalesce\(p_pezzi, 0\)[\s\S]{0,200}t\.in_uso and t\.tariffa is not null\),\s+3\.71 \* coalesce\(p_pezzi, 0\) \+ 1\.00 \* coalesce\(p_ordini, 0\)\)/.test(MIG));
ok('viste CE: v_ce_totale (con i gift) e v_ce_amimi (senza) passano dalla funzione',
  /'\(- ce_packaging_costo\(p\.year, p\.month, \(\(COALESCE\(sl\.pezzi[\s\S]{0,120}COALESCE\(gf\.pezzi/.test(MIG)
  && /'\(- ce_packaging_costo\(p\.year, p\.month, \(COALESCE\(sl\.pezzi, \(0\)::numeric\) \+ COALESCE\(qr\.pezzi, \(0\)::numeric\)\), /.test(MIG));
ok('viste margini: stessa tariffa via join sul mese, formula vecchia dove non in uso',
  /COALESCE\(\(pt\.tariffa \* li\.pezzi\), \(\(3\.71 \* li\.pezzi\) \+ 1\.00\)\)/.test(MIG)
  && /COALESCE\(\(pt\.tariffa \* l\.quantita\), \(\(3\.71 \* l\.quantita\) \+ \(1\.00 \* q\.quota\)\)\)/.test(MIG)
  && /COALESCE\(\(pt2\.tariffa \* s\.quantita\), \(3\.71 \* s\.quantita\)\)/.test(MIG));
ok('ogni sostituzione si ferma se il pezzo non compare quante volte deve (5 controlli)',
  (MIG.match(/non compare esattamente (una|tre) volt/g) || []).length === 5);
ok('guardie: mesi chiusi fermi, giugno con la formula vecchia, luglio con la tariffa',
  /i mesi chiusi si muovono/.test(MIG) && /giugno non e'' piu'' 3,71/.test(MIG) && /luglio non usa la tariffa/.test(MIG));

// ce-guard
ok('ce-guard: check WARN ce_packaging_taratura sull\'ultimo mese FINITO in uso, letto con read()',
  /read\('v_ce_packaging_tariffa'/.test(GUARD) && /\.eq\('in_uso', true\)/.test(GUARD)
  && /N\(r\.year\) \* 12 \+ N\(r\.month\) < chiaveMese/.test(GUARD)
  && /add\('ce_packaging_taratura'[\s\S]{0,400}tarProblemi\.length, 'warn'\)/.test(GUARD));
ok('ce-guard: nei primi 20 giorni salta il mese appena finito (spese non ancora caricate)', /now\.getUTCDate\(\) < 20 \? 1 : 0/.test(GUARD));
ok('ce-guard: soglie 25% sul mese prima e 4 mesi senza acquisti',
  /Math\.abs\(N\(tarUlt\.variazione_tariffa\)\) > 0\.25/.test(GUARD) && /N\(tarUlt\.mesi_senza_acquisti\) >= 4/.test(GUARD));

// frontend
ok('frontend: il drill del packaging legge la tariffa del mese e mostra il margine di prudenza',
  /from\('v_ce_packaging_tariffa'\)/.test(API) && /fetchPackagingTariffa\(month(, anno)?\)/.test(CE)
  && /margine di prudenza/.test(CE) && /1 - t\.tariffa_base \/ t\.tariffa/.test(CE));
ok('frontend: prima di luglio 2026 il testo resta quello della formula vecchia', /3,71 € × pezzi[\s\S]{0,120}fino a giugno 2026/.test(CE));

if (fail) { console.log(`\n${fail} FAIL`); process.exit(1); }
console.log('\ntutti ok');
