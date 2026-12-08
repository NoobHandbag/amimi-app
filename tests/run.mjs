// tests/run.mjs: Gate 1 offline in un solo comando. Gira OGNI tests/*.mjs tranne quelli in ESCLUSI, uno dopo l'altro,
// stampa l'output intero di ognuno, poi un riepilogo; esce con 1 se una suite e' rossa (o se un escluso non esiste piu').
//   node tests/run.mjs
// Perche' esiste (audit 2026-12, azione B1): fino all'08-12 il workflow aveva un elenco scritto a mano e 23 suite offline
// non giravano mai in CI (ce_rettifiche, iva_fuori_ce, chat_bot...). Ora una suite nuova entra da sola; per tenerla
// fuori serve una riga qui sotto con il motivo e la data. Lo stesso comando e' la Gate 1 della skill amimi-audit-gate.
import { readdirSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';

const DIR = fileURLToPath(new URL('./', import.meta.url));
const ROOT = fileURLToPath(new URL('../', import.meta.url));

// file -> { motivo, data }. Un file escluso perche' rosso va riparato e tolto da qui, non lasciato.
export const ESCLUSI = {
  'run.mjs': { motivo: 'e\' il runner stesso', data: '2026-12-08' },
  'edge_syntax.mjs': { motivo: 'gira nel suo passo del workflow, prima di questo', data: '2026-12-08' },
  'villaggio_catalogo.mjs': { motivo: 'gira nel suo passo del workflow DOPO npm ci e la build di web/ (impasta su three.js, dist/version.json)', data: '2026-12-08' },
  'features.mjs': { motivo: 'legge la produzione con la chiave di servizio: job invarianti-produzione', data: '2026-12-08' },
  'loyalty_smoke.mjs': { motivo: 'smoke di produzione in rete: job invarianti-produzione', data: '2026-12-08' },
  'flows.mjs': { motivo: 'scrive dati di prova, vuole AMIMI_TEST_URL e AMIMI_TEST_KEY di un progetto non di produzione', data: '2026-12-08' },
  'foglio_ordine_golden.mjs': { motivo: 'golden a mano: SUPABASE_ACCESS_TOKEN, chiave Gemini e foto fuori da git', data: '2026-12-08' },
  'mat_ai_golden.mjs': { motivo: 'golden a mano: SUPABASE_ACCESS_TOKEN, chiave Gemini e documenti fuori da git', data: '2026-12-08' },
  'chat_widget_browser.mjs': { motivo: 'vuole Playwright e il suo Chromium (prova a mano)', data: '2026-12-08' },
  'loyalty_page_harness.mjs': { motivo: 'banco di prova a mano: scrive una cartella da servire nel browser', data: '2026-12-08' },
  'lead_finto_hook.mjs': { motivo: 'modulo di appoggio di lead_letture_errore e lead_seed_indice, non un test', data: '2026-12-08' },
  'lead_finto_lib.mjs': { motivo: 'modulo di appoggio di lead_letture_errore e lead_seed_indice, non un test', data: '2026-12-08' },
  'lead_finto_playwright.mjs': { motivo: 'modulo di appoggio di lead_letture_errore e lead_seed_indice, non un test', data: '2026-12-08' },
};

export function suiteDaLanciare(files = readdirSync(DIR)) {
  return files.filter((f) => f.endsWith('.mjs') && !Object.hasOwn(ESCLUSI, f)).sort();
}

function main() {
  const suite = suiteDaLanciare();
  const fantasmi = Object.keys(ESCLUSI).filter((f) => !existsSync(join(DIR, f)));
  const esiti = [];
  for (const f of suite) {
    console.log(`\n== tests/${f}`);
    const t0 = Date.now();
    const p = spawnSync(process.execPath, [join('tests', f)], { cwd: ROOT, stdio: 'inherit', timeout: 10 * 60 * 1000 });
    const ok = p.status === 0;
    esiti.push({ f, ok, s: ((Date.now() - t0) / 1000).toFixed(1), perche: p.error ? p.error.message : (p.signal ?? `exit ${p.status}`) });
    if (!ok) console.log(`::error::suite KO: tests/${f}`);
  }
  console.log('\n== Riepilogo tests/run.mjs');
  for (const e of esiti) console.log(`  ${e.ok ? 'ok' : 'KO'}  ${e.f}  (${e.s} s)${e.ok ? '' : '  <- ' + e.perche}`);
  console.log(`\n  esclusi (${Object.keys(ESCLUSI).length}):`);
  for (const [f, { motivo, data }] of Object.entries(ESCLUSI)) console.log(`    ${f}  [${data}] ${motivo}`);
  for (const f of fantasmi) console.log(`::error::escluso che non esiste piu' in tests/: ${f} (togli la riga da ESCLUSI)`);
  const ko = esiti.filter((e) => !e.ok).length;
  console.log(`\n  ${esiti.length - ko} ok, ${ko} KO su ${esiti.length} suite`);
  process.exit(ko || fantasmi.length ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
