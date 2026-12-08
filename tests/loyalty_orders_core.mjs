// tests/loyalty_orders_core.mjs: loyalty-orders v4 (audit 2026-12, B13). Logica pura della scelta del lotto (lib.ts)
// e guardie sul sorgente della edge: i gia' accreditati si tolgono PRIMA del tetto, resto > 0 = warn.
//   node tests/loyalty_orders_core.mjs   (Node 24 strippa i tipi TS all'import)
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { lottoAccrediti, chunk } from '../supabase/functions/loyalty-orders/lib.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(ROOT + p, 'utf8').replace(/\r\n/g, '\n');
const SRC = read('supabase/functions/loyalty-orders/index.ts');
const code = SRC.replace(/^\s*\/\/[^\n]*$/gm, '');

let ok = 0, ko = 0;
const t = (n, c, extra = '') => { if (c) { ok++; console.log('  ok  ' + n); } else { ko++; console.log('  KO  ' + n + (extra ? '  <- ' + String(extra).slice(0, 300) : '')); } };
const eq = (n, got, exp) => t(n, JSON.stringify(got) === JSON.stringify(exp), `atteso ${JSON.stringify(exp)}, ottenuto ${JSON.stringify(got)}`);

const ord = (n) => Array.from({ length: n }, (_, i) => ({ id: String(1000 + i), created_at: i }));
const ids = (xs) => xs.map((o) => o.id);

console.log('\n== lottoAccrediti ==');
{
  const r = lottoAccrediti([], new Set(), 100);
  eq('vuoto: niente lotto, niente resto', { b: r.batch.length, g: r.gia, r: r.resto }, { b: 0, g: 0, r: 0 });
}
{
  const c = ord(5);
  const r = lottoAccrediti(c, new Set(ids(c)), 100);
  eq('tutti gia accreditati: lotto vuoto, gia 5, resto 0', { b: r.batch.length, g: r.gia, r: r.resto }, { b: 0, g: 5, r: 0 });
}
{
  // il caso del difetto: 143 candidati, i primi 120 (i piu' vecchi) gia' accreditati, 23 nuovi in coda
  const c = ord(143);
  const r = lottoAccrediti(c, new Set(ids(c.slice(0, 120))), 100);
  eq('misto sopra 100: i 23 nuovi entrano tutti nel giro', { b: r.batch.length, g: r.gia, r: r.resto }, { b: 23, g: 120, r: 0 });
  eq('misto sopra 100: il lotto sono proprio i non accreditati', ids(r.batch), ids(c.slice(120)));
}
{
  const c = ord(250);
  const r = lottoAccrediti(c, new Set(ids(c.slice(0, 30))), 100);
  eq('oltre il tetto anche dopo il filtro: 100 nel giro, resto 120', { b: r.batch.length, g: r.gia, r: r.resto }, { b: 100, g: 30, r: 120 });
  eq('oltre il tetto: si parte dai piu vecchi (ordine dei candidati conservato)', r.batch[0].id, '1030');
}
{
  const c = ord(3);
  const r = lottoAccrediti(c, new Set(['9999']), 100);
  eq('id accreditati estranei ai candidati non contano', { b: r.batch.length, g: r.gia, r: r.resto }, { b: 3, g: 0, r: 0 });
}
eq('chunk: 450 id in blocchi da 200', chunk(ord(450), 200).map((x) => x.length), [200, 200, 50]);
eq('chunk: vuoto', chunk([], 200), []);

console.log('\n== guardie sul sorgente della edge ==');
t('versione v4 nell\'intestazione e nella label', /^\/\/ loyalty-orders v4:/.test(SRC) && /`orders v4: /.test(code));
t('lotto da lottoAccrediti, non piu\' da cands.slice', /lottoAccrediti\(cands, gSet, MAX_CREDIT_RUN\)/.test(code) && !/cands\.slice\(0, MAX_CREDIT_RUN\)/.test(code));
t('il filtro legge loyalty_order_credits a blocchi, solo righe con order_name, errore controllato', /chunk\(ids, 200\)/.test(code)
  && /from\('loyalty_order_credits'\)\.select\('shopify_order_id'\)\.in\('shopify_order_id', part\)\.not\('order_name', 'is', null\)/.test(code)
  && /if \(error\) throw new Error\(`loyalty_order_credits: /.test(code));
t('lettura fallita = errore del giro (il cursore non avanza)', /const errors: string\[\] = giaErr \? \[giaErr\] : \[\];/.test(code));
t('resto > 0 = health warn', /errors\.length \? 'error' : \(versionMismatch\(\) \|\| resto > 0\) \? 'warn' : 'ok'/.test(code));
t('label con gia\' accreditati e resto', /gia' accreditati \$\{gia\}/.test(code) && /resto \$\{resto\}/.test(code));
t('accredito sempre dalla RPC idempotente (la PK resta la guardia)', /sb\.rpc\('loyalty_credit_order'/.test(code) && !/from\('loyalty_order_credits'\)\.(insert|upsert|update|delete)/.test(code));
t('backfill invariato (tetto su cands, senza filtro)', /const batch = cands\.slice\(0, max\);/.test(code));

console.log(`\n${ok} ok, ${ko} KO`);
if (ko) process.exit(1);
