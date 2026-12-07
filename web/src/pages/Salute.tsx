import { useEffect, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import {
  fetchMovimenti14gg, fetchOpsFlags, fetchHealthLatest, contaHealth, statoHealth, quandoCheck, fetchOpsExtra,
  fetchDigestPersone, fetchDigestVersioni, fetchDigestOrdini, fetchDigestPulizia, fetchDigestSpese, fetchDigestLogAttori,
  fetchExpensesReview, fetchFreschezza, fetchSpedizioniEccezioni, fetchEvasione, fetchSpediti14,
} from '../lib/api';
import type { Movimenti, OpsFlags, HealthLatest, HealthRow, DigestPersone, DigestOrdine, DigestPulizia, DigestSpesa, DigestAttore, Freschezza, SpedEcc, Evasione } from '../lib/api';
import { nowMonth, nowYear } from '../lib/helpers';
import ActivityFeed from '../components/ActivityFeed';
import Icon from '../components/Icon';
import AppBar from '../components/AppBar';
import '../styles/screens/salute.css';

const MESI_B = ['', 'Gen', 'Feb', 'Mar', 'Apr', 'Mag', 'Giu', 'Lug', 'Ago', 'Set', 'Ott', 'Nov', 'Dic'];

type Go = (t: 'registra' | 'magazzino', p?: string) => void;

// Pagina "Salute & Movimenti" (sola lettura). Semaforo salute ecosistema, movimenti per persona
// (Ginevra=ordini, Benedetta=catalogo/resi/spese, Dan[=Ale]=sistema) con KPI cliccabili e drill-down,
// e il polso vendite/movimenti/catalogo generale. Numeri live da Supabase (viste v_digest_* e v_movimenti_14gg).

const eur = (n: number) => new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(n || 0);
const eur2 = (n: number) => new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(n || 0);
const num = (n: number) => new Intl.NumberFormat('it-IT').format(n || 0);
const fmtDay = (d: string | null) => (d ? new Date(d + 'T00:00:00').toLocaleDateString('it-IT', { day: '2-digit', month: 'short' }) : '—');
const trunc = (s: string | null, n: number) => (!s ? '—' : s.length > n ? s.slice(0, n) + '…' : s);
const SEV_COLOR: Record<string, string> = { bad: 'var(--negative)', error: 'var(--negative)', warn: 'var(--warning)', ok: 'var(--positive)' };
const sevColor = (s: string) => SEV_COLOR[s] ?? 'var(--ink-muted)';
const sevRank = (s: string) => (s === 'bad' || s === 'error' ? 0 : s === 'warn' ? 1 : 2);
// pallino della gravita' davanti a una riga (salute.css, ::before): il colore passa come variabile
const sevDot = (s: string) => ({ '--sev': sevColor(s) }) as CSSProperties;

// Edge-function versions: NOT in the database, so kept as a static reference updated at each release.
// Verified live via Supabase on 2026-07-08. The migrations count (KPI headline) is live from v_digest_versioni.
const EDGE_FUNCTIONS: { slug: string; v: number }[] = [
  { slug: 'write-api', v: 16 }, { slug: 'shopify-stock', v: 10 }, { slug: 'qromo-webhook', v: 5 },
  { slug: 'shopify-sync', v: 5 }, { slug: 'ask-data', v: 4 }, { slug: 'mcp', v: 4 },
  { slug: 'etl-load', v: 4 }, { slug: 'ce-guard', v: 2 },
];

type Persona = 'Ginevra' | 'Benedetta' | 'Dan';
const PERSONE: Persona[] = ['Ginevra', 'Benedetta', 'Dan'];
const ROLE: Record<Persona, string> = {
  Ginevra: 'Ordini online (Shopify). Delta rispetto ai 14 giorni precedenti.',
  Benedetta: 'Catalogo, resi e spese: pulizia dati, gestione resi/cambi, conferma spese.',
  Dan: 'Sistema: attività registrata, versioni, salute e riconciliazioni contabili. (Dan = Ale.)',
};
const chiToPersona = (c: string): Persona => {
  const k = (c || '').toLowerCase();
  if (k.startsWith('bene') || k.startsWith('benny')) return 'Benedetta';
  if (k.startsWith('gin')) return 'Ginevra';
  return 'Dan'; // Ale (+ fallback)
};

function deltaPct(cur: number, prev: number): number | null {
  if (!prev) return null;
  return (cur - prev) / prev;
}
function Delta({ cur, prev, goodUp = true }: { cur: number; prev: number; goodUp?: boolean }) {
  const d = deltaPct(cur, prev);
  if (d == null) return <span className="muted">—</span>;
  const up = d >= 0;
  const good = goodUp ? up : !up;
  // pillola col segno al posto di ▲/▼: verde se va nel verso buono, rossa se no, grigia a zero
  return <span className={`ds-delta ${d === 0 ? 'flat' : good ? 'up' : 'down'}`}>{d === 0 ? '' : up ? '+' : '−'}{Math.abs(d * 100).toLocaleString('it-IT', { maximumFractionDigits: 0 })}%</span>;
}

function Stat({ label, value, cur, prev, goodUp = true, sub, tone = 'accent' }: { label: string; value: string; cur?: number; prev?: number; goodUp?: boolean; sub?: string; tone?: string }) {
  return (
    <div className={`kpi ${tone}`}>
      <div className="v">{value}</div>
      <div className="k">{label}</div>
      <div className="ksub">{cur != null && prev != null ? <Delta cur={cur} prev={prev} goodUp={goodUp} /> : null}{sub ? <span style={{ marginLeft: cur != null ? 6 : 0 }}>{sub}</span> : null}</div>
    </div>
  );
}

// Clickable KPI: same look as Stat, plus a drill toggle. Every DKpi opens a detail panel below the grid.
function DKpi({ id, open, setOpen, value, label, cur, prev, goodUp = true, sub, tone = 'accent' }: { id: string; open: string | null; setOpen: (s: string | null) => void; value: ReactNode; label: string; cur?: number; prev?: number; goodUp?: boolean; sub?: string; tone?: string }) {
  const on = open === id;
  const toggle = () => setOpen(on ? null : id);
  return (
    <div className={`kpi ${tone} clickable${on ? ' on' : ''}`} role="button" tabIndex={0} aria-expanded={on}
      onClick={toggle} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }}>
      <span className={`tap tgl${on ? ' open' : ''}`}><Icon name="chevron" size={14} /></span>
      <div className="v">{value}</div>
      <div className="k">{label}</div>
      <div className="ksub">{cur != null && prev != null ? <Delta cur={cur} prev={prev} goodUp={goodUp} /> : null}{sub ? <span style={{ marginLeft: cur != null ? 6 : 0 }}>{sub}</span> : null}</div>
    </div>
  );
}

export default function Salute({ onBack, chi, go, pin }: { onBack?: () => void; chi?: string; go?: Go; pin?: string }) {
  const [m, setM] = useState<Movimenti | null>(null);
  const [speseReview, setSpeseReview] = useState(0);
  const [flags, setFlags] = useState<OpsFlags | null>(null);
  const [health, setHealth] = useState<HealthLatest>({ day: null, rows: [], fermo: false });
  const [extra, setExtra] = useState<{ lastQromo: string | null; unfulfilledRecent: number } | null>(null);
  const [d, setD] = useState<DigestPersone | null>(null);
  const [migr, setMigr] = useState<number | null>(null);
  const [ordini, setOrdini] = useState<DigestOrdine[]>([]);
  const [pulizia, setPulizia] = useState<DigestPulizia[]>([]);
  const [spese, setSpese] = useState<DigestSpesa[]>([]);
  const [attori, setAttori] = useState<DigestAttore[]>([]);
  // audit 06-09: freschezza delle fonti, spedizioni in eccezione (TWS), tempi di evasione
  const [fresh, setFresh] = useState<Freschezza | null>(null);
  const [sped, setSped] = useState<SpedEcc[]>([]);
  const [evas, setEvas] = useState<Evasione[]>([]);
  const [sped14, setSped14] = useState<{ n14: number; n28: number } | null>(null);
  const [persona, setPersona] = useState<Persona>(() => chiToPersona(chi ?? ''));
  const [open, setOpen] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        const [mv, fl, hl, ex, dg, vr, or, pu, sp, la] = await Promise.all([
          fetchMovimenti14gg(), fetchOpsFlags(), fetchHealthLatest(), fetchOpsExtra(),
          fetchDigestPersone(), fetchDigestVersioni(), fetchDigestOrdini(), fetchDigestPulizia(), fetchDigestSpese(), fetchDigestLogAttori(),
        ]);
        setM(mv); setFlags(fl); setHealth(hl); setExtra(ex);
        setD(dg); setMigr(vr.migr_n); setOrdini(or); setPulizia(pu); setSpese(sp); setAttori(la);
        fetchExpensesReview().then((r) => setSpeseReview(r.length)).catch(() => {});
        fetchFreschezza().then(setFresh).catch(() => {});
        fetchSpedizioniEccezioni().then(setSped).catch(() => setSped([]));
        fetchEvasione().then(setEvas).catch(() => setEvas([]));
        fetchSpediti14().then(setSped14).catch(() => {});
      } catch (e: unknown) {
        setErr(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  if (loading) return <div className="screen scr-salute"><AppBar title={<>Salute &amp; Movimenti</>} onBack={onBack} /><p className="muted center">Carico salute e movimenti…</p></div>;
  if (err) return <div className="screen scr-salute"><AppBar title={<>Salute &amp; Movimenti</>} onBack={onBack} /><div className="card err">Errore: {err}</div></div>;
  if (!m || !d) return null;

  // una sola fonte per card, KPI e dettagli (lib/api.ts, blocco PURE:health-latest). `vivo` = c'e' un giro di ce-guard
  // letto e ce-guard gira: solo allora numeri, barra, legenda e KPI valgono come stato di adesso (Regola 20a)
  const adesso = Date.now();
  const { bad, warn, ok, nonAggiornate } = contaHealth(health.rows, adesso);
  const { overall, label: overallLabel, affidabile: vivo } = statoHealth(health, adesso);
  const alerts = [...bad, ...warn];
  const oggiUtc = new Date(adesso).toISOString().slice(0, 10);
  // una riga rimasta a un giorno prima lo dice accanto all'etichetta
  const delGiorno = (r: HealthRow) => (r.day && r.day < oggiUtc ? ` · del ${fmtDay(r.day)}` : '');

  const totCh = (m.on_lordo14 + m.off_lordo14) || 1;
  const qromoDays = extra?.lastQromo ? Math.round((Date.now() - new Date(extra.lastQromo).getTime()) / 86400000) : null;
  // giorno e ora dell'ultimo giro di ce-guard, dallo stesso istante e in ora di Roma (lib/api.ts, quandoCheck)
  const { giorno: healthDay, ora: healthOra } = quandoCheck(health.day, health.ora);

  const healthSorted = [...health.rows].sort((a, b) => sevRank(a.severity) - sevRank(b.severity) || a.k.localeCompare(b.k));
  const ceRows = healthSorted.filter((r) => /^ce_/.test(r.k) || r.k === 'period_mismatch');
  // i KPI di Dan contano dalle stesse righe della card (prima da v_digest_persone, che legge solo l'ultimo giorno)
  const ceBad = ceRows.filter((r) => r.severity === 'bad' || r.severity === 'error').length;
  const aperti = extra?.unfulfilledRecent ?? 0;
  const evCur = evas.find((e) => e.year === nowYear() && e.month === nowMonth()) ?? evas[evas.length - 1];

  const drill = (): ReactNode => {
    switch (open) {
      // ---- Ginevra ----
      case 'g_ord': return (
        <><h3>Ordini aggiunti — ultimi 14gg ({ordini.length})</h3>
          <div className="dscroll"><table className="dtable"><thead><tr><th>#</th><th>Cliente</th><th>Data</th><th>Stato</th><th className="num">Lordo</th></tr></thead>
            <tbody>{ordini.slice(0, 50).map((o, i) => (<tr key={o.order_number ?? i}><td>{o.order_number ?? '—'}</td><td>{o.customer_name ?? '—'}</td><td>{fmtDay(o.data)}</td><td>{o.evaso ? 'evaso' : 'da evadere'}</td><td className="num">{o.gross_total != null ? eur2(o.gross_total) : '—'}</td></tr>))}</tbody></table></div>
          {ordini.length > 50 && <p className="note">Mostrati i primi 50 di {ordini.length}.</p>}</>
      );
      case 'g_ev': return (
        <><h3>Ordini spediti — {num(sped14?.n14 ?? 0)} negli ultimi 14gg</h3>
          <p className="note">Conteggio per data di spedizione TWS (tracking). Periodo precedente: {num(sped14?.n28 ?? 0)}. Prima contava lo stato di evasione Shopify (fulfilled_at), che dopo il cutover non viene piu' scritto e restava a zero (audit 06-09).</p></>
      );
      case 'g_ap': return (
        <><h3>Aperti da evadere — {num(aperti)} recenti</h3>
          <p className="note">Ordini degli ultimi 30 giorni ancora da spedire (indicatore informativo, non un allarme). <strong>Nota dati:</strong> esistono 181 ordini “unfulfilled” pre-migrazione, tutti oltre 30gg: residuo dello stato di evasione importato, esclusi di proposito.</p></>
      );
      case 'g_aov': return (
        <><h3>Scontrino medio online — {d.gin_aov14 != null ? eur(d.gin_aov14) : '—'}</h3>
          <p className="note">Lordo online degli ultimi 14gg diviso gli ordini online del periodo. IVA inclusa. Riguarda i soli ordini Shopify: le vendite in negozio sono nel “Polso vendite” più sotto.</p></>
      );
      case 'g_ecc': return (
        <><h3>Spedizioni in eccezione — {num(sped.length)}</h3>
          {sped.length ? (
            <div className="dscroll"><table className="dtable"><thead><tr><th>Ordine</th><th>Cliente</th><th>Stato TWS</th><th>Spedita</th><th>Agg.</th></tr></thead>
              <tbody>{sped.slice(0, 50).map((s, i) => (<tr key={s.ldv ?? i}><td>{s.order_name ?? '—'}</td><td>{s.customer_name ?? '—'}</td><td>{s.stato_tws ?? '—'}</td><td>{fmtDay(s.shipped_date ? String(s.shipped_date).slice(0, 10) : null)}</td><td>{fmtDay(s.updated_at ? String(s.updated_at).slice(0, 10) : null)}</td></tr>))}</tbody></table></div>
          ) : <p className="note">Nessuna spedizione in eccezione.</p>}
          <p className="note">Stati TWS diversi da consegnata e in transito: indirizzo errato, destinatario assente, rifiutata, giacenza. Sono le spedizioni da chiamare oggi. Fonte: tracking TWS sincronizzato ogni giorno (shipping_status).</p></>
      );
      case 'g_tempo': return (
        <><h3>Tempo di spedizione — giorni da ordine a ritiro del corriere</h3>
          <div className="dscroll"><table className="dtable"><thead><tr><th>Mese</th><th className="num">Ordini</th><th className="num">Spediti</th><th className="num">Giorni medi</th><th className="num">Mediana</th><th className="num">Oltre 3 gg</th></tr></thead>
            <tbody>{evas.map((e) => (<tr key={`${e.year}-${e.month}`}><td>{MESI_B[e.month]} {e.year}</td><td className="num">{num(e.ordini)}</td><td className="num">{num(e.spediti)}</td><td className="num">{e.giorni_medi ?? '—'}</td><td className="num">{e.giorni_mediani ?? '—'}</td><td className="num">{num(e.oltre_3gg)}</td></tr>))}</tbody></table></div>
          <p className="note">Dalla data ordine alla data di spedizione TWS (tracking), a giorni interi. La mediana pesa meno i casi estremi. Prima di giugno il tracking non c'era: quei mesi usano lo stato di evasione importato o restano vuoti. "Spediti" sotto "Ordini" nel mese in corso e' normale: mancano ancora i ritiri.</p></>
      );
      // ---- Benedetta ----
      case 'b_pul': return (
        <><h3>Nomi ripuliti — operazioni di pulizia (14gg)</h3>
          <div className="dscroll"><table className="dtable"><thead><tr><th>Data</th><th>Operazione</th><th>Chi</th><th>Tabella</th></tr></thead>
            <tbody>{pulizia.slice(0, 50).map((p, i) => (<tr key={i}><td>{fmtDay(p.data)}</td><td>{p.op ?? '—'}</td><td>{p.chi ?? '—'}</td><td>{p.tbl ?? '—'}</td></tr>))}</tbody></table></div>
          <p className="note">Conta maiuscole item/variante, merge varianti, finalize/normalizza codice — da chiunque le esegua. Nel periodo sono per lo più batch del 06-07; le pulizie manuali future compaiono col nome di chi le fa.</p></>
      );
      case 'b_resi': return (
        <><h3>Resi / cambi — {num(d.ben_resi14)} nel periodo</h3>
          <p className="note">Reso o cambio registrati in app negli ultimi 14gg (tutti i canali). Un cambio si distingue dal reso perché ha un prodotto sostitutivo.{d.ben_resi14 === 0 ? ' Nessuno nel periodo.' : ''}</p></>
      );
      case 'b_spese': return (
        <><h3>Spese confermate — {num(d.ben_spese14)} azioni (14gg)</h3>
          <div className="dscroll"><table className="dtable"><thead><tr><th>Data</th><th>Descrizione</th><th>Chi</th><th className="num">Importo</th></tr></thead>
            <tbody>{spese.slice(0, 50).map((s, i) => (<tr key={i}><td>{fmtDay(s.data)}</td><td>{trunc(s.operazione, 56)}</td><td>{s.chi ?? '—'}</td><td className="num">{s.costo != null ? eur2(s.costo) : '—'}</td></tr>))}</tbody></table></div>
          <p className="note">Conferme reali fatte a mano (expense_approve + expense_manual nel change_log), non l’import bulk delle spese.</p></>
      );
      case 'b_todo': return (
        <><h3>Prodotti da completare — {num(d.ben_todo)}</h3>
          <p className="note">Prodotti in coda pulizia dati (mancano immagine, prezzo, COGS, SEO o verifica). Apri “Pulizia dati” dalla Home per la lista completa e la scheda di ciascuno.</p></>
      );
      // ---- Dan (= Ale) ----
      case 'd_log': return (
        <><h3>Log totali — {num(d.dan_log14)} voci (14gg), per attore</h3>
          <div className="dscroll"><table className="dtable"><thead><tr><th>Attore</th><th className="num">Voci</th></tr></thead>
            <tbody>{attori.map((a, i) => (<tr key={i}><td>{a.chi ?? '—'}</td><td className="num">{num(a.n)}</td></tr>))}</tbody></table></div>
          <p className="note">Tutte le scritture al database tracciate (change_log): include attori automatici (cron, webhook Qromo) e umani.</p></>
      );
      case 'd_ver': return (
        <><h3>Versioni — {num(migr ?? 0)} migrazioni DB + {EDGE_FUNCTIONS.length} edge function</h3>
          <div className="dscroll"><table className="dtable"><thead><tr><th>Edge function</th><th className="num">Versione</th></tr></thead>
            <tbody>{EDGE_FUNCTIONS.map((f) => (<tr key={f.slug}><td>{f.slug}</td><td className="num">v{f.v}</td></tr>))}</tbody></table></div>
          <p className="note">Le migrazioni sono contate dal vivo dal database. Le versioni delle edge function sono un riferimento aggiornato al rilascio (08-07-2026), non stanno nel database.</p></>
      );
      case 'd_health': return (
        <><h3>Salute sistema — {vivo ? `${num(ok.length)} ok · ${num(warn.length)} avvisi · ${num(bad.length)} da sistemare` : overallLabel}</h3>
          {health.fermo && <p className="note">Il check contabile (ce-guard) non gira dal {healthDay}{healthOra ? ` alle ${healthOra}` : ''}: le righe qui sotto sono di allora.</p>}
          <ul className="sal-dots">
            {healthSorted.map((r) => (<li key={r.k} style={sevDot(r.severity)}>{r.label}{r.n ? <strong> ({num(r.n)})</strong> : null}{delGiorno(r)}</li>))}
          </ul>
          <p className="note">Semaforo dal giro giornaliero di ce-guard (health_log).{healthDay ? ` Ultimo check ${healthDay}.` : ''}</p></>
      );
      case 'd_ce': return (
        <><h3>Riconciliazioni CE — {vivo ? `${num(ceBad)} da sistemare` : overallLabel}</h3>
          {health.fermo && <p className="note">Il check contabile (ce-guard) non gira dal {healthDay}{healthOra ? ` alle ${healthOra}` : ''}: le righe qui sotto sono di allora.</p>}
          <ul className="sal-dots">
            {ceRows.map((r) => (<li key={r.k} style={sevDot(r.severity)}>{r.label}{r.n ? <strong> ({num(r.n)})</strong> : null}{delGiorno(r)}</li>))}
          </ul>
          <p className="note">Voci del guardiano contabile ce-guard (giro giornaliero). Verde = a posto, rosso = da correggere.</p></>
      );
      default: return null;
    }
  };

  return (
    <div className="screen scr-salute">
      <AppBar title={<>Salute &amp; Movimenti</>} onBack={onBack} actions={<span className="badge">14 giorni</span>} />

      {/* Semaforo salute ecosistema (health_log dell'ultimo giro ce-guard): la card scura della schermata. Sul nero il testo
          e' bianco; verde, arancio e rosso solo come pallini e barra (3,4-3,7:1, bastano a un segno, non a un testo) */}
      <section className="card hero">
        <div className="sal-head">
          <span className="sal-dot" style={sevDot(overall)} />
          <h2>Salute ecosistema: {overallLabel}</h2>
          {healthDay && <span className="sal-check">check {healthDay}{healthOra ? `, ${healthOra}` : ''}</span>}
        </div>
        {/* Tema A (caso 44, Dan 07-12 "decidi tu"): il numero grande della card scura sono le voci da guardare,
            avvisi piu' da sistemare; solo con un giro di ce-guard letto, mai uno zero su un dato che manca */}
        {vivo && (
          <div className="sal-big"><span className="v">{warn.length + bad.length}</span><span className="l">{warn.length + bad.length === 1 ? 'voce da guardare' : 'voci da guardare'}</span></div>
        )}
        {vivo && <>
        <div className="ds-hbar">
          <div className="ok" style={{ flex: ok.length || 0.001 }} />
          <div className="warn" style={{ flex: warn.length || 0.001 }} />
          <div className="bad" style={{ flex: bad.length || 0.001 }} />
        </div>
        <div className="ds-hlegend">
          <span><i style={{ background: 'var(--positive)' }} />{ok.length} ok</span>
          <span><i style={{ background: 'var(--warning)' }} />{warn.length} avvisi</span>
          <span><i style={{ background: 'var(--negative)' }} />{bad.length} da sistemare</span>
          {nonAggiornate.length > 0 && <span><i style={{ background: 'var(--ink-faint)' }} />{nonAggiornate.length} non aggiornate oggi</span>}
        </div>
        </>}
        {alerts.length > 0 && (
          <ul className="sal-dots sal-alerts">
            {alerts.map((r) => (
              <li key={r.k} style={sevDot(r.severity)}>{r.label}{r.n ? <strong> ({num(r.n)})</strong> : null}{delGiorno(r)}</li>
            ))}
          </ul>
        )}
        {health.fermo && <p className="note sal-fermo">Il check contabile (ce-guard) non gira dal {healthDay}{healthOra ? ` alle ${healthOra}` : ''}: le righe qui sopra sono dell’ultimo giro, non di adesso.</p>}
        {health.errore ? <p className="note sal-fermo">Non riesco a leggere il check: {health.errore}</p>
          : !health.day && <p className="note">Nessun dato health_log disponibile.</p>}
      </section>

      {/* Freschezza delle fonti (audit 06-09): un numero vale quanto la data del suo ultimo aggiornamento */}
      {fresh && <FreschezzaCard f={fresh} />}

      {/* Voci cliccabili "da sistemare": portano dritto alla schermata giusta (§4.8) */}
      {go && (() => {
        const todos = [
          speseReview > 0 && { n: speseReview, label: 'spese da verificare', icon: 'euro', tint: ['--warning-tint', '--warning-700'] as const, act: () => go('registra', 'spesa') },
          m.soldout > 0 && { n: m.soldout, label: 'SKU pubblicati ma esauriti', icon: 'box', tint: ['--negative-tint', '--negative-700'] as const, act: () => go('magazzino') },
          d.ben_todo > 0 && { n: d.ben_todo, label: 'prodotti da completare', icon: 'tag', tint: ['--interactive-tint', '--interactive-700'] as const, act: () => go('registra', 'pulizia') },
        ].filter(Boolean) as { n: number; label: string; icon: string; tint: readonly [string, string]; act: () => void }[];
        if (!todos.length) return null;
        return (
          <>
            <div className="ds-seclb" style={{ marginTop: 6 }}>Da sistemare <span className="c">{todos.length}</span></div>
            {todos.map((t, i) => (
              <button key={i} type="button" className="ds-todo" onClick={t.act}>
                <span className="ic" style={{ background: `var(${t.tint[0]})`, color: `var(${t.tint[1]})` }}><Icon name={t.icon} size={18} /></span>
                <span className="tt">{t.label}</span>
                <span className="tn" style={{ color: `var(${t.tint[1]})` }}>{t.n}</span>
                <span className="chev"><Icon name="chevron" size={16} /></span>
              </button>
            ))}
          </>
        );
      })()}

      {/* Movimenti per persona (Ginevra / Benedetta / Dan): KPI cliccabili con drill-down */}
      <section className="card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
          <h2 style={{ margin: 0 }}>Movimenti per persona &middot; 14gg</h2>
          <div className="seg wrap" style={{ marginLeft: 'auto' }}>
            {PERSONE.map((p) => (
              <button key={p} className={persona === p ? 'on' : ''} onClick={() => { setPersona(p); setOpen(null); }} type="button">{p}</button>
            ))}
          </div>
        </div>
        <p className="note" style={{ marginTop: 0, marginBottom: 12 }}>{ROLE[persona]}</p>

        <div className="kpis">
          {persona === 'Ginevra' && <>
            <DKpi id="g_ord" open={open} setOpen={setOpen} value={num(d.gin_ordini14)} label="Ordini aggiunti" cur={d.gin_ordini14} prev={d.gin_ordini28} sub="vs 14gg prec." tone="accent" />
            <DKpi id="g_ev" open={open} setOpen={setOpen} value={num(sped14?.n14 ?? 0)} label="Ordini spediti" cur={sped14?.n14 ?? 0} prev={sped14?.n28 ?? 0} sub="TWS, vs prec." tone="accent" />
            <DKpi id="g_ap" open={open} setOpen={setOpen} value={num(aperti)} label="Aperti da evadere" sub="recenti (30gg)" tone="accent" />
            <DKpi id="g_aov" open={open} setOpen={setOpen} value={d.gin_aov14 != null ? eur(d.gin_aov14) : '—'} label="Scontrino medio" sub="AOV online" tone="accent" />
            <DKpi id="g_ecc" open={open} setOpen={setOpen} value={num(sped.length)} label="Spedizioni in eccezione" sub="da chiamare" tone={sped.length > 0 ? 'red' : 'green'} />
            <DKpi id="g_tempo" open={open} setOpen={setOpen} value={evCur && evCur.giorni_medi != null ? `${evCur.giorni_medi} gg` : '—'} label="Tempo di spedizione" sub="giorni medi, mese in corso" tone="accent" />
          </>}
          {persona === 'Benedetta' && <>
            <DKpi id="b_pul" open={open} setOpen={setOpen} value={num(d.ben_puliti14)} label="Nomi ripuliti" sub="pulizia catalogo" tone="accent" />
            <DKpi id="b_resi" open={open} setOpen={setOpen} value={num(d.ben_resi14)} label="Resi / cambi" sub="ultimi 14gg" tone="accent" />
            <DKpi id="b_spese" open={open} setOpen={setOpen} value={num(d.ben_spese14)} label="Spese confermate" sub="azioni umane" tone="accent" />
            <DKpi id="b_todo" open={open} setOpen={setOpen} value={num(d.ben_todo)} label="Prodotti da completare" sub="coda pulizia" tone={d.ben_todo > 0 ? 'red' : 'green'} />
          </>}
          {persona === 'Dan' && <>
            <DKpi id="d_log" open={open} setOpen={setOpen} value={num(d.dan_log14)} label="Log totali" sub={`${num(d.dan_attori14)} attori`} tone="accent" />
            <DKpi id="d_ver" open={open} setOpen={setOpen} value={<>{num(migr ?? 0)}<span style={{ fontSize: 14 }}> +{EDGE_FUNCTIONS.length}</span></>} label="Versioni rilasciate" sub="migrazioni + edge fn" tone="accent" />
            <DKpi id="d_health" open={open} setOpen={setOpen} value={vivo ? `${num(ok.length)}/${num(warn.length)}/${num(bad.length)}` : '?'} label="Salute sistema" sub="ok / avvisi / rossi" tone="accent" />
            <DKpi id="d_ce" open={open} setOpen={setOpen} value={vivo ? num(ceBad) : '?'} label="Riconciliazioni CE" sub={vivo ? 'da sistemare' : overallLabel} tone={!vivo ? 'accent' : ceBad > 0 ? 'red' : 'green'} />
          </>}
        </div>
        {open && <div className="drill">{drill()}</div>}
      </section>

      {/* Polso vendite (online + offline combinati), 14gg vs 14 precedenti */}
      <section className="card">
        <h2>Polso vendite &middot; 14gg vs 14 precedenti</h2>
        <div className="kpis">
          <Stat label="Fatturato netto" value={eur(m.netto14)} cur={m.netto14} prev={m.netto28} sub="IVA esclusa" tone="accent" />
          <Stat label="Fatturato lordo" value={eur(m.lordo14)} cur={m.lordo14} prev={m.lordo28} sub="IVA incl." tone="accent" />
          <Stat label="Pezzi venduti" value={num(m.pezzi14)} cur={m.pezzi14} prev={m.pezzi28} sub={`${num(m.on_pezzi14)} online / ${num(m.off_pezzi14)} negozio`} tone="accent" />
          {/* AOV = gin_aov14 (lordo online / ordini online). aov_lordo14 mescolava il lordo di TUTTI i canali
              con i soli ordini Shopify: sulla stessa pagina c'erano due scontrini medi diversi (audit 06-09). */}
          <Stat label="Ordini online" value={num(m.ordini14)} cur={m.ordini14} prev={m.ordini28} sub={d.gin_aov14 != null ? `AOV online ${eur(d.gin_aov14)}` : undefined} tone="accent" />
        </div>
        <div className="bar" style={{ marginTop: 6 }}>
          <div className="seg on" style={{ flex: m.on_lordo14 }} />
          <div className="seg of" style={{ flex: m.off_lordo14 || 0.0001 }} />
        </div>
        <div className="barleg">
          <span><i className="dot on" />Online {Math.round(m.on_lordo14 / totCh * 100)}% &middot; {eur(m.on_lordo14)}</span>
          <span><i className="dot of" />Negozio {Math.round(m.off_lordo14 / totCh * 100)}% &middot; {eur(m.off_lordo14)}</span>
        </div>
        <p className="note">Netto = Lordo / 1,22. Vendite online (Shopify) e offline (Qromo) combinate. Delta rispetto ai 14 giorni precedenti.</p>
      </section>

      {/* Movimenti operativi */}
      <section className="card">
        <h2>Movimenti operativi</h2>
        {/* conteggi senza dettaglio: righe col numero a destra invece di tessere */}
        <div className="kpis sal-list">
          <Stat label="Nuovi ordini fornitori" value={num(m.sup_new14)} sub="ultimi 14gg" tone="accent" />
          <Stat label="Arrivi registrati" value={num(m.sup_arr14)} sub="ultimi 14gg" tone="accent" />
          <Stat label="Ordini aperti" value={num(m.sup_open)} sub="in attesa di arrivo" tone="accent" />
          <Stat label="Resi" value={num(m.ret14)} cur={m.ret14} prev={m.ret28} goodUp={false} sub="ultimi 14gg" tone="accent" />
        </div>
      </section>

      {/* Catalogo Shopify + flag operativi */}
      <section className="card">
        <h2>Catalogo Shopify</h2>
        <div className="kpis sal-list">
          <Stat label="Prodotti live" value={num(m.live)} sub="ACTIVE" tone="accent" />
          <Stat label="Bozze" value={num(m.draft)} sub="draft" tone="accent" />
          <Stat label="Esauriti ma pubblicati" value={num(m.soldout)} sub="live a 0" tone={m.soldout > 0 ? 'red' : 'green'} />
        </div>
        {flags && (
          <div className="pillrow">
            <Flag on={flags.write} label="Scrittura Shopify" />
            <Flag on={flags.autopush} label="Autopush stock" />
            <Flag on={flags.hold_raises} label="Blocca rialzi" neutral />
            <span className="ds-pill sal-flag">Buffer esposizione: {flags.expose_buffer}</span>
          </div>
        )}
      </section>

      {/* Spedizioni & offline: proxy informativi (nessuna API corriere) */}
      <section className="card">
        <h2>Spedizioni &amp; offline</h2>
        <div className="list">
          <div className="row">
            <div><div className="rt">Ordini online da evadere</div><div className="rs">recenti (ultimi 30gg) non ancora spediti &middot; informativo</div></div>
            <div className="giac">{num(extra?.unfulfilledRecent ?? 0)}</div>
          </div>
          <div className="row">
            <div><div className="rt">Ultima vendita in negozio (Qromo)</div><div className="rs">le vendite offline sono saltuarie: normale qualche giorno a zero</div></div>
            {/* la data su una riga, i giorni sotto in grigio (prima "14 ott (1g fa)" andava a capo) */}
            <div className="giac sal-val">{extra?.lastQromo ? <>{new Date(extra.lastQromo).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' })}{qromoDays != null && <div className="rs">{qromoDays}g fa</div>}</> : '—'}</div>
          </div>
        </div>
        <p className="note">Il corriere TWS non ha API: la freschezza delle liste LDV la controlla il digest Cowork via email. Qui sopra sono indicatori informativi, non allarmi.</p>
      </section>

      {/* Attività recente: feed "chi ha fatto cosa quando" dal change_log (§6) */}
      <ActivityFeed pin={pin} />
    </div>
  );
}

function ageOf(iso: string | null): { txt: string; h: number } {
  if (!iso) return { txt: 'mai', h: Infinity };
  const s = String(iso);
  const t = new Date(s.length === 10 ? s + 'T12:00:00' : s).getTime();
  const h = (Date.now() - t) / 3600000;
  const txt = h < 1 ? `${Math.max(0, Math.round(h * 60))} min fa` : h < 48 ? `${Math.round(h)} h fa` : `${Math.round(h / 24)} gg fa`;
  return { txt, h };
}

/* Freschezza delle fonti: ultimo timestamp di ogni fonte con soglia. Rosso = ferma oltre l'atteso.
   Nata dall'audit 06-09: la card Meta mostrava giugno come "oggi" e nessuno lo vedeva. */
function FreschezzaCard({ f }: { f: Freschezza }) {
  // iso undefined = colonna non ancora nella vista (migrazione non applicata): 'n/d', grigio. storica = serie ferma per
  // scelta: l'eta' si vede, grigia e senza stato, perche' non c'e' un aggiornamento atteso
  const rows: { label: string; iso: string | null | undefined; okH: number; warnH: number; nota?: string; storica?: boolean }[] = [
    { label: 'Ordini Shopify (ultimo ordine)', iso: f.ultimo_ordine_shopify, okH: 48, warnH: 96 },
    // synced_at avanza solo quando un ordine arriva o cambia: e' "ultimo aggiornamento", non "ultimo giro"
    { label: 'Ordini Shopify (ultimo aggiornamento ricevuto)', iso: f.ultimo_sync_ordini, okH: 24, warnH: 72, nota: 'avanza quando arriva o cambia un ordine' },
    { label: 'Stock Shopify (sync)', iso: f.ultimo_sync_stock, okH: 2, warnH: 6 },
    { label: 'Vendite negozio (Qromo)', iso: f.ultima_vendita_qromo, okH: 24 * 10, warnH: 24 * 21, nota: 'saltuarie: qualche giorno a zero e’ normale' },
    // dal 28-10 (migr 0175) il giorno di meta_ads_creative_daily; meta_ads_daily (livello campagna) e' ferma al 01-07
    { label: 'Meta Ads (ultimo giorno di dati)', iso: f.meta_ads_creative_ultimo_giorno, okH: 48, warnH: 24 * 7, nota: "alimenta la card Creativita' da cambiare del Cruscotto (ads-sync, ogni mattina)" },
    // dal 28-10 (migr 0176) v_ads_mensile legge ads-sync per ogni giorno che ha: di questa serie restano solo i giorni senza
    { label: "Meta Ads, vecchia serie a livello campagna (ferma al 01-07: in v_ads_mensile solo i giorni che ads-sync non ha)", iso: f.meta_ads_ultimo_giorno, okH: 48, warnH: 24 * 7, storica: true },
    // updated_at cambia solo se uno stato TWS cambia: un giro "232 invariati" non lo muove
    { label: 'Spedizioni TWS (ultimo cambio di stato)', iso: f.ultimo_batch_spedizioni, okH: 48, warnH: 96, nota: 'giro giornaliero: la data avanza solo se uno stato cambia' },
    { label: 'Guardiano contabile (health)', iso: f.ultimo_health, okH: 30, warnH: 72 },
    { label: 'Spese (ultima pagata caricata)', iso: f.ultima_spesa_pagata, okH: 24 * 35, warnH: 24 * 60, nota: 'si caricano a mese chiuso' },
    { label: 'Arrivi fornitore (ultimo)', iso: f.ultimo_arrivo, okH: 24 * 30, warnH: 24 * 60 },
  ];
  return (
    <section className="card">
      <h2>Freschezza delle fonti</h2>
      <p className="note" style={{ marginTop: 0 }}>Prima di fidarti di un numero guarda quando la sua fonte si e' aggiornata. Rosso = ferma oltre l'atteso, ocra = in ritardo (lo dice anche il testo).</p>
      <div className="list">
        {rows.map((r) => {
          const nd = r.iso === undefined, neutra = nd || !!r.storica;
          const a = nd ? { txt: 'n/d', h: 0 } : ageOf(r.iso ?? null);
          const col = neutra ? 'var(--ink-muted)' : a.h <= r.okH ? 'var(--positive-700)' : a.h <= r.warnH ? 'var(--warning-700)' : 'var(--negative-700)';
          return (
            <div className="row" key={r.label}>
              <div><div className="rt">{r.label}</div><div className="rs">{r.iso ? String(r.iso).slice(0, 16).replace('T', ' ') : '—'}{r.nota ? ` · ${r.nota}` : ''}</div></div>
              {/* l'eta' su una riga, lo stato ("ferma", "in ritardo") sotto, nello stesso colore dell'esito */}
              <div className="giac sal-val" style={{ color: col }}>{a.txt}{neutra ? null : a.h > r.warnH ? <div className="sal-state">ferma</div> : a.h > r.okH ? <div className="sal-state">in ritardo</div> : null}</div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

// lo stato a parole ("acceso", "spento", come in Premia), non solo col colore; "Blocca rialzi" resta neutro
function Flag({ on, label, neutral = false }: { on: boolean; label: string; neutral?: boolean }) {
  return <span className={`ds-pill ${neutral ? 'sal-flag' : on ? 'pos' : 'neg'}`}>{label}: {on ? 'acceso' : 'spento'}</span>;
}
