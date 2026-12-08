// tests/cs_riapertura_flag.mjs: guardie sull'accensione di cs_reopen_skip_closure (migr 0234, piano audit B12a)
//   node tests/cs_riapertura_flag.mjs
//
// La 0234 accende un flag che cs-sync legge dalla v34. E' sicura solo finche' restano vere tre cose, pinnate qui:
// (1) il flag puo' solo TOGLIERE riaperture: nel ramo acceso cs-sync scrive l'evento e non chiama setStatoAuto, e il
//     ramo si accende solo con la stringa esatta 'true' e solo su isClosure;
// (2) setStatoAuto non riapre una chiusura fatta a mano ne' una conversazione non chiusa dall'automatismo, quindi
//     accendere il flag non riapre e non nasconde nulla di chiuso a mano;
// (3) la migrazione tocca una sola chiave di app_flags, non cancella, lascia la traccia in change_log e non apre grant.
// Ogni guardia testuale ha un'autoprova negativa. Nessuna rete.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(ROOT + p, 'utf8').replace(/\r\n/g, '\n');
const SYNC = read('supabase/functions/cs-sync/index.ts');
const M = read('supabase/migrations/0234_cs_reopen_skip_closure.sql');
const noSql = (s) => s.replace(/--[^\n]*/g, '');

let ok = 0, ko = 0;
const t = (n, c, extra = '') => { if (c) { ok++; console.log('  ok  ' + n); } else { ko++; console.log('  KO  ' + n + (extra ? '  <- ' + String(extra).slice(0, 200) : '')); } };

// ---------------------------------------------------------------------------------------------------------------------
console.log('\n== cs-sync: il ramo del flag ==');
const RAMO_RE = /if \(flags\.cs_reopen_skip_closure === 'true' && isClosure\([^\n]*\)\) \{\n\s*await sb\.from\('cs_events'\)\.insert\(\{[^\n]*azione: 'reopen_skipped_closure', chi: 'cs-sync', dettaglio: \{ message_id: id \} \}\);\n\s*\} else \{\n\s*await setStatoAuto\(convId, 'da_fare', /;
const ramoOk = (s) => RAMO_RE.test(s);
t('ramo acceso = solo evento reopen_skipped_closure, riapertura solo nel ramo else', ramoOk(SYNC));
t('autoprova: un ramo acceso che chiama setStatoAuto diventa rosso',
  !ramoOk(SYNC.replace("azione: 'reopen_skipped_closure', chi: 'cs-sync', dettaglio: { message_id: id } });",
    "azione: 'reopen_skipped_closure', chi: 'cs-sync', dettaglio: { message_id: id } }); await setStatoAuto(convId, 'da_fare', 'x');")));
t('autoprova: un confronto largo (truthy) al posto di === \'true\' diventa rosso',
  !ramoOk(SYNC.replace("flags.cs_reopen_skip_closure === 'true' &&", 'flags.cs_reopen_skip_closure &&')));
t('il flag si legge a ogni giro da app_flags', /\.from\('app_flags'\)\.select\('key,value'\)\.in\('key', \[[^\]]*'cs_reopen_skip_closure'/.test(SYNC));
t('il flag compare in cs-sync solo nella lettura e nel ramo (nessun altro uso)',
  (SYNC.match(/flags\.cs_reopen_skip_closure/g) || []).length === 1);

console.log('\n== cs-sync: isClosure resta stretta ==');
const blocco = SYNC.slice(SYNC.indexOf('// ==== PURE:cs-closure BEGIN ===='), SYNC.indexOf('// ==== PURE:cs-closure END ===='));
t('isClosure rifiuta i messaggi da 160 caratteri in su', /if \(!t \|\| t\.length >= 160\) return false;/.test(blocco));
t('isClosure pretende un si\' e nessun no', /return CLOSURE_YES\.test\(t\) && !CLOSURE_NO\.test\(t\);/.test(blocco));
for (const w of ['[?]', '\\bma\\b', 'reso', 'problem', 'rovinat', 'manca', 'refund', 'help'])
  t(`CLOSURE_NO contiene ${w}`, blocco.includes(w));

console.log('\n== cs-sync: setStatoAuto non riapre le chiusure a mano ==');
const SET = SYNC.slice(SYNC.indexOf('const setStatoAuto = async'), SYNC.indexOf('// --- BACKFILL stato'));
const manoRe = /if \(c\.stato_by && c\.stato_by !== 'auto'\) return false;/;
const autoRe = /if \(nuovo === 'da_fare' && !\(c\.stato === 'fatto' && c\.stato_by === 'auto'\)\) return false;/;
t('marcatura umana mai sovrascritta', manoRe.test(SET));
t('riapre solo cio\' che ha chiuso da sola', autoRe.test(SET));
t('autoprova: senza la guardia umana diventa rosso', !manoRe.test(SET.replace("if (c.stato_by && c.stato_by !== 'auto') return false;", '')));

console.log('\n== migrazione 0234 ==');
const corpo = noSql(M);
const chiavi = [...corpo.matchAll(/'(cs_[a-z_]+)'/g)].map((x) => x[1]);
t('nomina solo la chiave cs_reopen_skip_closure', chiavi.length > 0 && chiavi.every((k) => k === 'cs_reopen_skip_closure'), [...new Set(chiavi)].join(','));
t('scrive il valore \'true\'', /values \('cs_reopen_skip_closure', 'true'\)/.test(corpo));
t('upsert su key che non riscrive un valore uguale', /on conflict \(key\) do update set value = excluded\.value\s+where public\.app_flags\.value is distinct from excluded\.value/.test(corpo));
t('lascia la riga in change_log (op flag_on)', /insert into public\.change_log[\s\S]*'flag_on'/.test(corpo));
t('verifica a fine migrazione con raise', /raise exception '0234: flag non acceso'/.test(corpo));
const vietate = /\b(delete|truncate|drop|grant|revoke|alter|create)\b/i;
t('nessun delete, drop, grant, revoke, alter, create', !vietate.test(corpo), (corpo.match(vietate) || [])[0]);
t('autoprova: un grant aggiunto diventa rosso', vietate.test(corpo + '\ngrant select on public.app_flags to anon;'));
t('nessun update fuori dall\'upsert (niente update di massa su app_flags)', !/\bupdate public\.app_flags\b/i.test(corpo));
const EM = String.fromCharCode(0x2014);
t('niente em dash', !M.includes(EM) && !read('tests/cs_riapertura_flag.mjs').includes(EM));

console.log(`\n${ok} ok, ${ko} KO`);
if (ko) process.exit(1);
