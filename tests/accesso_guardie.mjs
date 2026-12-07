// tests/accesso_guardie.mjs: login del team su tutta l'app e PIN di servizio (2026-12-07, migr 0226-0228).
//   node tests/accesso_guardie.mjs
// Pinna sul sorgente: (1) ogni edge ha verify_jwt=false fissato in config.toml; (2) le edge chiamate dalla PWA accettano
// il login del team accanto al PIN e lasciano passare l'intestazione authorization; (3) il client non porta piu' il PIN
// pubblico e legge col client della sessione; (4) mcp non apre nessun tool senza token e non manda il PIN pubblico.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(ROOT + p, 'utf8').replace(/\r\n/g, '\n');
let ok = 0, ko = 0;
const t = (n, c, extra = '') => { if (c) { ok++; console.log('  ok  ' + n); } else { ko++; console.log('  KO  ' + n + (extra ? '  <- ' + String(extra).slice(0, 200) : '')); } };

console.log('\n== verify_jwt fissato per ogni edge ==');
const CFG = read('supabase/config.toml');
const FN = readdirSync(ROOT + 'supabase/functions').filter((d) => !d.startsWith('_') && statSync(ROOT + 'supabase/functions/' + d).isDirectory());
for (const f of FN) {
  const m = CFG.match(new RegExp(`\\n\\[functions\\.${f.replace(/-/g, '\\-')}\\]\\nverify_jwt = (\\w+)\\n`));
  t(`1  ${f}: verify_jwt = false in config.toml`, m && m[1] === 'false', m ? m[1] : 'sezione assente');
}

console.log('\n== edge chiamate dalla PWA: login del team accanto al PIN ==');
const PWA_EDGE = ['write-api', 'shopify-sync', 'shopify-stock', 'ads-sync', 'ask-data', 'assistant', 'activity-digest', 'cs-sync'];
const ACC = read('supabase/functions/_shared/accesso.ts');
t('2  accesso.ts: getUser sul token, chiave pubblica rifiutata, dominio del team', /auth\.getUser\(token\)/.test(ACC) && /token\.startsWith\('sb_'\)/.test(ACC) && /EMAIL_TEAM\.test\(email\)/.test(ACC));
const CSAPI = read('supabase/functions/cs-api/index.ts');
t('2b accesso.ts: EMAIL_TEAM uguale a quello di cs-api', ACC.match(/const EMAIL_TEAM = (\/[^\n]+\/);/)?.[1] === CSAPI.match(/const EMAIL_TEAM = (\/[^\n]+\/);/)?.[1]);
for (const e of PWA_EDGE) {
  const s = read(`supabase/functions/${e}/index.ts`);
  t(`3  ${e}: importa utenteTeam`, s.includes("import { utenteTeam } from '../_shared/accesso.ts';"));
  t(`3  ${e}: il cancello prova il login dopo il PIN`, /utenteTeam\(req\)/.test(s) && /PIN errato/.test(s));
  t(`3  ${e}: CORS lascia passare authorization`, /'Access-Control-Allow-Headers': '[^']*authorization/.test(s));
}

console.log('\n== PWA: niente PIN pubblico, un client solo ==');
const walk = (d) => readdirSync(ROOT + d).flatMap((f) => { const p = d + '/' + f; return statSync(ROOT + p).isDirectory() ? walk(p) : [p]; });
const WEB = walk('web/src').filter((p) => /\.(ts|tsx)$/.test(p));
const conX = WEB.filter((p) => /pin\s*[:=]\s*\{?\s*['"]x['"]/.test(read(p)));
t('4  web/src: nessun pin \'x\'', conX.length === 0, conX.join(', '));
t('5  lib/supabase.ts riesporta il client della sessione', /export \{ csClient as supabase \} from '\.\/csClient';/.test(read('web/src/lib/supabase.ts')));
const createClients = WEB.filter((p) => /createClient\(/.test(read(p)));
t('6  un solo createClient nel web (lib/csClient.ts)', createClients.length === 1 && createClients[0].endsWith('lib/csClient.ts'), createClients.join(', '));
const APP = read('web/src/App.tsx');
t('7b Villaggio a se stante: senza sessione solo LoginApp', /if \(session === 'out'\) return <LoginApp \/>/.test(read('web/src/VillaggioApp.tsx')));
t('7  App: senza sessione solo LoginApp', /if \(session === 'out'\) return <LoginApp \/>;/.test(APP) && /return <AppInterna \/>;/.test(APP));
const API = read('web/src/lib/api.ts');
t('8  writeApi e fnCall mandano il token', (API.match(/await authHeaders\(\)/g) ?? []).length >= 4 && /const auth = await authHeaders\(\);/.test(API));

console.log('\n== mcp ==');
const MCP = read('supabase/functions/mcp/index.ts');
t('9  mcp: tools/list senza token = lista vuota', /tools: authed \? TOOLS : \[\]/.test(MCP));
t('10 mcp: tools/call senza token rifiutato prima di ogni tool', /if \(!authed\) return respond\(rpc\(id, \{ \.\.\.textResult\('Richiede il token MCP/.test(MCP));
t('11 mcp: nessun PIN pubblico, PIN di servizio da app_flags', !/pin: 'x'/.test(MCP) && /eq\('key', 'server_pin'\)/.test(MCP));

const LO = read('supabase/functions/lead-outreach/index.ts');
t('11b lead-outreach: il giro del cron vuole il PIN di servizio', LO.includes("if (!(await pinServizioOk(sbc, body.pin))) return json({ error: 'non autorizzato' }, 401);\n    return await giroCron(sbc);"));

console.log('\n== migrazioni ==');
const M27 = read('supabase/migrations/0227_pin_di_servizio.sql');
t('12 0227: PIN casuale, nessun valore scritto, cron riletti da app_flags', /gen_random_bytes\(24\)/.test(M27) && /server_pin/.test(M27) && /cron\.alter_job/.test(M27));
const M28 = read('supabase/migrations/0228_anon_non_legge.sql');
t('13 0228: revoke ad anon su tabelle, sequenze e privilegi di default', /revoke select, insert, update, delete, truncate, references, trigger on all tables in schema public from anon/.test(M28)
  && /alter default privileges for role postgres in schema public revoke all on tables from anon/.test(M28));
t('14 0227: la coda di pg_net (corpi col PIN dei cron) non e\' leggibile da anon, authenticated, ask_ro', /revoke select on net\.http_request_queue, net\._http_response from public, anon, authenticated, ask_ro;/.test(M27));
t('15 0228: niente EXECUTE di PUBLIC sulle funzioni nuove', /alter default privileges for role postgres revoke execute on functions from public;/.test(M28));

console.log('\n== backup: il repo e\' pubblico, nessun dato in chiaro ==');
const BK = read('.github/workflows/db-backup.yml');
t('16 artefatto quotidiano solo cifrato', !/path: db-backup\/\s*\n/.test(BK) && /path: db-backup-json\.tar\.gz\.gpg/.test(BK));
t('17 Release: solo asset .gpg', !/"amimi-\$\{TAG\}\.tar\.gz"/.test(BK) && /for f in "amimi-\$\{TAG\}-json\.tar\.gz\.gpg" "amimi-\$\{TAG\}-full\.tar\.gz\.gpg"; do/.test(BK));

console.log(`\n${ok} ok, ${ko} KO`);
process.exit(ko ? 1 : 0);
