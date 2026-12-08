// tests/run_guardie.mjs: guardie su tests/run.mjs e sul workflow che lo chiama (audit 2026-12, azione B1).
//   node tests/run_guardie.mjs
// Perche' esiste: l'elenco a mano del workflow lasciava fuori dalla CI 23 suite offline. Qui si pinna che il workflow non
// torni a un elenco, che ogni escluso abbia motivo e data, e che le suite citate dall'audit restino dentro.
import { readFileSync } from 'node:fs';
import { ESCLUSI, suiteDaLanciare } from './run.mjs';

const wf = readFileSync(new URL('../.github/workflows/amimi-app-tests.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
let ok = 0, ko = 0;
const t = (n, c, extra = '') => { if (c) { ok++; console.log('  ok  ' + n); } else { ko++; console.log('  KO  ' + n + (extra ? '  <- ' + String(extra).slice(0, 200) : '')); } };

console.log('\n== ESCLUSI: motivo e data per ognuno ==');
for (const [f, v] of Object.entries(ESCLUSI)) {
  t(`${f}: motivo non vuoto`, typeof v?.motivo === 'string' && v.motivo.trim().length >= 10, v?.motivo);
  t(`${f}: data AAAA-MM-GG`, /^\d{4}-\d{2}-\d{2}$/.test(v?.data ?? ''), v?.data);
}

console.log('\n== suite che devono girare ==');
const dentro = suiteDaLanciare();
for (const f of ['ce_rettifiche.mjs', 'iva_fuori_ce.mjs', 'chat_bot.mjs', 'run_guardie.mjs', 'cs_closure.mjs', 'shopify_sync_guardie.mjs']) {
  t(`${f} nel giro`, dentro.includes(f));
}
t('run.mjs fuori dal proprio giro', !dentro.includes('run.mjs'));
t('solo file .mjs', suiteDaLanciare(['a.mjs', 'b.sql', 'c.js', 'run.mjs']).join() === 'a.mjs');

console.log('\n== workflow ==');
t('il workflow chiama node tests/run.mjs', /\n\s+run: node tests\/run\.mjs\n/.test(wf));
t('nessun elenco a mano di suite (for t in tests/...)', !/for t in tests\//.test(wf));
t('edge_syntax resta nel suo passo', /run: node tests\/edge_syntax\.mjs/.test(wf));
t('villaggio_catalogo resta dopo la build', wf.indexOf('node tests/villaggio_catalogo.mjs') > wf.indexOf('npm run build'));
t('features e loyalty_smoke restano nel job invarianti-produzione', /invarianti-produzione:[\s\S]*node tests\/features\.mjs[\s\S]*node tests\/loyalty_smoke\.mjs/.test(wf));

console.log(`\n${ok} ok, ${ko} KO`);
process.exit(ko ? 1 : 0);
