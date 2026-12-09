// tests/natale_embed_guardie.mjs: guardie di Gate 1 sul blocco app embed "Amimi Natale" (shopify/amimi-chat/extensions/
// chat-widget/blocks/natale.liquid), veste di Natale 2026 del sito (brief "Mimi' sotto la neve" del 9 dicembre 2026). Nessuna rete.
//   node tests/natale_embed_guardie.mjs
// Perche' esiste: l'embed gira su ogni pagina di amimi.it tranne la scheda prodotto, e un rilascio di "Amimi Chat" lo porta
// in vetrina in pochi minuti. Qui si prova che resti piccolo (sotto 3 KB compressi), che non chiami la rete, che si spenga
// da solo il 7 gennaio 2027, che rispetti la riduzione del movimento e saveData, e che non tocchi la chat.
// Lo script si esegue davvero in un DOM finto (S1-S8): cosa crea, quando, e cosa non crea.
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { Script } from 'node:vm';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
// Shopify ammette UNA sola estensione di tema per app (rilascio rifiutato il 09-12 con due): il blocco di Natale sta
// nella chat-widget, accanto a quello della chat, ognuno col suo interruttore nel theme editor.
const EXT = join(ROOT, 'shopify', 'amimi-chat', 'extensions', 'chat-widget');
const read = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const LIQ = read(join(EXT, 'blocks', 'natale.liquid'));
const FINE_MS = Date.parse('2027-01-07T00:00:00+01:00');

let ok = 0, ko = 0;
const t = (n, c, extra = '') => { if (c) { ok++; console.log('  ok  ' + n); } else { ko++; console.log('  KO  ' + n + (extra !== '' ? '  <- ' + JSON.stringify(extra).slice(0, 260) : '')); } };

console.log('== estensione e blocco ==');
t('E1 una sola estensione di tema nell\'app: il Natale e\' un blocco della chat-widget', JSON.stringify(readdirSync(join(ROOT, 'shopify', 'amimi-chat', 'extensions'))) === '["chat-widget"]');
const FIOCCHI = readdirSync(join(EXT, 'assets')).filter((f) => /^fiocco-/.test(f));
t('E2 due blocchi (chat e Natale); fra gli asset, oltre ai due script della chat, solo i 5 PNG dei fiocchi, tutti usati dal blocco',
  JSON.stringify(readdirSync(join(EXT, 'blocks')).sort()) === '["chat-embed.liquid","natale.liquid"]' && FIOCCHI.length === 5
  && FIOCCHI.every((f) => /^fiocco-[a-z]+-(rosso|panna)\.png$/.test(f) && LIQ.includes("{{ '" + f + "' | asset_url }}")));
const SCHEMA = JSON.parse(LIQ.match(/\{% schema %\}([\s\S]*?)\{% endschema %\}/)[1]);
t('E3 schema: app embed col target body, nessun javascript esterno, due interruttori accesi di default', SCHEMA.target === 'body' && SCHEMA.javascript === undefined && SCHEMA.stylesheet === undefined
  && JSON.stringify(SCHEMA.settings.map((s) => [s.id, s.type, s.default])) === '[["neve","checkbox",true],["lucine","checkbox",true]]');
const CORPO = LIQ.replace(/\{% comment %\}[\s\S]*?\{% endcomment %\}/g, '').replace(/\{% schema %\}[\s\S]*?\{% endschema %\}/, '');
t('E4 tutto il contenuto sta dentro il controllo: niente sulla scheda prodotto, niente dal 7 gennaio 2027 (anche in Liquid)',
  /^\{%- assign amx_ora = 'now' \| date: '%s' \| plus: 0 -%\}\n\{%- if template\.name != 'product' and amx_ora < 1799276400 -%\}\n[\s\S]*\n\{%- endif -%\}\s*$/.test(CORPO.trim())
  && 1799276400 * 1000 === FINE_MS);
const CSS = (LIQ.match(/<style>([\s\S]*?)<\/style>/) || ['', ''])[1];
const JS = (LIQ.match(/<script[^>]*>([\s\S]*?)<\/script>/) || ['', ''])[1];
const peso = gzipSync((LIQ.match(/<style>[\s\S]*?<\/style>/) || [''])[0] + (LIQ.match(/<script[\s\S]*?<\/script>/) || [''])[0]).length;
t('E5 CSS + JS inline sotto 3 KB compressi (brief 7 e 11)', peso > 500 && peso <= 3072, peso);
t('E6 nessuna rete ne\' scrittura sul dispositivo: niente fetch, XHR, sendBeacon, import, storage, cookie, innerHTML, eval',
  !/fetch\(|XMLHttpRequest|sendBeacon|import\(|localStorage|sessionStorage|document\.cookie|indexedDB|innerHTML|eval\(|new Function/.test(JS));
t('E7 nessun font, nessuna libreria, nessun video o GIF, nessun file del tema caricato', !/@import|@font-face|fonts\.googleapis|<link|\.gif|<video|<canvas|cdn\.jsdelivr|unpkg/.test(LIQ));
t('E8 solo transform e opacity nelle animazioni', [...CSS.matchAll(/@keyframes [a-z-]+\{([\s\S]*?\})\}/g)].every((m) => !/(left|top|width|height|margin|background)\s*:/.test(m[1])) && /@keyframes amx-luce\{0%,100%\{opacity:\.5\}50%\{opacity:1\}\}/.test(CSS));
const LUCI = '[data-merge=footer]:before,.amx-on [data-merge=total]:before,.amx-on [data-merge=footer]:after,.amx-on [data-merge=total]:after';
t('E9 riduzione del movimento in CSS: niente neve, lucine ferme e accese', CSS.includes('@media (prefers-reduced-motion:reduce){.amx-neve{display:none}.amx-on ' + LUCI + '{animation:none;opacity:1}}'));
t('E10 lucine solo sui contenitori del totale del carrello (cassetto e pagina): nessun selettore [data-merge] generico (Gate 2 del 09-12)',
  /\.amx-on \[data-merge=footer\],\.amx-on \[data-merge=total\]\{position:relative\}/.test(CSS) && !/\[data-merge\][^=]/.test(CSS.replace(/\[data-merge=(footer|total)\]/g, '')) && !/\[data-merge\]/.test(CSS));
const regLuci = CSS.match(/\.amx-on \[data-merge=footer\]:before,[^{]*\{([^}]*)\}/)?.[1] ?? '';
const top = Number(regLuci.match(/top:(-?\d+)px/)?.[1]), alto = Number(regLuci.match(/height:(\d+)px/)?.[1]);
const lampadine = (CSS.match(/radial-gradient\(3\.5px 5px at [\d.]+% 11px,#(F2BD00|E10A0A) 90%,#0000\)/g) || []).length;
t('E10b lucine dentro il margine di 20 px sopra il totale (mai sopra il divisore, Gate 2 del 09-12) e 8 lampadine a qualunque larghezza (brief: 7-9)',
  top < 0 && -top <= 20 && top + alto <= 0 && lampadine === 8 && !/repeat-x/.test(regLuci), { top, alto, lampadine });
const SCRIPTS = [...LIQ.matchAll(/<script\b[^>]*>/g)];
t('E6b un solo <script> inline, senza src, e nessun indirizzo esterno nel blocco (Gate 2 del 09-12)', SCRIPTS.length === 1 && !/\bsrc=/.test(SCRIPTS[0][0]) && !/(src|href)="https?:|url\(https?:/.test(LIQ));
t('E11 la neve non intercetta tocchi e sta sotto header e cassetti (z-index 1)', /\.amx-neve\{position:absolute;top:0;left:0;width:100%;height:100vh;overflow:hidden;pointer-events:none;z-index:1;/.test(CSS));
t('E12 la neve solo in home e solo con l\'interruttore; i fiocchi sono asset dell\'estensione', /data-neve="\{% if template\.name == 'index' and block\.settings\.neve %\}1\{% endif %\}"/.test(LIQ)
  && (LIQ.match(/\{\{ 'fiocco-[a-z]+-(rosso|panna)\.png' \| asset_url \}\}/g) || []).length === 5);
t('E13 la chat non e\' toccata: blocco della chat e suo toml come prima (nessun riferimento al Natale)',
  !/natale|amx-/i.test(read(join(EXT, 'blocks', 'chat-embed.liquid'))) && !/natale|amx-|fiocco/i.test(read(join(EXT, 'assets', 'chat-loader.js'))) && !/natale/i.test(read(join(ROOT, 'shopify', 'amimi-chat', 'shopify.app.toml'))));

// --- DOM finto: esegue lo script com'e' nel blocco ---
function esegui({ ora = Date.parse('2026-12-10T10:00:00Z'), neve = '1', ridotto = false, saveData = false, larghezza = 1280, pronto = 'complete' } = {}) {
  const log = { classi: new Set(), appesi: [], timer: [], ascolto: {}, idle: 0, rimossi: 0 };
  const mk = (tag) => {
    const e = { tag, children: [], style: {}, attrs: {}, className: '', appendChild(c) { this.children.push(c); return c; }, setAttribute(k, v) { this.attrs[k] = v; }, remove() { log.rimossi++; } };
    Object.defineProperty(e.style, 'cssText', { set(v) { e.css = v; }, get() { return e.css; }, enumerable: false });
    return e;
  };
  const doc = {
    readyState: pronto, hidden: false,
    currentScript: { dataset: { neve, fiocchi: 'a.png b.png c.png d.png e.png' } },
    documentElement: { classList: { add: (c) => log.classi.add(c), toggle: (c, v) => (v ? log.classi.add(c) : log.classi.delete(c)) } },
    body: { appendChild: (c) => { log.appesi.push(c); return c; } },
    createElement: mk,
    addEventListener: (ev, fn) => { (log.ascolto['d:' + ev] ??= []).push(fn); },
  };
  const DateFinta = class extends Date { constructor(...a) { if (a.length) super(...a); else super(ora); } static now() { return ora; } };
  const win = {
    innerWidth: larghezza, innerHeight: 800, scrollY: 0,
    // la media query vera: risponde solo alla domanda esatta, cosi' una query girata (no-preference) fa diventare rosse S1/S6
    matchMedia: (q) => { log.query = q; return { matches: q === '(prefers-reduced-motion: reduce)' ? ridotto : q === '(prefers-reduced-motion: no-preference)' ? !ridotto : false }; },
    addEventListener: (ev, fn) => { (log.ascolto['w:' + ev] ??= []).push(fn); },
    removeEventListener: (ev) => { log.ascolto['w:' + ev] = []; },
    requestIdleCallback: (fn) => { log.idle++; fn(); },
  };
  const ctx = { document: doc, window: win, navigator: { connection: saveData ? { saveData: true } : undefined }, Date: DateFinta, Math,
    setTimeout: (fn, ms) => { log.timer.push({ fn, ms }); return log.timer.length; } };
  new Script(JS).runInNewContext(ctx);
  return { log, doc, win };
}
console.log('== script nel DOM finto ==');
const a = esegui();
const neveA = a.log.appesi[0];
t('S1 in home, pagina gia\' caricata: classe amx-on, un contenitore aria-hidden con 10 fiocchi', a.log.classi.has('amx-on') && a.log.appesi.length === 1 && neveA.className === 'amx-neve' && neveA.attrs['aria-hidden'] === 'true' && neveA.children.length === 10 && a.log.idle === 1);
const misure = neveA.children.map((p) => p.css);
t('S2 fiocchi dentro i limiti del brief: 10-22 px, opacita\' 0,5-0,9, caduta 10-16 s, immagine dagli asset', misure.every((c) => {
  const z = Number(c.match(/width:(\d+)px/)[1]), o = Number(c.match(/opacity:([\d.]+)/)[1]), d = Number(c.match(/animation-duration:([\d.]+)s/)[1]);
  return z >= 10 && z <= 22 && o >= 0.5 && o <= 0.9 && d >= 10 && d <= 16 && /--f:url\([a-e]\.png\)$/.test(c);
}), misure[0]);
const t20 = a.log.timer.find((x) => x.ms === 20000);
t('S3 via dopo 20 s: dissolvenza e rimozione', !!t20 && (t20.fn(), neveA.style.opacity === 0) && (a.log.timer.find((x) => x.ms === 1100).fn(), a.log.rimossi === 1));
const b = esegui();
const scroll = b.log.ascolto['w:scroll'][0];
b.win.scrollY = 700; scroll();
const dopoPoco = b.log.timer.filter((x) => x.ms === 1100).length;
b.win.scrollY = 900; scroll();
t('S4 allo scroll oltre il primo schermo la neve se ne va (una volta sola)', dopoPoco === 0 && b.log.appesi[0].style.opacity === 0 && b.log.timer.filter((x) => x.ms === 1100).length === 1);
t('S5 sotto 750 px: 6 fiocchi', esegui({ larghezza: 400 }).log.appesi[0].children.length === 6);
const rid = esegui({ ridotto: true }), sd = esegui({ saveData: true }), noHome = esegui({ neve: '' });
t('S6 riduzione del movimento, saveData o fuori dalla home: nessun fiocco creato, lucine si\' (classe amx-on)', [rid, sd, noHome].every((x) => x.log.appesi.length === 0 && x.log.classi.has('amx-on')));
const tardi = esegui({ ora: FINE_MS }), primaDellaFine = esegui({ ora: FINE_MS - 1 });
t('S7 dal 7 gennaio 2027 00:00 di Roma: niente classe, niente neve, nessun ascolto; un millisecondo prima tutto acceso',
  tardi.log.classi.size === 0 && tardi.log.appesi.length === 0 && Object.keys(tardi.log.ascolto).length === 0 && primaDellaFine.log.appesi.length === 1);
const carica = esegui({ pronto: 'loading' });
const vis = carica.log.ascolto['d:visibilitychange'][0];
carica.doc.hidden = true; vis();
const inPausa = carica.log.classi.has('amx-pausa');
carica.doc.hidden = false; vis();
t('S8 pagina non ancora caricata: aspetta load; scheda nascosta = amx-pausa, tornata visibile = via la pausa',
  carica.log.appesi.length === 0 && carica.log.ascolto['w:load'].length === 1 && (carica.log.ascolto['w:load'][0](), carica.log.appesi.length === 1) && inPausa && !carica.log.classi.has('amx-pausa'));

console.log(`\nnatale_embed_guardie: ${ok} ok, ${ko} KO`);
process.exit(ko ? 1 : 0);
