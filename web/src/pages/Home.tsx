import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';
import { PERSONA, PersonaPicker, personaName, ALL_ACTIONS, FINANCE_TABS } from '../lib/people';
import type { Tab, Tile } from '../lib/people';
import { nowMonth, nowYear, meseNome, finestraMtd } from '../lib/helpers';
import { fetchNettoMtd } from '../lib/api';
import Icon from '../components/Icon';
import HealthBanner from '../components/HealthBanner';
import StockFermo from '../components/StockFermo';
import { VERSIONE_MIA } from '../lib/version';
import '../styles/screens/home.css';

const eur = (n: number) => new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(n || 0);

// tema A "Contrasto" (21-10): tessere neutre, solo la prima azione rapida nel colore d'accento
const tileTint = (kind: 'q' | 'm', i: number): [string, string] => (kind === 'q' && i === 0 ? ['--interactive', '--surface'] : ['--surface-alt', '--ink']);
const keyOf = (t: Tile) => `${t.tab}:${t.param ?? ''}`;
// azioni "di gestione" (mockup: Prodotti, Reso, B2B, Salute...) per il tier centrale
const GEST = new Set(['registra:catalogo', 'registra:product', 'registra:reso', 'registra:b2b', 'salute:', 'registra:pubblica']);
// Notifiche native (17-10): voce per tutte le persona, solo a flag push_enabled acceso. Sta fra le azioni e non fra le
// tile delle persona: si usa una volta per telefono, e se l'iscrizione si perde ci riporta l'avviso di PushKeeper. Non
// e' in GEST, quindi cade in "Altro", e "Cerca un'azione" la trova.
const NOTIFICHE: Tile = { icon: 'pulse', label: 'Notifiche sul telefono', tab: 'notifiche' };

function sparkPoints(vals: number[], w = 150, h = 26): string {
  if (vals.length < 2) return `0,${h} ${w},${h}`;
  const min = Math.min(...vals), max = Math.max(...vals), span = max - min || 1;
  return vals.map((v, i) => `${(i / (vals.length - 1) * w).toFixed(1)},${(h - 3 - ((v - min) / span) * (h - 6)).toFixed(1)}`).join(' ');
}

export default function Home({ chi, setChi, go, matEnabled = false, vilEnabled = false, pushEnabled = false, behEnabled = false }: { chi: string; setChi: (c: string) => void; go: (t: Tab, p?: string) => void; matEnabled?: boolean; vilEnabled?: boolean; pushEnabled?: boolean; behEnabled?: boolean }) {
  const cfg = PERSONA[chi] ?? PERSONA.Ale;
  const [badges, setBadges] = useState({ arrivi: 0, todo: 0 });
  const [fin, setFin] = useState<{ netto: number; deltaPct: number | null; giorno: number | null; mc2: number; spark: number[] } | null>(null);
  const [q, setQ] = useState('');
  const [showAll, setShowAll] = useState(() => localStorage.getItem('amimi_allact') !== '0');
  const toggleAll = () => setShowAll((v) => { localStorage.setItem('amimi_allact', v ? '0' : '1'); return !v; });

  useEffect(() => {
    (async () => {
      const [ord, todo] = await Promise.all([
        supabase.from('v_ordini_arrivo').select('completo'),
        supabase.from('v_products_todo').select('codice,bucket'),
      ]);
      setBadges({
        arrivi: (ord.data ?? []).filter((r: { completo: boolean }) => !r.completo).length,
        todo: (todo.data ?? []).filter((r: { bucket: string }) => r.bucket !== 'pulizia').length,
      });
      if (cfg.finance) {
        const [ce, mtd] = await Promise.all([
          // stesso perimetro di default del Cruscotto e del CE dettagliato: Totale (richiesta owner 13-10)
          supabase.from('v_ce_totale').select('month,omni_netto,mc2').eq('year', nowYear()),
          fetchNettoMtd('totale').catch(() => null),
        ]);
        const rows = ((ce.data ?? []) as { month: number; omni_netto: number; mc2: number }[]).sort((a, b) => a.month - b.month);
        const m = nowMonth();
        const cur = rows.find((r) => r.month === m);
        const netto = cur ? Number(cur.omni_netto) : 0;
        const closed = rows.filter((r) => r.month < m).reduce((s, r) => s + Number(r.mc2), 0);
        // Delta a PARI GIORNI (audit 06-09): i primi N giorni del mese contro i primi N del precedente.
        // Prima confrontava il mese parziale col mese pieno: il 05-09 diceva "-71% vs agosto".
        setFin({
          netto,
          deltaPct: mtd && mtd.prev > 0 ? Math.round((mtd.cur - mtd.prev) / mtd.prev * 100) : null,
          giorno: mtd?.day ?? null,
          mc2: closed,
          spark: rows.filter((r) => r.month <= m).map((r) => Number(r.omni_netto)),
        });
      }
    })();
  }, [chi, cfg.finance]);

  const badge = (b?: 'arrivi' | 'todo') => (b === 'arrivi' ? badges.arrivi : b === 'todo' ? badges.todo : 0);

  const { quick, gestione, altro } = useMemo(() => {
    // Materie prime (modulo mat_*), Villaggio e Comportamento (modulo beh_*): la tile esiste solo a flag acceso
    const acceso = (t: Tile) => (matEnabled || t.tab !== 'materiali') && (vilEnabled || t.tab !== 'villaggio') && (behEnabled || t.tab !== 'comportamento');
    const tiles = cfg.tiles.filter(acceso);
    const actions = [...ALL_ACTIONS.filter(acceso), ...(pushEnabled ? [NOTIFICHE] : [])];
    const quick = tiles.slice(0, 4);
    const qk = new Set(quick.map(keyOf));
    const gest: Tile[] = [];
    const seen = new Set(qk);
    for (const t of [...tiles.slice(4), ...actions.filter((a) => GEST.has(keyOf(a)))]) {
      const k = keyOf(t);
      if (seen.has(k)) continue;
      if (FINANCE_TABS.has(t.tab) && !cfg.finance) continue;
      seen.add(k); gest.push(t);
    }
    const altro = actions.filter((t) => !seen.has(keyOf(t)) && (!FINANCE_TABS.has(t.tab) || cfg.finance));
    return { quick, gestione: gest, altro };
  }, [cfg, matEnabled, vilEnabled, pushEnabled, behEnabled]);

  const query = q.trim().toLowerCase();
  const matches = useMemo(() => {
    if (!query) return [];
    const all = [...quick, ...gestione, ...altro];
    const seen = new Set<string>();
    return all.filter((t) => {
      const k = keyOf(t);
      if (seen.has(k) || !t.label.toLowerCase().includes(query)) return false;
      seen.add(k); return true;
    });
  }, [query, quick, gestione, altro]);

  const tile = (t: Tile, i: number, kind: 'q' | 'm') => {
    const [bg, fg] = tileTint(kind, i);
    const b = badge(t.badge);
    return (
      <button key={kind + i} className={kind === 'q' ? 'ds-qbtn' : 'ds-mcard'} type="button" onClick={() => go(t.tab, t.param)}>
        {t.badge && b > 0 ? <span className="ds-bdg">{b}</span> : null}
        <span className={kind === 'q' ? 'qi' : 'mi'} style={{ background: `var(${bg})`, color: `var(${fg})` }}><Icon name={t.icon} /></span>
        <span className={kind === 'q' ? 'ql' : 'ml'}>{t.label}</span>
      </button>
    );
  };

  return (
    <div className="screen scr-home">
      <div className="hello">
        <h1>Ciao, {personaName(chi)} 👋</h1>
        <div className="sub">Cosa vuoi fare?</div>
      </div>
      <div style={{ marginBottom: 14 }}><PersonaPicker chi={chi} setChi={setChi} /></div>

      <div className="ds-search">
        <Icon name="search" size={19} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cerca un'azione…" aria-label="Cerca azione" />
        {q ? <button type="button" onClick={() => setQ('')} className="ds-search-x" aria-label="Pulisci"><Icon name="close" size={14} /></button> : null}
      </div>

      {query ? (
        <div className="ds-manage">
          {matches.length ? matches.map((t, i) => tile(t, i, 'm')) : <div className="muted nessuna">Nessuna azione trovata.</div>}
        </div>
      ) : (
        <>
          {cfg.finance && fin && (
            <button className="ds-hero" onClick={() => go('cruscotto')} type="button">
              <div className="l">Netto {meseNome(nowMonth())}</div>
              <div className="big">{eur(fin.netto)}</div>
              {fin.deltaPct !== null && (
                <div className="delta">
                  <span className={'chip ' + (fin.deltaPct >= 0 ? 'up' : 'down')}>{fin.deltaPct >= 0 ? '+' : ''}{fin.deltaPct}%</span>{' '}
                  <span className="vs">vs primi {fin.giorno} gg di {meseNome(finestraMtd().prev.month)}</span>
                </div>
              )}
              {fin.spark.length > 1 && (
                <svg className="spark" width="150" height="26" viewBox="0 0 150 26" preserveAspectRatio="none" aria-hidden="true">
                  <polyline fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" points={sparkPoints(fin.spark)} />
                </svg>
              )}
              <div className="sec">
                <div className="l">Utile (mesi chiusi)</div>
                <div className="big">{eur(fin.mc2)}</div>
              </div>
              <span className="go">Cruscotto<Icon name="chevron" size={16} /></span>
            </button>
          )}

          {/* migr 0190 (09-11): per TUTTO il team, non solo per chi ha le finanze; sparisce quando non c'e' niente di fermo */}
          <StockFermo />

          <div className="ds-seclb">Azioni rapide <span className="c">{quick.length}</span></div>
          <div className="ds-quick">{quick.map((t, i) => tile(t, i, 'q'))}</div>

          {gestione.length > 0 && (
            <>
              <div className="ds-seclb">Gestione</div>
              <div className="ds-manage">{gestione.map((t, i) => tile(t, i, 'm'))}</div>
            </>
          )}

          {altro.length > 0 && (
            <section style={{ marginTop: 6 }}>
              <button type="button" className="ds-more" onClick={toggleAll}>
                <span>Altro <span style={{ opacity: .7 }}>({altro.length})</span></span>
                <b>{showAll ? 'Nascondi ▲' : 'Vedi tutte ›'}</b>
              </button>
              {showAll && <div className="ds-manage" style={{ marginTop: 11 }}>{altro.map((t, i) => tile(t, i, 'm'))}</div>}
            </section>
          )}
        </>
      )}

      {cfg.finance && <HealthBanner />}
      {/* Versione in chiaro: serve a poter chiedere "che versione vedi?" quando qualcosa non torna.
          Il 02-08 un difetto gia' corretto e' stato quasi consegnato come "non risolto" perche' la
          scheda girava su un bundle vecchio e niente lo diceva. */}
      <div className="ds-versione">versione {VERSIONE_MIA}</div>
    </div>
  );
}
