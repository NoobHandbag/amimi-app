// tests/salute_pulita_guardie.mjs: guardie della migr 0233 (Salute senza doppioni, azione A8 dell'audit di dicembre,
// 08-12-2026) e della gravita' unica del web. Tutto sul sorgente, niente rete. I rilevatori sono funzioni del testo,
// provate anche su sorgenti rotti in fondo (autocontrollo).
//   node tests/salute_pulita_guardie.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(ROOT + p, 'utf8').replace(/\r\n/g, '\n');
const MIG = 'supabase/migrations/';
const nomi = readdirSync(ROOT + MIG);
const M = nomi.includes('0233_salute_senza_doppioni.sql') ? read(MIG + '0233_salute_senza_doppioni.sql') : '';
const LIB = read('web/src/lib/api.ts');
const BANNER = read('web/src/components/HealthBanner.tsx');
const PAGINE = ['web/src/pages/Salute.tsx', 'web/src/pages/Premia.tsx', 'web/src/pages/Comportamento.tsx'].map((p) => [p, read(p)]);
const noComments = (s) => s.replace(/--[^\n]*/g, '');
const flat = (s) => s.replace(/\s+/g, ' ').trim();

let ok = 0, ko = 0;
const t = (n, c, extra = '') => { if (c) { ok++; console.log('  ok  ' + n); } else { ko++; console.log('  KO  ' + n + (extra ? '  <- ' + String(extra).slice(0, 200) : '')); } };

// ---- rilevatori ----
const vista = (src) => (noComments(src).match(/create or replace view v_health as[\s\S]*?\nfrom checks;/) ?? [''])[0];
const chiavi = (v) => [...v.matchAll(/^\s*select '([a-z_]+)'(?:::text)?/gm)].map((m) => m[1]);
const funzione = (src) => (noComments(src).match(/create or replace function public\.refresh_health_log\(\)[\s\S]*?\$function\$;/) ?? [''])[0];
const DOPPIONI = ['dup_codice', 'ce_drift_live', 'lost_sales'];
const RESTANO = ['img_missing', 'stock_neg', 'cogs_missing', 'price_missing', 'orders_orphan', 'todo_products', 'shopify_orphan', 'qromo_orphan', 'period_mismatch', 'storage_mb', 'db_mb', 'stock_fermo'];
const vistaGiusta = (src) => {
  const v = vista(src), k = chiavi(v);
  return v.length > 0 && JSON.stringify(k) === JSON.stringify(RESTANO)
    && /when n = 0 then 'ok'::text\s+when k = 'todo_products'::text then 'info'::text/.test(v)
    && !DOPPIONI.some((d) => v.includes(`'${d}'`));
};
// le chiavi di v_health non devono mai essere di un altro scrittore: l'upsert le sovrascriverebbe
const chiaviProprie = (src) => chiavi(vista(src)).every((k) => !/^ce_|^sales_/.test(k) && k !== 'shipping_status');
const upsertSenzaDelete = (src) => {
  const f = flat(funzione(src));
  return f.length > 0 && !/\bdelete\b/i.test(f) && !/\btruncate\b/i.test(f)
    && f.includes('insert into health_log (day, k, label, n, severity, created_at) select current_date, k, label, n, severity, now() from v_health')
    && f.includes('on conflict (day, k) do update set label = excluded.label, n = excluded.n, severity = excluded.severity, created_at = excluded.created_at;');
};
// niente catena spedizioni, niente PIN, niente privilegi allargati, niente cron
const fuoriPerimetro = (src) => {
  const s = noComments(src);
  return /\b(update|delete\s+from|insert\s+into)\s+(public\.)?shipping_status\b/i.test(s) || /server_pin|app_flags|app_config|watchdog_status|accesso/i.test(s)
    || /\bgrant\b|\brevoke\b/i.test(s) || /cron\.(schedule|alter_job|unschedule)|net\.http_(post|get)/i.test(s) || /\bdrop\s/i.test(s);
};
const regolaInfo = (src) => /update alert_rules set severity = 'info' where metrica = 'sales_low_stock'/.test(noComments(src))
  && (noComments(src).match(/update alert_rules/g) || []).length === 1;

console.log('\n== M: migrazione 0233 ==');
t('1  0233_salute_senza_doppioni.sql esiste ed e\' l\'unica 0233', M.length > 0 && nomi.filter((n) => n.startsWith('0233_')).length === 1, nomi.filter((n) => n.startsWith('0233_')).join(','));
t('2  una transazione: begin all\'inizio del codice, commit in fondo', /^begin;$/m.test(M) && /\ncommit;\n$/.test(M));
t('3  v_health: le 12 righe che restano, nell\'ordine di prima, senza i 3 doppioni; todo_products info', vistaGiusta(M), chiavi(vista(M)).join(','));
t('4  stock_neg resta e il motivo e\' scritto (la guardia G16 del Site Auditor la legge da v_health)', chiavi(vista(M)).includes('stock_neg') && /G16/.test(M) && /site-audit-autofix\.mjs/.test(M));
t('5  nessuna chiave di v_health e\' ce_*, sales_* o shipping_status', chiaviProprie(M));
t('6  refresh_health_log: upsert su (day,k), nessuna delete', upsertSenzaDelete(M));
t('7  sales_low_stock a info in alert_rules, una sola update', regolaInfo(M));
t('8  fuori perimetro: niente scritture su shipping_status, PIN, app_flags, grant, cron, pg_net, drop', !fuoriPerimetro(M));
t('9  la prova in transazione controlla 12 righe, doppioni assenti, anon fuori, delete assente',
  flat(M).includes('if (select count(*) from v_health) <> 12 then') && flat(M).includes("if has_table_privilege('anon', 'public.v_health', 'select') then")
  && flat(M).includes("~* 'delete' then") && flat(M).includes("where metrica = 'sales_low_stock' and severity = 'info') <> 1 then"));

console.log('\n== W: web ==');
const pure = (src, nome, torna) => {
  const a = src.indexOf(`// PURE:${nome} (inizio)`), b = src.indexOf(`// PURE:${nome} (fine)`);
  if (a < 0 || b < a) throw new Error(`blocco PURE:${nome} non trovato`);
  return new Function(stripTypeScriptTypes('type HealthRow = any;\n' + src.slice(a, b).replace(/^export /gm, '')) + `\nreturn ${torna};`)();
};
const { sevRank } = pure(LIB, 'health-latest', '{ sevRank }');
t('10 sevRank: bad ed error lo stesso rosso, poi warn, poi ok e info',
  sevRank('bad') === 0 && sevRank('error') === 0 && sevRank('warn') === 1 && sevRank('ok') === 2 && sevRank('info') === 2 && sevRank('') === 2);
const definizioni = (srcs) => srcs.reduce((n, s) => n + (s.match(/const sevRank\s*=/g) || []).length, 0);
t('11 una sola definizione di sevRank nel web (in lib/api.ts)', definizioni([LIB, ...PAGINE.map(([, s]) => s)]) === 1 && /export const sevRank =/.test(LIB));
t('12 Salute, Premia e Comportamento la importano da lib/api', PAGINE.every(([, s]) => /import \{[^}]*\bsevRank\b[^}]*\} from '\.\.\/lib\/api';/.test(s)), PAGINE.filter(([, s]) => !/\bsevRank\b[^}]*\} from '\.\.\/lib\/api'/.test(s)).map(([p]) => p).join(','));
t('13 componiHealth ordina con sevRank, niente copia locale', !/const rank = \(s: string\)/.test(LIB) && LIB.includes('.sort((a, b) => sevRank(a.severity) - sevRank(b.severity) || a.k.localeCompare(b.k));'));
const bannerPulito = (s) => !/ce_drift_live|filteredCe/.test(s) && s.includes('setItems([...bad, ...ceErr]);') && s.includes("r.severity === 'bad' && r.k !== 'stock_fermo'");
t('14 HealthBanner senza il caso speciale di ce_drift_live', bannerPulito(BANNER));

console.log('\n== A: autocontrollo (i rilevatori vedono i guasti) ==');
const rotto = (src, a, b) => { if (!src.includes(a)) throw new Error('pezzo assente: ' + a.slice(0, 60)); return src.replace(a, b); };
if (M) {
  t('15 un doppione rimesso -> KO', !vistaGiusta(rotto(M, "  union all\n  select 'storage_mb'", "  union all\n  select 'lost_sales', 'x', (select 1)\n  union all\n  select 'storage_mb'")));
  t('16 stock_neg tolto -> KO', !vistaGiusta(rotto(M, "  select 'stock_neg', 'Prodotti con giacenza negativa',\n    (select count(*) from v_inventory where giacenza_attuale < 0::numeric)\n  union all\n", '')));
  t('17 todo_products di nuovo warn -> KO', !vistaGiusta(rotto(M, "    when k = 'todo_products'::text then 'info'::text\n", '')));
  t('18 una chiave ce_ in v_health -> KO', !chiaviProprie(rotto(M, "  select 'img_missing'::text as k", "  select 'ce_finta'::text as k")));
  t('19 la delete rimessa nella funzione -> KO', !upsertSenzaDelete(rotto(M, 'begin\n  insert into health_log', "begin\n  delete from health_log where day = current_date;\n  insert into health_log")));
  t('20 senza on conflict -> KO', !upsertSenzaDelete(rotto(M, '  on conflict (day, k) do update\n', '')));
  t('21 una scrittura su shipping_status -> KO', fuoriPerimetro(M + "\nupdate shipping_status set label = 'x';\n"));
  t('22 un grant -> KO', fuoriPerimetro(M + '\ngrant select on v_health to anon;\n'));
}
t('23 una seconda sevRank in una pagina -> KO', definizioni([LIB, ...PAGINE.map(([, s]) => s), "const sevRank = (s) => 0;"]) !== 1);
t('24 il caso speciale rimesso nel banner -> KO', !bannerPulito(BANNER.replace('setItems([...bad, ...ceErr]);', "const filteredCe = ceErr.filter((r) => r.k !== 'ce_drift_live');\n      setItems([...bad, ...filteredCe]);")));

console.log(`\n${ok} ok, ${ko} KO`);
process.exit(ko ? 1 : 0);
