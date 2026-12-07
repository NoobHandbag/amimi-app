import { useEffect, useMemo, useState } from 'react';
import { pushBack, popBack } from '../lib/backnav';
import { fetchInventory, fetchContoVendita, syncNowShopify, fetchReorder, fetchShopStockMap, fetchSalesByCodice, fetchPurchasesByCodice, fetchAdjustmentsByCodice, fetchLastSaleMap, archiveReorder } from '../lib/api';
import Icon from '../components/Icon';
import AppBar from '../components/AppBar';
import type { InvFull, CV, Reorder, SaleRow, PurchaseRow, AdjustmentRow } from '../lib/api';
import ExportBtn from '../components/ExportBtn';
import PrintBtn from '../components/PrintBtn';
import { toast } from '../lib/toast';
import { prettyName } from '../lib/helpers';
import '../styles/screens/magazzino.css';

const eur = (n: number) => new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(n || 0);
const daysSince = (iso: string | null) => (iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 86400000) : Infinity);
// #4: ITEM + VARIANT as one clean name on a single line (underscores stripped, model de-duped)
const nome = (item: string | null, variant: string | null) => prettyName(item, variant);
const norm = (c: string) => c.toUpperCase().replace(/\s+/g, '_');

function Tile({ url, label }: { url: string | null; label: string }) {
  return url ? <img className="invimg" src={url} alt="" loading="lazy" /> : <div className="invimg ph">{label.slice(0, 2)}</div>;
}

/* product detail drawer — 3 stocks + sales/purchase/adjustment history */
function ProductDrawer({ p, shopQty, onClose, go }: { p: InvFull; shopQty: number | null; onClose: () => void; go?: (t: 'registra', p?: string) => void }) {
  const [sales, setSales] = useState<SaleRow[] | null>(null);
  const [purch, setPurch] = useState<PurchaseRow[] | null>(null);
  const [adjs, setAdjs] = useState<AdjustmentRow[] | null>(null);
  // una lettura fallita si dice, mai come "Nessuna vendita" (dal 19-10 le tre letture lanciano invece di dare [])
  const [errS, setErrS] = useState<string | null>(null), [errP, setErrP] = useState<string | null>(null), [errA, setErrA] = useState<string | null>(null);
  useEffect(() => {
    fetchSalesByCodice(p.codice).then(setSales).catch((e: Error) => setErrS(e.message));
    fetchPurchasesByCodice(p.codice).then(setPurch).catch((e: Error) => setErrP(e.message));
    fetchAdjustmentsByCodice(p.codice).then(setAdjs).catch((e: Error) => setErrA(e.message));
  }, [p.codice]);
  // etichetta leggibile per le rettifiche: la conta deve VEDERSI (feedback 06-07 item 4)
  const adjLabel = (m: string | null) => {
    const mm = (m ?? '').toLowerCase();
    if (mm.includes('conta')) return 'Conta fisica';
    if (mm.includes('cambio')) return 'Cambio (sostituto uscito)';
    return 'Rettifica';
  };
  return (
    <div className="drawerwrap" onClick={onClose}>
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="drawerhead">
          <Tile url={p.image_url} label={p.item ?? p.codice} />
          <div className="grow"><div className="rt">{nome(p.item, p.variant)}</div><div className="rs">{p.codice}</div></div>
          <button className="drawerx" onClick={onClose} type="button" aria-label="Chiudi"><Icon name="close" size={18} /></button>
        </div>
        <div className="kpis hero">
          <div className={`kpi ${p.giacenza_attuale < 0 ? 'red' : 'accent'}`}><div className="v">{p.giacenza_attuale}</div><div className="k">Magazzino</div></div>
          <div className="kpi"><div className="v">{p.in_conto_vendita}</div><div className="k">In conto vendita</div></div>
          <div className="kpi"><div className="v">{p.on_shopify ? (shopQty ?? '—') : '—'}</div><div className="k">Su Shopify</div></div>
        </div>
        {go && (
          <button className="ds-btn primary full inv-conta" type="button" onClick={() => go('registra', `count:${p.codice}`)}>
            <Icon name="count" size={18} />Registra conta di questo prodotto
          </button>
        )}
        <section className="card"><h2>Acquisti{purch ? <span className="h2n">{purch.reduce((s, a) => s + Number(a.quantita), 0)} pz</span> : null}</h2>
          {errP ? <p className="err center">Non riesco a leggere gli acquisti: {errP}</p> : purch == null ? <p className="muted center">…</p> : !purch.length ? <p className="muted center">Nessun acquisto registrato.</p> : (
            <div className="list">{purch.map((a) => (
              <div className="row" key={a.id}><div><div className="rt">{a.fornitore ?? '—'}</div>
                <div className="rs">{a.data ?? ''}{a.costo_unitario != null ? ` · €${a.costo_unitario}/pz` : ''}</div></div>
                <div className="giac">+{a.quantita}</div></div>
            ))}</div>
          )}
        </section>
        {errA && <section className="card"><h2>Conte e rettifiche</h2><p className="err center">Non riesco a leggere le conte: {errA}</p></section>}
        {adjs != null && adjs.length > 0 && (
          <section className="card"><h2>Conte e rettifiche<span className="h2n">{adjs.reduce((s, a) => s + Number(a.qty_delta), 0) >= 0 ? '+' : ''}{adjs.reduce((s, a) => s + Number(a.qty_delta), 0)} pz</span></h2>
            <div className="list">{adjs.map((a) => (
              <div className="row" key={a.id}><div><div className="rt">{adjLabel(a.motivo)}</div>
                <div className="rs">{a.data ?? ''}{a.motivo ? ` · ${a.motivo}` : ''}</div></div>
                <div className={`giac${Number(a.qty_delta) < 0 ? ' neg' : ''}`}>{Number(a.qty_delta) > 0 ? '+' : ''}{a.qty_delta}</div></div>
            ))}</div>
          </section>
        )}
        <section className="card"><h2>Vendite{sales ? <span className="h2n">{sales.reduce((s, v) => s + Number(v.qty), 0)} pz</span> : null}</h2>
          {errS ? <p className="err center">Non riesco a leggere le vendite: {errS}</p> : sales == null ? <p className="muted center">…</p> : !sales.length ? <p className="muted center">Nessuna vendita.</p> : (
            <div className="list">{sales.map((s) => (
              <div className="row" key={s.source + s.id}><div><div className="rt">{s.source === 'qromo' ? 'QROMO' : 'Shopify'} · {s.descr}</div>
                <div className="rs">{s.data ?? ''}{s.price != null ? ` · ${eur(s.price)}` : ''}{s.adminUrl ? <> · <a href={s.adminUrl} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>apri su Shopify ↗</a></> : ''}</div></div>
                <div className="giac">−{s.qty}</div></div>
            ))}</div>
          )}
        </section>
      </div>
    </div>
  );
}

/* reorder board — click = nuovo ordine precompilato (item 21); archivio ripristinabile (item 20) */
function ReorderView({ pin, chi, goOrdini }: { pin: string; chi: string; goOrdini?: (param: string) => void }) {
  const [rows, setRows] = useState<Reorder[] | null>(null);
  const [soloVend, setSoloVend] = useState(true);
  const [showArch, setShowArch] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const load = () => fetchReorder().then(setRows).catch(() => setRows([]));
  useEffect(() => { load(); }, []);
  if (rows == null) return <p className="muted center">Carico…</p>;
  const urgent = (p: Reorder) => p.venduto_60d > 0 && p.disponibili <= 2 && p.in_arrivo === 0;
  const attivi = rows.filter((p) => !p.riordino_archiviato);
  const archiviati = rows.filter((p) => p.riordino_archiviato);
  const list = (soloVend ? attivi.filter((p) => p.venduto_60d > 0) : attivi);

  async function setArch(codice: string, archived: boolean) {
    setBusy(codice);
    try {
      await archiveReorder(codice, archived, pin, chi);
      toast(archived ? 'Spostato nell’archivio riordino' : 'Ripristinato nel riordino', 'ok');
      load();
    } catch (e) { toast((e as Error).message, 'err'); } finally { setBusy(null); }
  }

  const riga = (p: Reorder, archived: boolean) => (
    <div className="row" key={p.codice}>
      <button className={`invleft rio-open${goOrdini && !archived ? '' : ' static'}`} type="button"
        onClick={() => !archived && goOrdini && goOrdini(`new:${p.codice}`)}
        title={archived ? '' : 'Tocca per creare un nuovo ordine precompilato'}>
        <Tile url={p.image_url} label={p.item ?? p.codice} />
        <div className="rio-info"><div className="rt">{nome(p.item, p.variant)}</div>
          <div className="invtags">
            <span className="tag cv">{p.venduto_60d} venduti in 60 gg</span>
            {p.in_arrivo > 0 && <span className="tag live">{p.in_arrivo} in arrivo</span>}
            {p.giorni_stock != null && <span className="tag off">~{p.giorni_stock} gg di stock</span>}
          </div>
          {!archived && urgent(p) && <span className="hot">da riprodurre</span>}
        </div>
      </button>
      <div className={`giac rio-n ${p.disponibili <= 0 ? 'neg' : ''}`}>{p.disponibili}<small>disponibili</small></div>
      <button className="rio-arch" type="button" disabled={busy === p.codice} aria-label={archived ? 'Ripristina' : 'Archivia'}
        title={archived ? 'Ripristina nel riordino' : 'Archivia (es. pelle finita): sparisce da qui, resta nell’archivio'}
        onClick={() => setArch(p.codice, !archived)}>{busy === p.codice ? '…' : <Icon name={archived ? 'return' : 'inbox'} size={18} />}</button>
    </div>
  );

  return (
    <>
      <div className="ds-seg full rio-filtro" role="group" aria-label="Quali prodotti">
        <button type="button" className={soloVend ? 'on' : ''} onClick={() => setSoloVend(true)}>Solo venduti</button>
        <button type="button" className={!soloVend ? 'on' : ''} onClick={() => setSoloVend(false)}>Tutti</button>
      </div>
      <p className="note">Ordinati per urgenza (venduti in 60 gg ÷ stock disponibile). Tocca una borsa per creare il riordino già precompilato; il bottone <span className="rio-k">Archivia (<Icon name="inbox" size={14} />)</span> la sposta nell'archivio (es. pelle esaurita).</p>
      <div className="ds-group list rio-list">
        {list.slice(0, 120).map((p) => riga(p, false))}
        {!list.length && <p className="muted center">Nessun prodotto.</p>}
      </div>
      {archiviati.length > 0 && (
        <section className="card ask rio-archivio">
          <button className="askhead" type="button" aria-expanded={showArch} onClick={() => setShowArch((s) => !s)}><Icon name="inbox" size={18} />Archivio riordino<span className="h2n">{archiviati.length}</span><Icon name="chevron" size={18} /></button>
          {showArch && (
            <div className="askbody">
              <p className="note">Prodotti messi da parte (pelle/materiale finito). Se il materiale ricompare, il bottone <span className="rio-k">Ripristina (<Icon name="return" size={14} />)</span> li riporta nel riordino.</p>
              <div className="ds-group list rio-list">{archiviati.map((p) => riga(p, true))}</div>
            </div>
          )}
        </section>
      )}
    </>
  );
}

/* Per linea · sell-through (audit 06-09): venduto / acquistato per modello. Il Foglio lo aveva, l'app no.
   Trovato al 06-09: borse 68%, accessori 14% (371 pezzi fermi), 36 codici senza categoria. */
function LineePanel({ inv, go }: { inv: InvFull[]; go?: (t: 'registra' | 'ordini', p?: string) => void }) {
  const [open, setOpen] = useState(false);
  const byItem = new Map<string, { acq: number; vend: number; giac: number; valore: number; n: number }>();
  inv.forEach((p) => {
    const k = p.item ?? '(senza modello)';
    const e = byItem.get(k) ?? { acq: 0, vend: 0, giac: 0, valore: 0, n: 0 };
    e.acq += Number(p.qty_purchased) || 0;
    e.vend += (Number(p.shopify_sold) || 0) + (Number(p.qromo_sold) || 0) + (Number(p.gift_sold) || 0) + (Number(p.b2b_venduto) || 0);
    e.giac += Number(p.giacenza_attuale) || 0; e.valore += Number(p.valore) || 0; e.n += 1;
    byItem.set(k, e);
  });
  const rows = [...byItem.entries()].map(([item, e]) => ({ item, ...e, st: e.acq > 0 ? e.vend / e.acq : null })).sort((a, b) => b.vend - a.vend);
  const senzaCat = inv.filter((p) => !p.categoria).length;
  const stCls = (st: number | null) => (st == null ? '' : st >= 0.8 ? 'pos' : st < 0.3 ? 'neg' : '');
  return (
    <section className="card ask inv-linee">
      <button className="askhead" type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)}><Icon name="chart" size={18} />Per linea · sell-through<Icon name="chevron" size={18} /></button>
      {open && (
        <div className="askbody">
          <p className="note">Venduto su acquistato per modello: sopra 80% forte domanda, sotto 30% slow mover. Non giudicare le linee lanciate da meno di 60-90 giorni.</p>
          <ul className="st-list" role="list">{rows.map((r) => (
            <li key={r.item}>
              <div className="st-info"><div className="rt">{prettyName(r.item, null)} <span className="muted">({r.n})</span></div>
                <div className="st-facts"><span>{r.acq} acquistati</span><span>{r.vend} venduti</span><span>{r.giac} in giacenza</span><span>valore {eur(r.valore)}</span></div></div>
              <div className={`st ${stCls(r.st)}`}>{r.st == null ? '—' : Math.round(r.st * 100) + '%'}</div>
            </li>
          ))}</ul>
          {senzaCat > 0 && (
            <p className="note">{senzaCat} codici senza categoria: gli aggregati per categoria li perdono.{' '}
              {go && <button className="ds-btn secondary sm" type="button" onClick={() => go('registra', 'pulizia')}>Apri Pulizia dati</button>}</p>
          )}
        </div>
      )}
    </section>
  );
}

/* Shopify status of a product → badge (Pubblicato / Esaurito online / In stock da caricare). */
function shopStatus(p: InvFull): { cls: string; label: string } | null {
  if (p.on_shopify) return p.giacenza_attuale > 0 ? { cls: 'pub', label: 'Pubblicato' } : { cls: 'out', label: 'Esaurito online' };
  if (p.giacenza_attuale > 0) return { cls: 'load', label: 'In stock, da caricare' };
  return null;
}
const giaCls = (n: number) => (n < 0 ? 'neg' : n === 0 ? 'zero' : n <= 3 ? 'low' : '');
function Thumb2({ url, label }: { url: string | null; label: string }) {
  return url ? <span className="ds-thumb"><img src={url} alt="" loading="lazy" /></span> : <span className="ds-thumb">{label.slice(0, 2).toUpperCase()}</span>;
}

type Lens = 'giacenza' | 'valore' | 'shopify' | 'negozi';
type FShop = 'pub' | 'out' | 'load' | null;
export default function Inventory({ pin, chi, initial, go }: { pin: string; chi: string; initial?: string; go?: (t: 'registra' | 'ordini', p?: string) => void }) {
  type Tab = 'mag' | 'riordino';
  const [tab, setTab] = useState<Tab>(initial === 'riordino' ? 'riordino' : 'mag');
  const [lens, setLens] = useState<Lens>('giacenza');
  const [fItem, setFItem] = useState<string | null>(null);
  const [fShop, setFShop] = useState<FShop>(null);
  const [inv, setInv] = useState<InvFull[]>([]);
  const [cv, setCv] = useState<CV[]>([]);
  const [q, setQ] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [sel, setSel] = useState<InvFull | null>(null);
  const [shopMap, setShopMap] = useState<Map<string, number>>(new Map());
  const [lastSaleMap, setLastSaleMap] = useState<Map<string, { date: string | null; price: number | null }>>(new Map());
  const [nowBusy, setNowBusy] = useState(false);
  const shopQ = (p: InvFull) => shopMap.get(norm(p.codice)) ?? null;

  useEffect(() => {
    fetchInventory().then(setInv).catch((e) => setErr(e.message));
    fetchContoVendita().then(setCv).catch(() => {});
    fetchShopStockMap().then(setShopMap).catch(() => {});
    fetchLastSaleMap().then(setLastSaleMap).catch(() => {});
  }, []);

  // §6bis — giro completo on-demand (azione sync_now già LIVE): pull mirror + push Shopify
  // := disponibili (stessi helper dei cron :17/:27). Cooldown server 45s; rispetta i flag di scrittura.
  async function syncNow() {
    if (nowBusy) return;
    setNowBusy(true);
    try {
      const r = await syncNowShopify(pin, chi);
      // 2026-09-14 (audit gate, B38): fnCall ora lancia sui non-2xx; qui resta il caso 200 con
      // errore nel realign (gate non letto = 503 interno): mai un toast verde su un giro non fatto
      if (r.error || r.realign?.error) throw new Error(r.error || r.realign?.error);
      if (r.skipped === 'cooldown') toast('Giro appena eseguito: riprova tra qualche secondo.', 'ok');
      else if (r.realign?.skipped) toast('Autopush Shopify disattivato (interruttore server).', 'err');
      else {
        const ra = r.realign;
        const parts = [`${ra?.pushed ?? 0} aggiornati`, `${ra?.ok ?? 0} già ok`];
        if (ra?.failed) parts.push(`${ra.failed} falliti`);
        if (ra?.untracked?.length) parts.push(`${ra.untracked.length} senza tracking`);
        toast(`Shopify sincronizzato: ${parts.join(', ')}.`, ra?.failed ? 'err' : 'ok');
      }
      fetchShopStockMap().then(setShopMap).catch(() => {});
      fetchInventory().then(setInv).catch(() => {});
    } catch (e) { toast((e as Error).message, 'err'); } finally { setNowBusy(false); }
  }

  const alive = useMemo(() => inv.filter((p) => p.giacenza_attuale > 0 || daysSince(p.last_sale) <= 60), [inv]);

  // pannello KPI macro
  const totVal = alive.reduce((s, p) => s + (p.valore || 0), 0);
  const varInStock = inv.filter((p) => p.giacenza_attuale > 0).length;
  const hidden = inv.length - alive.length;
  const pubN = inv.filter((p) => p.on_shopify).length;
  const dispOnline = inv.filter((p) => p.on_shopify && p.giacenza_attuale > 0).length;
  const esauriti = inv.filter((p) => p.on_shopify && p.giacenza_attuale <= 0).length;
  const daCaricare = inv.filter((p) => !p.on_shopify && p.giacenza_attuale > 0).length;
  const magNeg = alive.filter((p) => p.giacenza_attuale < 0).length;

  // modelli distinti per il filtro item (da tutto l'inventario, così la lista non cambia col filtro)
  const models = useMemo(() => [...new Set(inv.map((p) => p.item).filter(Boolean) as string[])].sort(), [inv]);

  // lista prodotti secondo lente + filtri (modello, stato Shopify)
  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    const match = (p: InvFull) => !s || `${p.item ?? ''} ${p.variant ?? ''} ${p.codice}`.toLowerCase().includes(s);
    const shopMatch = (p: InvFull) =>
      fShop === 'pub' ? p.on_shopify && p.giacenza_attuale > 0
      : fShop === 'out' ? p.on_shopify && p.giacenza_attuale <= 0
      : fShop === 'load' ? !p.on_shopify && p.giacenza_attuale > 0
      : true;
    // con un filtro Shopify attivo si parte da TUTTO l'inventario (gli esauriti non venduti da 60g stanno fuori da `alive`)
    const pool = (lens === 'shopify' || fShop) ? inv : alive;
    const base = pool.filter((p) => match(p) && shopMatch(p) && (!fItem || p.item === fItem) && (lens !== 'shopify' || p.on_shopify));
    if (lens === 'valore') return [...base].sort((a, b) => (b.valore || 0) - (a.valore || 0));
    if (lens === 'shopify') return [...base].sort((a, b) => (a.giacenza_attuale > 0 ? 1 : 0) - (b.giacenza_attuale > 0 ? 1 : 0) || a.giacenza_attuale - b.giacenza_attuale);
    // giacenza (default): più borse a magazzino in cima, esauriti/negativi in fondo
    return [...base].sort((a, b) => b.giacenza_attuale - a.giacenza_attuale);
  }, [alive, inv, lens, q, fItem, fShop]);

  const cvList = useMemo(() => {
    const s = q.trim().toLowerCase();
    return cv.map((r) => {
      const ls = lastSaleMap.get(norm(r.codice));
      return { ...r, last_date: ls?.date ?? null, last_price: ls?.price ?? null };
    }).filter((r) => !s || `${r.item ?? ''} ${r.variant ?? ''} ${r.negozio} ${r.codice}`.toLowerCase().includes(s))
      .sort((a, b) => (b.last_date ?? '').localeCompare(a.last_date ?? ''));
  }, [cv, lastSaleMap, q]);

  if (err) return <div className="screen"><div className="card err">Errore: {err}</div></div>;

  const LENSES: [Lens, string][] = [['giacenza', 'Giacenza'], ['valore', 'Valore'], ['shopify', 'Shopify'], ['negozi', 'Nei negozi']];

  return (
    <div className="screen scr-mag">
      <AppBar title="Magazzino" actions={<>{tab === 'mag' && (
        <button type="button" className={nowBusy ? 'exp busy' : 'exp'} onClick={syncNow} disabled={nowBusy} aria-label="Aggiorna Shopify"
          title="Aggiorna Shopify. Esegue subito il giro orario completo: legge Shopify e riallinea le quantità allo stock reale. Rispetta gli interruttori di scrittura Shopify.">
          <Icon name="recycle" size={18} />
        </button>
      )}<PrintBtn /><ExportBtn name="inventario" rows={() => inv.map((p) => ({ codice: p.codice, prodotto: nome(p.item, p.variant), modello: p.item, variante: p.variant, categoria: p.categoria, magazzino: p.giacenza_attuale, conto_vendita: p.in_conto_vendita, su_shopify: p.on_shopify ? 'si' : 'no', shopify_qty: shopQ(p) ?? '', prezzo: p.retail_price, cogs: p.cogs, valore: p.valore }))} /></>} />
      <p className="note appbar-st" role="status">{nowBusy ? 'Sincronizzo…' : null}</p>
      <header className="invhead">
        <div className="ds-seg full">
          <button type="button" className={tab === 'mag' ? 'on' : ''} onClick={() => setTab('mag')}>Magazzino</button>
          <button type="button" className={tab === 'riordino' ? 'on' : ''} onClick={() => setTab('riordino')}>Riordino</button>
        </div>
      </header>

      {tab === 'mag' && (
        <>
          <div className="ds-macro hero">
            <div className="mcell">
              <div className="mval">{eur(totVal)}</div>
              <div className="mlab">Valore a magazzino</div>
              <div className="msub">{varInStock} varianti in stock{hidden > 0 ? ` · ${hidden} nascosti` : ''}</div>
            </div>
            <div className="mcell">
              <div className="ds-stgrid">
                <div className="ds-st pub"><div className="v">{pubN}</div><div className="l">Pubblicati</div></div>
                <div className="ds-st ok"><div className="v">{dispOnline}</div><div className="l">Disponibili online</div></div>
                <div className="ds-st out"><div className="v">{esauriti}</div><div className="l">Pubblicati ma esauriti</div></div>
                <div className="ds-st load"><div className="v">{daCaricare}</div><div className="l">In stock, da caricare</div></div>
              </div>
            </div>
          </div>

          {magNeg > 0 && <p className="note">{magNeg} varianti a giacenza negativa (in rosso): vendite senza carico registrato, da sistemare.</p>}

          <LineePanel inv={inv} go={go} />

          <div className="ds-search">
            <Icon name="search" size={18} />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cerca prodotto…" aria-label="Cerca prodotto" />
          </div>

          <div className="ds-seg full inv-lens" role="group" aria-label="Lente">
            <span className="ll">Lente</span>
            {LENSES.map(([k, l]) => <button key={k} type="button" className={lens === k ? 'on' : ''} onClick={() => setLens(k)}>{l}</button>)}
          </div>

          {lens !== 'negozi' && (
            <>
              <div className="ds-lens scrollx" role="group" aria-label="Modello">
                <span className="ll">Modello</span>
                <button type="button" className={`ds-lp ${!fItem ? 'on' : ''}`} onClick={() => setFItem(null)}>Tutti i modelli</button>
                {models.map((m) => (
                  <button key={m} type="button" className={`ds-lp ${fItem === m ? 'on' : ''}`} onClick={() => setFItem(fItem === m ? null : m)}>{prettyName(m, null)}</button>
                ))}
              </div>
              <div className="ds-lens scrollx" role="group" aria-label="Shopify">
                <span className="ll">Shopify</span>
                {([[null, 'Tutti gli stati'], ['pub', 'Pubblicato'], ['out', 'Esaurito online'], ['load', 'Da caricare']] as [FShop, string][]).map(([k, l]) => (
                  <button key={l} type="button" className={`ds-lp ${fShop === k ? 'on' : ''}`} onClick={() => setFShop(k)}>{l}</button>
                ))}
              </div>
            </>
          )}

          {lens === 'negozi' ? (
            cvList.length === 0 ? <div className="card muted center">Nessuna merce in conto vendita. Registra un movimento B2B (invio) da Registra ▸ B2B.</div> : (
              <div className="ds-group inv-list">{cvList.map((r) => (
                <button className="ds-prow" type="button" key={r.negozio + r.codice} onClick={() => go && go('registra', `b2b:${r.negozio}`)}>
                  <Thumb2 url={r.image_url} label={r.item ?? r.codice} />
                  <div className="ds-pinfo">
                    <div className="ds-pn">{nome(r.item, r.variant)}</div>
                    <div className="ds-psub">{r.negozio}{r.last_date ? ` · ultima vendita ${r.last_date}` : ' · mai venduto'}</div>
                  </div>
                  <div className="ds-gia"><div className="g">{r.pezzi}</div><div className="gp">pz</div></div>
                </button>
              ))}</div>
            )
          ) : (
            <>
              {rows.length > 0 && <div className="ds-group inv-list">{rows.map((p) => {
                const st = shopStatus(p);
                return (
                  <button type="button" key={p.codice} className="ds-prow" onClick={() => { pushBack(() => setSel(null)); setSel(p); }}>
                    <Thumb2 url={p.image_url} label={p.item ?? p.codice} />
                    <div className="ds-pinfo">
                      <div className="ds-pn">{nome(p.item, p.variant)}</div>
                      {(p.on_shopify || p.in_conto_vendita > 0) && (
                        <div className="ds-psub">{p.on_shopify && <>{shopQ(p) ?? '—'} su Shopify</>}{p.on_shopify && p.in_conto_vendita > 0 && ' · '}{p.in_conto_vendita > 0 && <>conto {p.in_conto_vendita}</>}</div>
                      )}
                      {st && <span className={`ds-pbadge ${st.cls}`}>{st.label}</span>}
                    </div>
                    <div className="ds-gia">
                      <div className={`g ${giaCls(p.giacenza_attuale)}`}>{p.giacenza_attuale}</div>
                      <div className="gp">pz</div>
                      <div className="val">{eur(p.valore || 0)}</div>
                    </div>
                  </button>
                );
              })}</div>}
              {!rows.length && <p className="muted center">Nessun prodotto.</p>}
            </>
          )}
        </>
      )}

      {tab === 'riordino' && <ReorderView pin={pin} chi={chi} goOrdini={go ? (param) => go('ordini', param) : undefined} />}

      {sel && <ProductDrawer p={sel} shopQty={shopQ(sel)} onClose={() => popBack(() => setSel(null))} go={go} />}
    </div>
  );
}
