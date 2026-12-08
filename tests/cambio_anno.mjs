// tests/cambio_anno.mjs: cambio anno della PWA (piano audit 2026-12, B18a; finding ce-2, frontend_arch-1, gap6-1).
//   node tests/cambio_anno.mjs   (Node 24 strippa i tipi TS all'import)
//
// Fino all'08-12 tutte le letture del CE filtravano su nowYear(): dal 1 gennaio 2027 CE dettagliato, Cruscotto e
// Margini avrebbero mostrato un 2027 vuoto e il 2026 (con dicembre da chiudere) non sarebbe piu' stato raggiungibile;
// il confronto a pari giorni della Home a gennaio spariva (if m < 2 return null). Qui: gli helper puri con una data
// finta del 3 gennaio 2027, e le cinture sul sorgente perche' chi "semplifica" non torni all'anno fisso. In piu' la
// conta (CountForm) che non parte se la giacenza non e' stata letta, e la riga 2027 delle aliquote (migr 0229).
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { anniCe, meseInCorso, primoMeseAmimi, mesePrima, finestraMtd, todayRome } from '../web/src/lib/helpers.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(ROOT + p, 'utf8').replace(/\r\n/g, '\n');

let ok = 0, ko = 0;
const eq = (name, got, exp) => {
  const g = JSON.stringify(got), e = JSON.stringify(exp);
  if (g === e) { ok++; console.log('  ok  ' + name); }
  else { ko++; console.log(`  KO  ${name}  atteso ${e}, ottenuto ${g}`); }
};
const t = (name, c) => { if (c) { ok++; console.log('  ok  ' + name); } else { ko++; console.log('  KO  ' + name); } };

const GEN = new Date('2027-01-03T10:00:00+01:00');
const CAPODANNO = new Date('2026-12-31T23:30:00Z'); // 00:30 del 1 gennaio 2027 a Roma
const DIC = new Date('2026-12-08T12:00:00+01:00');

console.log('\n== data finta 2027-01-03: anni sceglibili, mese in corso, primo mese Amimi ==');
eq('todayRome', todayRome(GEN), '2027-01-03');
eq('anniCe = [2026, 2027]', anniCe(GEN), [2026, 2027]);
eq('2027: mese in corso = 1', meseInCorso(2027, GEN), 1);
eq('2026 visto a gennaio 2027: 13 = tutti i 12 mesi chiusi', meseInCorso(2026, GEN), 13);
eq('anno futuro: nessun mese', meseInCorso(2028, GEN), 0);
{
  // le pagine tengono i mesi <= mese in corso e chiamano "chiusi" i mesi < mese in corso
  const mesi = Array.from({ length: 12 }, (_, i) => i + 1);
  eq('2026 a gennaio 2027: 12 mesi visibili', mesi.filter((m) => m <= meseInCorso(2026, GEN)).length, 12);
  eq('2026 a gennaio 2027: dicembre e\' chiuso', mesi.filter((m) => m < meseInCorso(2026, GEN)).includes(12), true);
  eq('2027 a gennaio: nessun mese chiuso', mesi.filter((m) => m < meseInCorso(2027, GEN)).length, 0);
}
eq('Amimi 2026 parte da febbraio', primoMeseAmimi(2026), 2);
eq('Amimi 2027 parte da gennaio', primoMeseAmimi(2027), 1);

console.log('\n== confronto a pari giorni della Home: a gennaio contro dicembre dell\'anno prima ==');
eq('mesePrima(2027, 1) = dicembre 2026', mesePrima(2027, 1), { year: 2026, month: 12 });
eq('mesePrima(2026, 12) = novembre 2026', mesePrima(2026, 12), { year: 2026, month: 11 });
eq('finestraMtd 2027-01-03', finestraMtd(GEN), { cur: { year: 2027, month: 1 }, prev: { year: 2026, month: 12 }, day: 3 });
eq('finestraMtd a mezzanotte e mezza di Capodanno (Roma, non UTC)', finestraMtd(CAPODANNO), { cur: { year: 2027, month: 1 }, prev: { year: 2026, month: 12 }, day: 1 });
eq('finestraMtd oggi (dicembre): stesso anno', finestraMtd(DIC), { cur: { year: 2026, month: 12 }, prev: { year: 2026, month: 11 }, day: 8 });
eq('dicembre 2026: anniCe = [2025, 2026]', anniCe(DIC), [2025, 2026]);

console.log('\n== cinture sul sorgente: nessuna lettura del CE inchiodata all\'anno in corso ==');
const api = read('web/src/lib/api.ts');
const fnBody = (name) => {
  const i = api.indexOf(`export async function ${name}(`);
  if (i < 0) return '';
  const j = api.indexOf('\nexport ', i + 10);
  return api.slice(i, j < 0 ? undefined : j);
};
for (const fn of ['fetchCeTotale', 'fetchCeGrid', 'fetchDrillExpense', 'fetchPackagingTariffa', 'fetchDrillCogs', 'fetchDrillSales', 'fetchMargineOrdini', 'fetchMargineSku', 'fetchSconti']) {
  const b = fnBody(fn);
  t(`${fn}: ha il parametro anno`, /anno: number = nowYear\(\)/.test(b.split('\n')[0]));
  t(`${fn}: filtra su anno, non su nowYear() nel corpo`, b !== '' && !/\.eq\('year', nowYear\(\)\)/.test(b));
}
{
  const b = fnBody('fetchNettoMtd');
  t('fetchNettoMtd: niente piu\' "if (m < 2) return null"', b !== '' && !/m < 2\) return null/.test(b));
  t('fetchNettoMtd: usa finestraMtd (data di Roma), non getFullYear del telefono', /finestraMtd\(/.test(b) && !/getFullYear|getMonth\(\)|getDate\(\)/.test(b));
  t('fetchNettoMtd: confronta per (anno, mese), non solo per mese', /Number\(r\.year\) === c\.year/.test(b));
}
{
  const ce = read('web/src/pages/CeDetail.tsx');
  t('CeDetail: chip anno', /<AnnoChips /.test(ce));
  t('CeDetail: fetchCeGrid con l\'anno', /fetchCeGrid\(scope, anno\)/.test(ce));
  for (const f of ['fetchDrillExpense', 'fetchDrillCogs', 'fetchDrillSales', 'fetchPackagingTariffa']) t(`CeDetail: ${f} con l'anno`, new RegExp(f + '\\([^)]*anno\\)').test(ce));
  t('CeDetail: niente mese corrente a livello di modulo', !/^const CUR = /m.test(ce));
  const rep = read('web/src/pages/Report.tsx');
  t('Report: chip anno', /<AnnoChips /.test(rep));
  t('Report: nessuna lettura con nowYear() nel filtro', !/\.eq\('year', nowYear\(\)\)/.test(rep));
  t('Report: gennaio Amimi non escluso a mano (m >= 2)', !/m >= 2\b|month >= 2\b/.test(rep));
  t('Report: CE dettagliato aperto sull\'anno scelto', /onDetail\(anno\)/.test(rep));
  t('Report: niente mese corrente a livello di modulo', !/^const CURRENT_MONTH = /m.test(rep));
  const mar = read('web/src/pages/Margini.tsx');
  t('Margini: chip anno e letture con l\'anno', /<AnnoChips /.test(mar) && /fetchMargineOrdini\(anno\)/.test(mar) && /fetchMargineSku\(anno\)/.test(mar));
  const app = read('web/src/App.tsx');
  t('App: il Cruscotto passa l\'anno al CE dettagliato', /onDetail=\{\(a\) => go\('ce', String\(a\)\)\}/.test(app) && /annoIniziale=/.test(app));
  const home = read('web/src/pages/Home.tsx');
  t('Home: nome del mese prima da finestraMtd (a gennaio "dicembre", non "")', /meseNome\(finestraMtd\(\)\.prev\.month\)/.test(home) && !/meseNome\(nowMonth\(\) - 1\)/.test(home));
}

console.log('\n== conta: giacenza non letta = la conta non parte (magazzino-13, frontend_arch-2) ==');
{
  const b = fnBody('fetchGiacenzaOne');
  t('fetchGiacenzaOne controlla error e lancia', /\{ data, error \}/.test(b) && /if \(error\) throw/.test(b));
  const cf = read('web/src/components/CountForm.tsx');
  t('CountForm: catch della lettura in sysErr', /\.catch\(\(e\) => \{ if \(alive\) setSysErr\(/.test(cf));
  t('CountForm: submit rifiutato con sysErr', /if \(sysErr\) return toast\(/.test(cf));
  t('CountForm: bottone disabilitato con sysErr', /disabled=\{busy \|\| loadingSys \|\| sysErr !== null\}/.test(cf));
  t('CountForm: messaggio chiaro, non "0 pz"', /non letta/.test(cf) && /Riprova/.test(cf));
}

console.log('\n== aliquote imposte 2027 (migr 0229) ==');
{
  const p = 'supabase/migrations/0229_ce_aliquote_2027_provvisoria.sql';
  t('0229 esiste', existsSync(ROOT + p));
  const m = existsSync(ROOT + p) ? read(p) : '';
  t('0229: insert della riga 2027 copiata dalla 2026', /insert into public\.ce_imposte_aliquote[\s\S]*select 2027, ires, irap[\s\S]*where anno = 2026/.test(m));
  t('0229: idempotente (on conflict do nothing)', /on conflict \(anno\) do nothing/.test(m));
  t('0229: nota "provvisoria, da confermare"', /Provvisoria, da confermare/.test(m));
  t('0229: una transazione con conteggi attesi', /^begin;/m.test(m) && /^commit;/m.test(m) && /raise exception/.test(m));
  t('0229: nessun grant', !/\bgrant\b/i.test(m.replace(/^--.*$/gm, '')));
}

console.log('\n== ErrorBoundary unico dentro <main> (frontend_arch-3, commit separato) ==');
{
  const app = read('web/src/App.tsx');
  // l'ultimo <main> e' quello di AppInterna (il primo e' la schermata "Carico…" prima del login)
  const main = app.slice(app.lastIndexOf('<main>'), app.lastIndexOf('</main>'));
  t('dentro <main> c\'e\' un ErrorBoundary con key={tab}', /<main>\s*<ErrorBoundary key=\{tab\} titolo=\{TITOLI\[tab\]\}/.test(app));
  t('chiude prima di </main>', /<\/ErrorBoundary>\s*<\/main>/.test(app));
  t('la barra in basso resta fuori dal boundary', !main.includes('bottomnav') && app.indexOf('className="bottomnav"') > app.lastIndexOf('</main>') && main.includes('<ErrorBoundary key={tab}'));
}

console.log(`\n${ok} ok, ${ko} KO`);
process.exit(ko ? 1 : 0);
