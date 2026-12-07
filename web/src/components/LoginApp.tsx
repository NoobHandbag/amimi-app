// Login di tutta l'app (2026-12-07): stesso login di Assistenza e Negozi (Supabase Auth, caselle del team). Si fa una
// volta per telefono: la sessione resta (persistSession + autoRefreshToken in lib/csClient.ts). Il login dice solo che
// si e' del team; chi firma le scritture resta la persona scelta in Home.
import { useState } from 'react';
import { csClient, EMAIL_TEAM_TESTO } from '../lib/csClient';
import '../styles/screens/assistenza.css';

export default function LoginApp() {
  const [email, setEmail] = useState('');
  const [pwd, setPwd] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const doLogin = async () => {
    setBusy(true); setErr('');
    const { error } = await csClient.auth.signInWithPassword({ email: email.trim(), password: pwd });
    setBusy(false);
    if (error) setErr('Accesso non riuscito. Controlla email e password.');
    else setPwd('');
  };
  const doGoogle = async () => {
    setBusy(true); setErr('');
    const { error } = await csClient.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: window.location.origin + import.meta.env.BASE_URL, queryParams: { prompt: 'select_account' } },
    });
    if (error) { setBusy(false); setErr('Accesso con Google non riuscito. Prova con email e password qui sotto.'); }
  };

  return (
    <div className="app">
      <main>
        <div className="screen scr-assist">
          <div className="cs-login">
            <div className="cs-logo">amimi<span>&#8217;</span></div>
            <div className="cs-lt">Accedi con l&#8217;account Amimi&#8217;</div>
            <button className="cs-btn cs-google" onClick={doGoogle} disabled={busy} type="button">
              <span aria-hidden="true" className="cs-gmark">G</span>
              <span>Accedi con Google</span>
            </button>
            <div className="cs-or">oppure con email</div>
            <div className="cs-fld"><label>Email ({EMAIL_TEAM_TESTO})</label>
              <input type="email" autoCapitalize="none" autoCorrect="off" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="info@amimi.it" /></div>
            <div className="cs-fld"><label>Password</label>
              <input type="password" value={pwd} onChange={(e) => setPwd(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') doLogin(); }} /></div>
            {err && <div className="err">{err}</div>}
            <button className="cs-btn cs-primary" onClick={doLogin} disabled={busy} type="button">{busy ? 'Accesso…' : 'Entra'}</button>
            <div className="cs-note">Si fa una volta: questo telefono resta collegato. Chi firma le scritture si sceglie poi in Home, come sempre.</div>
          </div>
        </div>
      </main>
    </div>
  );
}
