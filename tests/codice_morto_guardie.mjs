// tests/codice_morto_guardie.mjs: guardie sul SORGENTE della pulizia del codice morto (piano audit 2026-12, A1a e A3
// lato repo, 08-12-2026). Pinna che le tre edge tolte (ai-compila, activity-digest, etl-load) non tornino chiamate da
// nessuna parte, che gli export morti del web restino fuori, che il modulo ordini fornitore resti quello di sempre senza
// lo strato AI, e che nessun foglio Excel torni nel repo pubblico.
//   node tests/codice_morto_guardie.mjs
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(ROOT + p, 'utf8').replace(/\r\n/g, '\n');
const noTs = (s) => s.replace(/^\s*\/\/[^\n]*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
const walk = (d) => (existsSync(ROOT + d) ? readdirSync(ROOT + d).flatMap((f) => {
  const p = d + '/' + f;
  if (f === 'node_modules' || f === 'dist') return [];
  return statSync(ROOT + p).isDirectory() ? walk(p) : [p];
}) : []);

let ok = 0, ko = 0;
const t = (n, c, extra = '') => { if (c) { ok++; console.log('  ok  ' + n); } else { ko++; console.log('  KO  ' + n + (extra ? '  <- ' + String(extra).slice(0, 200) : '')); } };

const TOLTE = ['ai-compila', 'activity-digest', 'etl-load'];
const CODICE = ['web/src', 'web/e2e', 'supabase/functions', 'scripts', 'mcp', 'workers', 'integrations', 'etl', 'tests']
  .flatMap(walk).filter((p) => /\.(ts|tsx|mjs|js|gs|py)$/.test(p) && p !== 'tests/codice_morto_guardie.mjs');

console.log('\n== Edge tolte (A3) ==');
const TOML = read('supabase/config.toml');
for (const e of TOLTE) {
  t(`1  ${e}: cartella assente`, !existsSync(ROOT + 'supabase/functions/' + e));
  t(`2  ${e}: nessuna sezione in config.toml`, !TOML.includes(`[functions.${e}]`));
  const chi = CODICE.filter((p) => noTs(read(p)).includes(e));
  t(`3  ${e}: nessun chiamante nel codice (commenti esclusi)`, chi.length === 0, chi.join(', '));
}
t('4  loyalty-proxy-smoke: lo smoke non la chiama piu\' (la edge si cancella dopo il merge)', !noTs(read('tests/loyalty_smoke.mjs')).includes('loyalty-proxy-smoke'));
t('5  corpus-load resta (Dan non ha deciso)', existsSync(ROOT + 'supabase/functions/corpus-load/index.ts') && TOML.includes('[functions.corpus-load]'));

console.log('\n== Web: export e schermate morte (A1a) ==');
const API = read('web/src/lib/api.ts');
for (const f of ['realignShopify', 'syncShopifyStock', 'askData', 'fetchAdsSetInventory', 'fetchExpensesPending', 'fetchActivityDigest', 'fetchFotoProdotti']) {
  t(`6  api.ts non esporta ${f}`, !new RegExp(`export (const|async function|function) ${f}\\b`).test(API));
}
t('7  leadApi.ts non esporta fetchDossier (16 MB); fetchDossierUno resta', !/export async function fetchDossier\(/.test(read('web/src/lib/leadApi.ts')) && /export async function fetchDossierUno\(/.test(read('web/src/lib/leadApi.ts')));
for (const f of ['web/src/components/OrderForm.tsx', 'web/src/components/NewProductForm.tsx', 'web/src/components/FoglioOrdine.tsx', 'web/e2e/ingest.spec.ts']) {
  t(`8  ${f} assente`, !existsSync(ROOT + f));
}
const INGEST = read('web/src/pages/Ingest.tsx');
t('9  Registra: niente "Nuovo prodotto" (i prodotti nascono dagli ordini fornitore)', !/NewProductForm/.test(INGEST) && !/k: 'product'/.test(INGEST) && !/param: 'product'/.test(read('web/src/lib/people.tsx')) && !/registra:product/.test(read('web/src/pages/Home.tsx')));
t('10 Tabelle: niente colonna Netto (net_total sempre NULL)', !/net_total/.test(read('web/src/pages/Tables.tsx')));
t('11 Salute: etl-load fuori dall\'elenco delle edge', !/etl-load/.test(read('web/src/pages/Salute.tsx')));
const FEED = read('web/src/components/ActivityFeed.tsx');
const OCSS = read('web/src/styles/screens/ordini.css');
t('12b ordini.css: niente regole di Ordine da foglio (.fo-*, .ord-modello)', !/FoglioOrdine|\.fo-|\.ord-modello/.test(OCSS));
t('12c csClient: activity-digest non e\' piu\' fra le edge col token', !/activity-digest/.test(read('web/src/lib/csClient.ts')));
t('12 Attivita\' recente: niente riepilogo AI, solo il feed', !/fetchActivityDigest|genSummary|Riepilogo/.test(FEED) && /fetchRecent\(\)/.test(FEED));

console.log('\n== Ordini fornitore: stesso modulo, senza strato AI ==');
const SOF = read('web/src/components/SupplierOrderForm.tsx');
const ORD = read('web/src/pages/Ordini.tsx');
const MAT = read('web/src/lib/matApi.ts');
const MPAGE = read('web/src/pages/Materiali.tsx');
t('13 SupplierOrderForm scrive ancora con createOrderMulti(forn, dataOrd, righe, pin, chi)', /createOrderMulti\(forn, dataOrd, righe, pin, chi\)/.test(SOF));
t('14 SupplierOrderForm non importa piu\' matApi ne\' csClient (nessun login extra per ordinare)', !/lib\/matApi'|lib\/csClient'/.test(SOF) && !/aiPanel|aiCompila/.test(SOF));
t('15 Ordini: bottone "Nuovo ordine fornitore" presente, "Ordine da foglio" e FoglioOrdine assenti', /Nuovo ordine fornitore<\/button>/.test(ORD) && !/FoglioOrdine|Ordine da foglio|fetchMatSettings/.test(ORD));
t('16 matApi: callEdge solo verso mat-api, nessun aiCompila', /async function callEdge\(name: 'mat-api',/.test(MAT) && !/aiCompila|ai-compila'|preparaFoto/.test(noTs(MAT)));
t('17 Materiali: form a mano con file allegati, nessuna chiamata AI', /<FileBox files=\{files\} setFiles=\{setFiles\} \/>/.test(MPAGE) && !/aiCompila|AiBox|settings\.ai/.test(MPAGE) && /Conferma e salva/.test(MPAGE));

console.log('\n== Repo pubblico: niente fogli Excel ==');
const GI = read('.gitignore').split('\n').map((l) => l.trim());
t('18 .gitignore contiene *.xlsx e audit/', GI.includes('*.xlsx') && GI.includes('audit/'));
t('19 nessun .xlsx sotto audit/', !existsSync(ROOT + 'audit') || !walk('audit').some((p) => /\.xlsx$/i.test(p)));
// testi neutri nel repo pubblico: nessuna riga che leghi il foglio tolto a cosa conteneva (il pattern e' spezzato
// per non trovare se stesso)
const NEUTRO = new RegExp('dati ' + 'personali', 'i');
for (const f of ['.gitignore', 'tests/codice_morto_guardie.mjs', 'docs/TRIGGER_MIGRAZIONE.md']) {
  const righe = read(f).split('\n').filter((l) => NEUTRO.test(l) && /xlsx|excel|pre-cutover/i.test(l));
  t(`19b ${f}: nessuna riga sul contenuto del foglio tolto`, righe.length === 0, righe.join(' | '));
}
t('19c TRIGGER_MIGRAZIONE non da\' il percorso del foglio tolto', !/audit\/[^`\s]*\.xlsx/.test(read('docs/TRIGGER_MIGRAZIONE.md')));

console.log('\n== Workflow: ogni suite elencata esiste ==');
const WF = read('.github/workflows/amimi-app-tests.yml');
const elencate = [...WF.matchAll(/tests\/[a-z0-9_]+\.mjs/g)].map((m) => m[0]);
const mancanti = [...new Set(elencate)].filter((p) => !existsSync(ROOT + p));
t('20 nessun test elencato nel workflow manca dal repo', mancanti.length === 0, mancanti.join(', '));
// dal 08-12 la Action lancia tests/run.mjs (ogni tests/*.mjs tranne gli ESCLUSI), non un elenco col nome della suite
t('21 questa suite e\' nel workflow', elencate.includes('tests/codice_morto_guardie.mjs')
  || (/run: node tests\/run\.mjs/.test(WF) && !read('tests/run.mjs').includes("'codice_morto_guardie.mjs'")));
// i due golden di ai-compila sono cancellati: il runner non li deve piu' citare fra gli ESCLUSI
t('22 il runner non esclude test cancellati', !/'(mat_ai_golden|foglio_ordine_golden)\.mjs'/.test(read('tests/run.mjs')));

console.log(`\n${ok} ok, ${ko} KO`);
process.exit(ko ? 1 : 0);
