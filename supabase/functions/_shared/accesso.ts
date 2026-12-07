// Cancello delle edge chiamate dalla PWA (dal 2026-12-07). Accanto al PIN di servizio (sha256 in app_config.pin_hash,
// usato da cron, edge che chiamano edge e strumenti del team) passa chi porta l'access_token di un utente Supabase Auth
// del team: verificato lato server con getUser, stessa regola di dominio della RLS cs_* e di cs-api. Il PIN non sta piu'
// nel client: la PWA manda solo il token.
import { createClient } from 'jsr:@supabase/supabase-js@2';

export const EMAIL_TEAM = /@(?:amimi\.it|telaioconsulting\.com)$/;

function bearer(req: Request): string {
  const a = req.headers.get('Authorization') || '';
  return a.toLowerCase().startsWith('bearer ') ? a.slice(7).trim() : '';
}

/** Email dell'utente del team che porta la richiesta, oppure null (nessun token, token non valido, dominio fuori). */
export async function utenteTeam(req: Request): Promise<string | null> {
  const token = bearer(req);
  // la chiave pubblica (legacy o sb_publishable_) non e' un utente: getUser la rifiuta, ma si evita la chiamata
  if (!token || token.startsWith('sb_')) return null;
  const url = Deno.env.get('SUPABASE_URL')!;
  const anon = Deno.env.get('SUPABASE_ANON_KEY')!;
  const { data, error } = await createClient(url, anon).auth.getUser(token);
  if (error || !data?.user) return null;
  const email = (data.user.email || '').toLowerCase();
  return EMAIL_TEAM.test(email) ? email : null;
}

/** true se il PIN combacia con app_config.pin_hash (PIN di servizio dei cron). Lettura fallita = no (Regola 20 a). */
export async function pinServizioOk(
  // deno-lint-ignore no-explicit-any
  sb: any, pin: unknown,
): Promise<boolean> {
  if (typeof pin !== 'string' || !pin) return false;
  const { data, error } = await sb.from('app_config').select('pin_hash').eq('id', 1).single();
  if (error || !data?.pin_hash) return false;
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pin));
  const h = [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return h === data.pin_hash;
}
