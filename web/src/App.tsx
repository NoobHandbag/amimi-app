import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import type { Tab } from './lib/people';
import { PEOPLE } from './lib/people';
import { fetchMatEnabled } from './lib/matApi';
import Materiali from './pages/Materiali';
import Home from './pages/Home';
import Report from './pages/Report';
import CeDetail from './pages/CeDetail';
import Margini from './pages/Margini';
import Clienti from './pages/Clienti';
import Salute from './pages/Salute';
import Assistenza from './pages/Assistenza';
import Ingest from './pages/Ingest';
import Ordini from './pages/Ordini';
import Inventory from './pages/Inventory';
import Negozi from './pages/Negozi';
import Ads from './pages/Ads';
import Premia from './pages/Premia';
import Comportamento from './pages/Comportamento';
import { fetchBehEnabled } from './lib/behApi';
import Icon from './components/Icon';
import AssistantPanel from './components/AssistantPanel';
import UpdateBanner from './components/UpdateBanner';
import PushKeeper from './components/PushKeeper';
import Notifiche from './pages/Notifiche';
import { pushBack } from './lib/backnav';
import { fetchLeadTodo } from './lib/leadApi';
import { VILLAGGIO_SPENTO, fetchPushEnabled, fetchVillaggioSettings } from './lib/api';
import type { VillaggioSettings } from './lib/api';
import ErrorBoundary from './components/ErrorBoundary';
import AppBar from './components/AppBar';
import LoginApp from './components/LoginApp';
import { csClient } from './lib/csClient';
// three.js pesa: il Villaggio si scarica solo quando lo si apre
const Villaggio = lazy(() => import('./pages/Villaggio'));

// Rete unica sulle schermate (piano audit 2026-12, B18a, frontend_arch-3): un'eccezione di render in una pagina
// mostra il messaggio con "Ricarica" invece dell'app bianca; la barra in basso resta fuori, quindi si cambia scheda, e
// key={tab} azzera l'errore al cambio. Commit separato apposta: si puo' revertire da solo.
const TITOLI: Record<Tab, string> = {
  home: 'La Home', registra: 'Registra', ordini: 'Ordini', magazzino: 'Il magazzino', cruscotto: 'Il Cruscotto', ce: 'Il CE dettagliato',
  margini: 'Margini', clienti: 'Clienti', salute: 'Salute', assistenza: 'Assistenza', negozi: 'B2B', ads: 'Ads', materiali: 'Materie prime',
  premia: 'Premia', villaggio: 'Il Villaggio', notifiche: 'Notifiche', comportamento: 'Comportamento', recensioni: 'Recensioni',
};

// Dal 2026-12-07 tutta l'app sta dietro il login del team (lo stesso di Assistenza e Negozi): senza sessione non parte
// nessuna lettura. Le schermate vivono in AppInterna, che si monta solo da loggati.
export default function App() {
  const [session, setSession] = useState<'loading' | 'in' | 'out'>('loading');
  useEffect(() => {
    csClient.auth.getSession().then(({ data }) => setSession(data.session ? 'in' : 'out'));
    const { data: sub } = csClient.auth.onAuthStateChange((_e, s) => setSession(s ? 'in' : 'out'));
    return () => sub.subscription.unsubscribe();
  }, []);
  if (session === 'loading') return <div className="app"><main><div className="screen"><div className="card muted center">Carico…</div></div></main></div>;
  if (session === 'out') return <LoginApp />;
  return <AppInterna />;
}

function AppInterna() {
  // URL diretto: .../amimi-app/#negozi apre la sezione B2B (richiesta owner 10-09); #ads la reportistica Meta (18-09);
  // #materiali il catalogo materie prime (22-09); #premia la dashboard del programma fedeltà (27-09); #notifiche le
  // notifiche native (17-10); #assistenza e #salute, dove portano le notifiche degli eventi di push-eventi (18-10);
  // #comportamento il modulo beh_* (25-10); #recensioni la moderazione dell'Area Membri, dove porta premia_da_approvare
  // (03-11). Il tocco su una notifica ad app aperta passa da tabDaHash di lib/push.ts
  // (PushKeeper): una scheda nuova va aggiunta anche li': tests/push_sw.mjs controlla che i due elenchi di hash siano uguali
  const [tab, setTab] = useState<Tab>(() => (window.location.hash.startsWith('#negozi') ? 'negozi' : window.location.hash.startsWith('#ads') ? 'ads' : window.location.hash.startsWith('#materiali') ? 'materiali' : window.location.hash.startsWith('#premia') ? 'premia' : window.location.hash.startsWith('#villaggio') ? 'villaggio' : window.location.hash.startsWith('#notifiche') ? 'notifiche' : window.location.hash.startsWith('#comportamento') ? 'comportamento' : window.location.hash.startsWith('#assistenza') ? 'assistenza' : window.location.hash.startsWith('#salute') ? 'salute' : window.location.hash.startsWith('#recensioni') ? 'recensioni' : 'home'));
  const [param, setParam] = useState<string | undefined>();
  // Modulo mat_* (materie prime): a flag spento la tile in Home non compare, Ordini non mostra il segmented e la
  // pagina dice "non attiva". Rollback = spegnere app_flags.mat_enabled (Regola Ferrea 19). Letto una volta all'avvio.
  const [matEnabled, setMatEnabled] = useState(false);
  useEffect(() => { fetchMatEnabled().then(setMatEnabled).catch(() => setMatEnabled(false)); }, []);
  // Villaggio (16-10): stesso schema, flag villaggio_enabled (migr 0162), letto insieme a quelli delle Paillettes (migr
  // 0164) che si passano alla pagina. null = non ancora letto, cosi' #villaggio aperto da link non mostra 'non attiva'
  // per un attimo.
  const [vil, setVil] = useState<VillaggioSettings | null>(null);
  useEffect(() => { fetchVillaggioSettings().then(setVil).catch(() => setVil(VILLAGGIO_SPENTO)); }, []);
  const vilEnabled = vil && vil.enabled;
  // Notifiche native (17-10, migr 0163): stesso schema, flag push_enabled. Spento: niente voce in Home, #notifiche dice
  // "non attiva", PushKeeper non fa niente. null = non ancora letto.
  const [pushEnabled, setPushEnabled] = useState<boolean | null>(null);
  useEffect(() => { fetchPushEnabled().then(setPushEnabled).catch(() => setPushEnabled(false)); }, []);
  // Comportamento (25-10, modulo beh_*, migr 0169): stesso schema, flag beh_enabled da v_beh_settings. Spento: niente
  // tessera, #comportamento dice "non attiva". null = non ancora letto.
  const [behEnabled, setBehEnabled] = useState<boolean | null>(null);
  useEffect(() => { fetchBehEnabled().then(setBehEnabled).catch(() => setBehEnabled(false)); }, []);
  // badge del bottone B2B nella barra: "da fare" dell'outreach (0 senza login). 3 richieste, di cui v_lead_inbound la piu'
  // cara (CASI_APERTI n.38 a): si legge al mount, ogni 5 minuti a scheda visibile, al ritorno in primo piano e quando si
  // ESCE da Negozi o da Assistenza (scrivono: una scrittura, il login o la categoria di una conversazione cambiano il
  // da-fare); NON a ogni cambio di tab. Unica eccezione: senza login (zero richieste) o dopo una lettura fallita si
  // riprova al cambio di tab successivo, come prima. Conta solo l'esito dell'ultima lettura partita.
  const [leadTodo, setLeadTodo] = useState(0);
  const daRiprovare = useRef(false);
  const ultimaLettura = useRef(0);
  const leggiBadge = useCallback(() => {
    const mia = ++ultimaLettura.current;
    fetchLeadTodo()
      .then(({ n, riprova }) => { if (mia === ultimaLettura.current) { daRiprovare.current = riprova; setLeadTodo(n); } })
      .catch(() => { if (mia === ultimaLettura.current) { daRiprovare.current = true; setLeadTodo(0); } });
  }, []);
  useEffect(() => {
    const seVisibile = () => { if (!document.hidden) leggiBadge(); };
    leggiBadge();
    const id = window.setInterval(seVisibile, 5 * 60000);
    document.addEventListener('visibilitychange', seVisibile);
    return () => { window.clearInterval(id); document.removeEventListener('visibilitychange', seVisibile); };
  }, [leggiBadge]);
  const tabPrec = useRef(tab);
  useEffect(() => {
    if (daRiprovare.current || (tab !== tabPrec.current && (tabPrec.current === 'negozi' || tabPrec.current === 'assistenza'))) leggiBadge();
    tabPrec.current = tab;
  }, [tab, leggiBadge]);
  // ?chi=Ginevra: arriva dal Villaggio a se' installato, la cui Home apre l'app intera in un contesto suo (su iPhone con
  // uno storage suo, dove si partirebbe da 'Ale' e gli arrivi di Ginni sarebbero firmati Ale). Letto una volta, salvato
  // come la scelta della Home e tolto dall'indirizzo; il default per chi non arriva da li' resta quello di sempre.
  const [chi, setChiS] = useState(() => {
    const daVillaggio = new URLSearchParams(window.location.search).get('chi');
    if (daVillaggio && (PEOPLE as readonly string[]).includes(daVillaggio)) {
      localStorage.setItem('amimi_chi', daVillaggio);
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.hash);
      return daVillaggio;
    }
    return localStorage.getItem('amimi_chi') || 'Ale';
  });
  const setChi = (c: string) => { setChiS(c); localStorage.setItem('amimi_chi', c); };
  const go = (t: Tab, p?: string) => {
    // swipe-back Android: ogni cambio tab spinge una entry di history che riporta al tab precedente
    if (t !== tab) { const prev = tab; pushBack(() => { setParam(undefined); setTab(prev); }); }
    setParam(p); setTab(t);
  };
  // Il PIN non sta piu' nel client (2026-12-07): le edge riconoscono il token del login (lib/csClient.ts authHeaders).
  // La prop resta per non toccare le firme delle pagine; vuota non apre niente.
  const pin = '';

  const navBtn = (t: Tab, icon: string, label: string) => (
    <button className={tab === t || (t === 'home' && tab === 'cruscotto') ? 'on' : ''} onClick={() => go(t)} type="button"><span><Icon name={icon} size={22} /></span>{label}</button>
  );

  return (
    <div className="app">
      <main>
        <ErrorBoundary key={tab} titolo={TITOLI[tab]} onBack={tab === 'home' ? undefined : () => go('home')}>
        {tab === 'home' && <Home chi={chi} setChi={setChi} go={go} matEnabled={matEnabled} vilEnabled={vilEnabled === true} pushEnabled={pushEnabled === true} behEnabled={behEnabled === true} />}
        {tab === 'materiali' && (matEnabled
          ? <Materiali chi={chi} onBack={() => go('home')} onProdotti={() => go('ordini')} />
          : <div className="screen"><AppBar title="Materie prime" onBack={() => go('home')} /><div className="card muted center">Sezione non attiva (flag mat_enabled spento).</div></div>)}
        {tab === 'cruscotto' && <Report onBack={() => go('home')} onDetail={(a) => go('ce', String(a))} onAds={() => go('ads')} onVillaggio={vilEnabled ? () => go('villaggio') : undefined} onComportamento={behEnabled ? () => go('comportamento') : undefined} />}
        {tab === 'ads' && <Ads onBack={() => go('home')} pin={pin} chi={chi} />}
        {/* B18a: dal Cruscotto il CE dettagliato si apre sull'anno scelto li' */}
        {tab === 'ce' && <CeDetail onBack={() => go('home')} annoIniziale={/^[0-9]{4}$/.test(param ?? '') ? Number(param) : undefined} />}
        {tab === 'margini' && <Margini onBack={() => go('home')} />}
        {tab === 'clienti' && <Clienti onBack={() => go('home')} />}
        {tab === 'salute' && <Salute onBack={() => go('home')} chi={chi} go={go} pin={pin} />}
        {tab === 'assistenza' && <Assistenza onBack={() => go('home')} />}
        {tab === 'premia' && <ErrorBoundary titolo="Premia" onBack={() => go('home')}><Premia onBack={() => go('home')} /></ErrorBoundary>}
        {/* 03-11: la sola coda di moderazione dell'Area Membri, fuori dalle tab finanza (la vede anche Ginni, che modera) */}
        {tab === 'recensioni' && <ErrorBoundary titolo="Recensioni" onBack={() => go('home')}><Premia onBack={() => go('home')} soloModerazione /></ErrorBoundary>}
        {tab === 'comportamento' && (behEnabled
          ? <Comportamento onBack={() => go('home')} />
          : <div className="screen"><AppBar title="Comportamento" onBack={() => go('home')} /><div className="card muted center">{behEnabled === null ? 'Carico…' : 'Sezione non attiva (flag beh_enabled spento).'}</div></div>)}
        {tab === 'negozi' && <Negozi onBack={() => go('home')} chi={chi} setChi={setChi} />}
        {tab === 'registra' && <Ingest pin={pin} chi={chi} initial={param} />}
        {tab === 'ordini' && <Ordini pin={pin} chi={chi} initial={param} onMateriali={matEnabled ? () => go('materiali') : undefined} />}
        {tab === 'magazzino' && <Inventory pin={pin} chi={chi} initial={param} go={go} />}
        {tab === 'villaggio' && (vilEnabled
          ? <ErrorBoundary titolo="Villaggio" onBack={() => go('home')}><Suspense fallback={<div className="screen"><div className="card muted center">Carico il villaggio…</div></div>}><Villaggio pin={pin} chi={chi} paillettes={vil?.paillettes === true} giocatrice={vil?.giocatrice} onBack={() => go('home')} /></Suspense></ErrorBoundary>
          : <div className="screen"><AppBar title="Villaggio" onBack={() => go('home')} /><div className="card muted center">{vilEnabled === null ? 'Carico…' : 'Sezione non attiva (flag villaggio_enabled spento).'}</div></div>)}
        {tab === 'notifiche' && (pushEnabled
          ? <Notifiche chi={chi} setChi={setChi} onBack={() => go('home')} />
          : <div className="screen"><AppBar title="Notifiche" onBack={() => go('home')} /><div className="card muted center">{pushEnabled === null ? 'Carico…' : 'Sezione non attiva (flag push_enabled spento).'}</div></div>)}
        </ErrorBoundary>
      </main>
      {/* nav ridotta (decisione call 06-07, item 13+28): Registra e Ordini vivono nella Home
          ("la home page fa tutto"); al loro posto l'accesso diretto alle Tabelle (dati grezzi). */}
      <nav className="bottomnav">
        {navBtn('home', 'home', 'Home')}
        <button className={tab === 'registra' && (param ?? '').startsWith('tabelle') ? 'on' : ''} onClick={() => go('registra', 'tabelle')} type="button"><span><Icon name="table" size={22} /></span>Tabelle</button>
        {navBtn('magazzino', 'chart', 'Magazzino')}
        {navBtn('assistenza', 'chat', 'Assistenza')}
        <button className={tab === 'negozi' ? 'on' : ''} onClick={() => go('negozi')} type="button" aria-label={leadTodo ? `B2B, ${leadTodo} da fare` : 'B2B'}><span className="navico"><Icon name="store" size={22} />{leadTodo > 0 && <i className="navbdg">{leadTodo > 99 ? '99+' : leadTodo}</i>}</span>B2B</button>
      </nav>
      {/* "Chiedi ad Amimì": overlay presente su ogni schermata, si auto-nasconde se ai_enabled = false */}
      <AssistantPanel pin={pin} chi={chi} nascondiFab={tab === 'assistenza' || tab === 'villaggio'} />
      {/* avvisa quando e' stata pubblicata una versione nuova: la PWA resta aperta per ore e
          altrimenti si continua a lavorare su un bundle vecchio senza nessun segnale */}
      <UpdateBanner />
      <PushKeeper attivo={pushEnabled === true} nascondi={tab === 'notifiche'} go={go} />
    </div>
  );
}
