import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { csClient, EMAIL_TEAM_TESTO } from '../lib/csClient';
import { fetchPremiaDashboard } from '../lib/premiaApi';
import type { PremiaDash, HealthItem, KpiDay } from '../lib/premiaApi';
import PremiaUgc from './PremiaUgc';
import AppBar from '../components/AppBar';
import '../styles/screens/premia.css';

// Pagina "Premia" (sola lettura, migr 0146): salute del programma fedelta', uso dell'Area Membri, premio AMICA12,
// membri, effetto sulle vendite e (Fase 2) il funnel dei tap. Una sola RPC con il login @amimi.it; nessun dato
// personale: la RPC restituisce solo conteggi e somme.
// soloModerazione (03-11, #recensioni): lo stesso login e la sola coda "Recensioni e foto", senza la dashboard. E' la
// scheda di Ginni, che modera (decisione di Dan del 03-11): la tab Premia resta fra quelle finanza.

const num = (n: number) => new Intl.NumberFormat('it-IT').format(n || 0);
const eur = (n: number) => new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(n || 0);
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) + '%' : '—');
const fmtDay = (d: string | null) => (d ? new Date(d + 'T00:00:00').toLocaleDateString('it-IT', { day: '2-digit', month: 'short' }) : '—');
// esito di una voce di salute: classe del pallino della riga e della pillola del titolo (premia.css)
const SEV_CLS: Record<string, string> = { error: 'neg', bad: 'neg', warn: 'warn', ok: 'pos' };
const sevRank = (s: string) => (s === 'bad' || s === 'error' ? 0 : s === 'warn' ? 1 : 2);

// Cosa fare quando una voce non e' verde (sezioni di amimi-app/docs/LOYALTY_RUNBOOK.md)
const HINT: Record<string, string> = {
  loyalty_ledger: 'Saldi e storico punti non tornano. Non accendere nulla e avvisa Code (runbook §8).',
  loyalty_pool: 'Codici AMICA12 in esaurimento: va ricaricato il pool (runbook §4).',
  loyalty_pending: 'Ci sono riscatti senza codice, di solito per pool vuoto (runbook §7).',
  loyalty_orders_fresh: 'Il giro che accredita i punti degli acquisti non gira da 48 ore (runbook §5).',
  loyalty_orders: 'L’ultimo giro accrediti ha dato errore: leggere il messaggio (runbook §5).',
  loyalty_birthday: 'Il giro compleanni non e’ finito: riparte da solo domani; se resta cosi’ avvisa Code (runbook §12).',
  loyalty_bonus_second: 'Il giro bonus seconda borsa non e’ finito: riparte da solo domani; se resta cosi’ avvisa Code (runbook §12).',
};
const NOME: Record<string, string> = {
  loyalty_ledger: 'Saldi punti', loyalty_pool: 'Codici AMICA12', loyalty_pending: 'Riscatti in attesa', loyalty_orders_fresh: 'Giro accrediti',
  loyalty_orders: 'Ultimo giro accrediti', loyalty_birthday: 'Compleanni', loyalty_bonus_second: 'Bonus seconda borsa',
  loyalty_activity: 'Attivita’ di ieri', loyalty_backfill: 'Retroattivo',
};
const FLAG_NOME: [string, string][] = [
  ['loyalty_redeem_enabled', 'Riscatto'], ['loyalty_purchase_enabled', 'Punti sugli acquisti'], ['loyalty_profile_enabled', 'Profilo e compleanno'],
  ['loyalty_bonus_second_enabled', 'Bonus seconda borsa'], ['loyalty_track_enabled', 'Tracciamento tap'],
];   // i livelli sono usciti dalla pagina l'11-10 (call del 09-10): il flag loyalty_tier_lifetime_enabled resta a DB, spento
const ELEMENTO: Record<string, string> = {
  redeem_ready: 'Card premio (sbloccabile)', redeem_locked: 'Card premio (punti non bastano)', redeem_pending: 'Card premio (codice in arrivo)',
  profilo: 'Card profilo', mimi: 'Mimi', guardaroba: 'Guardaroba', bonus2: 'Riga seconda borsa', bday: 'Banner compleanno',
  redeem: 'Tap Riscatta', copy_code: 'Tap Copia codice', coccola: 'Tap Coccola', gioco: 'Tap Gioca', nanna: 'Tap Nanna', wear: 'Tap Indossa', profile_save: 'Tap Salva profilo',
  // pagina nuova (11-10): la card dei punti col percorso resta sotto redeem_*, cosi' l'imbuto non cambia
  codici: 'I tuoi codici', regole: 'Come prendi i punti', evento: 'Avviso evento (QR)', codici_tutti: 'Tap Mostra tutti i codici', shop: 'Tap Guarda le novita’',
  // 12-10: Mimi' che cambia frase, recensioni e foto (migr 0153)
  ugc: 'Racconta la tua borsa', ugc_open: 'Tap Apri recensione o look', ugc_send: 'Tap Invia recensione o look',
};

function Kpi({ v, k, sub, tone }: { v: ReactNode; k: string; sub?: ReactNode; tone?: 'green' | 'red' | 'rose' | 'accent' }) {
  return <div className={'kpi' + (tone ? ' ' + tone : '')}><div className="v">{v}</div><div className="k">{k}</div>{sub ? <div className="ksub">{sub}</div> : null}</div>;
}

// barre giornaliere: visite (clienti distinti) e riscatti sovrapposti
function Barre({ rows }: { rows: KpiDay[] }) {
  if (!rows.length) return <p className="note">Nessun dato nel periodo.</p>;
  const max = Math.max(1, ...rows.map((r) => r.visite_clienti));
  const W = 100 / rows.length;
  return (
    <div>
      <svg viewBox="0 0 100 40" preserveAspectRatio="none" style={{ width: '100%', height: 90, display: 'block' }} role="img" aria-label="Visite e riscatti per giorno">
        {rows.map((r, i) => {
          const h = (r.visite_clienti / max) * 38; const hr = (Math.min(r.riscatti, r.visite_clienti || r.riscatti) / max) * 38;
          return (<g key={r.day}>
            <rect className="pre-bar" x={i * W + W * 0.15} y={40 - h} width={W * 0.7} height={h}><title>{fmtDay(r.day)}: {r.visite_clienti} clienti in pagina, {r.riscatti} riscatti</title></rect>
            {r.riscatti > 0 && <rect className="pre-bar on" x={i * W + W * 0.15} y={40 - hr} width={W * 0.7} height={hr} />}
          </g>);
        })}
      </svg>
      <div className="pre-axis"><span>{fmtDay(rows[0].day)}</span><span>max {num(max)} clienti/giorno</span><span>{fmtDay(rows[rows.length - 1].day)}</span></div>
      <p className="note" style={{ marginTop: 4 }}>Barra grigia = clienti che hanno aperto l&#8217;Area Membri quel giorno; parte bordeaux = riscatti.</p>
    </div>
  );
}

function Funnel({ steps }: { steps: [string, number][] }) {
  const top = Math.max(1, steps[0][1]);
  return (
    <div>
      {steps.map(([label, v], i) => (
        <div key={label} className="pre-fstep">
          {/* popolazioni diverse (aperture = tutte, passaggi tracciati = solo chi e' tracciato): oltre il 100% la percentuale non ha senso */}
          <div className="pre-flab"><span>{label}</span><strong>{num(v)}{i > 0 && v <= steps[i - 1][1] ? <span className="pre-fpct"> · {pct(v, steps[i - 1][1])}</span> : null}</strong></div>
          <div className="pre-ftrack"><div className={'pre-ffill' + (i === steps.length - 1 ? ' last' : '')} style={{ width: Math.min(100, (v / top) * 100) + '%' }} /></div>
        </div>
      ))}
    </div>
  );
}

export default function Premia({ onBack, soloModerazione = false }: { onBack: () => void; soloModerazione?: boolean }) {
  const [session, setSession] = useState<'loading' | 'in' | 'out'>('loading');
  const [email, setEmail] = useState(''); const [pwd, setPwd] = useState(''); const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [days, setDays] = useState(30);
  const [d, setD] = useState<PremiaDash | null>(null);

  useEffect(() => {
    csClient.auth.getSession().then(({ data }) => setSession(data.session ? 'in' : 'out'));
    const { data: sub } = csClient.auth.onAuthStateChange((_e, s) => setSession(s ? 'in' : 'out'));
    return () => sub.subscription.unsubscribe();
  }, []);
  useEffect(() => {
    if (session !== 'in' || soloModerazione) return;
    // cambio periodo rapido: una risposta vecchia non sovrascrive quella nuova
    let vivo = true;
    setErr(''); setD(null);
    fetchPremiaDashboard(days).then((x) => { if (vivo) setD(x); }).catch((e: Error) => { if (vivo) setErr(e.message); });
    return () => { vivo = false; };
  }, [session, days, soloModerazione]);

  const doLogin = async () => {
    setBusy(true); setErr('');
    const { error } = await csClient.auth.signInWithPassword({ email: email.trim(), password: pwd });
    setBusy(false);
    if (error) setErr('Accesso non riuscito. Controlla email e password.'); else setPwd('');
  };
  const doGoogle = async () => {
    setBusy(true); setErr('');
    // redirectTo SENZA hash: Supabase appende la sessione come fragment (#access_token=...), un hash nostro lo romperebbe
    const { error } = await csClient.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: window.location.origin + import.meta.env.BASE_URL, queryParams: { prompt: 'select_account' } } });
    if (error) { setBusy(false); setErr('Google non attivo: accedi con email e password.'); }
  };

  const header = <AppBar title={soloModerazione ? 'Recensioni e foto' : 'Premia'} onBack={onBack} backLabel="Home" />;

  if (session === 'loading') return <div className="screen scr-premia">{header}<p className="muted center">Controllo l&#8217;accesso&#8230;</p></div>;
  if (session === 'out') return (
    <div className="screen scr-premia">
      {header}
      <div className="cs-login">
        <div className="cs-logo">amimi<span>&#8217; premia</span></div>
        <div className="cs-lt">Come sta andando il programma fedelta&#8217;: accedi con il tuo account Amimi&#8217;</div>
        <button className="ds-btn secondary full" onClick={doGoogle} disabled={busy} type="button">Accedi con Google</button>
        <div className="cs-or">oppure con email</div>
        <div className="cs-fld"><label>Email ({EMAIL_TEAM_TESTO})</label>
          <input type="email" autoCapitalize="none" autoCorrect="off" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="info@amimi.it" /></div>
        <div className="cs-fld"><label>Password</label>
          <input type="password" value={pwd} onChange={(e) => setPwd(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') doLogin(); }} /></div>
        {err && <div className="err">{err}</div>}
        <button className="ds-btn primary full" onClick={doLogin} disabled={busy} type="button">{busy ? 'Accesso…' : 'Entra'}</button>
        <div className="cs-note">Stesso login dell&#8217;Assistenza: vale qualsiasi casella {EMAIL_TEAM_TESTO}, si fa una volta per dispositivo.</div>
      </div>
    </div>
  );

  if (soloModerazione) return <div className="screen scr-premia">{header}<PremiaUgc /></div>;

  const periodo = (
    <div className="seg" style={{ marginBottom: 12 }}>
      {[7, 30, 90].map((n) => <button key={n} type="button" className={days === n ? 'on' : ''} onClick={() => setDays(n)}>{n} giorni</button>)}
    </div>
  );
  // la coda delle recensioni sta SEMPRE al terzo posto, in tutti e tre i rami: cosi' resta montata (e non perde un
  // motivo scritto a meta') quando la dashboard ricarica o da' errore, e si raggiunge anche se la dashboard non risponde
  if (err) return <div className="screen scr-premia">{header}{periodo}<PremiaUgc /><div className="card err">{err}</div></div>;
  if (!d) return <div className="screen scr-premia">{header}{periodo}<PremiaUgc /><p className="muted center">Carico i numeri di Premia&#8230;</p></div>;

  // ---- salute ----
  const health = [...d.health].sort((a, b) => sevRank(a.severity) - sevRank(b.severity) || a.k.localeCompare(b.k));
  const worst = health.length ? health[0].severity : 'ok';
  // nessuna riga = il controllo di Premia non ha scritto niente di recente: lo stato non si sa, mai "Tutto in ordine" (Regola 20a)
  const overall = !health.length ? 'nd' : worst === 'bad' || worst === 'error' ? 'error' : worst === 'warn' ? 'warn' : 'ok';
  const overallLabel = overall === 'nd' ? 'nessun controllo recente' : overall === 'error' ? 'Da sistemare' : overall === 'warn' ? 'Da tenere d’occhio' : 'Tutto in ordine';
  const oggi = d.to;
  const rigaSalute = (h: HealthItem) => (
    <li key={h.k} className={'pre-hrow sev-' + (SEV_CLS[h.severity] ?? 'nd')}>
      <div className="rt">{NOME[h.k] ?? h.k}</div>
      <div className="rs">{h.label}{h.day < oggi ? ` (del ${fmtDay(h.day)})` : null}</div>
      {h.severity !== 'ok' && <div className="note">{HINT[h.k] ?? 'Vedi LOYALTY_RUNBOOK in amimi-app/docs.'}</div>}
    </li>
  );

  // ---- uso ----
  const k = d.kpi_daily;
  const sum = (f: (r: KpiDay) => number) => k.reduce((s, r) => s + (f(r) || 0), 0);
  const visite = sum((r) => r.visite_clienti), coccole = sum((r) => r.coccole), memory = sum((r) => r.memory), riscatti = sum((r) => r.riscatti), riscattiKo = sum((r) => r.riscatti_falliti);

  // ---- premio ----
  const pool = d.pool[0];
  // giorni_ritmo = giorni effettivi della finestra (un premio attivo da 4 giorni non si divide per 14)
  const ritmo = pool && pool.riscatti_14gg > 0 ? pool.riscatti_14gg / Math.max(1, pool.giorni_ritmo ?? 14) : 0;
  const giorniPool = pool && ritmo > 0 ? Math.floor(pool.liberi / ritmo) : null;
  const a = d.amica12;

  // ---- funnel ----
  const trackOff = (d.flags.loyalty_track_enabled ?? 'off') === 'off';
  const trackTest = d.flags.loyalty_track_enabled === 'test';
  const f = d.funnel;

  return (
    <div className="screen scr-premia">
      {header}
      {periodo}
      <PremiaUgc />
      <p className="note" style={{ marginTop: 0 }}>Qui sotto, dal {fmtDay(d.from)} al {fmtDay(d.to)}: numeri aggregati, nessun dato personale.</p>

      <section className="card">
        <h2>Salute <span className={'ds-pill ' + (SEV_CLS[overall] ?? 'nd')}>{overallLabel}</span></h2>
        <ul className="pre-hlist" role="list">{health.map(rigaSalute)}</ul>
        <div className="pillrow">
          {FLAG_NOME.map(([key, label]) => {
            const v = d.flags[key] ?? 'off';
            return <span key={key} className={'pill ' + (v === 'on' ? 'ok' : v === 'test' ? 'warn' : 'muted')}>{label}: {v === 'on' ? 'acceso' : v === 'test' ? 'solo prova' : 'spento'}</span>;
          })}
        </div>
        <p className="note">Controlli ogni mattina verso le 8. Ultimo giro accrediti: {d.orders_last_run ? new Date(d.orders_last_run).toLocaleString('it-IT', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'}.</p>
      </section>

      <section className="card">
        <h2>Uso dell&#8217;Area Membri</h2>
        <div className="kpis">
          <div className="ds-kpi hero"><div className="v">{num(d.visitatori.periodo)}</div><div className="l">{"Clienti che l'hanno aperta"}</div><div className="s">{`${num(d.visitatori.totale)} da quando esiste (${fmtDay(d.visitatori.dal)})`}</div></div>
          <Kpi v={num(visite)} k="Visite (cliente-giorno)" />
          <Kpi v={num(coccole + memory)} k="Coccole e giochi" sub={`${num(coccole)} coccole, ${num(memory)} giochi`} />
          <Kpi v={num(riscatti)} k="Richieste di riscatto" sub={riscattiKo ? `di cui ${num(riscattiKo)} non riuscite` : 'tutte con il codice'} />
        </div>
        <Barre rows={k} />
      </section>

      <section className="card">
        <h2>Premio AMICA12 (100 punti = 12%)</h2>
        <div className="kpis">
          <Kpi v={pool ? num(pool.liberi) : '—'} k="Codici liberi" sub={giorniPool !== null ? `al ritmo attuale durano circa ${num(giorniPool)} giorni` : 'nessun riscatto negli ultimi 14 giorni'} tone={pool && pool.liberi < 50 ? 'red' : undefined} />
          <Kpi v={num(a.riscattati_periodo)} k="Riscattati nel periodo" sub={`${num(a.riscattati_totale)} in tutto`} />
          <Kpi v={num(a.ordini_periodo)} k="Usati al checkout" sub={`${num(a.ordini_totale)} in tutto, ${pct(a.ordini_totale, a.riscattati_totale)} dei riscattati`} />
          <Kpi v={eur(a.lordo_totale)} k="Venduto con AMICA12" sub={`sconto dato ${eur(a.sconto_totale)}${a.con_reso ? `, ${num(a.con_reso)} con reso` : ''}`} />
        </div>
        <p className="note">&#8220;Usati al checkout&#8221; conta gli ordini Shopify con un codice AMICA12, letti dagli ordini sincronizzati: arriva con qualche ora di ritardo.</p>
      </section>

      <section className="card">
        <h2>Membri</h2>
        <div className="kpis pre-list">
          <Kpi v={num(d.members.totale)} k="Membri" />
          <Kpi v={num(d.members.ge100)} k="Possono riscattare" sub="saldo di almeno 100 punti" />
          <Kpi v={num(d.members.b50_99)} k="Vicine al premio" sub="saldo fra 50 e 99" />
          <Kpi v={num(d.members.lt50)} k="Sotto 50 punti" />
        </div>
        <div className="kpis pre-list">
          <Kpi v={num(d.second.finestre_aperte)} k="Seconda borsa: finestre aperte" sub={`${num(d.second.in_scadenza_14gg)} scadono entro 14 giorni`} />
          <Kpi v={num(d.second.bonus_dati)} k="Bonus +50 dati" sub={(d.flags.loyalty_bonus_second_enabled ?? 'off') === 'off' ? 'flag spento' : undefined} />
        </div>
      </section>

      <section className="card">
        <h2>Effetto sulle vendite</h2>
        <div className="kpis pre-list">
          <Kpi v={num(d.vendite.ordini_periodo)} k="Ordini online nel periodo" sub={eur(d.vendite.lordo_periodo)} />
          <Kpi v={num(d.vendite.ordini_dopo_visita)} k="Dopo una visita all'area" sub={`${eur(d.vendite.lordo_dopo_visita)} · ${pct(d.vendite.ordini_dopo_visita, d.vendite.ordini_periodo)} degli ordini`} />
        </div>
        <p className="note">&#8220;Dopo una visita&#8221; = la cliente aveva aperto l&#8217;Area Membri nei 30 giorni prima dell&#8217;ordine. E&#8217; una correlazione, non una prova di causa.
          Il confronto membri/ospiti non serve piu&#8217;: dopo il retroattivo del 21 settembre quasi ogni ordine e&#8217; di un membro
          ({d.uplift.map((u) => `${u.segmento === 'membro' ? 'membri' : 'ospiti'} ${num(u.ordini)}`).join(', ')}).</p>
      </section>

      <section className="card">
        <h2>Percorso nell&#8217;area (nel periodo)</h2>
        {trackOff && f.eventi === 0 ? (
          <p className="note" style={{ marginTop: 0 }}>Il tracciamento dei tap e&#8217; <strong>spento</strong> (flag loyalty_track_enabled): per ora si vedono solo aperture, riscatti e ordini. Si accende con l&#8217;OK dell&#8217;owner.</p>
        ) : null}
        {trackTest ? (
          <p className="note" style={{ marginTop: 0 }}>Tracciamento <strong>solo per gli account di prova</strong>: i passaggi 2-4 contano solo loro, aperture e riscatti contano tutte le clienti. Non confrontarli fra loro.</p>
        ) : null}
        <Funnel steps={[
          ['Hanno aperto l’area', f.aperture],
          ['Hanno visto la card del premio', f.visto_premio],
          ['...con punti sufficienti', f.premio_pronto],
          ['Hanno toccato Riscatta', f.tap_riscatta],
          ['Hanno riscattato', f.riscatti],
          ['Ordini pagati con AMICA12 (ordini)', f.ordini_amica12],
        ]} />
        <p className="note">Clienti distinti per ogni passaggio, tranne l&#8217;ultimo che conta ordini. I passaggi 2-4 vengono dal tracciamento{f.dal ? ` (dati dal ${fmtDay(f.dal)})` : ''}; aperture e riscatti ci sono sempre.</p>
        {d.elementi.length > 0 && (
          <table className="dtable" style={{ marginTop: 10 }}><thead><tr><th>Elemento</th><th className="pre-n">Volte</th><th className="pre-n">Clienti</th></tr></thead>
            <tbody>{d.elementi.map((e) => (<tr key={e.event + (e.element ?? '')}><td>{e.event === 'tap' && e.element === 'mimi' ? 'Tap su Mimi (cambia frase)' : ELEMENTO[e.element ?? ''] ?? `${e.event} ${e.element ?? ''}`}</td><td className="pre-n">{num(e.n)}</td><td className="pre-n">{num(e.clienti)}</td></tr>))}</tbody></table>
        )}
      </section>
    </div>
  );
}
