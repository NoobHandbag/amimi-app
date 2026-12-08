// tests/db_igiene_guardie.mjs: guardie sul SORGENTE delle migr 0231 e 0232 (piano dell'audit di dicembre, B16 e e B14)
//   node tests/db_igiene_guardie.mjs
//
// 0231: ask_select mette la transazione in sola lettura PRIMA dell'execute, il resto della funzione resta com'era
// (guardie di testo, timeout 5 s, tetto 200 righe, security definer, search_path) e la migrazione non tocca grant ne'
// proprietario. La prova viva e' tests/ask_ro_sola_lettura.sql (a mano, dopo l'apply: non gira in CI).
// 0232: timeout_milliseconds sugli 11 cron con net.http_post (120000 per ads-sync e lead-outreach, 60000 gli altri),
// solo il comando cambia (mai schedule, mai job nuovi o tolti), nessun segreto nel file, nessun cron delle spedizioni,
// pulizia di cron.job_run_details a 14 giorni e a lotti in coda a health-daily, dopo refresh_health_log(), mai VACUUM.
// Ogni controllo e' una funzione del testo: l'autocontrollo in fondo la prova su sorgenti rotti apposta.
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(ROOT + p, 'utf8').replace(/\r\n/g, '\n');
const MIG = 'supabase/migrations/';
const nomi = readdirSync(ROOT + MIG);
const M231 = nomi.includes('0231_ask_select_sola_lettura.sql') ? read(MIG + '0231_ask_select_sola_lettura.sql') : '';
const M232 = nomi.includes('0232_cron_timeout_e_purge.sql') ? read(MIG + '0232_cron_timeout_e_purge.sql') : '';
const PROVA = (() => { try { return read('tests/ask_ro_sola_lettura.sql'); } catch { return ''; } })();
// solo le righe di commento: '%--%' sta dentro le guardie di ask_select
const noComments = (s) => s.replace(/^[ \t]*--[^\n]*/gm, '');
const flat = (s) => s.replace(/\s+/g, ' ').trim();

let ok = 0, ko = 0;
const t = (n, c, extra = '') => { if (c) { ok++; console.log('  ok  ' + n); } else { ko++; console.log('  KO  ' + n + (extra ? '  <- ' + String(extra).slice(0, 200) : '')); } };

// ---- 0231: rilevatori ----
const corpo = (src) => (noComments(src).match(/create or replace function public\.ask_select\(q text\)[\s\S]*?\nend \$function\$;/) ?? [''])[0];
const GUARDIE = [
  "if q !~* '^\\s*select' then raise exception 'solo query SELECT sono consentite'; end if;",
  "if q ~* ';\\s*\\S' then raise exception 'una sola query alla volta'; end if;",
  "if q like '%--%' or q like '%/*%' then raise exception 'commenti non consentiti nella query'; end if;",
  "if q ~* '\\m(insert|update|delete|drop|alter|truncate|grant|revoke|create|comment|copy|vacuum|merge|call|do)\\M' then raise exception 'query non consentita'; end if;",
  "if q ~* '\\m(net|cron|vault|dblink|lo_import|lo_export|pg_read_file|pg_read_binary_file|pg_ls_dir|pg_sleep|pg_settings|current_setting|set_config|http_get|http_post|pg_stat_file|pg_authid|pg_shadow)\\M' then raise exception 'riferimento non consentito'; end if;",
];
// il corpo vivo del 08-12 riletto con pg_get_functiondef, con la sola riga nuova in mezzo
const ATTESO = flat(`create or replace function public.ask_select(q text) returns jsonb language plpgsql security definer
  set search_path to 'public' as $function$ declare r jsonb; begin ${GUARDIE.join(' ')}
  perform set_config('transaction_read_only', 'on', true);
  perform set_config('statement_timeout', '5000', true);
  execute 'select coalesce(jsonb_agg(t), ''[]''::jsonb) from (select * from (' || q || ') sub limit 200) t' into r;
  return r; end $function$;`);
const corpoIdentico = (src) => flat(corpo(src)) === ATTESO;
const solaLetturaPrima = (src) => {
  const c = corpo(src);
  const ro = c.indexOf("perform set_config('transaction_read_only', 'on', true);");
  const ex = c.indexOf("execute 'select coalesce");
  return ro > 0 && ex > ro && !/set_config\('transaction_read_only', *'off'/.test(c);
};
// fuori dal corpo della funzione, che nomina grant e revoke nella sua denylist
const nienteGrant = (src) => !/\b(grant|revoke)\b|owner to|drop function|alter function/i.test(noComments(src).replace(corpo(src), ''));
const transazione = (src) => /^begin;$/m.test(src) && /^commit;$/m.test(src);
const controlliInterni = (src) => /f\.owner <> 'ask_ro'/.test(src) && /not f\.prosecdef/.test(src)
  && /has_function_privilege\('anon', 'public\.ask_select\(text\)', 'execute'\)/.test(src)
  && /has_function_privilege\('service_role', 'public\.ask_select\(text\)', 'execute'\)/.test(src);
const provaViva = (s) => /TEST_OK ask_select sola lettura/.test(s) && /read_only_sql_transaction/.test(s)
  && /current_setting\('transaction_read_only'\) <> 'on'/.test(s) && /where false/.test(s);

// ---- 0232: rilevatori ----
const UNDICI = ['ads-sync-daily', 'ce-guard-daily', 'cs-assist-summary', 'cs-classify', 'cs-sync-poll', 'lead-outreach-cron',
  'loyalty-orders-poll', 'sales-guard-daily', 'shopify-autopush-hourly', 'shopify-stock-hourly', 'shopify-sync-hourly'];
const lista = (src, nome) => {
  const m = noComments(src).match(new RegExp(nome + ' constant text\\[\\] := array\\[([^\\]]*)\\]'));
  return m ? [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]) : null;
};
const attesiGiusti = (src) => JSON.stringify(lista(src, 'attesi')) === JSON.stringify(UNDICI);
const lunghiGiusti = (src) => JSON.stringify(lista(src, 'lunghi')) === JSON.stringify(['ads-sync-daily', 'lead-outreach-cron'])
  && /t := case when j\.jobname = any \(lunghi\) then 120000 else 60000 end;/.test(src);
const soloComando = (src) => {
  const c = noComments(src);
  const alter = [...c.matchAll(/cron\.alter_job\(([^;]*)\);/g)].map((m) => m[1]);
  return alter.length === 2 && alter.every((a) => /command :=/.test(a) && !/schedule|active|database|username/.test(a))
    && !/cron\.(schedule|unschedule)\b/.test(c);
};
const nienteSegreti = (src) => !/https?:\/\/|bearer|eyJ[A-Za-z0-9_-]{10,}|"pin"\s*:|sb_secret_|service_role_key/i.test(src);
const nienteSpedizioni = (src) => !UNDICI.concat(lista(src, 'attesi') ?? []).some((n) => /ship|sped/i.test(n))
  && /jobname ~\* '\(ship\|sped\)' or command ~\* '\(shipping\|spedizion\)'/.test(src);
const contaRaise = (src) => /if n <> 11 then raise exception/.test(src)
  && /trovati is distinct from attesi then\s+raise exception/.test(src)
  && /orari_dopo is distinct from orari_prima then raise exception/.test(src)
  && /command ~\* 'net\\\.http_post' and command !~\* 'timeout_milliseconds'\) then\s+raise exception/.test(src);
const pulizia = (src) => {
  const f = flat(noComments(src));
  return f.includes("'delete from cron.job_run_details where runid in (select runid from cron.job_run_details' || ' where end_time < now() - interval ''14 days'' order by runid limit 20000)'")
    && f.includes("perform cron.alter_job(j.jobid, command := 'select refresh_health_log(); ' || pulizia);")
    && /j\.command !~ '\^\\s\*select refresh_health_log\\\(\\\)\\s\*;\?\\s\*\$'/.test(src);
};
const maiVacuum = (src) => !/\bvacuum\b/i.test(noComments(src));
const riscrittura = (src) => (noComments(src).match(/cmd := regexp_replace\(j\.command, '([^']+)', '\)\),' \|\| E'\\n' \|\| ' {7}timeout_milliseconds := ' \|\| t \|\| '\\1'\);/) ?? [])[1];

// la regex della migrazione provata su comandi della stessa forma di quelli vivi (valori finti)
const finto = (fine) => ` select net.http_post(\n       url := 'https://esempio.invalid/functions/v1/x',\n       headers := '{"Content-Type":"application/json"}'::jsonb,\n       body := '{"action":"run"}'::jsonb || jsonb_build_object('pin', (select value from public.app_flags where key = 'server_pin'))\n     )${fine}`;
const applica = (re, cmd, ms) => cmd.replace(new RegExp(re.replace(/\\s/g, '\\s')), (_m, g1) => `)),\n       timeout_milliseconds := ${ms}${g1}`);

console.log('0231 ask_select in sola lettura');
t('01 migrazione 0231 presente', M231.length > 0);
t("02 corpo identico al vivo del 08-12 piu' la sola riga transaction_read_only", corpoIdentico(M231), flat(corpo(M231)).slice(0, 200));
t("03 sola lettura PRIMA dell'execute, mai rimessa a off", solaLetturaPrima(M231));
t('04 nessun grant, revoke, cambio di proprietario o drop', nienteGrant(M231));
t('05 una transazione', transazione(M231));
t("06 controlli interni: proprietario ask_ro, definer, niente anon/authenticated, service_role tiene l'execute", controlliInterni(M231));
t('07 prova viva tests/ask_ro_sola_lettura.sql (TEST_OK, 25006, where false)', provaViva(PROVA));

console.log('0232 timeout dei cron e pulizia di job_run_details');
t('10 migrazione 0232 presente', M232.length > 0);
t('11 gli 11 cron attesi, in ordine', attesiGiusti(M232), JSON.stringify(lista(M232, 'attesi')));
t('12 120000 solo per ads-sync-daily e lead-outreach-cron, 60000 gli altri', lunghiGiusti(M232));
t('13 alter_job cambia solo il comando, nessun job creato o tolto', soloComando(M232));
t('14 nessun segreto, URL o PIN nel file', nienteSegreti(M232));
t('15 nessun cron delle spedizioni toccato, e il blocco lo controlla', nienteSpedizioni(M232));
t("16 RAISE su conteggi e schedule diversi dall'atteso",contaRaise(M232));
t('17 pulizia a 14 giorni, a lotti di 20000, dopo refresh_health_log in health-daily', pulizia(M232));
t('18 mai VACUUM', maiVacuum(M232));
t('19 una transazione', transazione(M232));
const re = riscrittura(M232);
t('20 regex di riscrittura presente', !!re);
if (re) {
  for (const [fine, ms] of [['', 60000], [' ', 120000], [';\n  ', 60000]]) {
    const prima = finto(fine);
    const dopo = applica(re, prima, ms);
    t(`21 riscrittura su un comando finto che finisce con ${JSON.stringify(fine)}`, dopo !== prima
      && dopo.includes(`'server_pin')),\n       timeout_milliseconds := ${ms}\n     )${fine}`)
      && dopo.replace(`,\n       timeout_milliseconds := ${ms}`, '') === prima, dopo.slice(-120));
  }
  const gia = finto('').replace(/\n {5}\)$/, ',\n       timeout_milliseconds := 60000\n     )');
  t("22 un comando che ha gia' il timeout non combacia (la migrazione non lo riscrive due volte)", applica(re, gia, 60000) === gia);
}

console.log('autocontrollo sui sorgenti rotti');
const rotto = (nome, det, src, da, a) => {
  const s = src.replace(da, a);
  t('A ' + nome, s !== src && !det(s), 'il rilevatore non vede il guasto');
};
rotto('senza la riga di sola lettura', corpoIdentico, M231, "  perform set_config('transaction_read_only', 'on', true);\n", '');
rotto("sola lettura dopo l'execute", solaLetturaPrima, M231, "  perform set_config('transaction_read_only', 'on', true);\n  perform set_config('statement_timeout', '5000', true);\n  execute 'select coalesce(jsonb_agg(t), ''[]''::jsonb) from (select * from (' || q || ') sub limit 200) t' into r;",
  "  perform set_config('statement_timeout', '5000', true);\n  execute 'select coalesce(jsonb_agg(t), ''[]''::jsonb) from (select * from (' || q || ') sub limit 200) t' into r;\n  perform set_config('transaction_read_only', 'on', true);");
rotto('tetto a 500 righe', corpoIdentico, M231, 'sub limit 200', 'sub limit 500');
rotto('guardia dei commenti tolta', corpoIdentico, M231, "  if q like '%--%' or q like '%/*%' then raise exception 'commenti non consentiti nella query'; end if;\n", '');
rotto('grant ad anon', nienteGrant, M231, 'commit;', 'grant execute on function public.ask_select(text) to anon;\ncommit;');
rotto('un cron in meno', attesiGiusti, M232, "'shopify-sync-hourly'];", "'shopify-stock-hourly'];".replace("'shopify-stock-hourly'", "'x'"));
rotto('120000 per tutti', lunghiGiusti, M232, 'then 120000 else 60000 end', 'then 120000 else 120000 end');
rotto('schedule cambiato', soloComando, M232, 'perform cron.alter_job(j.jobid, command := cmd);', "perform cron.alter_job(j.jobid, schedule := '0 * * * *', command := cmd);");
rotto('job nuovo', soloComando, M232, 'commit;', "select cron.schedule('purge', '0 3 * * *', 'select 1');\ncommit;");
rotto('URL nel file', nienteSegreti, M232, 'commit;', "-- https://esempio.invalid\ncommit;");
rotto('cron delle spedizioni negli attesi', nienteSpedizioni, M232, "'shopify-sync-hourly'];", "'shopify-sync-hourly', 'shipping-status'];");
rotto('niente RAISE sul conteggio', contaRaise, M232, 'if n <> 11 then raise exception', 'if false then raise exception');
rotto('pulizia senza lotti', pulizia, M232, ' order by runid limit 20000)', ')');
rotto('pulizia prima del refresh', pulizia, M232, "'select refresh_health_log(); ' || pulizia", "pulizia || '; select refresh_health_log()'");
rotto('VACUUM FULL', maiVacuum, M232, 'commit;', 'vacuum full cron.job_run_details;\ncommit;');

console.log(`\n${ok} ok, ${ko} KO`);
process.exit(ko ? 1 : 0);
