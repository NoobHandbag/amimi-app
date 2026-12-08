// tests/write_api_expenses_bulk.mjs: write-api expenses_bulk (v34, audit B9): dedup e blocco dei doppioni.
//   node tests/write_api_expenses_bulk.mjs   (Node 24 strippa i tipi TS all'import)
//
// Perche' esiste. expenses_bulk porta nel CE il carico mensile delle spese (piu' della meta' delle righe di expenses).
// Fino alla v33 il dedup leggeva TUTTA la tabella (PostgREST la tronca a 1.000 righe senza errore, Regola 20 b) e i
// doppioni venivano solo segnalati: lo stesso file mandato due volte raddoppiava un mese di costi. La logica pura e'
// ritagliata dal SORGENTE (blocco PURE:expenses-bulk); il resto sono guardie sul sorgente del blocco dell'azione.
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const BEGIN = '// ==== PURE:expenses-bulk BEGIN ====';
const END = '// ==== PURE:expenses-bulk END ====';
const W = readFileSync(`${ROOT}supabase/functions/write-api/index.ts`, 'utf8').replace(/\r\n/g, '\n');
const a = W.indexOf(BEGIN), b = W.indexOf(END);
if (a < 0 || b < 0) { console.error('marcatori PURE:expenses-bulk non trovati in write-api'); process.exit(1); }
const TMP = `${ROOT}tests/_expenses_bulk.tmp.ts`;
writeFileSync(TMP, `${W.slice(a + BEGIN.length, b).trim()}\nexport { EXPENSES_LETTURA_MAX, dnormSpesa, dateDelCarico, trovaDuplicato, maggioranzaDuplicati, consentiDuplicati };\n`, 'utf8');
let EXPENSES_LETTURA_MAX, dnormSpesa, dateDelCarico, trovaDuplicato, maggioranzaDuplicati, consentiDuplicati;
try { ({ EXPENSES_LETTURA_MAX, dnormSpesa, dateDelCarico, trovaDuplicato, maggioranzaDuplicati, consentiDuplicati } = await import(pathToFileURL(TMP).href)); }
finally { try { unlinkSync(TMP); } catch { /* niente */ } }

let ok = 0, ko = 0;
const t = (n, c, extra = '') => { if (c) { ok++; console.log('  ok  ' + n); } else { ko++; console.log('  KO  ' + n + (extra ? '  <- ' + JSON.stringify(extra) : '')); } };

console.log('== PURE: normalizzazione e date del carico ==');
t('1  dnorm: minuscole, accenti piegati, punteggiatura -> spazio', dnormSpesa('  Comm. BONIFICO -  Citta\u0300 ') === 'comm bonifico citta', dnormSpesa('  Comm. BONIFICO -  Citta\u0300 '));
t('2  dnorm di null/undefined = stringa vuota', dnormSpesa(null) === '' && dnormSpesa(undefined) === '');
t('3  date del carico: senza doppioni, senza null, ordinate', JSON.stringify(dateDelCarico(['2026-11-03', null, '2026-11-01', '2026-11-03'])) === '["2026-11-01","2026-11-03"]', dateDelCarico(['2026-11-03', null, '2026-11-01', '2026-11-03']));
t('4  nessuna data valida = lista vuota (niente lettura)', dateDelCarico([null, null]).length === 0);
t('5  tetto di lettura = max_rows di PostgREST (1.000)', EXPENSES_LETTURA_MAX === 1000, EXPENSES_LETTURA_MAX);
const cfg = readFileSync(`${ROOT}supabase/config.toml`, 'utf8');
t('5b supabase/config.toml dichiara lo stesso max_rows', /max_rows\s*=\s*1000\b/.test(cfg));

console.log('\n== PURE: chiave naturale del doppione (invariata rispetto alla v33) ==');
const ex = [
  { id: 'a1', date_paid: '2026-11-03', costo: -12.5, operazione: 'Abbonamento software mensile' },
  { id: 'a2', date_paid: '2026-11-03', costo: -1.3, operazione: 'Commissione bonifico' },
  { id: 'a3', date_paid: '2026-11-04', costo: '-40.00', operazione: 'Corriere spedizioni' },
];
t('6  stessa data, importo, descrizione -> doppione', trovaDuplicato(ex, '2026-11-03', -12.5, 'Abbonamento software mensile')?.id === 'a1');
t('7  descrizione contenuta nell\'altra -> doppione', trovaDuplicato(ex, '2026-11-03', -12.5, 'abbonamento software')?.id === 'a1');
t('8  importo diverso -> nessun doppione', trovaDuplicato(ex, '2026-11-03', -12.6, 'Abbonamento software mensile') === undefined);
t('9  data diversa -> nessun doppione', trovaDuplicato(ex, '2026-11-05', -12.5, 'Abbonamento software mensile') === undefined);
t('10 importo letto come stringa numerica dal DB -> doppione', trovaDuplicato(ex, '2026-11-04', -40, 'CORRIERE spedizioni')?.id === 'a3');
t('11 tolleranza di mezzo centesimo, non di piu\'', trovaDuplicato(ex, '2026-11-03', -1.304, 'Commissione bonifico')?.id === 'a2' && trovaDuplicato(ex, '2026-11-03', -1.31, 'Commissione bonifico') === undefined);
t('12 descrizione diversa -> nessun doppione', trovaDuplicato(ex, '2026-11-03', -12.5, 'Affitto magazzino') === undefined);
t('13 tabella vuota -> nessun doppione', trovaDuplicato([], '2026-11-03', -12.5, 'x') === undefined);

console.log('\n== PURE: blocco del carico e override ==');
t('14 maggioranza stretta: 3 doppioni su 5 -> blocca', maggioranzaDuplicati(5, 3) === true);
t('15 meta\' esatta: 2 su 4 -> non blocca', maggioranzaDuplicati(4, 2) === false);
t('16 pochi doppioni veri (commissioni): 2 su 80 -> non blocca', maggioranzaDuplicati(80, 2) === false);
t('17 stesso file rimandato: 80 su 80 -> blocca', maggioranzaDuplicati(80, 80) === true);
t('18 nessuna riga valida -> non blocca', maggioranzaDuplicati(0, 0) === false);
t('19 override solo col booleano true', consentiDuplicati(true) === true && [false, 'true', 1, 'si', null, undefined, {}].every((v) => consentiDuplicati(v) === false));

console.log('\n== sorgente del blocco expenses_bulk ==');
const i0 = W.indexOf("if (action === 'expenses_bulk')");
const S = i0 < 0 ? '' : W.slice(i0, W.indexOf("if (action === 'sale_correct')", i0));
t('20 il blocco esiste', S.length > 0);
t('21 dry_run resta il default (scrive solo con false o "false")', /const dryRun = !\(dryRaw === false \|\| dryRaw === 'false'\);/.test(S));
t('22 la lettura del dedup e\' filtrata sulle date del carico', /from\('expenses'\)\.select\('id, date_paid, costo, operazione'\)\.in\('date_paid', dateCarico\)/.test(S));
const lettureExp = S.split('\n').filter((l) => l.includes("from('expenses').select("));
t('23 ogni lettura di expenses nel blocco e\' filtrata (.in o .eq sulla stessa riga)', lettureExp.length > 0 && lettureExp.every((l) => /from\('expenses'\)\.select\([^)]*\)\.(in|eq)\(/.test(l)), lettureExp);
t('24 lettura con errore controllato e ritentativo (Regola 20 a)', /retryOnce\(\(\) => sb\.from\('expenses'\)/.test(S) && /if \(exe\) return json\(/.test(S));
t('25 lettura al tetto di righe = carico rifiutato, mai un dedup cieco', /if \(exist\.length >= EXPENSES_LETTURA_MAX\) return json\(/.test(S));
t('26 il dedup per riga usa la funzione pura', /const dup = trovaDuplicato\(exist, iso, costo, descrizione\);/.test(S));
const iDry = S.indexOf('if (dryRun) return json(');
const i409 = S.indexOf('if (maggioranza && !consenti)');
const iIns = S.indexOf("from('expenses').insert(");
t('27 il 409 sta dopo il dry_run e prima dell\'insert', iDry > 0 && i409 > iDry && iIns > i409, { iDry, i409, iIns });
t('28 il 409 non porta descrizioni: solo indici e id dei doppioni', /duplicati: esiti\.filter\(\(e\) => e\.duplicato\)\.map\(\(e\) => \(\{ i: e\.i, duplicato: e\.duplicato \}\)\)/.test(S) && /\}, 409\);/.test(S));
t('29 consenti_duplicati letto dal corpo o dal payload', /consentiDuplicati\(b\.consenti_duplicati \?\? payload\.consenti_duplicati\)/.test(S));
t('30 change_log fallito -> avviso nella risposta', /const \{ error: lge \} = await sb\.from\('change_log'\)\.insert\(/.test(S) && /if \(lge\) avviso = /.test(S) && /\.\.\.\(avviso \? \{ avviso \} : \{\}\)/.test(S));
t('31 nessun dnorm locale rimasto nel blocco', !/const dnorm = /.test(S));
// Gate 2 (B): l'override inserisce anche i doppioni, quindi il 409 deve indicare PRIMA di togliere le righe di
// `duplicati` e solo dopo l'override; chi legge il messaggio alla lettera (un agente) non deve finire sull'override.
const err409 = (S.slice(i409).match(/error: `([^`]*)`/) || [])[1] || '';
const iTogli = err409.search(/[Tt]ogli dal carico le righe elencate in duplicati/);
const iOverride = err409.indexOf('consenti_duplicati');
t('32 il 409 chiede di togliere le righe di duplicati prima di nominare consenti_duplicati', iTogli >= 0 && iOverride > iTogli, err409);
t('33 il 409 avverte che l\'override inserisce anche i doppioni', /doppioni compresi/.test(err409), err409);

console.log(`\n${ok} ok, ${ko} KO`);
process.exit(ko ? 1 : 0);
