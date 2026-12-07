// Dal 2026-12-07 l'app intera sta dietro il login del team: il client "principale" e' lo stesso client con la sessione
// dell'utente (csClient), cosi' ogni lettura va a PostgREST col JWT (ruolo authenticated) e il ruolo anon non legge
// piu' niente. Un client solo: niente seconda istanza di auth sullo stesso storage.
export { csClient as supabase } from './csClient';
