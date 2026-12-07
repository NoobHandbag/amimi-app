// tests/storico_guardie.mjs: guardie sul SORGENTE del modulo storico (migr 0224, write-api v32, ask-data v10)
//   node tests/storico_guardie.mjs
//
// Il modulo porta nell'app cio' che non c'era mai stato: le clienti del vecchio store ami-milano.com (email SOLO in hash)
// e il CE consuntivo del 2025. Qui si pinna cio' che lo rende un modulo (Regola Ferrea 19: oggetti propri, core in sola
// lettura, flag nato spento, a flag spento le letture identiche a prima) e cio' che protegge i dati personali (nessun
// dato nel repo pubblico, nessun hash in change_log, motivi di rifiuto che non ripetono il valore ricevuto).
// La validazione pura di write-api/lib.ts e' provata su casi veri e sbagliati. Ogni guardia testuale ha un'autoprova
// negativa (mutazione in memoria che deve farla diventare rossa). Gate 2 del 07-12: B1, B2 e C1-C11 chiusi qui.
// Nessuna rete.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  validaClienteStorico, validaCeStorico, CE_STORICO_VOCI, CE_STORICO_COSTI, CE_STORICO_CONTEGGI,
  STORICO_HASH_RE, STORICO_PRIMO_GIORNO, STORICO_ULTIMO_GIORNO,
} from '../supabase/functions/write-api/lib.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(ROOT + p, 'utf8').replace(/\r\n/g, '\n');
const M224 = read('supabase/migrations/0224_storico_clienti_ce_2025.sql');
const M217 = read('supabase/migrations/0217_beh_sessioni_canali.sql');
const WAPI = read('supabase/functions/write-api/index.ts');
const ASK = read('supabase/functions/ask-data/index.ts');
const noSql = (s) => s.replace(/--[^\n]*/g, '');

let ok = 0, ko = 0;
const t = (n, c, extra = '') => { if (c) { ok++; console.log('  ok  ' + n); } else { ko++; console.log('  KO  ' + n + (extra ? '  <- ' + String(extra).slice(0, 200) : '')); } };

// ---------------------------------------------------------------------------------------------------------------------
console.log('\n== validaClienteStorico ==');
const H = 'a'.repeat(64);
const base = { email_hash: H, primo_ordine: '2025-03-01', secondo_ordine: '2025-05-01', ultimo_ordine: '2025-11-30', n_ordini: 3, n_ordini_validi: 2, lordo: 410.5 };
const vc = (o) => validaClienteStorico(o);
const motivo = (r) => ('motivo' in r ? r.motivo : null);
t('riga buona con 3 ordini passa', 'riga' in vc(base) && vc(base).riga.secondo_ordine === '2025-05-01' && vc(base).riga.lordo === 410.5);
t('un ordine solo: secondo_ordine nullo', 'riga' in vc({ ...base, n_ordini: 1, n_ordini_validi: 1, secondo_ordine: null }) && vc({ ...base, n_ordini: 1, n_ordini_validi: 1, secondo_ordine: null }).riga.secondo_ordine === null);
t('un ordine solo con secondo_ordine: respinta', motivo(vc({ ...base, n_ordini: 1, n_ordini_validi: 1 })) !== null);
t('2+ ordini senza secondo_ordine: respinta', motivo(vc({ ...base, secondo_ordine: null })) !== null);
t('secondo_ordine prima del primo: respinta', motivo(vc({ ...base, secondo_ordine: '2025-02-01' })) !== null);
t('ultimo prima del primo: respinta', motivo(vc({ ...base, ultimo_ordine: '2025-02-01', secondo_ordine: '2025-02-01' })) !== null);
t('ultimo il 15-02-2026 (giorno prima del primo ordine dell\'app): passa', 'riga' in vc({ ...base, ultimo_ordine: '2026-02-15' }));
t('ultimo il 16-02-2026 (l\'app e\' gia\' partita): respinta (C6)', motivo(vc({ ...base, ultimo_ordine: '2026-02-16' })) !== null);
t('primo ordine nel 2014 (refuso): respinto (C6)', motivo(vc({ ...base, primo_ordine: '2014-03-01' })) !== null);
t('hash maiuscolo: respinto', motivo(vc({ ...base, email_hash: 'A'.repeat(64) })) !== null);
t('hash corto: respinto', motivo(vc({ ...base, email_hash: 'a'.repeat(63) })) !== null);
const emailInChiaro = 'cliente.vera@example.com';
const rEmail = vc({ ...base, email_hash: emailInChiaro });
t('email in chiaro al posto dell\'hash: respinta', motivo(rEmail) !== null);
t('il motivo NON ripete il valore ricevuto (un\'email in chiaro non finisce nei log)', !String(motivo(rEmail)).includes('cliente') && !String(motivo(rEmail)).includes('@'));
t('data gg/mm/aaaa: respinta', motivo(vc({ ...base, primo_ordine: '01/03/2025' })) !== null);
t('n_ordini 0: respinto', motivo(vc({ ...base, n_ordini: 0 })) !== null);
t('n_ordini_validi > n_ordini: respinto', motivo(vc({ ...base, n_ordini_validi: 4 })) !== null);
t('lordo negativo: respinto', motivo(vc({ ...base, lordo: -1 })) !== null);
t('lordo con virgola: respinto', motivo(vc({ ...base, lordo: '410,50' })) !== null);
t('lordo > 0 senza ordini validi: respinto', motivo(vc({ ...base, n_ordini_validi: 0 })) !== null);
t('nessun ordine valido e lordo 0: passa', 'riga' in vc({ ...base, n_ordini_validi: 0, lordo: 0 }));
t('array al posto della riga: respinto', motivo(vc([base])) !== null);
t('lordo arrotondato al centesimo', vc({ ...base, lordo: 10.004 }).riga.lordo === 10);

console.log('\n== validaCeStorico (segni del CE, B2) ==');
const ce = { year: 2025, month: 11, voce: 'online_lordo', importo: 11492.15 };
const vce = (o) => validaCeStorico(o);
t('riga buona passa', 'riga' in vce(ce) && vce(ce).riga.importo === 11492.15);
t('costo negativo passa (segni del CE)', 'riga' in vce({ ...ce, voce: 'cogs', importo: -4440.2 }));
t('costo positivo: respinto (un segno perso nel caricatore)', motivo(vce({ ...ce, voce: 'cogs', importo: 4440.2 })) !== null);
t('marketing positivo: respinto', motivo(vce({ ...ce, voce: 'marketing', importo: 1235 })) !== null);
t('costo a 0 (logistica_mag del 2025): passa', 'riga' in vce({ ...ce, voce: 'logistica_mag', importo: 0 }));
t('ricavo negativo: respinto', motivo(vce({ ...ce, importo: -1 })) !== null);
t('pezzi con decimali: respinti', motivo(vce({ ...ce, voce: 'online_pezzi', importo: 3.5 })) !== null);
t('ordini negativi: respinti', motivo(vce({ ...ce, voce: 'online_ordini', importo: -2 })) !== null);
t('mc2 negativo (mese in perdita): passa', 'riga' in vce({ ...ce, voce: 'mc2', importo: -936.4 }));
t('ogni costo e ogni conteggio e\' una voce ammessa', [...CE_STORICO_COSTI, ...CE_STORICO_CONTEGGI].every((v) => CE_STORICO_VOCI.includes(v)));
t('anno 2026: respinto (CE vivo nell\'app)', motivo(vce({ ...ce, year: 2026 })) !== null);
t('mese 13: respinto', motivo(vce({ ...ce, month: 13 })) !== null);
t('voce sconosciuta: respinta', motivo(vce({ ...ce, voce: 'fatturato' })) !== null);
t('importo con virgola: respinto', motivo(vce({ ...ce, importo: '11492,15' })) !== null);
t('importo stringa col punto: passa', 'riga' in vce({ ...ce, importo: '11492.15' }));
t('importo nullo: respinto (mai uno 0 inventato)', motivo(vce({ ...ce, importo: null })) !== null);

// ---------------------------------------------------------------------------------------------------------------------
console.log('\n== voci, date e definizioni: lib e migrazione dicono le stesse cose ==');
const vociSql = (src) => {
  const m = /voce\s+text not null check \(voce in \(([\s\S]*?)\)\),/.exec(src);
  return m ? [...m[1].matchAll(/'([a-z0-9_]+)'/g)].map((x) => x[1]) : [];
};
const vs = vociSql(M224);
t('voci: stessa lista, stesso ordine', JSON.stringify(vs) === JSON.stringify(CE_STORICO_VOCI), vs.join(','));
t('autoprova: una voce in meno nella tabella fa rosso', JSON.stringify(vociSql(M224.replace("'mc2', ", ''))) !== JSON.stringify(CE_STORICO_VOCI));
const vCe = /from v_ce_totale_summary t\s+cross join lateral \(values([\s\S]*?)\) as v\(voce, valore\)/.exec(M224);
const vociVista = vCe ? [...vCe[1].matchAll(/\('([a-z0-9_]+)', t\.([a-z0-9_]+)\)/g)] : [];
t('v_ce_anno_prima: ogni voce letta dalla colonna omonima di v_ce_totale_summary', vociVista.length === 24 && vociVista.every((x) => x[1] === x[2]), vociVista.length);
t('v_ce_anno_prima: le voci della vista + online_ordini = le voci ammesse', JSON.stringify([...vociVista.map((x) => x[1]), 'online_ordini'].sort()) === JSON.stringify([...CE_STORICO_VOCI].sort()));
t('finestra del vecchio store uguale fra lib e vincolo della tabella (C6)', STORICO_PRIMO_GIORNO === '2024-01-01' && STORICO_ULTIMO_GIORNO === '2026-02-15'
  && /check \(primo_ordine >= date '2024-01-01' and ultimo_ordine >= primo_ordine and ultimo_ordine <= date '2026-02-15'\)/.test(M224));
t('v_ce_anno_prima: lato app solo dal 01-2026 (C7)', /\) x\s+where x\.year \* 100 \+ x\.month > 202512\s+\), tutto as/.test(M224));
t('v_ce_anno_prima: online_ordini senza i rimborsati per intero, come la riga Ordini del 2025 (C8)', /where o\.created_at_shop is not null and o\.financial_status is distinct from 'refunded'/.test(M224));
t('v_ce_anno_prima: gennaio e febbraio 2026/2027 online segnati parziali, senza delta (B1)',
  /a\.voce in \('online_lordo', 'online_pezzi', 'online_ordini'\) and a\.month in \(1, 2\) and a\.year in \(2026, 2027\) as confronto_parziale/.test(M224)
  && /case when c\.confronto_parziale then null else c\.valore - c\.anno_prima end as delta/.test(M224)
  && /case when not c\.confronto_parziale and c\.anno_prima is not null/.test(M224));
t('v_ce_anno_prima: confronto_parziale in coda', /as mese_in_corso,\s+c\.confronto_parziale\s+from confronti c;/.test(M224));

// ---------------------------------------------------------------------------------------------------------------------
console.log('\n== beh_canali: corpo della 0217 con le sole due modifiche ==');
const blocco = (src) => {
  const s = src.indexOf('create or replace function public.beh_canali(p_from date, p_to date) returns jsonb');
  const fine = 'grant execute on function public.beh_canali(date, date) to authenticated;\n';
  const e = src.indexOf(fine, s);
  return s < 0 || e < 0 ? null : src.slice(s, e + fine.length);
};
const SOST = [
  ['  v_out     jsonb;\n', '  v_out     jsonb;\n  v_storico boolean := public.clienti_storico_attivo();\n'],
  ["    -- nuovo cliente = nessun ordine Shopify precedente con la stessa email (tutta la storia); senza email non si sa\n"
   + "    select o.*, case when o.email_n is null or o.created_at_shop is null then null else o.created_at_shop <= pr.primo end as nuovo\n",
   "    -- nuovo cliente = nessun ordine Shopify precedente con la stessa email (tutta la storia); senza email non si sa.\n"
   + "    -- 0224: a flag clienti_storico_enabled acceso non e' nuova nemmeno una cliente del vecchio store (clienti_storico)\n"
   + "    select o.*, case when o.email_n is null or o.created_at_shop is null then null\n"
   + "                     else o.created_at_shop <= pr.primo\n"
   + "                          and not (v_storico and exists (select 1 from clienti_storico cs\n"
   + "                                                          where cs.email_hash = public.clienti_storico_hash(o.email_n)))\n"
   + "                end as nuovo\n"],
];
const atteso = (() => { let b = blocco(M217); for (const [a, n] of SOST) { if (!b || b.split(a).length !== 2) return null; b = b.replace(a, n); } return b; })();
const beh224 = blocco(M224);
t('il blocco della 0217 contiene una volta sola ognuno dei due punti', atteso !== null);
t('0224 = 0217 + le due modifiche, byte per byte', atteso !== null && beh224 === atteso);
t('autoprova: un carattere cambiato altrove fa rosso', atteso !== null && blocco(M224.replace("'ordini', count(*), 'lordo'", "'ordini', count(*),  'lordo'")) !== atteso);
t('beh_canali resta vietata ad anon (revoke/grant della 0217 ripetuti)', /revoke all on function public\.beh_canali\(date, date\) from public, anon;\ngrant execute on function public\.beh_canali\(date, date\) to authenticated;/.test(beh224 ?? ''));

// ---------------------------------------------------------------------------------------------------------------------
console.log('\n== migrazione 0224: modulo additivo, dati fuori, flag spento ==');
const S = noSql(M224);
const ammessi = new Set(['clienti_storico', 'ce_storico', 'clienti_storico_hash', 'clienti_storico_attivo', 'v_ce_anno_prima', 'v_clienti_rfm', 'v_clienti_coorti', 'beh_canali', '_prima_0224']);
const scrittureAmmesse = new Set(['insert into app_flags']);
const oggetti = (src) => {
  const s = noSql(src);
  return {
    creati: [...s.matchAll(/create (?:or replace )?(?:temp )?(view|table|function)\s+(?:public\.)?([a-z0-9_]+)/g)].map((m) => m[2]),
    scritture: [...s.matchAll(/\b(insert into|update|delete from)\s+(?:public\.)?([a-z0-9_]+)/g)].map((m) => `${m[1]} ${m[2]}`),
    alterati: [...s.matchAll(/\balter (table|view|function)\s+(?:public\.)?([a-z0-9_]+)/g)].map((m) => m[2]),
    permessi: [...s.matchAll(/\b(?:grant|revoke)\b[^;]*?\bon\s+(?:function |table )?(?:public\.)?([a-z0-9_]+)/g)].map((m) => m[1]),
    policy: [...s.matchAll(/create policy \w+ on (?:public\.)?([a-z0-9_]+)/g)].map((m) => m[1]),
    commenti: [...s.matchAll(/comment on table (?:public\.)?([a-z0-9_]+)/g)].map((m) => m[1]),
    // istruzioni, non parole: "on commit drop" della temp table e 'truncate' fra i privilegi controllati non contano
    distruttivi: /\bdrop\s+(?:table|view|function|policy|index|trigger|schema)\b|\btruncate\s+(?:table\s+)?(?:public\.)?[a-z0-9_]+\s*;|\bcreate trigger\b/.test(s),
  };
};
const additiva = (src) => {
  const o = oggetti(src);
  return o.creati.length > 0 && o.creati.every((x) => ammessi.has(x))
    && o.scritture.every((x) => scrittureAmmesse.has(x))
    && o.alterati.every((x) => ammessi.has(x))
    && o.permessi.length > 0 && o.permessi.every((x) => ammessi.has(x))
    && o.policy.every((x) => x === 'ce_storico') && o.commenti.every((x) => ammessi.has(x))
    && !o.distruttivi;
};
const og = oggetti(M224);
t('crea, altera e da\' permessi solo su oggetti del modulo e sulle tre letture del primo ordine; del core scrive solo il flag (C10)',
  additiva(M224), JSON.stringify({ c: og.creati, s: og.scritture, a: og.alterati, p: og.permessi }));
for (const [nome, mut] of [
  ['update su tabella del core', '\nupdate shopify_orders set email = null;'],
  ['grant su tabella del core', '\ngrant select on public.app_flags to anon;'],
  ['revoke su vista del core', '\nrevoke all on public.v_ce_totale from anon;'],
  ['drop di un oggetto', '\ndrop view public.v_inventory;'],
  ['truncate', '\ntruncate public.change_log;'],
  ['trigger', '\ncreate trigger x after insert on public.shopify_orders for each row execute function public.f();'],
  ['alter di una vista del core', '\nalter view public.v_ce_totale owner to anon;'],
  ['policy su una tabella del core', '\ncreate policy p on public.shopify_orders for select using (true);'],
]) t(`autoprova additiva: ${nome} fa rosso`, !additiva(M224 + mut));
t('nessun dato caricato dalla migrazione (niente insert nelle tabelle del modulo)', !/insert into\s+(public\.)?(clienti_storico|ce_storico)\b/.test(S));
const hex64 = [...M224.matchAll(/\b[0-9a-f]{64}\b/g)].map((m) => m[0]);
t('nessun hash nel file tranne il vettore noto di sha256("abc")', hex64.every((h) => h === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'), hex64.length);
t('nessuna email nel file tranne quelle finte della prova', [...M224.matchAll(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)].map((m) => m[0].toLowerCase()).every((e) => e === 'migrazione-0224@amimi.it' || e === 'prova@esempio.it'));
t('flag nato spento', /insert into public\.app_flags \(key, value\) values \('clienti_storico_enabled', 'false'\);/.test(S));
t('clienti_storico: RLS accesa e revoca a public, anon, authenticated, ask_ro', /alter table public\.clienti_storico enable row level security;\s*revoke all on public\.clienti_storico from public, anon, authenticated, ask_ro;/.test(S));
t('clienti_storico: nessuna policy', !/create policy[^;]*on public\.clienti_storico\b/.test(S));
t('ce_storico: niente scritture per anon e authenticated', /revoke all on public\.ce_storico from public, anon, authenticated;\s*grant select on public\.ce_storico to anon, authenticated, ask_ro;/.test(S));
t('clienti_storico_attivo: security definer, search_path vuoto e nomi qualificati (C9)',
  /create function public\.clienti_storico_attivo\(\) returns boolean\s+language sql stable security definer set search_path = '' as \$\$\s+select exists \(select 1 from public\.app_flags/.test(S));
// ogni lettura di clienti_storico (viste e funzione) passa dal flag; il conteggio vede anche la forma public. (C10)
const lettureStorico = (src) => [...noSql(src).matchAll(/(?:join|from)\s+(?:public\.)?clienti_storico\b/g)].length;
t('v_clienti_rfm legge lo storico solo a flag acceso', /join clienti_storico s on s\.email_hash = public\.clienti_storico_hash\(c\.email\)\s+where public\.clienti_storico_attivo\(\)/.test(S));
t('v_clienti_coorti: ramo di prima a flag spento, ramo nuovo a flag acceso', /where not public\.clienti_storico_attivo\(\)\s+group by r\.coorte/.test(S) && /select s\.\* from clienti_storico s where public\.clienti_storico_attivo\(\)/.test(S) && /join mon m on m\.email = r\.email\s+where public\.clienti_storico_attivo\(\)/.test(S));
t('tutte le letture di clienti_storico sono quelle sopra (3)', lettureStorico(M224) === 3, lettureStorico(M224));
t('autoprova: una lettura in piu\' con public. fa rosso', lettureStorico(M224 + '\nselect 1 from public.clienti_storico;') !== 3);
t('le prove d\'identita\' a flag spento e del core sono nella migrazione', ["v_clienti_rfm a flag spento non e'' piu'' quella di prima", "v_clienti_coorti a flag spento non e'' piu'' quella di prima", "beh_canali a flag spento non da'' piu'' gli stessi numeri", "il core (CE o giacenze) si e'' mosso"].every((x) => M224.includes(x)));
t('la prova su beh_canali non puo\' passare a vuoto (state on, C4)', /if v_prima\.beh ->> 'state' is distinct from 'on' then/.test(S));
t('la migrazione verifica il confronto parziale di gennaio e febbraio 2026', M224.includes('gennaio e febbraio 2026 online non sono segnati come confronto parziale'));
t('v_clienti_rfm: colonne nuove solo in coda', /end as segmento,\s+c\.ordini_vecchio_store,\s+c\.primo_ordine_vecchio_store\s+from cli c, p;/.test(S));
t('v_ce_anno_prima: anon/authenticated/ask_ro in sola lettura', /revoke all on public\.v_ce_anno_prima from public, anon, authenticated;\s*grant select on public\.v_ce_anno_prima to anon, authenticated, ask_ro;/.test(S));

// ---------------------------------------------------------------------------------------------------------------------
console.log('\n== write-api v32 ==');
const i0 = WAPI.indexOf("if (action === 'clienti_storico_load' || action === 'ce_storico_load') {");
// il blocco dell'azione, contando le graffe dalla prima dopo l'if (le stringhe del blocco non contengono graffe sbilanciate)
const blk = (() => { if (i0 < 0) return ''; let d = 0; for (let i = WAPI.indexOf('{', i0); i < WAPI.length; i++) { if (WAPI[i] === '{') d++; else if (WAPI[i] === '}') { d--; if (d === 0) return WAPI.slice(i0, i + 1); } } return ''; })();
t('le due azioni ci sono, in un blocco solo che finisce con la risposta di scrittura', blk.length > 1000 && /audit: errLog \? `change_log non scritto: \$\{errLog\.message\}` : 'change_log ok' \}\);\n  \}$/.test(blk));
t('dry_run e\' il default (si scrive solo con false esplicito)', /const dryRun = !\(dryRaw === false \|\| dryRaw === 'false'\);/.test(blk) && blk.indexOf('if (dryRun) return json(') < blk.indexOf('.upsert('));
t('autoprova: dry_run al contrario fa rosso', !/const dryRun = !\(dryRaw === false \|\| dryRaw === 'false'\);/.test(blk.replace("const dryRun = !(dryRaw === false || dryRaw === 'false');", 'const dryRun = dryRaw === true;')));
t('tutto o niente nella validazione: le respinte fermano prima di ogni lettura e scrittura', blk.indexOf('if (respinte.length)') > 0 && blk.indexOf('if (respinte.length)') < blk.indexOf('retryOnce(') && blk.indexOf('if (respinte.length)') < blk.indexOf('.upsert('));
const unUpsert = (b) => (b.match(/\.upsert\(/g) ?? []).length === 1 && /\.upsert\(tutte, \{ onConflict: clienti \? 'email_hash' : 'year,month,voce' \}\)/.test(b) && !/for \(let i = 0; i < (pulite|tutte)\.length/.test(b);
t('tutto o niente in scrittura: UN solo upsert, nessun ciclo (C1)', unUpsert(blk));
t('autoprova: un upsert a pezzi fa rosso', !unUpsert(blk.replace('const { error: errUp } = await sb.from(tabella).upsert(tutte,', 'for (let i = 0; i < tutte.length; i += 500) {}\n    const { error: errUp } = await sb.from(tabella).upsert(tutte,')));
t('letture a pezzi da 100 chiavi, con l\'errore controllato (C11)', /\.in\('email_hash', hs\.slice\(i, i \+ 100\)\)/.test(blk) && (blk.match(/if \(error\) return json\(\{ error: `lettura di/g) ?? []).length === 2);
t('anteprima: righe gia\' in tabella che il carico non contiene (C2), conteggio controllato', /gia_in_tabella_non_nel_carico: assenti/.test(blk) && /select\('email_hash', \{ count: 'exact', head: true \}\)/.test(blk) && /if \(error \|\| count == null\) return json/.test(blk));
t('change_log dei clienti: solo il riepilogo, mai le righe (gli hash)', /const dopo = clienti \? riepilogo : \{ \.\.\.riepilogo, righe: pulite \};/.test(blk) && /const prima = clienti \? undefined :/.test(blk));
t('change_log del ramo d\'errore: solo il riepilogo (C10)', /await logp\(tabella, `load:\$\{firma\}`, `\$\{action\}_fallito`, \{ \.\.\.riepilogo, errore: errUp\.message \}\);/.test(blk));
t('il riepilogo non contiene hash (nessun campo email_hash)', !/riepilogo\.[a-z_]*hash/.test(blk) && !/riepilogo[^;]*= \{[^}]*email_hash/.test(blk));
t('chi obbligatorio', /if \(!chi\) return json\(\{ error: 'chi mancante/.test(blk));
t('tetto di righe per chiamata', /const MAX = clienti \? 5000 : 1000;/.test(blk) && /righeIn\.length > MAX/.test(blk));
t('validazione dalla lib pura (importata)', /import \{[^}]*validaClienteStorico, validaCeStorico[^}]*\} from '\.\/lib\.ts';/.test(WAPI) && /clienti \? validaClienteStorico\(r\) : validaCeStorico\(r\)/.test(blk));
t('versione v32 dichiarata in testa', /\/\/ v32 \(2026-12-07, migr 0224\)/.test(WAPI.slice(0, 4000)));
t('regex dell\'hash: 64 esadecimali minuscoli', STORICO_HASH_RE.source === '^[0-9a-f]{64}$');

console.log('\n== migrazione 0225: accende il flag e basta ==');
const M225 = read('supabase/migrations/0225_storico_flag_acceso.sql');
const S225 = noSql(M225);
const scritture225 = [...S225.matchAll(/\b(insert into|update|delete from|alter|create|drop|grant|revoke|truncate)\s+(?:public\.)?([a-z0-9_]+)/g)].map((m) => `${m[1]} ${m[2]}`);
t('scrive solo il flag e la riga di change_log', JSON.stringify(scritture225) === JSON.stringify(['update app_flags', 'insert into change_log']), scritture225.join(','));
t('accende solo clienti_storico_enabled, e solo se era spento e i dati sono quelli caricati',
  /update public\.app_flags set value = 'true' where key = 'clienti_storico_enabled';/.test(S225)
  && /\(select count\(\*\) from public\.clienti_storico\) <> 1251 or \(select count\(\*\) from public\.ce_storico\) <> 252/.test(S225)
  && /is distinct from 'false' then/.test(S225));
t('nessun hash ne\' email nella 0225', !/\b[0-9a-f]{64}\b/.test(M225) && !/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(M225));

console.log('\n== ask-data v10 ==');
t('lo schema nomina v_ce_anno_prima con le sue colonne', /- v_ce_anno_prima\(year, month, voce, valore, fonte, anno_prima, fonte_anno_prima, delta, delta_pct, mese_in_corso, confronto_parziale\)/.test(ASK));
t('dice che il confronto parziale non si calcola (B1)', /confronto_parziale = true[^\n]*has delta NULL: say the comparison is not available, never compute one/.test(ASK));
t('e che il mese in corso non e\' a pari giorni', /mese_in_corso = true means the month is partial/.test(ASK));

console.log(`\n${ko === 0 ? 'OK' : 'KO'}: ${ok} ok, ${ko} ko`);
process.exit(ko === 0 ? 0 : 1);
