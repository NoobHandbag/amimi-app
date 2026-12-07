import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL as string;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string;

// Il client dell'app. Porta la sessione dell'utente LOGGATO (Supabase Auth, email del team): ogni lettura va a
// PostgREST col JWT utente -> ruolo `authenticated` -> RLS. Nato il 22-07 per la sola Assistenza; dal 2026-12-07 il
// login vale per tutta l'app (components/LoginApp.tsx) e lib/supabase.ts riesporta questo stesso client.
// storageKey storico: chi era gia' entrato in Assistenza resta collegato.
// Domini degli account del team che entrano nelle sezioni col login. Stessa lista di public.email_del_team (migr 0161)
// e di EMAIL_TEAM delle edge: il vincolo vero sta li' (RLS ed edge), qui serve a dirlo giusto nelle schermate.
export const DOMINI_TEAM = ['amimi.it', 'telaioconsulting.com'];
export const EMAIL_TEAM_TESTO = DOMINI_TEAM.map((d) => '@' + d).join(' o ');

export const csClient = createClient(url, key, {
  auth: { persistSession: true, autoRefreshToken: true, storageKey: 'amimi-cs-auth' },
});

/** Intestazione Authorization col token dell'utente loggato, per le edge che accettano il login del team (write-api,
 *  shopify-*, ads-sync, ask-data, assistant, activity-digest, cs-sync). Vuota senza sessione: la edge risponde 401. */
export async function authHeaders(): Promise<Record<string, string>> {
  const { data } = await csClient.auth.getSession();
  const t = data.session?.access_token;
  return t ? { authorization: 'Bearer ' + t } : {};
}
