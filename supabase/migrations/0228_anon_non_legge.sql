-- 0228: la chiave pubblica non legge piu' niente di public (2026-12-07, decisione di Dan: login del team su tutta l'app).
-- La PWA legge col JWT dell'utente (ruolo authenticated) e i lettori automatici con chiavi di servizio, quindi anon perde
-- SELECT su tabelle, viste e sequenze di public ed EXECUTE sulle funzioni SECURITY DEFINER, e i privilegi di default
-- non glieli ridanno sugli oggetti nuovi. Restano ad anon solo:
--   - watchdog_status(text): il watchdog esterno, cancello a PIN proprio (watchdog_pin_hash);
--   - uptime_stato() (migr 0226): solo l'ora dell'ultimo giro dello stock, per il monitor uptime di GitHub.
begin;

revoke select, insert, update, delete, truncate, references, trigger on all tables in schema public from anon;
revoke usage, select, update on all sequences in schema public from anon;

alter default privileges for role postgres in schema public revoke all on tables from anon;
alter default privileges for role postgres in schema public revoke all on sequences from anon;
alter default privileges for role postgres in schema public revoke execute on functions from anon;
-- l'EXECUTE di PUBLIC sulle funzioni nuove e' un default globale, non dello schema: senza questo una definer nuova
-- tornerebbe eseguibile da anon. authenticated e service_role tengono i loro default dello schema.
alter default privileges for role postgres revoke execute on functions from public;

do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prosecdef
       and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
       and p.proname not in ('watchdog_status', 'uptime_stato')
  loop
    execute format('revoke execute on function %s from public, anon', f.sig);
    -- le edge (service_role) le chiamano via RPC (ask_select e le altre): l'EXECUTE di PUBLIC era anche il loro
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end $$;

-- le definer che la PWA chiama da loggata restano eseguibili da authenticated (l'EXECUTE di PUBLIC e' appena tolto)
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prosecdef
       and p.proname in ('loyalty_dashboard', 'beh_canali', 'beh_dashboard', 'loyalty_staff_email', 'ads_mese',
                         'clienti_storico_attivo', 'loyalty_ugc_queue', 'loyalty_ugc_decide', 'ce_aliquota_compensi')
  loop
    execute format('grant execute on function %s to authenticated', f.sig);
  end loop;
end $$;
grant execute on function public.ce_aliquota_compensi(integer, integer) to ask_ro;

-- prova
do $$
declare n int;
begin
  select count(*) into n from pg_class c join pg_namespace s on s.oid = c.relnamespace
   where s.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm') and has_table_privilege('anon', c.oid, 'SELECT');
  if n <> 0 then raise exception 'anon legge ancora % oggetti di public', n; end if;
  select count(*) into n from pg_proc p join pg_namespace s on s.oid = p.pronamespace
   where s.nspname = 'public' and p.prosecdef and has_function_privilege('anon', p.oid, 'EXECUTE')
     and p.proname not in ('watchdog_status', 'uptime_stato')
     and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e');
  if n <> 0 then raise exception 'anon esegue ancora % funzioni definer', n; end if;
  if not has_table_privilege('authenticated', 'public.v_ce_totale', 'SELECT')
     or not has_function_privilege('authenticated', 'public.ce_aliquota_compensi(integer, integer)', 'EXECUTE') then
    raise exception 'authenticated ha perso letture che servono alla PWA';
  end if;
end $$;

commit;
