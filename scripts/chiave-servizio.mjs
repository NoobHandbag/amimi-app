// La chiave di servizio per i lettori automatici (backup, invarianti CI), dal 2026-12-07: la chiave pubblica non legge
// piu' niente di public (migr 0228). Ordine: SUPABASE_KEY se impostata, altrimenti la chiave `secret` del progetto letta
// dalla Management API con SUPABASE_ACCESS_TOKEN (secret del repo su GitHub, variabile utente sul PC). La chiave non si
// stampa mai; in GitHub Actions viene mascherata nei log prima di qualunque uso.
const REF = 'imszbjeyplaiovylhkgl';

export async function chiaveServizio(env = process.env) {
  let k = String(env.SUPABASE_KEY ?? '').trim();
  if (!k) {
    const tok = String(env.SUPABASE_ACCESS_TOKEN ?? '').trim();
    if (!tok) throw new Error('manca SUPABASE_KEY o SUPABASE_ACCESS_TOKEN: la chiave pubblica non legge piu\' le tabelle');
    const r = await fetch(`https://api.supabase.com/v1/projects/${REF}/api-keys?reveal=true`, { headers: { Authorization: `Bearer ${tok}` }, redirect: 'error' });
    if (!r.ok) throw new Error(`Management API ${r.status}: chiavi del progetto non lette`);
    const j = await r.json().catch(() => null);
    k = Array.isArray(j) ? String(j.find((x) => x.type === 'secret')?.api_key ?? '') : '';
    if (!k) throw new Error('nessuna chiave di tipo secret nel progetto');
  }
  if (k.startsWith('sb_publishable_')) throw new Error('SUPABASE_KEY e\' la chiave pubblica: serve una chiave di servizio');
  if (env.GITHUB_ACTIONS === 'true') console.log(`::add-mask::${k}`);
  return k;
}
