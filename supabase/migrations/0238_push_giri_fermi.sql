-- 0238_push_giri_fermi.sql (2026-12-11): push dei giri esterni fermi, seconda parte dell'azione B15 del piano di audit di
-- dicembre (CASI_APERTI n.67 e), chiesta da Dan in chat l'11-12 ("Si', falle ora"). Evento sistema_giri_fermi della edge
-- push-eventi v13 sul tema `sistema` (esiste dalla 0166, di Ale): il giro TWS di amimi-ship fermo da oltre 135 minuti o
-- sales-guard acceso e fermo da oltre 26 ore, le stesse soglie della riga giri_fermi di push_eventi_salute (0230), che in
-- Salute dall'08-12 ha dato tre giorni verdi e un solo warn, quello vero del 07-12. La edge legge health_log in sola
-- lettura (solo created_at).
--
-- Va applicata DOPO il deploy di push-eventi v13: l'evento nasce spento (contratto dei test, come la 0192) e si accende nel
-- passo 2 della stessa migrazione, perche' la edge lo conosce gia', e solo se e' nato in questa esecuzione (una seconda
-- esecuzione non riaccende un evento spento a mano). Rollback = attivo a false, senza deploy.
-- Solo push_eventi: nessun tema nuovo, nessun telefono toccato, nessun flag cambia. Rieseguibile.
begin;

-- 0) cio' che la migrazione NON deve cambiare
do $$ begin
  perform set_config('amimi.giri_push_enabled_prima', coalesce((select value from app_flags where key = 'push_enabled'), '<assente>'), true);
  perform set_config('amimi.giri_eventi_enabled_prima', coalesce((select value from app_flags where key = 'push_eventi_enabled'), '<assente>'), true);
end $$;

-- 1) l'evento, spento; 2) acceso solo se nato qui (la edge v13 e' gia' viva)
do $$
declare
  v_n int;
begin
  insert into push_eventi (evento, tema, attivo, descrizione) values
    ('sistema_giri_fermi', 'sistema', false, 'Un giro esterno a pg_cron e'' fermo: stati TWS delle spedizioni (amimi-ship) da oltre 135 minuti, sales-guard acceso da oltre 26 ore (soglie della riga giri_fermi di Salute)')
  on conflict (evento) do nothing;
  get diagnostics v_n = row_count;
  if v_n = 1 then
    update push_eventi set attivo = true where evento = 'sistema_giri_fermi';
  end if;
  perform set_config('amimi.giri_nato_qui', (v_n = 1)::text, true);
end $$;

-- 3) prova dentro la stessa transazione
do $$
begin
  if not exists (select 1 from push_eventi where evento = 'sistema_giri_fermi' and tema = 'sistema'
                   and (attivo or current_setting('amimi.giri_nato_qui', true) = 'false')) then
    raise exception '0238: sistema_giri_fermi manca, non e'' sul tema sistema o e'' nato qui spento';
  end if;
  if not exists (select 1 from push_temi where key = 'sistema' and attivo) then
    raise exception '0238: il tema sistema manca o e'' spento';
  end if;
  if coalesce((select value from app_flags where key = 'push_enabled'), '<assente>') is distinct from current_setting('amimi.giri_push_enabled_prima', true)
     or coalesce((select value from app_flags where key = 'push_eventi_enabled'), '<assente>') is distinct from current_setting('amimi.giri_eventi_enabled_prima', true) then
    raise exception '0238: push_enabled o push_eventi_enabled cambiati dalla migrazione';
  end if;
end $$;

commit;
