// supabase/functions/loyalty-page/build.mjs — genera index.ts (la edge) dalle sorgenti in src/.
//   node supabase/functions/loyalty-page/build.mjs           scrive index.ts
//   node supabase/functions/loyalty-page/build.mjs --check   exit 1 se index.ts non corrisponde a src (Gate 1)
//
// Perche' esiste: l'App Proxy Shopify serve come text/plain (con nosniff) tutto cio' che NON e'
// Content-Type application/liquid. Per rendere la pagina come HTML va avvolta in
// {% layout none %}{% raw %}...{% endraw %} e servita come application/liquid: Shopify la rende
// standalone (senza tema) e la restituisce al browser come text/html. Il markup resta verbatim.
// index.ts e' un file GENERATO: non modificarlo a mano, modificare le sorgenti e rilanciare il build.
//
// Due pagine dal 2026-10-11 (call del 09-10):
//   src/index.html     la pagina NUOVA (punti Mimi' e percorso), servita con ?v=2
//   src/index.v1.html  la pagina di prima (tessera a timbri e livelli), servita senza parametri: e' il rollback
// Quale delle due arriva alla cliente lo decide loyalty-proxy (rotta /club: ?anteprima=1 o flag loyalty_page_v2).
// Quando la nuova e' stabile: togliere index.v1.html, BODY_V1 e il parametro.
// Il sorgente di design della pagina nuova vive anche in Cowork12/projects/Premia_Area_Membri_2026-09/PROD/index.html:
// i due file devono restare identici (copiare la' dopo ogni modifica).
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DIR = fileURLToPath(new URL('./', import.meta.url));
// segnaposti della pagina nuova -> file di src/ in base64, ognuno UNA volta sola nella pagina. Dal 21-10 l'atlante di
// Tostiamo?; dal 09-12 i quattro elementi della veste di Natale (Mimi' col cappellino, regalo, due fiocchi), disegnati
// solo con il flag loyalty_xmas_enabled e fino al 6 gennaio 2027.
const IMMAGINI = [
  ['__MIMI_DATA_URI__', 'mimi.webp'],
  ['__TOSTIAMO_DATA_URI__', 'tostiamo.webp'],
  ['__NATALE_MIMI__', 'natale-mimi.webp'],
  ['__NATALE_REGALO__', 'natale-regalo.webp'],
  ['__NATALE_FIOCCO_STELLA__', 'natale-fiocco-stella.webp'],
  ['__NATALE_FIOCCO_CRISTALLO__', 'natale-fiocco-cristallo.webp'],
];
const fail = (msg) => { console.error('loyalty-page: ' + msg); process.exit(1); };
const wrap = (file, withMimi) => {
  let html = readFileSync(DIR + 'src/' + file, 'utf8').replace(/\r\n/g, '\n');
  if (withMimi) {
    for (const [token, img] of IMMAGINI) {
      if (html.split(token).length !== 2) fail(file + ' deve contenere il segnaposto ' + token + ' una volta sola');
      html = html.replace(token, 'data:image/webp;base64,' + readFileSync(DIR + 'src/' + img).toString('base64'));
    }
  }
  if (/\{%-?\s*endraw\s*-?%\}/.test(html)) fail(file + ' contiene un tag endraw di Liquid, la pagina si romperebbe');
  return '{% layout none %}{% raw %}' + html + '{% endraw %}';
};
const body = wrap('index.html', true);
const bodyV1 = wrap('index.v1.html', false);
const out = [
  '// loyalty-page - serve la pagina Area Membri Premia come application/liquid (richiesto da App Proxy).',
  '// {% layout none %} = standalone senza tema; {% raw %} = markup verbatim (Liquid non lo parsa).',
  '// BODY = pagina nuova (?v=2), BODY_V1 = pagina di prima (default, rollback). GENERATO da build.mjs: non modificare a mano.',
  'const BODY = ' + JSON.stringify(body) + ';',
  'const BODY_V1 = ' + JSON.stringify(bodyV1) + ';',
  'const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "GET, OPTIONS" };',
  'Deno.serve((req) => {',
  '  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });',
  '  const v2 = new URL(req.url).searchParams.get("v") === "2";',
  '  return new Response(v2 ? BODY : BODY_V1, { headers: { ...cors, "Content-Type": "application/liquid; charset=utf-8" } });',
  '});',
  '',
].join('\n');

if (process.argv.includes('--check')) {
  let cur = '';
  try { cur = readFileSync(DIR + 'index.ts', 'utf8').replace(/\r\n/g, '\n'); } catch { /* assente = non aggiornato */ }
  if (cur !== out) {
    console.error('loyalty-page: index.ts NON corrisponde alle sorgenti in src/. Rilanciare: node supabase/functions/loyalty-page/build.mjs');
    process.exit(1);
  }
  console.log('loyalty-page: index.ts aggiornato rispetto a src (' + body.length + ' byte la pagina nuova, ' + bodyV1.length + ' quella di prima)');
  process.exit(0);
}

writeFileSync(DIR + 'index.ts', out);
console.log('loyalty-page: index.ts rigenerato (' + body.length + ' byte la pagina nuova, ' + bodyV1.length + ' quella di prima)');
