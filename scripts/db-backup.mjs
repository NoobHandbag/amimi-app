// Daily LOGICAL backup of the amimi-app Supabase DB.
// Reads every business table with the project's SERVICE key (scripts/chiave-servizio.mjs: SUPABASE_KEY, or the secret key
// fetched with SUPABASE_ACCESS_TOKEN; the public key reads nothing since migr 0228, 2026-12-07) and writes
// one JSON file per table. The SCHEMA (tables/views/functions) is versioned in supabase/migrations/.
// RESTORE: apply supabase/schema.sql (the STRUCTURE), then re-insert each JSON via the service role
// NB (01-08): la struttura NON si ricrea piu' dalle migrazioni. Provato: 4 file mancavano, 2 avevano
// lo stesso numero, 9 sono segnaposto, e la 0050 fa ROLLBACK su un DB vuoto (guardia sul CE, corretta).
// La fonte della struttura e' `supabase/schema.sql`, aggiornato da `scripts/schema-dump.mjs`.
// Il piano Supabase e' FREE: la piattaforma NON fa backup. Questa e' l'unica rete di sicurezza.
// (same pattern as supabase/functions/etl-load). app_flags/app_config are intentionally NOT backed
// up here (locked to service-role; they hold config/secrets, not business data).
import { writeFileSync, mkdirSync } from 'node:fs';
import { chiaveServizio } from './chiave-servizio.mjs';

const URL = process.env.SUPABASE_URL || 'https://imszbjeyplaiovylhkgl.supabase.co';
const KEY = await chiaveServizio();

const TABLES = [
  'products', 'product_aliases', 'suppliers', 'negozi', 'purchases', 'qromo_sales',
  'shopify_orders', 'shopify_line_items', 'gifts_offline', 'b2b_movements', 'expenses',
  'meta_ads_daily', 'counts', 'returns', 'stock_adjustments', 'supplier_orders',
  'shopify_stock', 'change_log', 'ce_totale_monthly', 'ce_totale_manual', 'health_log',
  // Aggiunte audit 2026-07-06 (A11): ce_snapshots e' la BASELINE del drift dei mesi chiusi —
  // senza, un restore silenzia per sempre ce-guard. Le altre due sono config anon-readable.
  'ce_snapshots', 'shopify_catalog', 'non_product_codici',
  // 0154: parametri della riga compenso_soci del CE (senza, un restore azzera il compenso e manda in drift i mesi chiusi).
  'ce_compensi_soci',
  // 0212: rettifiche dei mesi (senza, un restore toglie la rettifica COGS e manda in drift i mesi chiusi) e aliquote delle imposte stimate.
  'ce_rettifiche', 'ce_imposte_aliquote',
];
const PAGE = 1000;

mkdirSync('db-backup', { recursive: true });
const manifest = { generated_at: new Date().toISOString(), source: URL, tables: {} };

for (const t of TABLES) {
  try {
    const rows = [];
    let failed = null;
    for (let from = 0; ; from += PAGE) {
      const r = await fetch(`${URL}/rest/v1/${t}?select=*`, {
        headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, Range: `${from}-${from + PAGE - 1}` },
      });
      // 2026-09-14 (audit gate A7): un non-2xx su UNA QUALSIASI pagina e' un ERRORE, non solo sulla prima. Prima un
      // 504 dopo la prima pagina usciva dal loop e il file veniva scritto TRONCO come se il backup fosse completo,
      // e la guardia di completezza (che guarda solo `skipped`/`error`) non lo vedeva.
      if (!r.ok) { failed = `HTTP ${r.status} a partire dalla riga ${from}`; break; }
      const batch = await r.json();
      rows.push(...batch);
      if (batch.length < PAGE) break;
    }
    if (failed) { manifest.tables[t] = { error: failed }; console.log(`${t}: ERRORE ${failed} (file NON scritto)`); continue; }
    writeFileSync(`db-backup/${t}.json`, JSON.stringify(rows));
    manifest.tables[t] = { rows: rows.length };
    console.log(`${t}: ${rows.length} rows`);
  } catch (e) {
    manifest.tables[t] = { error: String(e) };
    console.log(`${t}: ERROR ${e}`);
  }
}
writeFileSync('db-backup/_manifest.json', JSON.stringify(manifest, null, 2));
console.log('backup complete:', Object.keys(manifest.tables).length, 'tables');

// Guardia di completezza (C34): un backup parziale (key ruotata, tabella rinominata) NON deve
// passare come verde. Se una tabella e' stata saltata/errata, esci non-zero cosi' l'Action mostra rosso.
const broken = TABLES.filter((t) => manifest.tables[t]?.skipped != null || manifest.tables[t]?.error != null);
if (broken.length) {
  console.error('BACKUP INCOMPLETO — tabelle non salvate:', broken.join(', '));
  process.exit(1);
}
