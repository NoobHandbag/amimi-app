// tests/sale_swap_guardie.mjs — guardie sul SORGENTE di write-api sale_swap (v31) e del tool MCP correct_sale (v10).
//   node tests/sale_swap_guardie.mjs
//
// Nato dall'ordine #2245 (03-12): battuti 2 LEA_BAG_RED_PATENT, uscite 1 red e 1 tortoiseshell. Benedetta non poteva
// correggerlo dal telefono perche' il connettore non aveva un tool per le vendite. Le cinture qui sotto: anteprima di
// default, conferma = quantita' vista, due aggiustamenti gemelli con annullo del primo se il secondo fallisce, riga
// Shopify mai toccata, mesi chiusi, letture che falliscono chiuse.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(ROOT + p, 'utf8').replace(/\r\n/g, '\n');
const flat = (s) => s.replace(/\)\s*\n\s*\./g, ').');
const W = flat(read('supabase/functions/write-api/index.ts'));
const M = flat(read('supabase/functions/mcp/index.ts'));

let ok = 0, ko = 0;
const t = (n, c, extra = '') => { if (c) { ok++; console.log('  ok  ' + n); } else { ko++; console.log('  KO  ' + n + (extra ? '  <- ' + String(extra).slice(0, 160) : '')); } };

const blocco = (src, start, end) => { const i = src.indexOf(start); const j = src.indexOf(end, i + start.length); return i < 0 ? '' : src.slice(i, j < 0 ? undefined : j); };
const S = blocco(W, "if (action === 'sale_swap')", "if (action === 'return_delete')");
const C = blocco(M, "case 'correct_sale':", 'default:');

const swapOk = (s) => {
  const b = blocco(flat(s), "if (action === 'sale_swap')", "if (action === 'return_delete')");
  return b.length > 0
    && /const dryRun = !\(dryRaw === false \|\| dryRaw === 'false'\);/.test(b)
    && /if \(dryRun\) return json\(\{ ok: true, dry_run: true, \.\.\.anteprima \}\);/.test(b)
    && /delete\(\)\.eq\('id', a1\.id\)/.test(b)
    && /if \(!force && await closedMonth\(righe\[0\]\.year, righe\[0\]\.month\)\)/.test(b)
    && !/from\('shopify_line_items'\)\.(update|insert|delete)/.test(b)
    && (b.match(/await retryOnce\(/g) || []).length >= 5;
};
const toolOk = (s) => {
  const b = blocco(flat(s), "case 'correct_sale':", 'default:');
  return b.length > 0
    && b.indexOf("writeApi('sale_swap', { ...base, dry_run: true }") > -1
    && b.indexOf("writeApi('sale_swap', { ...base, dry_run: true }") < b.indexOf("writeApi('sale_swap', { ...base, dry_run: false }")
    && /if \(Number\(args\.conferma\) !== Number\(args\.quantita\)\)/.test(b)
    && /if \(args\.dry_run !== false\) return/.test(b);
};
const rotto = (src, da, a) => { if (!src.includes(da)) throw new Error('mutazione non applicabile: ' + da); return src.replace(da, a); };

console.log('\n== write-api sale_swap ==');
t('1 il blocco esiste, dopo sale_correct e prima di return_delete', S.length > 0 && W.indexOf("action === 'sale_correct'") < W.indexOf("action === 'sale_swap'"));
t('2 anteprima di default, annullo del primo aggiustamento, mesi chiusi, riga Shopify intatta, letture controllate', swapOk(read('supabase/functions/write-api/index.ts')));
t('3 due aggiustamenti gemelli: +q su da, -q su a, stesso motivo con il numero d\'ordine',
  /codice: pDa\.codice, qty_delta: q \}/.test(S) && /codice: pA\.codice, qty_delta: -q \}/.test(S) && /motivo: `vendita corretta: \$\{marca\}`/.test(S));
t('4 tutti i pezzi di una sola riga -> 409 usa sale_correct', /if \(q === venduti && righe\.length === 1\)/.test(S) && /usa: 'sale_correct'/.test(S));
t('4b il 409 arriva DOPO mesi chiusi e catalogo (Gate 2: niente anteprima ok su un codice inesistente)',
  S.indexOf('await closedMonth(') > -1 && S.indexOf('if (!pDa || !pA)') > -1 && S.indexOf("usa: 'sale_correct'") > S.indexOf('if (!pDa || !pA)') && S.indexOf("usa: 'sale_correct'") > S.indexOf('await closedMonth('));
t('5 l\'anteprima mostra le correzioni gia\' fatte sullo stesso ordine', /gia_corretti: prec \?\? \[\]/.test(S));
t('6 COGS diversi -> warning, non silenzio', /Number\(pDa\.cogs\) !== Number\(pA\.cogs\)/.test(S));
t('7 change_log sale_swap con gli id dei due aggiustamenti', /logp\('stock_adjustments', String\(a1\.id\), 'sale_swap'/.test(S));

console.log('\n== mcp correct_sale ==');
t('8 tool dichiarato, scrittura (fuori da READ)', /name: 'correct_sale'/.test(M) && !/const READ = new Set\(\[[^\]]*'correct_sale'/.test(M));
t('9 anteprima sempre per prima, conferma = quantita\', poi la scrittura', toolOk(read('supabase/functions/mcp/index.ts')));
t('10 vendita intera -> sale_correct con id e source dell\'anteprima', /writeApi\('sale_correct', \{ source: dry\.source, id: dry\.id, new_codice: args\.a \}/.test(C));

console.log('\n== mutazioni (devono andare KO) ==');
const WS = read('supabase/functions/write-api/index.ts');
const MS = read('supabase/functions/mcp/index.ts');
t('11 dry_run di default tolto -> KO', !swapOk(rotto(WS, "const dryRun = !(dryRaw === false || dryRaw === 'false');\n\n    const { data: shopRows", 'const dryRun = dryRaw === true;\n\n    const { data: shopRows')));
t('12 annullo del primo aggiustamento tolto -> KO', !swapOk(rotto(WS, ".delete().eq('id', a1.id)", ".select().eq('id', a1.id)")));
t('13 guardia mesi chiusi tolta -> KO', !swapOk(rotto(WS, 'if (!force && await closedMonth(righe[0].year, righe[0].month))', 'if (false)')));
t('14 conferma tolta dal tool -> KO', !toolOk(rotto(MS, 'if (Number(args.conferma) !== Number(args.quantita))', 'if (false)')));
t('15 scrittura senza anteprima prima -> KO', !toolOk(rotto(MS, "const dry = await writeApi('sale_swap', { ...base, dry_run: true }", "const dry = await writeApi('sale_swap', { ...base, dry_run: false }")));

console.log(`\n${ok} ok, ${ko} KO`);
if (ko) process.exit(1);
