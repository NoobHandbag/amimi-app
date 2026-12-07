// tests/storico_guardie.mjs: guardie sul SORGENTE del modulo storico (migr 0221, write-api v32, ask-data v10)
//   node tests/storico_guardie.mjs
//
// Il modulo porta nell'app cio' che non c'era mai stato: le clienti del vecchio store ami-milano.com (email SOLO in hash)
// e il CE consuntivo del 2025. Qui si pinna cio' che lo rende un modulo (Regola Ferrea 19: oggetti propri, core in sola
// lettura, flag nato spento, a flag spento le letture identiche a prima) e cio' che protegge i dati personali (nessun
// dato nel repo pubblico, nessun hash in change_log, motivi di rifiuto che non ripetono il valore ricevuto).
// La validazione pura di write-api/lib.ts e' provata su casi veri e sbagliati. Ogni guardia testuale ha un'autoprova
// negativa (mutazione in memoria che deve farla diventare rossa). Nessuna rete.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { validaClienteStorico, validaCeStorico, CE_STORICO_VOCI, STORICO_HASH_RE, STORICO_ULTIMO_GIORNO } from '../supabase/functions/write-api/lib.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(ROOT + p, 'utf8').replace(/\r\n/g, '\n');
const M221 = read('supabase/migrations/0221_storico_clienti_ce_2025.sql');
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
t(`ultimo dopo il ${STORICO_ULTIMO_GIORNO}: respinta (non e' del vecchio store)`, motivo(vc({ ...base, ultimo_ordine: '2026-03-01' })) !== null);
t('ultimo il 22-02-2026 (vecchio store ancora aperto): passa', 'riga' in vc({ ...base, ultimo_ordine: '2026-02-22' }));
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

console.log('\n== validaCeStorico ==');
const ce = { year: 2025, month: 11, voce: 'online_lordo', importo: 11492.15 };
t('riga buona passa', 'riga' in validaCeStorico(ce) && validaCeStorico(ce).riga.importo === 11492.15);
t('costo negativo passa (segni del CE)', 'riga' in validaCeStorico({ ...ce, voce: 'cogs', importo: -4440.2 }));
t('anno 2026: respinto (CE vivo nell\'app)', motivo(validaCeStorico({ ...ce, year: 2026 })) !== null);
t('mese 13: respinto', motivo(validaCeStorico({ ...ce, month: 13 })) !== null);
t('voce sconosciuta: respinta', motivo(validaCeStorico({ ...ce, voce: 'fatturato' })) !== null);
t('importo con virgola: respinto', motivo(validaCeStorico({ ...ce, importo: '11492,15' })) !== null);
t('importo stringa col punto: passa', 'riga' in validaCeStorico({ ...ce, importo: '11492.15' }));
t('importo nullo: respinto (mai uno 0 inventato)', motivo(validaCeStorico({ ...ce, importo: null })) !== null);

// ---------------------------------------------------------------------------------------------------------------------
console.log('\n== voci del CE: write-api e tabella dicono le stesse ==');
const vociSql = (src) => {
  const m = /voce\s+text not null check \(voce in \(([\s\S]*?)\)\),/.exec(src);
  return m ? [...m[1].matchAll(/'([a-z0-9_]+)'/g)].map((x) => x[1]) : [];
};
const vs = vociSql(M221);
t('stessa lista, stesso ordine', JSON.stringify(vs) === JSON.stringify(CE_STORICO_VOCI), vs.join(','));
t('autoprova: una voce in meno nella tabella fa rosso', JSON.stringify(vociSql(M221.replace("'mc2', ", ''))) !== JSON.stringify(CE_STORICO_VOCI));
const vCe = /from v_ce_totale_summary t\s+cross join lateral \(values([\s\S]*?)\) as v\(voce, valore\)/.exec(M221);
const vociVista = vCe ? [...vCe[1].matchAll(/\('([a-z0-9_]+)', t\.([a-z0-9_]+)\)/g)] : [];
t('v_ce_anno_prima: ogni voce letta dalla colonna omonima di v_ce_totale_summary', vociVista.length === 24 && vociVista.every((x) => x[1] === x[2]), vociVista.length);
t('v_ce_anno_prima: le voci della vista + online_ordini = le voci ammesse', JSON.stringify([...vociVista.map((x) => x[1]), 'online_ordini'].sort()) === JSON.stringify([...CE_STORICO_VOCI].sort()));
t('ultimo giorno del vecchio store coerente fra lib e vincolo della tabella', STORICO_ULTIMO_GIORNO === '2026-02-28' && /ultimo_ordine < date '2026-03-01'/.test(M221));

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
   + "    -- 0221: a flag clienti_storico_enabled acceso non e' nuova nemmeno una cliente del vecchio store (clienti_storico)\n"
   + "    select o.*, case when o.email_n is null or o.created_at_shop is null then null\n"
   + "                     else o.created_at_shop <= pr.primo\n"
   + "                          and not (v_storico and exists (select 1 from clienti_storico cs\n"
   + "                                                          where cs.email_hash = public.clienti_storico_hash(o.email_n)))\n"
   + "                end as nuovo\n"],
];
const atteso = (() => { let b = blocco(M217); for (const [a, n] of SOST) { if (!b || b.split(a).length !== 2) return null; b = b.replace(a, n); } return b; })();
const beh221 = blocco(M221);
t('il blocco della 0217 contiene una volta sola ognuno dei due punti', atteso !== null);
t('0221 = 0217 + le due modifiche, byte per byte', atteso !== null && beh221 === atteso);
t('autoprova: un carattere cambiato altrove fa rosso', atteso !== null && blocco(M221.replace("'ordini', count(*), 'lordo'", "'ordini', count(*),  'lordo'")) !== atteso);
t('beh_canali resta vietata ad anon (revoke/grant della 0217 ripetuti)', /revoke all on function public\.beh_canali\(date, date\) from public, anon;\ngrant execute on function public\.beh_canali\(date, date\) to authenticated;/.test(beh221 ?? ''));

// ---------------------------------------------------------------------------------------------------------------------
console.log('\n== migrazione 0221: modulo additivo, dati fuori, flag spento ==');
const S = noSql(M221);
const toccati = [...S.matchAll(/create (?:or replace )?(?:temp )?(view|table|function)\s+(?:public\.)?([a-z0-9_]+)/g)].map((m) => m[2]);
const ammessi = new Set(['clienti_storico', 'ce_storico', 'clienti_storico_hash', 'clienti_storico_attivo', 'v_ce_anno_prima', 'v_clienti_rfm', 'v_clienti_coorti', 'beh_canali', '_prima_0221']);
t('crea o sostituisce solo oggetti del modulo e le tre letture del primo ordine', toccati.length > 0 && toccati.every((x) => ammessi.has(x)), toccati.join(','));
const scritture = [...S.matchAll(/\b(insert into|update|delete from|alter table)\s+(?:public\.)?([a-z0-9_]+)/g)].map((m) => `${m[1]} ${m[2]}`);
const scrittureAmmesse = new Set(['insert into app_flags', 'alter table clienti_storico', 'alter table ce_storico']);
t('del core scrive solo il flag in app_flags', scritture.every((x) => scrittureAmmesse.has(x)), scritture.join(','));
t('autoprova: un update su una tabella del core fa rosso', [...noSql(M221 + "\nupdate shopify_orders set email = null;").matchAll(/\b(insert into|update|delete from|alter table)\s+(?:public\.)?([a-z0-9_]+)/g)].map((m) => `${m[1]} ${m[2]}`).some((x) => !scrittureAmmesse.has(x)));
t('nessun dato caricato dalla migrazione (niente insert nelle tabelle del modulo)', !/insert into\s+(public\.)?(clienti_storico|ce_storico)\b/.test(S));
const hex64 = [...M221.matchAll(/\b[0-9a-f]{64}\b/g)].map((m) => m[0]);
t('nessun hash nel file tranne il vettore noto di sha256("abc")', hex64.every((h) => h === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'), hex64.length);
t('nessuna email nel file tranne quella finta della prova', [...M221.matchAll(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)].map((m) => m[0].toLowerCase()).every((e) => e === 'migrazione-0221@amimi.it' || e === 'prova@esempio.it'));
t('flag nato spento', /insert into public\.app_flags \(key, value\) values \('clienti_storico_enabled', 'false'\);/.test(S));
t('clienti_storico: RLS accesa e revoca a public, anon, authenticated, ask_ro', /alter table public\.clienti_storico enable row level security;\s*revoke all on public\.clienti_storico from public, anon, authenticated, ask_ro;/.test(S));
t('clienti_storico: nessuna policy', !/create policy[^;]*on public\.clienti_storico\b/.test(S));
t('ce_storico: niente scritture per anon e authenticated', /revoke all on public\.ce_storico from public, anon, authenticated;\s*grant select on public\.ce_storico to anon, authenticated, ask_ro;/.test(S));
t('clienti_storico_attivo: security definer e solo booleano', /create function public\.clienti_storico_attivo\(\) returns boolean\s+language sql stable security definer set search_path = public/.test(S));
// ogni lettura di clienti_storico (viste e funzione) passa dal flag
const lettureStorico = [...S.matchAll(/(?:join|from) clienti_storico\b/g)].length;
t('v_clienti_rfm legge lo storico solo a flag acceso', /join clienti_storico s on s\.email_hash = public\.clienti_storico_hash\(c\.email\)\s+where public\.clienti_storico_attivo\(\)/.test(S));
t('v_clienti_coorti: ramo di prima a flag spento, ramo nuovo a flag acceso', /where not public\.clienti_storico_attivo\(\)\s+group by r\.coorte/.test(S) && /select s\.\* from clienti_storico s where public\.clienti_storico_attivo\(\)/.test(S) && /join mon m on m\.email = r\.email\s+where public\.clienti_storico_attivo\(\)/.test(S));
t('tutte le letture di clienti_storico sono quelle sopra (3)', lettureStorico === 3, lettureStorico);
t('le prove d\'identita\' a flag spento e del core sono nella migrazione', ["v_clienti_rfm a flag spento non e'' piu'' quella di prima", "v_clienti_coorti a flag spento non e'' piu'' quella di prima", "beh_canali a flag spento non da'' piu'' gli stessi numeri", "il core (CE o giacenze) si e'' mosso"].every((x) => M221.includes(x)));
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
t('tutto o niente: le respinte fermano prima di ogni lettura e scrittura', blk.indexOf('if (respinte.length)') > 0 && blk.indexOf('if (respinte.length)') < blk.indexOf('retryOnce(') && blk.indexOf('if (respinte.length)') < blk.indexOf('.upsert('));
t('upsert sulla chiave naturale delle due tabelle', /\.upsert\(pezzo, \{ onConflict: clienti \? 'email_hash' : 'year,month,voce' \}\)/.test(blk));
t('letture a pezzi sulle sole chiavi, con l\'errore controllato', /\.in\('email_hash', hs\.slice\(i, i \+ 200\)\)/.test(blk) && (blk.match(/if \(error\) return json\(\{ error: `lettura di/g) ?? []).length === 2);
t('change_log dei clienti: solo il riepilogo, mai le righe (gli hash)', /const dopo = clienti \? riepilogo : \{ \.\.\.riepilogo, righe: pulite \};/.test(blk) && /const prima = clienti \? undefined :/.test(blk));
t('il riepilogo non contiene hash (nessun campo email_hash)', !/riepilogo\.[a-z_]*hash/.test(blk) && !/riepilogo = \{[^}]*email_hash/.test(blk));
t('chi obbligatorio', /if \(!chi\) return json\(\{ error: 'chi mancante/.test(blk));
t('tetto di righe per chiamata', /const MAX = clienti \? 5000 : 1000;/.test(blk) && /righeIn\.length > MAX/.test(blk));
t('validazione dalla lib pura (importata)', /import \{[^}]*validaClienteStorico, validaCeStorico[^}]*\} from '\.\/lib\.ts';/.test(WAPI) && /clienti \? validaClienteStorico\(r\) : validaCeStorico\(r\)/.test(blk));
t('versione v32 dichiarata in testa', /\/\/ v32 \(2026-12-07, migr 0221\)/.test(WAPI.slice(0, 4000)));
t('regex dell\'hash: 64 esadecimali minuscoli', STORICO_HASH_RE.source === '^[0-9a-f]{64}$');

console.log('\n== ask-data v10 ==');
t('lo schema nomina v_ce_anno_prima con le sue colonne', /- v_ce_anno_prima\(year, month, voce, valore, fonte, anno_prima, fonte_anno_prima, delta, delta_pct, mese_in_corso\)/.test(ASK));
t('e dice che il mese in corso non e\' a pari giorni', /mese_in_corso = true means the month is partial/.test(ASK));

console.log(`\n${ko === 0 ? 'OK' : 'KO'}: ${ok} ok, ${ko} ko`);
process.exit(ko === 0 ? 0 : 1);
