// tests/loyalty_guardie.mjs: guardie sul SORGENTE del modulo Premia (loyalty-proxy v14, loyalty-orders v4, migr 0136-0150,
// pagina Area Membri, config.toml). Quest audit Area Membri, Fase 6 (2026-09-21); pagina a soli punti del 2026-10-11.
//   node tests/loyalty_guardie.mjs
//
// Classe non collaudabile a runtime (compare solo con tap concorrenti, firme rigiocate, PostgREST che risponde male o
// Shopify che ritira una versione): si legge il sorgente e si verifica che ogni fix resti al suo posto. Ogni pin cita
// il finding dell'audit (Cowork12/projects/Premia_Area_Membri_2026-09/07_AUDIT_1_logico.md e 07_AUDIT_2_tecnico.md)
// che lo ha generato. Le prove vive (RPC sull'account di test, smoke di produzione) stanno in tests/loyalty_smoke.mjs
// e nel report di Fase 6.
import { readFileSync, readdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(ROOT + p, 'utf8').replace(/\r\n/g, '\n');
const PROXY = read('supabase/functions/loyalty-proxy/index.ts');
const ORDERS = read('supabase/functions/loyalty-orders/index.ts');
const PAGE = read('supabase/functions/loyalty-page/src/index.html');
const M136 = read('supabase/migrations/0136_loyalty_hardening.sql');
const TOML = read('supabase/config.toml');
const noComments = (s) => s.replace(/^\s*\/\/[^\n]*$/gm, '');
const P = noComments(PROXY), O = noComments(ORDERS);

let ok = 0, ko = 0;
const t = (n, c, extra = '') => { if (c) { ok++; console.log('  ok  ' + n); } else { ko++; console.log('  KO  ' + n + (extra ? '  <- ' + String(extra).slice(0, 200) : '')); } };

console.log('\n== T20: Admin API pinnata, niente 2024-01 ==');
t('1  loyalty-proxy: API_VERSION = 2026-07', /const API_VERSION = '2026-07'/.test(PROXY));
t('2  loyalty-orders: API_VERSION = 2026-07', /const API_VERSION = '2026-07'/.test(ORDERS));
t('3  nessun admin/api/2024-01 nelle due edge', !/admin\/api\/2024-01/.test(P + O));
t('4  loyalty-orders: GraphQL, nessuna orders.json REST', /graphql\.json/.test(O) && !/orders\.json/.test(O));
t('5  loyalty-orders: versione servita letta e confrontata (x-shopify-api-version)', /x-shopify-api-version/.test(O) && /versionMismatch\(\)/.test(O));

console.log('\n== T1/T2: firma fresca, PIN sul cron ==');
t('6  loyalty-proxy: freschezza firma (MAX_SKEW_SEC + stale_signature 401)', /const MAX_SKEW_SEC = 300/.test(PROXY) && /return json\(\{ error: 'stale_signature' \}, 401\)/.test(P));
t('7  loyalty-proxy: freschezza controllata DOPO la firma e PRIMA dell\'identita\'', P.indexOf("'bad_signature'") > 0 && P.indexOf("'bad_signature'") < P.indexOf("'stale_signature'") && P.indexOf("'stale_signature'") < P.indexOf("params.get('logged_in_customer_id')"));
t('8  loyalty-proxy: identita\' solo dai param firmati (mai customer dal body)', !/body[^\n]*customer/i.test(P));
t('9  loyalty-orders: PIN come le altre edge (sha256(body.pin) = app_config.pin_hash)', /\(await sha256hex\(String\(body\.pin\)\)\) !== cfg\.pin_hash\) return json\(\{ error: 'PIN errato' \}, 401\)/.test(O));
t('10 loyalty-orders: il PIN viene prima di ogni chiamata Shopify', O.indexOf("'PIN errato'") > 0 && O.indexOf("'PIN errato'") < O.indexOf('const gql = '));

console.log('\n== L1/L2/L7/L8: watermark, lotti, parziali, finestra ==');
t('11 loyalty-orders: date per epoch (Date.parse), mai confronto di stringhe col floor', /Date\.parse\(o\.createdAt\)/.test(O) && !/String\(o\.created_at\) >= floor/.test(O));
t('12 loyalty-orders: giro a lotti (lottoAccrediti con tetto MAX_CREDIT_RUN dopo i gia\' accreditati, v4), niente rifiuto in blocco', /lottoAccrediti\(cands, gSet, MAX_CREDIT_RUN\)/.test(O) && !/niente accredito/.test(O));
t('13 loyalty-orders: partially_refunded accreditabili (poi stornati in proporzione)', /o\.status === 'PARTIALLY_REFUNDED'/.test(O));
t('14 loyalty-orders: finestra allargata all\'ultimo giro (loyalty_orders_last_run)', /loyalty_orders_last_run/.test(O) && /lastRunMs - 3600000/.test(O));
t('15 loyalty-orders: il cursore avanza solo a giro pulito', /if \(!errors\.length\) \{\s*\n\s*const \{ error: curErr \}/.test(O));
t('16 loyalty-orders: ordini di test e senza cliente mai accreditati', /!o\.test && !!o\.customer/.test(O));
t('17 loyalty-orders: backfill con since obbligatorio e until = watermark di default', /'since' \(ISO\) obbligatorio/.test(O) && /body\.until \? Date\.parse\(String\(body\.until\)\) : launchMs/.test(O));
t('18 loyalty-orders: flag OFF = nessuna scrittura, dryRun/diag leggibili', /if \(!enabled && !dryRun\) return json\(\{ state: 'off' \}\)/.test(O));

console.log('\n== L3/L4/L5/L6: RPC atomiche e storno ==');
t('19 loyalty-proxy: coccola/memory via loyalty_award_daily, niente award() non atomico', /rpc\('loyalty_award_daily'/.test(P) && !/const award = async/.test(P));
t('20 migr 0136: loyalty_award_daily con guardia sulla data nella stessa transazione', /loyalty_award_daily/.test(M136) && /last_coccola is null or last_coccola < p_day/.test(M136) && /get diagnostics v_gate = row_count/.test(M136));
t('21 migr 0136: claim idempotente (redemption del cliente e del premio, codice esistente restituito)', /where id = p_redemption_id and shopify_customer_id = p_customer and reward_key = p_reward_key/.test(M136) && /if v_existing is not null then return v_existing/.test(M136));
t('22 migr 0136: il ramo already risponde solo al proprietario dell\'idemp', /if v_ex\.shopify_customer_id is distinct from p_customer then/.test(M136));
t('23 migr 0136: storno proporzionale idempotente (loyalty_order_reversals + loyalty_reverse_order, mai sotto zero)', /create table if not exists loyalty_order_reversals/.test(M136) && /loyalty_reverse_order/.test(M136) && /v_delta := least\(v_delta, v_balance\)/.test(M136));
t('24 migr 0136: coda DB v_loyalty_refunds_due con security_invoker', /create or replace view v_loyalty_refunds_due with \(security_invoker = true\)/.test(M136));
t('25 loyalty-orders: storno chiamato da due fonti (finestra Shopify + coda DB)', /rpc\('loyalty_reverse_order'/.test(O) && /v_loyalty_refunds_due/.test(O));
t('26 loyalty-orders: accredito con order_name (RPC a 5 argomenti)', /p_order_name: o\.name/.test(O));

console.log('\n== T16: cinture di schema ==');
for (const c of [
  'loyalty_points_points_nonneg check (points >= 0)',
  "loyalty_redemptions_status_chk check (status in ('pending','fulfilled','failed'))",
  'loyalty_redemptions_reward_fk foreign key (reward_key) references loyalty_rewards(key)',
  'loyalty_reward_codes_redemption_fk foreign key (redemption_id) references loyalty_redemptions(id)',
  'loyalty_reward_codes_redemption_uq on loyalty_reward_codes (redemption_id) where redemption_id is not null',
  'loyalty_order_credits_points_pos check (points > 0)',
]) t('27 cintura ' + c.split(' ')[0], M136.includes(c));
t('28 migr 0136: pre-check dei dati prima di ogni cintura (si ferma intera)', /raise exception 'pre-check: loyalty_points\.points < 0'/.test(M136));

console.log('\n== T9 + letture controllate (Regola 20) ==');
t('29 loyalty-proxy: rewards legge catalogo e storico con errori controllati (503)', /error: catErr/.test(P) && /error: mineErr/.test(P) && /if \(catErr \|\| mineErr \|\| points === null\) return json\(\{ error: 'read_failed' \}, 503\)/.test(P));
t('30 loyalty-proxy: flag letti con retryOnce, null = 503 (mai off per un errore)', /const readFlag = async/.test(P) && (P.match(/=== null\) return json\(\{ error: 'read_failed' \}, 503\)/g) || []).length >= 4);
t('31 loyalty-proxy: app_flags letto solo dal segreto, da readFlag, da readFlagFor (v12) e dalla rotta club (v14)', (P.match(/from\('app_flags'\)/g) || []).length === 4);
t('32 loyalty-proxy: la RPC di premio ha il retryOnce (idempotente per giorno), l\'upsert del clicker no', /retryOnce\(\(\) => sb\.rpc\('loyalty_award_daily'/.test(P) && !/retryOnce\(\(\) => sb\.from\('loyalty_points'\)\s*\n?\s*\.upsert/.test(P));

console.log('\n== S1/T33: guardaroba dal DB ==');
t('33 loyalty-proxy: guardaroba da loyalty_order_credits.order_name', /from\('loyalty_order_credits'\)\.select\('order_name'\)/.test(P));
t('34 loyalty-proxy: chiave capo = codice_norm (ripiego codice)', /String\(i\.codice_norm \|\| i\.codice \|\| ''\)/.test(P));
t('35 loyalty-proxy: wardrobe null (non leggibile) distinto da [] e wardrobe_source in state', /wardrobe_source: ward\.source/.test(P) && /items: null, source: 'error'/.test(P));
t('36 loyalty-proxy: wear non scrive se il possesso non e\' verificabile', /if \(ward\.items === null\) return json\(\{ error: 'read_failed' \}, 503\)/.test(P));
t('37 loyalty-proxy: visite registrate (loyalty_visit) senza bloccare state', /rpc\('loyalty_visit'/.test(P));

console.log('\n== Pagina Area Membri (bundle D) ==');
t('38 pagina: escape di tutto cio\' che entra in innerHTML (esc)', /const esc = s => String\(s \?\? ''\)\.replace/.test(PAGE) && /esc\(rw\.label\)/.test(PAGE) && !/'<h4>'\+rw\.label\+/.test(PAGE));
t('39 pagina: fetch con rete assente gestita (status 0, error network)', /catch\(e\) \{ return \{ status:0, data:\{ error:'network' \} \}; \}/.test(PAGE));
t('40 pagina (v14): nessun livello, timbro, nanna o "indossa"', !/tierOf|nextTier|stampEvery|stampsForReward|Amica Speciale|Amica del Cuore|btnNanna|data-codice|api\('nanna'|api\('wear'/.test(PAGE));
t('41 pagina: guardaroba non leggibile (null) mostrato come tale', /items===null/.test(PAGE));

console.log('\n== config.toml: verify_jwt pinnato per le tre edge ==');
for (const fn of ['loyalty-proxy', 'loyalty-orders', 'loyalty-page']) t('42 [functions.' + fn + '] verify_jwt = false', new RegExp('\\[functions\\.' + fn + '\\]\\s*\\n(?:[^\\[\\n]*\\n)*?verify_jwt = false').test(TOML));

console.log('\n== migrazioni: una sola 0135, 0136, 0137 e 0141 ==');
const migs = readdirSync(ROOT + 'supabase/migrations');
for (const n of ['0135_', '0136_', '0137_', '0141_']) t('43 esattamente una migrazione ' + n + '*', migs.filter((f) => f.startsWith(n)).length === 1, migs.filter((f) => f.startsWith(n)).join(','));

// ---- v12 (2026-09-22, brief M4b): profilo + compleanno, tier cumulato, bonus seconda borsa (migr 0141) ----
const M140 = read('supabase/migrations/0141_loyalty_profilo_tier_bonus.sql');
console.log('\n== migr 0141: flag OFF, UNIQUE a DB, privacy, cron dopo le 06:12 ==');
t('44 tre flag nuovi a false + cursore since vuoto', /\('loyalty_profile_enabled',\s+'false'\)/.test(M140) && /\('loyalty_tier_lifetime_enabled',\s+'false'\)/.test(M140) && /\('loyalty_bonus_second_enabled',\s+'false'\)/.test(M140) && /\('loyalty_bonus_second_since',\s+''\)/.test(M140));
t('45 loyalty_profiles senza anno di nascita (solo birth_day/birth_month)', /birth_day\s+smallint/.test(M140) && /birth_month\s+smallint/.test(M140) && !/birth_year/.test(M140) && !/data_nascita|birth_date/.test(M140));
t('46 check sulla data valida (31/02 rifiutato) e materiale su lista chiusa', /when 2 then 29 when 4 then 30 when 6 then 30 when 9 then 30 when 11 then 30 else 31/.test(M140) && /'cavallino', 'cocco', 'vernice', 'pelle liscia', 'cotone', 'nessuna preferenza'/.test(M140));
t('47 RLS + REVOKE sulle tre tabelle nuove', ['loyalty_profiles', 'loyalty_birthday_awards', 'loyalty_bonus_second'].every((tb) => new RegExp('alter table ' + tb + ' enable row level security;\\s*\\nrevoke all on ' + tb + ' from anon, authenticated;').test(M140)));
t('48 ask_ro non legge giorno e mese di nascita', /grant select \(shopify_customer_id, materiale_preferito, consenso_compleanno, completed_at, created_at, updated_at\) on loyalty_profiles to ask_ro/.test(M140) && !/grant select on loyalty_profiles/.test(M140));
t('49 UNIQUE parziali su loyalty_events: profile_complete, bonus_second, birthday (cliente+anno)', /loyalty_events_profile_complete_uq on loyalty_events \(shopify_customer_id\) where source = 'profile_complete'/.test(M140) && /loyalty_events_bonus_second_uq\s+on loyalty_events \(shopify_customer_id\) where source = 'bonus_second'/.test(M140) && /loyalty_events_birthday_uq\s+on loyalty_events \(shopify_customer_id, \(meta->>'year'\)\) where source = 'birthday'/.test(M140));
t('50 +10 profilo: gate completed_at sotto lock + insert evento ON CONFLICT (mai controllo-e-poi-inserisco)', /for update;/.test(M140) && /where shopify_customer_id = p_customer and completed_at is null/.test(M140) && /on conflict \(shopify_customer_id\) where source = 'profile_complete' do nothing/.test(M140));
t('51 data bloccata dopo il primo salvataggio (birthday_locked)', /v_locked := true/.test(M140) && /'birthday_locked', v_locked/.test(M140));
t('52 compleanno: +20 una volta per anno, 30 giorni di anticipo, 29/02 -> 28/02, tetto per giro', /on conflict \(shopify_customer_id, year\) do nothing/.test(M140) && /v_lead constant int := 30/.test(M140) && /make_date\(p_year, 2, 28\)/.test(M140) && /limit p_max \+ 1/.test(M140));
t('53 giri: NO-OP a flag spento con riga health_log, errore in health_log come error (Regola 20a)', (M140.match(/return jsonb_build_object\('state', 'off'\)/g) || []).length === 2 && (M140.match(/exception when others then\s*\n\s*v_err := sqlerrm;/g) || []).length === 2 && /v_sev := 'error'/.test(M140));
t('54 cron dopo refresh_health_log (06:00) e loyalty_health_check (06:12)', /'loyalty-birthday-daily', '20 6 \* \* \*'/.test(M140) && /'loyalty-bonus-second-daily', '25 6 \* \* \*'/.test(M140));
t('55 bonus: +50 una volta (PK cliente), 2° ordine entro 90 giorni, dopo since, storno se rimborsato per intero, mai sotto zero', /on conflict \(shopify_customer_id\) do nothing;\s*\n\s*if not found then v_skip/.test(M140) && /interval '90 days'/.test(M140) && /s\.second_order_at >= v_since/.test(M140) && /s\.second_fully_refunded/.test(M140) && /v_delta := least\(r\.points - r\.points_reversed, coalesce\(v_balance, 0\)\)/.test(M140));
const M140code = M140.replace(/^\s*--[^\n]*$/gm, '');
t('56 bonus: legge loyalty_order_credits e shopify_orders (core SOLO in lettura), nessuna scrittura core ne\' write-api nel codice', /from loyalty_order_credits c/.test(M140code) && /left join shopify_orders o on o\.order_id = c\.order_name/.test(M140code) && !/insert into shopify_|update shopify_|delete from shopify_|write-api|write_api/.test(M140code));
t('57 v_loyalty_members: punti_cumulati e tier_cumulato in coda, tier_saldo intatto', /as tier_saldo,/.test(M140) && /as punti_cumulati,\s*\n\s*loyalty_tier_of\(.*\) as tier_cumulato\s*\nfrom loyalty_points p/.test(M140));
t('58 cumulato = tutto tranne i riscatti', /where shopify_customer_id = p_customer and source <> 'redeem'/.test(M140) && /case when e\.source <> 'redeem' then e\.delta end/.test(M140));
t('59 nessuna colonna aggiunta a tabelle core', !/alter table (shopify_|products|purchases|sales|expenses|app_config)/.test(M140));

console.log('\n== loyalty-proxy v12: profile / profile_save additive ==');
t('60 azioni profile e profile_save presenti, dopo firma e identita\'', P.indexOf("action === 'profile'") > P.indexOf("params.get('logged_in_customer_id')") && /action === 'profile_save'/.test(P));
t('61 readFlagFor: true/false/lista di clienti, null = 503', /const readFlagFor = async/.test(P) && /v\.split\(','\)\.map\(\(s\) => s\.trim\(\)\)\.includes\(customerId\)/.test(P) && /if \(profOn === null \|\| tierOn === null \|\| bonusOn === null\) return json\(\{ error: 'read_failed' \}, 503\)/.test(P));
t('62 profile: stato dalla RPC loyalty_profile_state con errore controllato (503)', /rpc\('loyalty_profile_state'/.test(P) && /if \(stErr\) return json\(\{ error: 'read_failed' \}, 503\)/.test(P));
t('63 profile_save: flag OFF = off senza scritture, consenso booleano obbligatorio, RPC senza retry', /if \(!on\) return json\(\{ state: 'off' \}\)/.test(P) && /if \(typeof pb\.consenso !== 'boolean'\) return json\(\{ error: 'invalid_value' \}, 400\)/.test(P) && /await sb\.rpc\('loyalty_profile_save'/.test(P) && !/retryOnce\(\(\) => sb\.rpc\('loyalty_profile_save'/.test(P));
t('64 profile_save: il client non manda mai punti (solo data, materiale, consenso)', !/pb\.points|pb\.delta|p_points/.test(P.slice(P.indexOf("action === 'profile_save'"))));
t('65 le azioni esistenti restano: state/coccola/memory_win/nanna/wear/add/rewards/redeem', ["'state'", "'coccola'", "'memory_win'", "'nanna'", "'wear'", "'add'", "'rewards'", "'redeem'"].every((a) => P.includes('action === ' + a)));

console.log('\n== pagina v12: card profilo, compleanno, seconda borsa, tier cumulato ==');
t('66 pagina: testo del consenso (solo giorno e mese, niente anno)', /Usiamo solo giorno e mese per farti un regalo di compleanno\. Niente anno\./.test(PAGE));
t('67 pagina (v14): i livelli non si leggono piu\' (ne\' tier_lifetime_enabled ne\' punti_cumulati)', !/tier_lifetime_enabled|punti_cumulati|tier_cumulato/.test(PAGE));
t('68 pagina: card profilo e bonus nascosti senza profile/flag (nessuna card finta)', /if\(!pr \|\| !pr\.profile_enabled\)\{ sec\.classList\.add\('hidden'\); return; \}/.test(PAGE) && /typeof pf\.data\.profile_enabled==='boolean'/.test(PAGE));
t('69 pagina: +20 compleanno mostrato solo se il server dice birthday_awarded', /pr\.birthday_awarded \? /.test(PAGE));
t('70 pagina: riga seconda borsa con data e +50', /Seconda borsa entro il <b>/.test(PAGE) && /\+50 punti/.test(PAGE));
t('71 pagina: escape sui valori del profilo', /esc\(P\.materiale_preferito/.test(PAGE) && /esc\(itDate\(bs\.deadline\)\)/.test(PAGE));
t('72 pagina: profile_save via POST con consenso booleano', /api\('profile_save',\{method:'POST',body\}\)/.test(PAGE) && /consenso: !!\(cons && cons\.checked\)/.test(PAGE));
t('73 pagina: nessun em dash nei testi', !/—/.test(PAGE));

// ---- migr 0142 (22-09 sera): Gate 2 sulla 0141 + Parte D (premio unico 100 pt = 12%) ----
const M142 = read('supabase/migrations/0142_loyalty_gate2_premio12.sql');
console.log('\n== migr 0142: Gate 2 chiuso a codice, premio 12% spento ==');
t('74 esattamente una migrazione 0142_*', migs.filter((f) => f.startsWith('0142_')).length === 1);
t('75 A1: evento birthday con SOLO anno nel meta (ask_ro legge loyalty_events.meta)', /'birthday', jsonb_build_object\('year', r\.year, 'fisso', true\)/.test(M142) && !/'birthday', r\.bday/.test(M142));
t('76 B1: storno del bonus sull\'ordine salvato (second_order_id), non sul rn=2 della vista', /join loyalty_order_credits c on c\.shopify_order_id = b\.second_order_id/.test(M142) && /left join loyalty_order_reversals rv on rv\.shopify_order_id = b\.second_order_id/.test(M142));
t('77 B2: cursore since fissato PRIMA del blocco exception e mai sovrascritto', M142.indexOf("key = 'loyalty_bonus_second_since'") < M142.indexOf('begin\n    for r in\n      select s.shopify_customer_id') && /do update set value = excluded\.value where coalesce\(trim\(app_flags\.value\), ''\) = ''/.test(M142));
t('78 B3: finestra 90 giorni e deadline su date Europe/Rome + days_left', /s\.order_day <= f\.order_day \+ 90/.test(M142) && /\(f\.order_day \+ 90\) as deadline/.test(M142) && /'days_left', case when v_n = 1/.test(M142));
t('79 C1/C2: second_fully_refunded mai null, n=0 in errore', /coalesce\(s\.points_reversed >= s\.points or/.test(M142) && (M142.match(/v_sev := 'error'; v_done := 0/g) || []).length === 2);
t('80 D: riga tessera12 (100 pt, 12%) inserita SPENTA, nessuna cancellazione, tessera invariata', /\('tessera12', '[^']*', 100, 'percentage', 12, false, 5\)/.test(M142) && !/delete from loyalty_rewards|update loyalty_rewards set active = \(key = 'tessera12'\)/.test(M142.replace(/^\s*--[^\n]*$/gm, '')));
t('81 D: KPI tessera piena sul premio attivo (niente 200 fisso)', /p\.points >= coalesce\(\(select min\(w\.cost_points\) from loyalty_rewards w where w\.active\), 200\)/.test(M142));
t('82 D (v14, sentiero a giro del 12-10): giro e tappe derivano dal costo del premio attivo, nessun 100 o 12 fisso in pagina', /const cost=Number\(rw\.cost_points\), c=p\/cost, resto=p%cost, pc=percento\(rw\)/.test(PAGE) && /const end=path\.getPointAtLength\(len\)/.test(PAGE) && !/cost_points: ?100|value: ?12\b|sconto del 12%|>100<|>25<|>50<|>75</.test(PAGE));
const pathFn = PAGE.slice(PAGE.indexOf('function renderPath()'), PAGE.indexOf('// === riscatto (punti'));
t('82b sentiero: a un multiplo esatto Mimi\' e\' SUL traguardo; un saldo che scende non la fa camminare all\'indietro; arrivo garantito senza fotogrammi', /function giro\(c, arrivo\)\{ const f=c-Math\.floor\(c\); return \(arrivo && c>0 && f<1e-9\) \? 1 : f; \}/.test(PAGE) && /if\(reduced \|\| c<=from\)\{ roadC=c; roadDraw\(w,c,true,true\);/.test(pathFn) && /roadEnd=setTimeout\(fine, d\+250\);/.test(pathFn) && /const from = roadC===null \? \(\(p>0 && resto===0\) \? c-1 : Math\.floor\(c\)\) : roadC;/.test(pathFn));
t('82d sentiero (Gate 2 del 12-10): in corsa un numero intero di giri e\' la partenza, non un arrivo (nessuna festa finta all\'apertura); festa solo all\'arrivo esatto o al passaggio', /roadDraw\(w, roadC, false, false\);/.test(pathFn) && /const fine=\(\)=>\{ roadStop\(\); roadC=c; roadDraw\(w,c,true,false\);/.test(pathFn) && /if\(x<1 && Math\.floor\(roadC\)>Math\.floor\(prima\)\) festa\(w\);/.test(pathFn) && /if\(on && !era && !quiet\) festa\(w\);/.test(PAGE));
t('82e sentiero: disegnato per ultimo e contenuto (se non si misura sparisce lui, non il riscatto); etichetta per i lettori al singolare e al traguardo', /try \{ renderPath\(\); \} catch\(e\) \{ roadStop\(\); el\('walk'\)\.classList\.add\('hidden'\); \}/.test(PAGE) && !/^    renderPath\(\); renderRedeem\(\);/m.test(PAGE) && /'Sei al traguardo del giro\.'/.test(pathFn) && /resto===1\?' punto':' punti'/.test(pathFn));
t('82c sentiero (owner 16-10): niente tappe, al traguardo "il tuo sconto"; il bottone Ritira sta sulla strada solo se il sentiero e\' visibile, altrimenti torna largo', !/class="stop"/.test(pathFn) && !/\.stop/.test(PAGE) && /\(sconto \? 'il tuo sconto' : 'il tuo premio'\)/.test(pathFn) && /\.road:not\(\.hidden\) ~ #redeemBox\{position:absolute;/.test(PAGE) && /\.roadbox\.con \.road:not\(\.hidden\)\{margin-bottom:52px\}/.test(PAGE) && /<div id="redeemBox"><\/div>\s*<\/div>\s*<p class="status" id="pathStatus">/.test(PAGE) && !/id="pronti"/.test(PAGE));
t('83 Mimi\' presente (owner 12-10): la coccola ha UNA strada sola (bottone e tocco su Mimi\' chiamano la stessa funzione, con la guardia di un tap alla volta); a coccola fatta il tocco cambia solo frase', /async function coccola\(\)\{\s*if\(!S \|\| !S\.coccola_disponibile \|\| coccolaInCorso\) return;/.test(PAGE) && /el\('btnCoccola'\)\.addEventListener\('click', coccola\);/.test(PAGE) && /el\('mimi'\)\.addEventListener\('click', \(\)=>\{ if\(!S\) return; if\(S\.coccola_disponibile\)\{ coccola\(\); return; \} track\('tap','mimi'\); squee\(\); parla\(true\); \}\);/.test(PAGE) && (PAGE.match(/api\('coccola'\)/g) || []).length === 1);
const frasiFn = PAGE.slice(PAGE.indexOf('function frasi(){'), PAGE.indexOf('// === il sentiero a giro'));
t('83b Mimi\' parla: il fumetto scrive solo testo (mai innerHTML), "sconto" solo per un premio a percentuale, niente "pronto" ne\' "Ancora N punti" con un riscatto in attesa', frasiFn.length > 400 && /m\.textContent=t;/.test(frasiFn) && !/innerHTML/.test(frasiFn) && !/el\('mood'\)\.innerHTML/.test(PAGE) && /const pronto = cost>0 && p>=cost && !attesa;/.test(frasiFn) && /if\(cost>0 && !pronto && !attesa\)/.test(frasiFn) && /k===1 \? \(pc \? 'Hai uno sconto pronto\. Lo usiamo\?' : 'Hai un premio pronto\. Lo usiamo\?'\) : 'Hai '\+k\+\(pc \? ' sconti pronti' : ' premi pronti'\)/.test(frasiFn) && !/\d+ ?%/.test(frasiFn));
t('83c Mimi\' presente: nel saluto e\' un bottone descritto dal fumetto, ogni sua immagine e\' decorativa (alt vuoto), il segnaposto dell\'immagine resta uno solo', /<button class="hero-mimi tap" id="mimi" type="button" aria-describedby="mood"><img data-mimi alt=""><\/button>/.test(PAGE) && /<div class="says"><p id="mood" aria-live="polite"><\/p><\/div>/.test(PAGE) && (PAGE.match(/<img data-mimi/g) || []).length >= 6 && (PAGE.match(/<img data-mimi/g) || []).length === (PAGE.match(/<img data-mimi alt="">/g) || []).length && PAGE.split('__MIMI_DATA_URI__').length === 2);
t('83d Mimi\' presente (Gate 2 del 12-10): il fuoco iniziale di una finestra non la fa scorrere (Mimi\' resta intera in cima), il fumetto e\' una regione che i lettori di schermo annunciano, il saluto riserva le righe del fumetto (non salta)', /f\.focus\(\{ preventScroll:true \}\); m\.scrollTop=0;/.test(PAGE) && /<p id="mood" aria-live="polite">/.test(PAGE) && /\.hero\{display:grid;grid-template-columns:minmax\(0,1fr\) auto;align-items:start;/.test(PAGE) && /@media \(max-width:359px\)\{ \.says\{min-height:calc\(5\.4em \+ 23px\)\} \}/.test(PAGE));
t('83 D: la edge non ha costi o percentuali fisse del premio (li legge la RPC dalla riga attiva)', !/cost_points: 200|cost: 200|value: 20\b|value: 12\b/.test(P));
t('84 C3: profile_save valida intervallo giorno/mese e body nullo', /day < 1 \|\| day > 31/.test(P) && /month < 1 \|\| month > 12/.test(P) && /\?\? \{\}\) as Record<string, unknown>/.test(P));
t('85 C4: la pagina usa days_left dal server (niente fuso del browser)', /Number\(bs\.days_left\)/.test(PAGE) && !/new Date\(bs\.deadline/.test(PAGE));

// ---- migr 0143 (23-09): il premio 12% si chiama amica12 (owner: nome legato all'essere parte di Amimi) ----
const M143 = read('supabase/migrations/0143_loyalty_premio_amica12.sql');
console.log('\n== migr 0143: premio amica12 ==');
t('86 esattamente una migrazione 0143_*', migs.filter((f) => f.startsWith('0143_')).length === 1);
t('87 rename tessera12 -> amica12 con pre-check sulle FK, riga ancora spenta', /where key = 'tessera12'/.test(M143) && /set key = 'amica12'/.test(M143) && /raise exception 'pre-check: tessera12/.test(M143) && /'percentage', 12, false, 5\)/.test(M143));
t('88 nessun tessera12 residuo fuori dalle migrazioni gia\' applicate', !/tessera12/.test(PAGE + P + read('tests/loyalty_profilo_idempotenza.sql') + read('docs/LOYALTY_RUNBOOK.md')));

// ---- migr 0146 (27-09): dashboard Premia nell'app (Fase 1) + tracciamento Area Membri (Fase 2) ----
const M146 = read('supabase/migrations/0146_loyalty_dashboard_tracking.sql');
const M146c = M146.replace(/^\s*--[^\n]*$/gm, '');
const dashFn = M146c.slice(M146c.indexOf('create or replace function public.loyalty_dashboard'));
const trackFn = M146c.slice(M146c.indexOf('create or replace function public.loyalty_track'), M146c.indexOf('create or replace function public.loyalty_ui_events_purge'));
console.log('\n== migr 0146: dashboard e tracciamento ==');
t('89 esattamente una migrazione 0146_*', migs.filter((f) => f.startsWith('0146_')).length === 1);
t('90 flag loyalty_track_enabled nasce spento', /\('loyalty_track_enabled', 'false'\)\s*on conflict \(key\) do nothing/.test(M146c));
t('91 loyalty_ui_events: RLS accesa, chiusa ad anon/authenticated, eventi e elementi vincolati', /alter table loyalty_ui_events enable row level security/.test(M146c) && /revoke all on loyalty_ui_events from anon, authenticated/.test(M146c) && /check \(event in \('page_open', 'view', 'tap'\)\)/.test(M146c) && /element ~ '\^\[a-z0-9_\]\{1,32\}\$'/.test(M146c));
t('92 loyalty_track: solo service_role, flag ricontrollato dentro, tetti 20 e 300, lock per cliente', /revoke all on function public\.loyalty_track\(text, jsonb\) from anon, authenticated, public/.test(M146c) && /grant execute on function public\.loyalty_track\(text, jsonb\) to service_role/.test(M146c) && /loyalty_flag_on\('loyalty_track_enabled', p_customer\)/.test(trackFn) && /c_max_call constant int := 20/.test(trackFn) && /c_max_day  constant int := 300/.test(trackFn) && /pg_advisory_xact_lock/.test(trackFn));
t('93 loyalty_track: liste chiuse di elementi (view e tap), payload solo array', /s\.element = any\(c_views\)/.test(trackFn) && /s\.element = any\(c_taps\)/.test(trackFn) && /jsonb_typeof\(p_events\) <> 'array'/.test(trackFn));
t('94 loyalty_dashboard: cancello @amimi.it (42501) prima di ogni lettura', dashFn.indexOf("ilike '%@amimi.it'") > 0 && dashFn.indexOf("errcode = '42501'") > 0 && dashFn.indexOf("errcode = '42501'") < dashFn.indexOf('select jsonb_build_object('));
t('95 loyalty_dashboard: execute solo ad authenticated, mai anon', /revoke all on function public\.loyalty_dashboard\(integer\) from anon, public/.test(M146c) && /grant execute on function public\.loyalty_dashboard\(integer\) to authenticated/.test(M146c) && !/loyalty_dashboard\(integer\) to anon/.test(M146c));
t('96 loyalty_dashboard: nessun codice sconto e nessun id cliente nel risultato', !/discount_code[^s]/.test(dashFn) && !/'shopify_customer_id'/.test(dashFn) && !/'code'/.test(dashFn));
t('97 loyalty_dashboard: flag esposti solo come on/off/test (mai la lista di id di prova)', /else 'test' end/.test(dashFn) && !/'value', f\.value|f\.key, f\.value/.test(dashFn));
t('98 v_loyalty_funnel_daily chiusa ad anon/authenticated', /revoke all on v_loyalty_funnel_daily from anon, authenticated/.test(M146c));
t('99 purge a 180 giorni con tetto 5000 righe e cron dopo le 06:12 UTC', /- 180 order by id limit 5000/.test(M146c) && /'loyalty-ui-events-purge', '35 6 \* \* \*'/.test(M146c));
const trackBranch = P.slice(P.indexOf("if (action === 'track')"), P.indexOf("if (action === 'profile')"));
t('100 loyalty-proxy v13: track solo POST, body max 4000, max 20 eventi, nessun retry', /req\.method !== 'POST'\) return json\(\{ error: 'method_not_allowed' \}, 405\)/.test(trackBranch) && /raw\.length > 4000/.test(trackBranch) && /tb\.events\.slice\(0, 20\)/.test(trackBranch) && !/retryOnce/.test(trackBranch));
t('101 loyalty-proxy v13: identita\' del track dal param firmato, errore = {ok:false} 200, off = {state:off}', /p_customer: customerId/.test(trackBranch) && /return json\(\{ ok: false \}\)/.test(trackBranch) && /tv\.reason === 'off'\) return json\(\{ state: 'off' \}\)/.test(trackBranch));
t('102 pagina: tracciamento in lotti con keepalive, tetto 60, si ferma a state off', /keepalive:true/.test(PAGE) && /MAX:60/.test(PAGE) && /d\.state==='off'\)\{ T\.off=true; T\.q=\[\]; \}/.test(PAGE) && /T\.q\.splice\(0,20\)/.test(PAGE));
t('103 pagina: il payload porta solo nome evento ed elemento', /T\.q\.push\(name \? \{ e:e, el:name \} : \{ e:e \}\)/.test(PAGE) && /body:JSON\.stringify\(\{ events:batch \}\)/.test(PAGE));
t('104 pagina: tap sul riscatto e card del premio con lo stato (ready/locked/pending)', /track\('tap','redeem'\)/.test(PAGE) && /track\('tap','copy_code'\)/.test(PAGE) && /'redeem_pending' : \(p>=rw\.cost_points \? 'redeem_ready' : 'redeem_locked'\)/.test(PAGE));
const trackNames = [...PAGE.matchAll(/track\('(view|tap)','([a-z0-9_]+)'\)|watch\('[a-zA-Z0-9]+','([a-z0-9_]+)'\)/g)].map((m) => m[2] || m[3]);
const M150 = read('supabase/migrations/0150_loyalty_percorso_eventi.sql');
const M150c = M150.replace(/^\s*--[^\n]*$/gm, '');
// dalla 0153 le liste chiuse valide sono le sue (la funzione e' ridefinita li', prima nella 0150)
const M153 = read('supabase/migrations/0153_loyalty_ugc.sql');
const M153c = M153.replace(/^\s*--[^\n]*$/gm, '');
const allowed = (M153c.match(/c_views\s+constant text\[\] := array\[([^\]]+)\]/)?.[1] + ',' + M153c.match(/c_taps\s+constant text\[\] := array\[([^\]]+)\]/)?.[1]).replace(/'/g, '').split(',').map((s) => s.trim());
const lista153 = (nome) => (M153c.match(new RegExp(nome + "\\s+constant text\\[\\] := array\\[([^\\]]+)\\]"))?.[1] || '').replace(/'/g, '').split(',').map((x) => x.trim());
const VISTE153 = lista153('c_views'), TAP153 = lista153('c_taps');
const tapPagina = [...PAGE.matchAll(/track\('tap','([a-z0-9_]+)'\)/g)].map((m) => m[1]);
const vistePagina = [...PAGE.matchAll(/track\('view','([a-z0-9_]+)'\)|watch\('[a-zA-Z0-9]+','([a-z0-9_]+)'\)/g)].map((m) => m[1] || m[2]);
t('105 pagina: ogni tap tracciato e\' nella lista dei TAP della RPC e ogni vista in quella delle VISTE (liste separate: un nome nella lista sbagliata verrebbe scartato in silenzio)', tapPagina.length >= 8 && vistePagina.length >= 8 && tapPagina.every((n) => TAP153.includes(n)) && vistePagina.every((n) => VISTE153.includes(n)) && tapPagina.includes('mimi') && TAP153.includes('mimi') && VISTE153.includes('mimi'), tapPagina.filter((n) => !TAP153.includes(n)).concat(vistePagina.filter((n) => !VISTE153.includes(n))).join(','));

// ---- migr 0147 (27-09): Gate 2 sulla 0146 ----
const M147 = read('supabase/migrations/0147_loyalty_dashboard_gate2.sql').replace(/^\s*--[^\n]*$/gm, '');
const PREMIA = read('web/src/pages/Premia.tsx');
console.log('\n== migr 0147: Gate 2 della dashboard ==');
t('106 esattamente una migrazione 0147_*', migs.filter((f) => f.startsWith('0147_')).length === 1);
t('107 G2-1: label di health_log con le sequenze di 5+ cifre oscurate', /regexp_replace\(coalesce\(h\.label, ''\), '\[0-9\]\{5,\}', '…', 'g'\)/.test(M147));
t('108 G2-2: ritmo del pool sui giorni effettivi (giorni_ritmo) usato dalla pagina', /'giorni_ritmo'/.test(M147) && /pool\.riscatti_14gg \/ Math\.max\(1, pool\.giorni_ritmo \?\? 14\)/.test(PREMIA));
t('109 G2-3: visita contata solo se iniziata prima dell\'ordine', /v\.first_at < o\.created_at_shop/.test(M147) && !/v\.day between/.test(M147));
t('110 G2-5: ordini filtrati sugli stati pagati come v_loyalty_uplift', (M147.match(/financial_status = any\(v_paid\)/g) || []).length >= 7 && /financial_status in \('paid', 'partially_refunded', 'refunded'\)/.test(M147));
t('111 G2-7: capped sui soli eventi validi', /'capped', v_valid > v_room/.test(M147));
t('112 G2-10: vista funnel in security_invoker, ask_ro a colonne senza discount_code', /v_loyalty_funnel_daily with \(security_invoker = on\)/.test(M147) && /grant select \(id, shopify_customer_id, reward_key, cost_points, status, created_at, fulfilled_at\) on loyalty_redemptions to ask_ro/.test(M147));
t('113 G2-8/9: vista con soglia anche per card alte; tap Gioca solo se disponibile', /x\.intersectionRect\.height>=window\.innerHeight\*0\.4/.test(PAGE) && /S\.memory_disponibile\)\{ toast\('Torna domani per un nuovo gioco[^']*'\); return; \} track\('tap','gioco'\)/.test(PAGE));
t('114 G2-4/11/12: percentuali del funnel solo fra popolazioni omogenee, risposta vecchia ignorata, tab fra quelle finance', /i > 0 && v <= steps\[i - 1\]\[1\]/.test(PREMIA) && /if \(vivo\) setD\(x\)/.test(PREMIA) && /export const FINANCE_TABS: ReadonlySet<Tab> = new Set<Tab>\(\[[^\]\n]*'premia'[^\]\n]*\]\)/.test(read('web/src/lib/people.tsx')));

// ---- v14 (2026-10-11, call del 09-10): pagina a soli punti con percorso, QR eventi, codici, memory con foto (migr 0150) ----
const M147raw = read('supabase/migrations/0147_loyalty_dashboard_gate2.sql');
const BUILD = read('supabase/functions/loyalty-page/build.mjs');
const PAGE_V1 = read('supabase/functions/loyalty-page/src/index.v1.html');
const fnTrack = (sql) => { const i = sql.indexOf('create or replace function public.loyalty_track'); return sql.slice(i, sql.indexOf('end $$;', i)).replace(/array\[[^\]]+\]/g, 'array[...]').replace(/\s+/g, ' '); };
const fn = (name) => { const i = M150c.indexOf('create or replace function public.' + name); return M150c.slice(i, M150c.indexOf('$function$;', i)); };
console.log('\n== migr 0150: eventi con QR, codici riscattati, mazzo del memory ==');
t('115 esattamente una migrazione 0150_*', migs.filter((f) => f.startsWith('0150_')).length === 1);
t('116 due flag nuovi a false (presenze e pagina nuova)', /\('loyalty_checkin_enabled', 'false'\)/.test(M150c) && /\('loyalty_page_v2',\s+'false'\)/.test(M150c) && /on conflict \(key\) do nothing/.test(M150c));
t('117 RLS + REVOKE sulle due tabelle nuove', ['loyalty_checkin_events', 'loyalty_checkins'].every((tb) => new RegExp('alter table ' + tb + ' enable row level security;\\s*\\nrevoke all on ' + tb + ' from anon, authenticated;').test(M150c)));
t('118 presenza: PK (evento, cliente) + UNIQUE parziale su loyalty_events, pre-check sulla source nuova', /primary key \(event_code, shopify_customer_id\)/.test(M150c) && /loyalty_events_event_checkin_uq\s+on loyalty_events \(shopify_customer_id, \(meta->>'event'\)\) where source = 'event_checkin'/.test(M150c) && /raise exception 'pre-check: esistono gia'' eventi con source event_checkin'/.test(M150c));
t('119 evento: finestra obbligatoria (max 14 giorni), punti 1-100, tetto di presenze, codice a formato chiuso', /ends_at > starts_at and ends_at <= starts_at \+ interval '14 days'/.test(M150c) && /check \(points between 1 and 100\)/.test(M150c) && /check \(max_checkins between 1 and 5000\)/.test(M150c) && /check \(code ~ '\^\[A-Z0-9_-\]\{4,40\}\$'\)/.test(M150c));
const ck = fn('loyalty_checkin');
t('120 loyalty_checkin: flag dentro, lucchetto per evento, finestra e tetto PRIMA dell\'insert, gate = insert ON CONFLICT', /loyalty_flag_on\('loyalty_checkin_enabled', p_customer\)/.test(ck) && /pg_advisory_xact_lock\(hashtext\('loyalty_checkin:' \|\| v_code\)\)/.test(ck) && ck.indexOf("'not_started'") < ck.indexOf('insert into loyalty_checkins') && ck.indexOf("'ended'") < ck.indexOf('insert into loyalty_checkins') && ck.indexOf("'full'") < ck.indexOf('insert into loyalty_checkins') && /on conflict \(event_code, shopify_customer_id\) do nothing;\s*\n\s*get diagnostics v_gate = row_count;/.test(ck));
t('121 loyalty_checkin: i punti vengono dalla riga dell\'evento (nessun parametro punti), saldo ed evento nella stessa funzione', /loyalty_checkin\(p_customer text, p_code text\)/.test(ck) && !/p_points|p_delta/.test(ck) && /insert into loyalty_points[\s\S]*returning points into v_new;/.test(ck) && /'event_checkin', jsonb_build_object\('event', v_code/.test(ck));
t('122 le tre funzioni nuove: execute solo a service_role', ['loyalty_checkin(text, text)', 'loyalty_redemptions_for(text)', 'loyalty_memory_deck(int)'].every((sig) => M150c.includes('revoke all on function public.' + sig + ' from anon, authenticated, public;') && M150c.includes('grant execute on function public.' + sig + ' to service_role;')));
const rf = fn('loyalty_redemptions_for');
t('123 loyalty_redemptions_for: solo i riscatti del cliente chiesto, usato = codice in un ordine, niente jolly dal dato', /from loyalty_redemptions\s+where shopify_customer_id = p_customer and status in/.test(rf) &&/upper\(r\.discount_code\) = any\(regexp_split_to_array\(upper\(coalesce\(o\.discount_codes, ''\)\), '\[\^A-Z0-9_-\]\+'\)\)/.test(rf) && !/ilike|like '%' \|\||position\(/.test(rf) && /status in \('pending', 'fulfilled'\)\s*\n\s*order by created_at desc limit 60/.test(rf) && /'used_day', \(u\.used_at at time zone 'Europe\/Rome'\)::date/.test(rf));
const dk = fn('loyalty_memory_deck');
t('124 loyalty_memory_deck: solo schede attive con foto sul CDN Shopify, una per modello, tetto 8', /shopify_status = 'active'/.test(dk) && /like 'https:\/\/cdn\.shopify\.com\/%'/.test(dk) && /distinct on \(split_part\(codice, '_', 1\)\)/.test(dk) && /least\(greatest\(coalesce\(p_n, 3\), 2\), 8\)/.test(dk));
const dml150 = [...M150c.matchAll(/\b(?:insert into|delete from|update)\s+(?:only\s+)?(?:public\.)?([a-z_0-9]+)/g)].map((x) => x[1]).filter((n) => n !== 'set');
const alt150 = [...M150c.matchAll(/\balter table\s+(?:public\.)?([a-z_0-9]+)/g)].map((x) => x[1]);
t('125 0150: scrive solo su tabelle del modulo, app_flags e change_log; alter solo sulle due tabelle nuove; nessun drop', dml150.length >= 6 && dml150.every((n) => /^(loyalty_[a-z_]+|app_flags|change_log)$/.test(n)) && alt150.every((n) => n === 'loyalty_checkin_events' || n === 'loyalty_checkins') && !/\bdrop (table|function|view|column|policy|index)\b/.test(M150c), dml150.concat(alt150).join(','));
t('125b 0150: ask_ro legge davvero le due tabelle nuove (grant + policy: senza policy la RLS gli darebbe zero righe)', ['loyalty_checkin_events', 'loyalty_checkins'].every((tb) => M150c.includes('grant select on ' + tb + ' to ask_ro;') && new RegExp('create policy ' + tb + '_ask_ro on ' + tb + ' for select to ask_ro using \\(true\\);').test(M150c)) && !/create policy[^;]*\bto (anon|authenticated|public)\b/.test(M150c));
t('126 loyalty_track: corpo identico alla 0147, cambiano solo le due liste (che contengono quelle di prima)', fnTrack(M150c) === fnTrack(M147raw.replace(/^\s*--[^\n]*$/gm, '')) && ['redeem_ready', 'redeem_locked', 'redeem_pending', 'profilo', 'mimi', 'guardaroba', 'bonus2', 'bday', 'redeem', 'copy_code', 'coccola', 'gioco', 'nanna', 'wear', 'profile_save'].every((n) => allowed.includes(n)));

console.log('\n== loyalty-proxy v14: club, rewards, deck, checkin ==');
const clubBranch = P.slice(P.indexOf("=== 'club'"), P.indexOf('const url = new URL(req.url);'));
t('127 club: pagina nuova con ?anteprima=1, con ?evento= (QR) o a flag loyalty_page_v2 true; flag letto con un ritentativo, illeggibile = pagina di sempre', /let _v2 = _u\.searchParams\.get\('anteprima'\) === '1' \|\| _u\.searchParams\.has\('evento'\);/.test(clubBranch) && /await retryOnce\(\(\) => _sb\.from\('app_flags'\)\.select\('value'\)\.eq\('key', 'loyalty_page_v2'\)\.maybeSingle\(\)\)/.test(clubBranch) && /_v2 = !_fErr && String\(_f\?\.value \?\? ''\)\.trim\(\)\.toLowerCase\(\) === 'true'/.test(clubBranch) && /catch \(_e\) \{ _v2 = false; \}/.test(clubBranch) && /\/functions\/v1\/loyalty-page' \+ \(_v2 \? '\?v=2' : ''\)/.test(clubBranch));
t('128 club: resta prima di segreto, firma e identita\' (HTML pubblico, nessun dato)', P.indexOf("=== 'club'") < P.indexOf("'shopify_app_proxy_secret'") && !/logged_in_customer_id|customerId/.test(clubBranch));
t('129 rewards: storico dalla RPC del solo cliente loggato, risposta non-array = 503', /sb\.rpc\('loyalty_redemptions_for', \{ p_customer: customerId \}\)/.test(P) && /if \(!Array\.isArray\(mine\)\) return json\(\{ error: 'read_failed' \}, 503\)/.test(P));
const deckBranch = P.slice(P.indexOf("if (action === 'deck')"), P.indexOf("if (action === 'checkin')"));
const checkinBranch = P.slice(P.indexOf("if (action === 'checkin')"), P.indexOf("return json({ error: 'unknown_action'"));
t('130 deck e checkin dopo firma e identita\'', P.indexOf("if (action === 'deck')") > P.indexOf("params.get('logged_in_customer_id')") && P.indexOf("if (action === 'checkin')") > P.indexOf("params.get('logged_in_customer_id')"));
t('131 deck: sola lettura (una RPC, nessuna scrittura), errore = 503', /rpc\('loyalty_memory_deck'/.test(deckBranch) && !/insert|upsert|update\(|loyalty_points/.test(deckBranch) && /return json\(\{ error: 'read_failed' \}, 503\)/.test(deckBranch));
t('132 checkin: solo POST, codice a formato chiuso, identita\' dal param firmato, off = {state:off}', /req\.method !== 'POST'\) return json\(\{ error: 'method_not_allowed' \}, 405\)/.test(checkinBranch) && /\/\^\[A-Z0-9_-\]\{4,40\}\$\/\.test\(code\)/.test(checkinBranch) && /p_customer: customerId, p_code: code/.test(checkinBranch) && /c\.reason === 'off'\) return json\(\{ state: 'off' \}\)/.test(checkinBranch));
t('133 checkin: il client non manda mai punti e la edge non ne decide', !/cb\.points|cb\.delta|p_points|added: \d/.test(checkinBranch));
t('134 profile: checkin_enabled dal flag a valore, null = 503', /const checkinOn = await readFlagFor\('loyalty_checkin_enabled'\)/.test(P) && /if \(checkinOn === null\) return json\(\{ error: 'read_failed' \}, 503\)/.test(P) && /checkin_enabled: checkinOn/.test(P));
t('135 le azioni v13 restano tutte (compatibilita\' con la pagina di prima)', ["'state'", "'coccola'", "'memory_win'", "'nanna'", "'wear'", "'add'", "'rewards'", "'redeem'", "'track'", "'profile'", "'profile_save'"].every((a) => P.includes('action === ' + a)));

console.log('\n== pagina v14 e build ==');
t('136 pagina: presenza via POST col solo codice, formato chiuso anche in pagina, attesa a tempo in localStorage', /api\('checkin',\{method:'POST',body:\{code:EVT\}\}\)/.test(PAGE) && /\/\^\[A-Z0-9_-\]\{4,40\}\$\/\.test\(c\)/.test(PAGE) && /Date\.now\(\)-o\.t < CONFIG\.eventoOre\*3600000/.test(PAGE));
t('137 pagina: i testi dell\'evento passano da esc (titolo e messaggio col nome)', /<b>'\+esc\(title\)\+'<\/b>'\+esc\(msg\)/.test(PAGE));
t('138 pagina: accesso con ritorno alla pagina (account clienti nuovi)', /'\/customer_authentication\/login\?return_to='\+encodeURIComponent\(location\.pathname\+location\.search\)/.test(PAGE));
t('139 pagina: codici con escape, "usato" solo se il server manda used_at, Copia solo sui codici da usare e nel premio', /esc\(x\.discount_code\)/.test(PAGE) && /if\(x\.used_at\) return '<li class="cod used">/.test(PAGE) && (PAGE.match(/class="cp tap"/g) || []).length === 2);
t('140 pagina: memory col mazzo dal server, riserva se le foto non arrivano, premio solo da memory_win', /api\('deck'\)/.test(PAGE) && /DECK = ok\.length>=CONFIG\.coppie \? ok\.slice\(0,CONFIG\.coppie\) : RISERVA/.test(PAGE) && /api\('memory_win'\)/.test(PAGE));
t('141 pagina: contatore dei punti con arrivo garantito (non dipende dai fotogrammi)', /node\._end=setTimeout\(\(\)=>\{ if\(node\._to===to\) node\.textContent=to; \},900\)/.test(PAGE));
t('142 pagina: la Mimi\' e\' un segnaposto unico che build.mjs riempie da src/mimi.webp', PAGE.split('__MIMI_DATA_URI__').length === 2 && BUILD.includes("['__MIMI_DATA_URI__', 'mimi.webp'],") && /if \(html\.split\(token\)\.length !== 2\) fail\(/.test(BUILD) && BUILD.includes("readFileSync(DIR + 'src/' + img).toString('base64')"));
t('143 build: pagina di prima come default, nuova con ?v=2, {% endraw %} vietato nelle sorgenti', /searchParams\.get\("v"\) === "2"/.test(BUILD) && /v2 \? BODY : BODY_V1/.test(BUILD) && /\/\\\{%-\?\\s\*endraw\\s\*-\?%\\\}\/\.test\(html\)/.test(BUILD));
t('144 la pagina di prima e\' conservata INTATTA per il rollback (impronta sha256 del file a fine riga LF)', createHash('sha256').update(PAGE_V1, 'utf8').digest('hex') === '38bfde203efcdf362e3e3cd6180c93cbe4f75cad4c6120a2e3708a7c29320d3b');
t('145 pagina: niente emoji ne\' caratteri oltre U+2000 (tranne il puntino di sospensione)', ![...PAGE].some((ch) => ch.codePointAt(0) > 0x2000 && ch !== '…'));

console.log('\n== Gate 2 dell\'11-10 (revisione indipendente): rilievi chiusi ==');
const redeemHandler = PAGE.slice(PAGE.indexOf("let idempRiscatto=null;"), PAGE.indexOf('// === memory con le foto vere'));
t('146 G2-1 riscatto: un solo token per tentativo, il Riprova rimanda lo stesso; si butta solo a risposta definitiva', /const idemp = idempRiscatto \|\| \(idempRiscatto='r-'\+Date\.now\(\)/.test(redeemHandler) && (redeemHandler.match(/idempRiscatto=null;/g) || []).length === 3 && /if\(data && data\.ok\)\{\s*\n\s*idempRiscatto=null;/.test(redeemHandler) && /else if\(data && data\.reason\)\{\s*\n\s*idempRiscatto=null;/.test(redeemHandler) && !/else \{ toast\('Riprova fra poco'\);[^\n]*idempRiscatto=null/.test(redeemHandler));
t('147 G2-2 api(): corpo non JSON = errore, errore HTTP senza motivo = errore; mai una risposta vuota scambiata per buona', /if\(!data \|\| typeof data!=='object'\) data = \{ error:'bad_response' \};/.test(PAGE) && /else if\(!r\.ok && !data\.error && !data\.reason && !data\.state\) data\.error = 'http_'\+r\.status;/.test(PAGE) && !/let data = \{\}; try \{ data = await r\.json\(\); \} catch\(e\)\{\}\s*\n\s*return/.test(PAGE));
t('148 G2-2 il profilo si disegna solo con un saldo numerico; coccola e memory muovono i punti solo con un saldo dal server', /if \(status===503 \|\| data\.error \|\| typeof data\.points!=='number'\) return showGate\(/.test(PAGE) && (PAGE.match(/if\(data\.error \|\| typeof data\.points!=='number'\)\{ toast\('Riprova fra poco'\); return; \}/g) || []).length === 2);
t('149 G2-8 "%" solo per un premio a percentuale (percento()), mai rw.value o x.value stampati a mano', /function percento\(o\)\{ return \(o && \(o\.kind==null \|\| o\.kind==='percentage'\) && Number\(o\.value\)>0\) \? Number\(o\.value\) : 0; \}/.test(PAGE) && !/esc\(rw\.value\)|rw\.value\+'%'|x\.value\+'%'|esc\(val\)/.test(PAGE));
t('150 G2-9 i giorni dei codici arrivano dal server in Europe/Rome (created_day, used_day)', /itDate\(x\.created_day\|\|x\.created_at\)/.test(PAGE) && /itDate\(x\.used_day\|\|x\.used_at\)/.test(PAGE));
t('151 G2-10/11 presenze spente = avviso, coccola un tap alla volta, liste del tracciamento senza nomi mai mandati', /evtNote\('Presenze non attive'/.test(PAGE) && /if\(!S \|\| !S\.coccola_disponibile \|\| coccolaInCorso\) return;/.test(PAGE) && !allowed.includes('percorso') && allowed.every((n) => trackNames.includes(n) || ['redeem_ready', 'redeem_locked', 'redeem_pending', 'nanna', 'wear'].includes(n)), allowed.filter((n) => !trackNames.includes(n)).join(','));   // redeem_* nascono da dataset.trk; nanna e wear servono alla pagina di prima
const CKSQL = read('tests/loyalty_checkin_idempotenza.sql');
t('152 G2-6 prova viva delle presenze: blocco unico che finisce SEMPRE in rollback, copre flag spento, esiti, doppia presenza, tetto, UNIQUE, ledger', /^do \$\$/m.test(CKSQL) && /raise exception 'TEST_OK:[^']*\(rollback voluto\)';\s*\nend \$\$;\s*$/.test(CKSQL) && ["'off'", "'unknown_event'", "'not_started'", "'ended'", "'full'", 'unique_violation', 'v_loyalty_ledger_drift', 'already'].every((w) => CKSQL.includes(w)) && !/\bcommit\b/i.test(CKSQL.replace(/^\s*--[^\n]*$/gm, '')));
const MOCK = read('tests/loyalty_page_mock.js');
t('153 G2-6 il server finto sa perdere una risposta, rispondere senza JSON e riconoscere lo stesso idemp', /redeemMode === 'lost'/.test(MOCK) && /if \(idemp && fatti\[idemp\]\) return reply\(\{ ok: true, already: true/.test(MOCK) && /r\.raw !== undefined/.test(MOCK));

console.log('\n== CASI_APERTI 32: ask_ro legge le tabelle loyalty_* (migr 0151) ==');
const M151 = read('supabase/migrations/0151_ask_ro_loyalty_policy.sql');
const T151 = ['loyalty_points', 'loyalty_events', 'loyalty_order_credits', 'loyalty_order_reversals', 'loyalty_rewards', 'loyalty_redemptions', 'loyalty_reward_codes', 'loyalty_visits', 'loyalty_profiles', 'loyalty_birthday_awards', 'loyalty_bonus_second', 'loyalty_ui_events'];
const ASKSQL = read('tests/loyalty_ask_ro_policy.sql');
t('154 0151: le 12 tabelle loyalty_* precedenti alla 0150 hanno una policy for select to ask_ro', T151.every((tb) => M151.includes("'" + tb + "'")) && /create policy %I on public\.%I for select to ask_ro using \(true\)/.test(M151));
const M151c = M151.replace(/^\s*--.*$/gm, '');
t('155 0151: nessun grant ne\' scrittura, nemmeno dentro un execute; l\'unica policy creata e\' for select', !/\b(grant|revoke|insert\s+into|update\s+\w+\s+set|delete\s+from|alter\s+table|truncate)\b/i.test(M151c) && (M151c.match(/create policy/gi) || []).length === 1 && !/for (all|insert|update|delete)\b/i.test(M151c));
const VIETATE151 = ['birth_day', 'birth_month', 'birth_set_at', 'consenso_at', 'discount_code', "'loyalty_redemptions', 'meta'", 'idemp', "'loyalty_reward_codes', 'code'", "'loyalty_birthday_awards', 'birthday'"];
t('156 0151: prova viva = policy a catalogo per tabella, colonne leggibili esatte, le 9 vietate, righe di prova anche su profili e compleanni, sempre in rollback', /raise exception 'TEST_OK loyalty 0151';\s*\nend \$\$;\s*$/.test(ASKSQL) && VIETATE151.every((w) => ASKSQL.includes(w)) && T151.every((tb) => ASKSQL.includes('"' + tb + '"')) && /from pg_policy p/.test(ASKSQL) && /has_column_privilege\('ask_ro'/.test(ASKSQL) && /lette is distinct from attese/.test(ASKSQL) && /insert into loyalty_profiles/.test(ASKSQL) && /insert into loyalty_birthday_awards/.test(ASKSQL) && !/\bcommit\b/i.test(ASKSQL.replace(/^\s*--[^\n]*$/gm, '')));
const M152 = read('supabase/migrations/0152_ask_ro_policy_altre_tre.sql').replace(/^\s*--.*$/gm, '');
const ZEROSQL = read('tests/ask_ro_zero_silenzioso.sql');
t('157 0152 (CASI_APERTI 33): policy for select to ask_ro su mimi_state, app_guides, shipping_status; nessun grant ne\' scrittura', /array\['mimi_state', 'app_guides', 'shipping_status'\]/.test(M152) && /create policy %I on public\.%I for select to ask_ro using \(true\)/.test(M152) && (M152.match(/create policy/gi) || []).length === 1 && !/\b(grant|revoke|insert\s+into|update\s+\w+\s+set|delete\s+from|alter\s+table|truncate)\b/i.test(M152));
t('158 guardia di classe: nessuna tabella con RLS + SELECT ad ask_ro senza una policy di lettura; prova in sola lettura', /c\.relrowsecurity/.test(ZEROSQL) && /has_any_column_privilege\('ask_ro'/.test(ZEROSQL) && /0 = any \(p\.polroles\)/.test(ZEROSQL) && /raise exception 'TEST_OK ask_ro zero silenzioso';\s*\nend \$\$;\s*$/.test(ZEROSQL) && !/\b(insert\s+into|update\s+\w+\s+set|delete\s+from|commit)\b/i.test(ZEROSQL.replace(/^\s*--[^\n]*$/gm, '')));

console.log('\n== migr 0153 + loyalty-proxy v15: recensioni e foto delle borse (decisione owner 12-10) ==');
const fn153 = (name) => { const i = M153c.indexOf('create or replace function public.' + name + '('); return i < 0 ? '' : M153c.slice(i, M153c.indexOf('$function$;', i) + 11); };
const SUBMIT = fn153('loyalty_ugc_submit'), DECIDE = fn153('loyalty_ugc_decide'), QUEUE = fn153('loyalty_ugc_queue'), INFO = fn153('loyalty_ugc_info'), SLOT = fn153('loyalty_ugc_slot');
const UGCP = P.slice(P.indexOf("if (action === 'ugc')"), P.indexOf("return json({ error: 'unknown_action', action }, 422);"));
const UGCPAGE = PAGE.slice(PAGE.indexOf('// === racconta la tua borsa'), PAGE.lastIndexOf('refresh(false);'));
const WEBAPI = read('web/src/lib/premiaApi.ts'), WEBUGC = read('web/src/pages/PremiaUgc.tsx');
t('160 0153: flag OFF, tabelle con RLS e senza anon/authenticated, letture interne con policy ask_ro', M153c.includes("insert into app_flags (key, value) values ('loyalty_ugc_enabled', 'false') on conflict (key) do nothing;") && ['loyalty_ugc', 'loyalty_ugc_slots'].every((tb) => M153c.includes('alter table ' + tb + ' enable row level security;\nrevoke all on ' + tb + ' from anon, authenticated;') && M153c.includes('create policy ' + tb + '_ask_ro on ' + tb + ' for select to ask_ro using (true);')));
t('161 0153: punti decisi a DB per tipo (recensione 20, look 30), mai un numero dal client', M153c.includes("select case p_kind when 'recensione' then 20 when 'look' then 30 else 0 end") && DECIDE.includes('v_pts := loyalty_ugc_points(v_row.kind);') && !/p_punti|p_points/.test(M153c + UGCP));
t('162 0153: i punti arrivano SOLO dall\'approvazione, dopo il gate sullo stato e nella stessa transazione del ledger; l\'invio non li tocca', SUBMIT.length > 2000 && !/loyalty_points|loyalty_events/.test(SUBMIT) && /update loyalty_ugc set status = 'approvata'[^;]*where id = p_id and status = 'in_revisione';\s*get diagnostics v_gate = row_count;\s*if v_gate = 0 then return/.test(DECIDE) && /insert into loyalty_events \(shopify_customer_id, delta, source, meta\)\s*values \(v_row\.shopify_customer_id, v_pts, 'ugc'/.test(DECIDE) && !/loyalty_points|loyalty_events/.test(UGCP));
t('163 0153: idempotenza a DB (invio per idemp, una per tipo per borsa, punti una volta per invio) e riga bloccata durante la decisione', M153c.includes('create unique index if not exists loyalty_ugc_idemp_uq on loyalty_ugc (shopify_customer_id, idemp);') && M153c.includes("create unique index if not exists loyalty_ugc_borsa_uq on loyalty_ugc (shopify_customer_id, kind, codice) where status <> 'rifiutata';") && M153c.includes("create unique index if not exists loyalty_events_ugc_uq on loyalty_events ((meta->>'ugc')) where source = 'ugc';") && DECIDE.includes('select * into v_row from loyalty_ugc where id = p_id for update;') && /if v_row\.status <> 'in_revisione' then\s*return jsonb_build_object\('ok', true, 'already', true/.test(DECIDE) && SUBMIT.includes("on conflict do nothing\n    returning id into v_id;"));
t('164 0153: coda e decisione solo per il team (42501 agli altri); ad authenticated solo queste due e la funzione che dice chi e\' del team, ad anon niente', [QUEUE, DECIDE].every((f) => /v_email\s+text := loyalty_staff_email\(\);/.test(f) && /if v_email is null then\s*raise exception [^;]+ using errcode = '42501';/.test(f)) && M153c.includes('grant execute on function public.loyalty_ugc_queue(text, int) to authenticated;') && M153c.includes('grant execute on function public.loyalty_ugc_decide(bigint, text, text) to authenticated;') && M153c.includes('grant execute on function public.loyalty_staff_email() to authenticated;') && (M153c.match(/to authenticated;/g) || []).length === 3 && !/\bto anon\b/.test(M153c));
t('165 0153: bucket PRIVATO con tetto di peso e tipi, una sola policy (lettura per il team), nessuna policy di scrittura', M153c.includes("values ('loyalty-ugc', 'loyalty-ugc', false, 4194304, array['image/jpeg', 'image/webp'])") && M153c.includes("create policy loyalty_ugc_sel on storage.objects for select to authenticated\n  using (bucket_id = 'loyalty-ugc' and public.loyalty_staff_email() is not null);") && (M153c.match(/on storage\.objects/g) || []).length === 2 && !/for (insert|update|delete|all) to/.test(M153c));
t('166 0153: invio controllato a DB: foto solo nella cartella della cliente col nome dato dal server, caricate davvero, mai riusate; recensione solo per una borsa comprata online; tetto 5 in 24 ore; consenso obbligatorio salvato col testo del server', SUBMIT.includes("f !~ ('^' || p_customer || '/[0-9]{8}-[0-9a-f-]{36}\\.(jpg|webp)$')") && SUBMIT.includes("from storage.objects o where o.bucket_id = 'loyalty-ugc' and o.name = any(v_foto)) <> cardinality(v_foto)") && SUBMIT.includes('u.foto && v_foto') && SUBMIT.includes("if p_kind = 'recensione' and not v_ver then return jsonb_build_object('ok', false, 'reason', 'not_bought');") && SUBMIT.includes('if v_n >= 5 then') && SUBMIT.includes('if p_consenso is not true then') && SUBMIT.includes('loyalty_ugc_consenso(), v_idemp)') && SUBMIT.includes("perform pg_advisory_xact_lock(hashtext('loyalty_ugc:' || p_customer));"));
t('167 0153: tetto ai caricamenti atomico (12 al giorno) e flag dentro ogni RPC della cliente', SLOT.includes('on conflict (shopify_customer_id, day) do update set n = s.n + excluded.n where s.n + excluded.n <= 12') && [SLOT, SUBMIT].every((f) => f.includes("if not loyalty_flag_on('loyalty_ugc_enabled', p_customer) then return jsonb_build_object('ok', false, 'reason', 'off');")) && M153c.includes('check (n between 0 and 12)'));
t('168 0153: alla cliente i SUOI invii senza i percorsi delle foto (solo quante) e le borse attive a catalogo; al team i percorsi', INFO.includes('from loyalty_ugc where shopify_customer_id = p_customer order by created_at desc limit 30') && INFO.includes("'foto', cardinality(u.foto)") && !/to_jsonb\(u\.foto\)|'foto', u\.foto/.test(INFO) && INFO.includes("where shopify_status = 'active' and codice ilike '%\\_BAG\\_%'") && QUEUE.includes("'foto', to_jsonb(u.foto)"));
t('169 loyalty-proxy v15: flag con readFlagFor; percorso delle foto deciso dal server (cartella firmata + uuid), posti del giorno PRIMA dei link; invio con retryOnce sulla RPC idempotente; nessun percorso dal client', UGCP.includes("const on = await readFlagFor('loyalty_ugc_enabled');") && UGCP.includes('const path = `${customerId}/${day}-${crypto.randomUUID()}.${ext}`;') && UGCP.indexOf("sb.rpc('loyalty_ugc_slot'") > 0 && UGCP.indexOf("sb.rpc('loyalty_ugc_slot'") < UGCP.indexOf('createSignedUploadUrl(path)') && UGCP.includes("retryOnce(() => sb.rpc('loyalty_ugc_submit'") && !/(ub|b)\.path/.test(UGCP) && UGCP.includes("p_customer: customerId, p_kind: String(b.kind ?? '')"));
t('170 pagina: sezione solo se il server la accende; borse e invii scritti con esc, consenso e intro con textContent; mai un punto calcolato in pagina', PAGE.includes('S._ugc = (ug && ug.status===200 && ug.data && ug.data.enabled===true && Array.isArray(ug.data.mine) && Array.isArray(ug.data.recensibili) && Array.isArray(ug.data.catalogo)) ? ug.data : null;') && UGCPAGE.length > 5000 && UGCPAGE.includes(`const opt=b=>'<option value="'+esc(b.codice)+'">'+esc(b.titolo||b.codice)+'</option>';`) && UGCPAGE.includes("(x.motivo ? ': '+esc(x.motivo) : '')") && UGCPAGE.includes("el('ugcConsensoT').textContent=String(S._ugc.consenso||'');") && UGCPAGE.includes("el('ugcIntro').textContent=") && !/S\.points\s*[+\-]?=|points=/.test(UGCPAGE));
t('171 pagina: foto rimpicciolite nel telefono (JPEG, lato lungo da CONFIG), al massimo CONFIG.fotoMax, caricate con PUT sui link del server; l\'invio porta solo quei percorsi; stesso idemp finche\' non arriva una risposta definitiva', UGCPAGE.includes("cv.toBlob(ok,'image/jpeg',0.85)") && UGCPAGE.includes('CONFIG.fotoLato/Math.max(w0,h0)') && UGCPAGE.includes('if(UGC.foto.length<CONFIG.fotoMax){ UGC.foto.push({ blob, url:URL.createObjectURL(blob), path:null });') &&UGCPAGE.includes("await fetch(String(up.url), { method:'PUT'") && UGCPAGE.includes('da[i].path=String(up.path);') && UGCPAGE.includes('foto:UGC.foto.map(f=>f.path)') && UGCPAGE.includes("const idemp=UGC.idemp || (UGC.idemp='u-'") && /if\(d && d\.ok===true\)\{\s*UGC\.idemp=null;/.test(UGCPAGE) && /if\(d && d\.reason\)\{\s*UGC\.idemp=null;/.test(UGCPAGE) && !/catch\(ex\)\{[^}]*idemp/.test(UGCPAGE) && !/finally \{[^}]*idemp/.test(UGCPAGE));
t('172 app: coda e decisione via RPC col login @amimi.it, foto con link firmati di un\'ora; nessun punto deciso dall\'app', WEBAPI.includes("csClient.rpc('loyalty_ugc_queue', { p_status: stato, p_limit: 60 })") && WEBAPI.includes("csClient.rpc('loyalty_ugc_decide', { p_id: id, p_decisione: decisione, p_motivo: motivo ?? null })") && WEBAPI.includes("csClient.storage.from('loyalty-ugc').createSignedUrls(paths, 3600)") && !/p_punti|p_points|loyalty_points/.test(WEBAPI + WEBUGC) && WEBUGC.includes("decidi(it, 'rifiuta', rifiuto.motivo)"));

const STAFF = fn153('loyalty_staff_email');
t('173 0153 (Gate 2 del 12-10): chi e\' del team si legge da auth.users con l\'id del token, email @amimi.it CONFERMATA; nessun controllo sulla sola email scritta nel token', STAFF.includes("where u.id = auth.uid() and u.email_confirmed_at is not null and u.email ilike '%@amimi.it'") && /security definer set search_path to ''/.test(STAFF) && !/auth\.jwt\(\)/.test(M153c));
t('174 0153 (Gate 2): una decisione nulla non approva; le stelle di una recensione non possono mancare; il look vale solo per una borsa attiva del catalogo o comprata', DECIDE.includes("if p_decisione is null or p_decisione not in ('approva', 'rifiuta') then return jsonb_build_object('ok', false, 'reason', 'bad_request');") && M153c.includes("check ((kind = 'recensione' and rating is not null and rating between 1 and 5) or (kind = 'look' and rating is null))") && SUBMIT.includes("v_cat := exists (select 1 from shopify_stock where codice = v_codice and shopify_status = 'active' and codice ilike '%\\_BAG\\_%');") && SUBMIT.includes("if not v_ver and not v_cat then return jsonb_build_object('ok', false, 'reason', 'unknown_bag');"));
const INATTESA = "function inAttesa(){ return S && S.wardrobe_source==='api' && Array.isArray(S.wardrobe) && S.wardrobe.length>0; }";
t('175 0153 + pagina (Gate 2): le borse recensibili le dice il server con la regola dell\'invio (ordini accreditati), la pagina non le deduce dal guardaroba; un rifiuto non mostra punti', INFO.includes("'recensibili'") && INFO.includes('from loyalty_order_credits c join shopify_line_items li on li.order_id = c.order_name') && INFO.includes("'punti', case when u.status = 'rifiutata' then null else coalesce(u.punti, loyalty_ugc_points(u.kind)) end") && UGCPAGE.includes("function comprate(){ const u=S && S._ugc; return ((u && u.recensibili) || []).filter(b=>b && b.codice); }") && !/S\.wardrobe/.test(UGCPAGE.replace(INATTESA, '')) && !/inAttesa\(\)[^;]*(recensibili|comprate\(\)\.push|daRecensire)/.test(UGCPAGE));   // 21-10: il guardaroba sceglie solo il TESTO per chi ha ordini non ancora accreditati (inAttesa), mai cosa si recensisce
t('176 pagina (Gate 2): una scelta di foto alla volta, tetto ricontrollato a ogni foto, niente invio mentre si preparano, foto di un modulo chiuso scartate; sezione contenuta nel render; chiudere mentre invia avvisa', UGCPAGE.includes('if(UGC.busy || UGC.scelta || !files.length) return;') && UGCPAGE.includes('if(UGC.foto.length>=CONFIG.fotoMax) break;') && UGCPAGE.includes('if(giro!==UGC.giro) return;') && UGCPAGE.includes("if(UGC.scelta) return err('Un attimo, sto preparando le foto.');") && PAGE.includes("try { renderUgc(); } catch(e) { el('ugcSec').classList.add('hidden'); }") && UGCPAGE.includes("if(UGC.busy){ toast('Un attimo, sto inviando'); return; }") && UGCPAGE.includes("cx.fillStyle='#fff'; cx.fillRect(0,0,w,h); cx.drawImage(src,0,0,w,h);"));
t('177 app (Gate 2): approvare chiede un secondo tocco, un tocco alla volta per riga, la coda sta nello stesso posto in tutti i rami della pagina', WEBUGC.includes('onClick={() => { setConferma(it.id); setRifiuto(null); }}') && WEBUGC.includes("conferma === it.id ? (") && WEBUGC.includes('if (busy[it.id]) return;') && (read('web/src/pages/Premia.tsx').match(/\{header\}\{periodo\}<PremiaUgc \/>/g) || []).length === 2 && /\{periodo\}\n\s*<PremiaUgc \/>/.test(read('web/src/pages/Premia.tsx')));
const UGCSQL = read('tests/loyalty_ugc_idempotenza.sql');
t('178 0153: la prova viva lavora su un cliente finto creato nella transazione, controlla i permessi a catalogo e un\'email @amimi.it solo dichiarata, e finisce SEMPRE in rollback', /c\s+constant text := 'TEST_0153_A';/.test(UGCSQL) && !/10147859530055/.test(UGCSQL.replace(/^\s*--.*$/gm, '')) && /has_function_privilege\('anon', fn, 'execute'\)/.test(UGCSQL) && /'finto@amimi\.it'/.test(UGCSQL) && /loyalty_ugc_decide\(id_rec, null, null\)/.test(UGCSQL) && /raise exception 'TEST_OK:[^']*\(rollback voluto\)';\s*\nend \$\$;\s*$/.test(UGCSQL));

// richiesta owner del 21-10 (serata da Galliano): il look "con la tua Amimi'" e la recensione che si spiega prima del tocco
t('179 pagina (21-10): senza borse comprate online la recensione e\' spenta a riposo e dice "su amimi.it" (la regola a DB vale solo per gli ordini online), il tocco resta il toast; il look vale col catalogo; nessun "Mandaci il tuo look"',
  UGCPAGE.includes("soloLook=!comprate().length") && UGCPAGE.includes("br.classList.toggle('done', soloLook); br.classList.toggle('tap', !soloLook); br.setAttribute('aria-disabled', String(soloLook));")
  && UGCPAGE.includes("(attesa ? 'Non trovo ancora i tuoi ordini' : soloLook ? 'Solo per le borse comprate su amimi.it' : '+'+pr+' punti')") && UGCPAGE.includes("? 'Le recensioni sono per le borse comprate su amimi.it.")
  && UGCPAGE.includes("toast(comprate().length ? 'Hai già recensito tutte le tue borse' : inAttesa() ? 'Non trovo ancora le tue borse fra gli ordini di amimi.it' : 'Le recensioni sono per le borse comprate su amimi.it')")
  && UGCPAGE.includes("Mostraci il look con la tua Amimì<small>") && PAGE.includes("['Mostraci il look con la tua Amimì',") && !/Mandaci il tuo look|Foto del tuo look|foto del tuo look/.test(PAGE)
  && UGCPAGE.includes(INATTESA) && UGCPAGE.includes("attesa=soloLook && inAttesa();"));
const UGCMODAL = PAGE.slice(PAGE.indexOf('<div class="modal" id="ugcModal"'), PAGE.indexOf('<div id="toast"'));
t('180 pagina (21-10, Gate 2 chiuso): finestra di recensione e look con la X (44 px, aria-label, fuori dalla colonna dei campi, non sposta il titolo) e il tocco fuori; il tocco fuori deve partire e finire sullo sfondo, a finestra aperta da 400 ms e non in chiusura, non chiude mentre invia e con testo, stelle o foto chiede prima nella pagina; Esc con la domanda aperta resta nel modulo, tornando a un campo la domanda sparisce',
  /<button class="sheet-x" id="ugcX" type="button" aria-label="Chiudi">/.test(UGCMODAL) && /id="ugcEsci" role="alertdialog"/.test(UGCMODAL) && /\.sheet-x\{position:sticky;[^}]*width:44px;height:44px/.test(PAGE)
  && UGCPAGE.includes("el('ugcModal').addEventListener(PE ? 'pointerdown' : 'mousedown', e=>{ ugcGiuFuori = e.target===el('ugcModal');")
  && UGCPAGE.includes("el('ugcModal').addEventListener(PE ? 'pointerup' : 'mouseup', e=>{ ugcSuFuori = e.target===el('ugcModal'); });")
  && UGCPAGE.includes("const fuori = e.target===el('ugcModal') && ugcGiuFuori && ugcSuFuori && el('ugcModal').classList.contains('on') && Date.now()-(UGC.aperto||0) > 400;")
  && UGCPAGE.includes("nascondiUscita(); UGC.aperto=Date.now();") && UGCPAGE.includes("el('ugcForm').addEventListener('focusin', nascondiUscita);")
  && /\.sheet-x\{[^}]*margin:-20px -36px -24px auto;/.test(PAGE)
  && UGCPAGE.includes("function ugcCompilato(){ return Boolean(UGC.foto.length || UGC.scelta || UGC.stelle || el('ugcTesto').value.trim()); }")
  && /function toccoFuori\(\)\{\s*if\(UGC\.busy\)\{ toast\('Un attimo, sto inviando'\); return; \}\s*if\(!ugcCompilato\(\)\)\{ chiudiUgc\(\); return; \}/.test(UGCPAGE)
  && /function chiudiUgc\(\)\{[^}]*\n\s*if\(UGC\.busy\)\{ toast\('Un attimo, sto inviando'\); return; \}\s*nascondiUscita\(\);/.test(UGCPAGE)
  && UGCPAGE.includes("el('ugcX').addEventListener('click', chiudiUgc);") && PAGE.includes("if(!el('ugcEsci').classList.contains('hidden')) restaNelModulo(); else chiudiUgc();"));


// richiesta owner del 21-10: "Tostiamo?" al posto del memory per la collab con Panini Galiano (stesso premio, nessuna azione nuova)
const HARN = read('tests/loyalty_page_harness.mjs');
const TSTPAGE = PAGE.slice(PAGE.indexOf('// === Tostiamo? (collab con Panini Galiano'), PAGE.indexOf('// === racconta la tua borsa'));
t('181 Tostiamo? (21-10): un solo segnaposto dell\'atlante, riempito da build.mjs e dal banco con src/tostiamo.webp; la pagina di prima non lo ha',
  PAGE.split('__TOSTIAMO_DATA_URI__').length === 2 && !PAGE_V1.includes('__TOSTIAMO_DATA_URI__')
  && BUILD.includes("['__TOSTIAMO_DATA_URI__', 'tostiamo.webp'],") && /if \(html\.split\(token\)\.length !== 2\) fail\(/.test(BUILD)
  && HARN.includes("readFileSync(SRC + 'tostiamo.webp')") && readdirSync(ROOT + 'supabase/functions/loyalty-page/src').includes('tostiamo.webp'));
t('182 Tostiamo?: i punti passano SOLO da winGame (memory_win, cancello una al giorno), nessuna azione nuova e nessun numero di punti deciso dal gioco',
  TSTPAGE.length > 2000 && !/api\(/.test(TSTPAGE) && TSTPAGE.includes("if(vinta){ TST.attesa=true; winGame('tstModal', 'Che toast! Brava.').finally(()=>{ TST.attesa=false; }); } else closeModal('tstModal');")
  && (PAGE.match(/api\('memory_win'\)/g) || []).length === 1 && /async function winGame\(modale, frase\)\{/.test(PAGE));
t('183 Tostiamo?: vale dal 21-10 al 02-11 (date di Roma, dalle parti di Intl) poi torna il memory; ?gioco= lo forza; senza Intl si gioca al memory',
  PAGE.includes("tostiamo: { dal:'2026-10-21', al:'2026-11-02', durata:40 }") && PAGE.includes("new Intl.DateTimeFormat('en-US', { timeZone:'Europe/Rome', year:'numeric', month:'2-digit', day:'2-digit' }).formatToParts(new Date())")
  && PAGE.includes("return (OGGI && OGGI>=CONFIG.tostiamo.dal && OGGI<=CONFIG.tostiamo.al) ? 'toast' : 'memory';") && PAGE.includes("if(GIOCO==='toast') apriTostiamo(); else startGame();"));
t('184 Tostiamo?: le leve del banco (window.__tostiamo, ?tdur=, ?oggi=) esistono solo col server finto; l\'atlante illeggibile ripiega sul memory',
  TSTPAGE.includes('if(window.__AMIMI_BANCO) window.__tostiamo=TST.gioco;') && TSTPAGE.includes("const d=window.__AMIMI_BANCO ? Number(new URLSearchParams(location.search).get('tdur')) : 0;")
  && PAGE.includes("let oggi=(window.__AMIMI_BANCO && new URLSearchParams(location.search).get('oggi')) || '';")
  && (PAGE.match(/__AMIMI_BANCO/g) || []).length === 3 && TSTPAGE.includes('if(!im.naturalWidth){ startGame(); return; }'));
t('186 Tostiamo? (Gate 2): la tela si misura anche sull\'altezza dello schermo (svh), una borsa e\' sempre presa o persa, un tocco durante l\'attesa del premio non riapre il gioco',
  /\.tst\{[^}]*width:min\(100%, max\(200px, calc\(\(100svh - 190px\) \* 2 \/ 3\)\)\)\}/.test(PAGE) && TSTPAGE.includes("if(giu>=linea){") && !TSTPAGE.includes('prima<linea')
  && TSTPAGE.includes('if(TST.attesa) return;') && TSTPAGE.includes(".finally(()=>{ TST.attesa=false; })"));
t('185 Tostiamo?: la riga fissa degli eventi non promette piu\' +20 (ogni evento decide i suoi punti, Galiano 100)',
  PAGE.includes("rows.push(['Vieni a un evento Amimì','punti con il QR'])") && !PAGE.includes("'+20 con il QR'"));

// owner 21-10 sera: la Tovaglia (takeover della collab) e la velocita' che sale a ogni toast
t('187 Tovaglia: si accende solo con Tostiamo? e con l\'atlante pronto, il nastro prende il posto della scritta amimi\' e resta un link al sito, la riga dopo la serata cambia da sola',
  TSTPAGE.includes('tovaglia(im);') && TSTPAGE.includes("document.querySelector('.logo').classList.add('hidden'); el('collab').classList.remove('hidden'); document.body.classList.add('collab');")
  && PAGE.includes('<a class="nastro hidden" id="collab" href="/"><span class="loghi"><img id="collabAmimi" alt="Amimì"><span aria-hidden="true">x</span><img class="g" id="collabGaliano" alt="Panini Galiano"></span>') && TSTPAGE.includes("(OGGI && OGGI<=CONFIG.tovaglia.serata) ? CONFIG.tovaglia.prima : CONFIG.tovaglia.dopo")
  && PAGE.includes("tovaglia: { serata:'2026-10-22',") && /body\.collab \.hero\{/.test(PAGE) && /@media \(prefers-reduced-motion:reduce\)\{ \.volo\{animation:none/.test(PAGE));
t('189 Tovaglia: il nastro ha una classe sua (nastro), body.collab non prende mai i suoi stili (21-10: con lo stesso nome tutta la pagina diventava verde)',
  !/\.collab\b/.test(PAGE.replace(/body\.collab/g, '')) && /\n  \.nastro\{/.test(PAGE));
t('188 Tostiamo?: la velocita\' delle borse sale del 50% a ogni toast fatto, al massimo il quadruplo',
  PAGE.includes('vy:140*Math.min(4, 1+0.5*fatti)*rnd(0.9,1.12),'));

// 22-10: la vetrina per chi arriva dal menu del sito senza aver fatto l'accesso (voce ACCEDI, owner)
const VETR = (PAGE.match(/<section id="vetrina"[\s\S]*?<\/section>/) || [''])[0];
t('190 vetrina: solo al cancello d\'accesso senza QR; il cancello dell\'evento ha lo stesso testo di prima e nessuna vetrina',
  PAGE.includes("'login', !EVT);") && PAGE.includes("const v = !!vetrina && login;")
  && PAGE.includes("EVT ? 'Accedi per registrare la tua presenza' : 'I tuoi punti Mimì', EVT ? 'Entra con il tuo account Amimì, oppure creane uno in un minuto. Se l\\'evento è in corso, i punti arrivano subito dopo.'")
  && (PAGE.match(/showGate\(/g) || []).length === 4);
const VCOME = (PAGE.match(/id="vetrinaCome"[^<]*/) || [''])[0];
const VMSG = (PAGE.match(/: '(Con i punti Mimì[^']*)', 'login', !EVT\);/) || ['', ''])[1];
const REGBASE = (PAGE.match(/function regoleBase\(\)\{ return (\[\[[^\n]*?\]\]); \}/) || ['', ''])[1];
t('191 vetrina: le righe sono quelle dell\'area (una sola lista, regoleBase, tre righe) e passano da esc; nessuna cifra nel testo fisso della vetrina, quindi nessun premio scritto a mano (costo e valore arrivano dal server solo dopo l\'accesso)',
  PAGE.includes('const rows=regoleBase();') && PAGE.includes("el('vetrinaRegole').innerHTML=righeRegole(regoleBase());")
  && PAGE.includes("function righeRegole(rows){ return rows.map(r=>'<li><span>'+esc(r[0])+'</span><b>'+esc(r[1])+'</b></li>').join(''); }")
  && VETR.length > 100 && VCOME.length > 40 && VMSG.length > 40 && !/\d/.test(VETR.replace(/<[^>]*>/g, '') + VCOME + VMSG)
  && REGBASE.split('],[').length === 3 && !/%|€/.test(REGBASE));
t('192 vetrina (Gate 2 del 22-10, B): i punti stanno sull\'id cliente dell\'ordine, non sulla mail; se la vetrina promette che i punti aspettano, dice anche cosa fa chi ha lasciato solo il telefono',
  !/ti aspettano/.test(VETR) || (/solo il telefono/.test(VETR) && VETR.includes('<a href="/pages/contact-us">scrivici</a>')));

console.log('\n== v16 (04-11): parametri di Shopify ripetuti, blocco PURE:proxy-param-unici ==');
const PPB = '// ==== PURE:proxy-param-unici BEGIN ====', PPE = '// ==== PURE:proxy-param-unici END ====';
const ppA = PROXY.indexOf(PPB), ppZ = PROXY.indexOf(PPE);
t('193 loyalty-proxy: blocco PURE:proxy-param-unici presente', ppA > 0 && ppZ > ppA);
let paramRipetuti = () => ['blocco non caricato'];
if (ppA > 0 && ppZ > ppA) {
  const TMP = ROOT + 'tests/_proxy_param.tmp.ts';
  writeFileSync(TMP, PROXY.slice(ppA + PPB.length, ppZ) + '\nexport { paramRipetuti };\n', 'utf8');
  try { ({ paramRipetuti } = await import(pathToFileURL(TMP).href)); } finally { try { unlinkSync(TMP); } catch { /* niente */ } }
}
const qp = (s) => paramRipetuti(new URLSearchParams(s));
const QBASE = 'shop=amimi-10000.myshopify.com&path_prefix=%2Fapps%2Fpremia&timestamp=1762250000&signature=ab';
t('194 richiesta normale, con accesso e senza (id vuoto, come la manda Shopify) = nessun rifiuto',
  qp(QBASE + '&logged_in_customer_id=1').length === 0 && qp(QBASE + '&logged_in_customer_id=').length === 0, qp(QBASE + '&logged_in_customer_id=1'));
t('195 ognuno dei quattro parametri di Shopify ripetuto = rifiutato, con il suo nome',
  ['logged_in_customer_id', 'path_prefix', 'shop', 'timestamp'].every((k) => qp(QBASE + '&logged_in_customer_id=1&' + k + '=2').join() === k));
t('196 un valore vuoto conta come presenza (due logged_in_customer_id, uno vuoto = rifiutato)',
  qp(QBASE + '&logged_in_customer_id=&logged_in_customer_id=1').join() === 'logged_in_customer_id');
t('197 parametri del client ripetuti (extra=1&extra=2, esempio della doc Shopify) e parametro assente: nessun rifiuto qui (l\'assenza ha gia\' login_required / stale_signature)',
  qp(QBASE + '&extra=1&extra=2&logged_in_customer_id=1').length === 0 && qp(QBASE).length === 0);
const iPR = P.indexOf('paramRipetuti(params)');
t('198 handler: il controllo sta DOPO firma e freschezza (Gate 2 del 04-11: un URL firmato rigiocato oltre MAX_SKEW_SEC non arriva a health_log) e PRIMA dell\'identita\'',
  iPR > 0 && P.indexOf("'bad_signature'") < iPR && P.indexOf("'stale_signature'") < iPR && iPR < P.indexOf("params.get('logged_in_customer_id')"));
const LBL = (P.match(/label: `loyalty-proxy: richieste firmate[^`]*`/) || [''])[0];
t('199 handler: 401 repeated_param e conteggio in health_log k loyalty_proxy_param con i soli NOMI delle chiavi (nessun valore, health_log e\' leggibile da anon)',
  /return json\(\{ error: 'repeated_param' \}, 401\)/.test(P) && /k: 'loyalty_proxy_param', n: \(Number\(hl\?\.n\) \|\| 0\) \+ 1/.test(P)
  && LBL.length > 40 && (LBL.match(/\$\{/g) || []).length === 1 && LBL.includes("${ripetuti.join(', ')}"));
t('200 handler: lettura del conteggio fallita = nessuna scrittura (Regola 20a), e la telemetria non blocca il 401',
  /if \(hlErr\) console\.error\('loyalty-proxy: lettura health_log fallita', hlErr\.message\);\s*\n\s*else \{/.test(P)
  && /catch \(e\) \{ console\.error\('loyalty-proxy: health_log', String\(e\)\); \}\s*\n\s*return json\(\{ error: 'repeated_param' \}, 401\)/.test(P));
console.log('\n== v17 (09-12): veste di Natale 2026 "Mimi\' sotto la neve", migr 0236 ==');
const M236 = read('supabase/migrations/0236_loyalty_xmas_flag.sql').replace(/^\s*--.*$/gm, '').trim();
t('201 0236: il flag nasce spento e non sovrascrive un valore gia\' scritto; nient\'altro nella migrazione',
  M236 === "insert into app_flags (key, value) values ('loyalty_xmas_enabled', 'false') on conflict (key) do nothing;");
const STB = P.slice(P.indexOf("if (action === 'state') {"), P.indexOf("if (action === 'coccola' || action === 'memory_win') {"));
t('202 proxy v17: natale dal flag a valore (readFlagFor), solo prima di NATALE_FINO, illeggibile = spento e mai un 503; booleano vero solo per true',
  /const NATALE_FINO = '2027-01-07';/.test(P) && STB.includes("const xmas = oggi < NATALE_FINO ? readFlagFor('loyalty_xmas_enabled').catch(() => null) : Promise.resolve(false);")
  && STB.includes('natale: natale === true,') && !/natale === null[^\n]*503|if \(natale/.test(STB)
  && STB.indexOf('if (points === null || mimi === null) return json') > STB.indexOf('await Promise.all'));
const NAT = PAGE.slice(PAGE.indexOf('// === Natale 2026'), PAGE.indexOf('  function render(){'));
t('203 pagina: la veste si accende solo con state.natale === true E la data di Roma prima del 7 gennaio 2027; senza Intl (OGGI vuoto) resta spenta',
  NAT.length > 1500 && /function nataleOn\(\)\{ return !!\(S && S\.natale===true && OGGI && OGGI<NATALE\.fino\); \}/.test(NAT) && /fino:'2027-01-07'/.test(NAT));
t('204 pagina: il Natale e\' solo grafica: nessuna chiamata al server, nessun punto, nessuna scrittura sul dispositivo, testi con textContent',
  !/api\(|fetch\(|localStorage|sessionStorage|document\.cookie|track\(|innerHTML/.test(NAT) && /el\('nataleTesto'\)\.textContent/.test(NAT));
t('205 pagina: render la chiama contenuta (un errore nasconde la card, mai la pagina) e prima del resto',
  /try \{ renderNatale\(\); \} catch\(e\) \{ el\('natale'\)\.classList\.add\('hidden'\); \}/.test(PAGE));
t('206 pagina: niente neve con riduzione del movimento o saveData; 8 fiocchi; via dopo 20 s; pausa a scheda nascosta; il CSS globale ferma comunque ogni animazione',
  /if\(reduced \|\| \(c && c\.saveData\)\) return;/.test(NAT) && /neve:8, durata:20000/.test(NAT) && /visibilityState==='hidden'/.test(NAT)
  && /\.pausa \.natale-card::before/.test(PAGE) && /@media \(prefers-reduced-motion:reduce\)\{\s*\*,\*::before,\*::after\{animation:none!important/.test(PAGE));
t('207 pagina: Caveat caricato solo dentro la veste, ridotto alle lettere dell\'occhiello; fuori dal Natale nessun font nuovo',
  NAT.includes("family=Caveat:wght@600&display=swap&text='+encodeURIComponent('Sotto la neve')") && (PAGE.match(/family=Caveat/g) || []).length === 1);
t('208 immagini di Natale: un segnaposto ciascuna nella pagina nuova, riempito da build.mjs e dal banco, assenti nella pagina di prima, file in src/',
  ['__NATALE_MIMI__', '__NATALE_REGALO__', '__NATALE_FIOCCO_STELLA__', '__NATALE_FIOCCO_CRISTALLO__'].every((k) => PAGE.split(k).length === 2 && !PAGE_V1.includes(k) && BUILD.includes("['" + k + "', ") && HARN.includes("['" + k + "', "))
  && ['natale-mimi.webp', 'natale-regalo.webp', 'natale-fiocco-stella.webp', 'natale-fiocco-cristallo.webp'].every((f) => readdirSync(ROOT + 'supabase/functions/loyalty-page/src').includes(f)));
t('209 pagina: card accessibile (titolo collegato, regalo decorativo, bottone alto 44 px) e la Mimi\' del saluto torna quella di sempre a veste spenta',
  /<section id="natale" class="natale-card hidden" aria-labelledby="nataleTitolo">/.test(PAGE) && /<img id="nataleRegalo" alt="">/.test(PAGE)
  && /\.natale-card \.btn\{[^}]*min-height:44px/.test(PAGE) && NAT.includes("el('mimi').querySelector('img').src = on ? NATALE.mimi : MIMI;"));
t('202b proxy v17 (Gate 2 del 09-12): natale preso dalla promessa del flag, nella posizione giusta di Promise.all',
  STB.includes('const [points, mimi, ward, , natale] = await Promise.all([readPoints(), readMimi(), wardrobe(), visit, xmas]);'));
t('203b pagina (Gate 2 del 09-12): renderNatale decide con nataleOn, non con un controllo suo', /const on=nataleOn\(\), sec=el\('natale'\);/.test(NAT));
t('204b pagina (Gate 2 del 09-12, B): "Usa i punti" solo con un premio leggibile, saldo sufficiente e nessun riscatto in attesa; premi non leggibili = testo neutro verso le regole',
  NAT.includes("const stato = !(cost>0) ? 'nessuno' : attesa ? 'attesa' : p>=cost ? 'pronto' : 'manca';")
  && NAT.includes(".some(x=>x.status==='pending')") && NAT.includes("el('nataleCtaTxt').textContent = stato==='pronto' ? 'Usa i punti'")
  && NAT.includes("(stato==='pronto' || stato==='attesa') ? '#redeem' : '#regoleSec'") && (NAT.match(/'Trasformali in un regalo/g) || []).length === 1);
t('204c pagina (Gate 2 del 09-12): il bottone porta anche il fuoco sulla sezione (tabindex -1 se manca)', NAT.includes("if(!dest.hasAttribute('tabindex')) dest.setAttribute('tabindex','-1');") && NAT.includes('dest.focus({ preventScroll:true });'));
t('210 banco: tre scenari di Natale e lo stato finto porta natale', /natale:\s+base\(140, \{ natale: true \}\)/.test(MOCK) && /natale_pochi:/.test(MOCK) && /reply\(\{ natale: db\.natale === true, points: db\.points/.test(MOCK));
console.log(`\nloyalty_guardie: ${ok} ok, ${ko} KO`);
process.exit(ko ? 1 : 0);
