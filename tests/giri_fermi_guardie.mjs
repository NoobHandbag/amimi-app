// tests/giri_fermi_guardie.mjs: guardie sul SORGENTE della migr 0230 (azione B15 del piano di audit di dicembre)
//   node tests/giri_fermi_guardie.mjs
//
// push_eventi_salute() scrive la riga health_log `giri_fermi`: warn se il battito delle spedizioni (health_log
// k = 'shipping_status', created_at) e' fermo da oltre 135 minuti o se sales-guard acceso non scrive da oltre 26 ore.
// Si pinna: soglie e chiavi giuste, severity warn, label che dice quale giro e da quando, le due righe della 0185
// identiche, privilegi invariati, e soprattutto che l'osservatore e' in SOLA LETTURA rispetto alla catena spedizioni
// (nessuna scrittura su shipping_status, nessuna chiamata a edge o pg_net, nessun cron). Ogni guardia testuale ha
// un'autoprova negativa (mutazione in memoria che la deve far diventare rossa). Nessuna rete.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(ROOT + p, 'utf8').replace(/\r\n/g, '\n');
const M230 = read('supabase/migrations/0230_giri_fermi.sql');
const M185 = read('supabase/migrations/0185_push_iscritti.sql');
const RB230 = read('supabase/snippets/0230_rollback_push_eventi_salute.sql');
const noSql = (s) => s.replace(/--[^\n]*/g, '');
const tra = (s, a, b) => { const i = s.indexOf(a); if (i < 0) return ''; const j = s.indexOf(b, i); return j < 0 ? '' : s.slice(i, j + b.length); };
const pianta = (s, da, a) => { if (!s.includes(da)) throw new Error('mutazione non applicabile: ' + da.slice(0, 80)); return s.replace(da, a); };
const FN_INIZIO = 'create or replace function public.push_eventi_salute() returns void';

let ok = 0, ko = 0;
const t = (n, c, extra = '') => { if (c) { ok++; console.log('  ok  ' + n); } else { ko++; console.log('  KO  ' + n + (extra ? '  <- ' + String(extra).slice(0, 200) : '')); } };

// Il blocco giri_fermi: dal commento 0230 dentro la funzione alla fine della funzione
const bloccoGiri = (m) => tra(tra(m, FN_INIZIO, '$fn$;'), '-- 0230: giri esterni fermi', 'end $fn$;');

const contratto = (m) => {
  const fn = tra(m, FN_INIZIO, '$fn$;');
  const g = noSql(bloccoGiri(m));
  return fn !== '' && g !== ''
    && /select max\(h\.created_at\) into v_ship_ultimo from health_log h where h\.k = 'shipping_status';/.test(g)
    && /select max\(h\.created_at\) into v_sales_ultimo from health_log h where h\.k like 'sales\\_%';/.test(g)
    && g.includes("v_ship_fermo := v_ship_ultimo is null or v_ship_ultimo < now() - interval '135 minutes';")
    && g.includes("v_sales_fermo := v_sales_acceso and (v_sales_ultimo is null or v_sales_ultimo < now() - interval '26 hours');")
    && g.includes("key = 'sales_guard_enabled'")
    && g.includes("values (current_date, 'giri_fermi',")
    && g.includes("case when v_ship_fermo or v_sales_fermo then 'warn' else 'ok' end,")
    && g.includes("'giro spedizioni TWS (shipping_status) fermo '") && g.includes("'sales-guard fermo '")
    && (g.match(/at time zone 'Europe\/Rome'/g) || []).length >= 2
    && g.includes('on conflict (day, k) do update set label = excluded.label, n = excluded.n, severity = excluded.severity, created_at = excluded.created_at;')
    // fuori dal blocco dei flag push: dopo l'`end if;` che chiude la parte del modulo
    && fn.indexOf('-- 0230: giri esterni fermi') > fn.lastIndexOf('  end if;\n')
    && m.includes('revoke all on function public.push_eventi_salute() from public, anon, authenticated;')
    && m.includes('grant execute on function public.push_eventi_salute() to service_role;')
    && m.startsWith('-- 0230_giri_fermi.sql') && /\nbegin;\n/.test(m) && m.trimEnd().endsWith('commit;');
};

// Sola lettura rispetto alla catena spedizioni e nessun effetto fuori da health_log
const solaLettura = (m) => {
  const c = noSql(m).toLowerCase();
  return !/(insert\s+into|update|delete\s+from|truncate)\s+(public\.)?shipping_status\b/.test(c)
    && !c.includes('net.http') && !c.includes('shipping-status-sync') && !c.includes('cron.schedule') && !c.includes('cron.unschedule')
    && !/update\s+(public\.)?app_flags|insert\s+into\s+(public\.)?app_flags|app_config/.test(c)
    && !/\bfrom\s+(public\.)?shipping_status\b/.test(c)
    // le sole scritture sono i tre upsert su health_log
    && (c.match(/insert\s+into\s+(\w+\.)?(\w+)/g) || []).every((s) => /health_log$/.test(s))
    && (c.match(/insert\s+into\s+health_log/g) || []).length === 3;
};

// La parte del modulo push (push_eventi_fresh e push_iscritti) e' quella della 0185, riga per riga
const partePush = (m) => tra(tra(m, FN_INIZIO, '$fn$;'), "  if exists (select 1 from app_flags where key = 'push_eventi_enabled'", '  end if;\n');

console.log('\n== 0230: chiave giri_fermi in push_eventi_salute() ==');
t('G1 contratto: shipping_status 135 minuti su created_at, sales_* 26 ore a flag acceso, warn, label con giro e ora di Roma, fuori dal blocco push, solo service_role', contratto(M230));
t('G2 sola lettura: nessuna scrittura o lettura di shipping_status, nessuna edge, pg_net, cron, flag; tre upsert su health_log e basta', solaLettura(M230));
t('G3 parte push della 0185 identica', partePush(M230) !== '' && partePush(M230) === partePush(M185));
t('G4 nessun em dash', !M230.includes(String.fromCharCode(0x2014)) && !RB230.includes(String.fromCharCode(0x2014)));
t('G5 rollback: la funzione dello snippet e\' quella della 0185, con revoke e grant, in una transazione',
  tra(RB230, FN_INIZIO, '$fn$;') !== '' && tra(RB230, FN_INIZIO, '$fn$;') === tra(M185, FN_INIZIO, '$fn$;')
  && RB230.includes('revoke all on function public.push_eventi_salute() from public, anon, authenticated;')
  && RB230.includes('grant execute on function public.push_eventi_salute() to service_role;')
  && /\nbegin;\n/.test(RB230) && RB230.trimEnd().endsWith('commit;'));
t('G6 la prova dentro la migrazione controlla le tre righe, i privilegi e il cron',
  M230.includes("position('''giri_fermi''' in v_def) = 0") && M230.includes("has_function_privilege('anon', 'public.push_eventi_salute()', 'execute')")
  && M230.includes("jobname = 'push-eventi-salute'"));

console.log('\n== autoprove negative ==');
t('A-G1 soglia 135 cambiata, updated_at al posto di created_at, error al posto di warn, sales a flag ignorato, blocco dentro i flag -> visto', [
  pianta(M230, "interval '135 minutes';", "interval '6 hours';"),
  pianta(M230, "select max(h.created_at) into v_ship_ultimo", "select max(h.updated_at) into v_ship_ultimo"),
  pianta(M230, "case when v_ship_fermo or v_sales_fermo then 'warn' else 'ok' end,", "case when v_ship_fermo or v_sales_fermo then 'error' else 'ok' end,"),
  pianta(M230, "v_sales_fermo := v_sales_acceso and (", "v_sales_fermo := ("),
  pianta(M230, "interval '26 hours');", "interval '48 hours');"),
  pianta(pianta(M230, '  end if;\n\n  -- 0230: giri esterni fermi', '\n  -- 0230: giri esterni fermi'), "  on conflict (day, k) do update set label = excluded.label, n = excluded.n, severity = excluded.severity, created_at = excluded.created_at;\nend $fn$;", "  on conflict (day, k) do update set label = excluded.label, n = excluded.n, severity = excluded.severity, created_at = excluded.created_at;\n  end if;\nend $fn$;"),
  pianta(M230, 'revoke all on function public.push_eventi_salute() from public, anon, authenticated;', 'revoke all on function public.push_eventi_salute() from public;'),
].every((m) => !contratto(m)));
t('A-G2 una scrittura su shipping_status, una lettura della tabella, una chiamata pg_net o alla edge -> visto', [
  pianta(M230, "  on conflict (day, k) do update set label = excluded.label, n = excluded.n, severity = excluded.severity, created_at = excluded.created_at;\nend $fn$;", "  on conflict (day, k) do update set label = excluded.label, n = excluded.n, severity = excluded.severity, created_at = excluded.created_at;\n  update shipping_status set note = null;\nend $fn$;"),
  pianta(M230, "from health_log h where h.k = 'shipping_status';", "from shipping_status h;"),
  pianta(M230, 'end $fn$;', "  perform net.http_post('x', '{}'::jsonb);\nend $fn$;"),
  pianta(M230, 'end $fn$;', "  perform 1 where 'shipping-status-sync' is not null;\nend $fn$;"),
  pianta(M230, 'end $fn$;', "  insert into change_log (source) values ('x');\nend $fn$;"),
].every((m) => !solaLettura(m)));
t('A-G3 la parte push cambiata -> visto', partePush(pianta(M230, "interval '30 minutes')),", "interval '60 minutes')),")) !== partePush(M185));

console.log(`\n${ok} ok, ${ko} KO`);
if (ko) process.exit(1);
