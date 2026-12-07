-- 0227: PIN di servizio al posto del PIN pubblico (2026-12-07, decisione di Dan: login del team su tutta l'app).
-- Fino a oggi le edge col cancello a PIN confrontavano lo sha256 di un valore fisso scritto nel client pubblico, e lo
-- mandavano anche i cron. Da qui: la PWA passa col login del team (edge con _shared/accesso.ts), mentre cron, edge che
-- chiamano edge (mcp) e strumenti del team usano un PIN di servizio casuale che sta SOLO in app_flags.server_pin
-- (nessun grant ad anon, authenticated o ask_ro). Il valore non compare in questo file ne' in nessun log.
-- I cron lo leggono da app_flags a ogni giro: un cambio del PIN e' un update di app_flags piu' quello di pin_hash.
begin;

-- i corpi delle richieste di pg_net (che da qui portano il PIN di servizio dei cron) e le risposte: solo postgres e le
-- funzioni definer (watchdog_status) li leggono; anon, authenticated e ask_ro li vedevano per il grant di default
revoke select on net.http_request_queue, net._http_response from public, anon, authenticated, ask_ro;

do $$
declare
  nuovo text := encode(extensions.gen_random_bytes(24), 'hex');
  j record;
  cmd text;
  n int := 0;
begin
  insert into public.app_flags (key, value) values ('server_pin', nuovo)
    on conflict (key) do update set value = excluded.value;
  update public.app_config set pin_hash = encode(extensions.digest(nuovo, 'sha256'), 'hex') where id = 1;
  if not found then raise exception 'app_config id=1 assente'; end if;

  for j in select jobid, jobname, command from cron.job where command ~ '"pin"\s*:\s*"x"' loop
    cmd := regexp_replace(j.command, '"pin"\s*:\s*"x"', '"pin":null', 'g');
    cmd := regexp_replace(cmd, '(body\s*:=\s*''[^'']*''::jsonb)',
      '\1 || jsonb_build_object(''pin'', (select value from public.app_flags where key = ''server_pin''))');
    if cmd = j.command or cmd !~ 'server_pin' then raise exception 'cron %: comando non riscritto', j.jobname; end if;
    perform cron.alter_job(j.jobid, command := cmd);
    n := n + 1;
  end loop;
  if n = 0 then raise exception 'nessun cron col PIN pubblico: stato diverso dall''atteso'; end if;
  if exists (select 1 from cron.job where command ~ '"pin"\s*:\s*"x"') then raise exception 'resta un cron col PIN pubblico'; end if;
  raise notice 'cron riscritti: %', n;
end $$;

-- il PIN pubblico non passa piu'
do $$
begin
  if (select pin_hash from public.app_config where id = 1) = encode(extensions.digest('x', 'sha256'), 'hex') then
    raise exception 'pin_hash ancora quello pubblico';
  end if;
  if has_table_privilege('ask_ro', 'net.http_request_queue', 'SELECT') or has_table_privilege('authenticated', 'net.http_request_queue', 'SELECT')
     or has_table_privilege('anon', 'net.http_request_queue', 'SELECT') then
    raise exception 'coda di pg_net ancora leggibile';
  end if;
  if has_table_privilege('anon', 'public.app_flags', 'SELECT') or has_table_privilege('authenticated', 'public.app_flags', 'SELECT')
     or has_table_privilege('ask_ro', 'public.app_flags', 'SELECT') then
    raise exception 'app_flags leggibile fuori dal service_role';
  end if;
end $$;

commit;
