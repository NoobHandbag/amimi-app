-- 0232: timeout dei cron e pulizia di cron.job_run_details (2026-12-08, piano dell'audit di dicembre, B14).
-- (1) Undici cron chiamano net.http_post senza timeout_milliseconds: col default di pg_net (5 s) un giro che dura di
--     piu' finisce in net._http_response come "timeout" anche quando l'edge lavora fino in fondo, e i contatori di
--     errore non distinguono un timeout vero da uno finto. Qui si aggiunge timeout_milliseconds := 60000 (120000 per
--     lead-outreach-cron e ads-sync-daily, i giri piu' lunghi) al comando VIVO, quello riscritto dalla 0227 col PIN
--     di servizio letto da app_flags: il resto del comando (url, header, corpo, PIN) non cambia e non compare qui.
--     Schedule, stato attivo e nomi invariati. Nessun cron della catena spedizioni: il blocco lo controlla.
-- (2) cron.job_run_details non ha pulizia: 257.607 righe e 102 MB al 08-12 (dal 25-06). health-daily (06:00 UTC)
--     ora cancella anche le righe finite da piu' di 14 giorni, al massimo 20.000 per giro (circa 3.700 giri nuovi al
--     giorno): se il pregresso non e' stato tolto a mano prima, il primo giro non fa una cancellazione da 200.000
--     righe ma lo smaltisce in pochi giorni. Il pregresso si toglie a mano, a lotti, di notte (vedi la PR).
--     Nessun job nuovo. La pulizia sta DOPO refresh_health_log(): se il refresh fallisce si salta anche lei, mai il
--     contrario. watchdog_status legge solo gli ultimi 5.000 runid, nessun altro lettore (verificato il 08-12).
-- Rieseguibile: se trova il lavoro gia' fatto non tocca nulla e lo dice con un notice.
begin;

do $$
declare
  attesi constant text[] := array['ads-sync-daily', 'ce-guard-daily', 'cs-assist-summary', 'cs-classify', 'cs-sync-poll',
    'lead-outreach-cron', 'loyalty-orders-poll', 'sales-guard-daily', 'shopify-autopush-hourly', 'shopify-stock-hourly',
    'shopify-sync-hourly'];
  lunghi constant text[] := array['ads-sync-daily', 'lead-outreach-cron'];
  pulizia constant text := 'delete from cron.job_run_details where runid in (select runid from cron.job_run_details'
    || ' where end_time < now() - interval ''14 days'' order by runid limit 20000)';
  trovati text[];
  orari_prima text;
  orari_dopo text;
  j record;
  cmd text;
  t int;
  n int := 0;
begin
  if exists (select 1 from cron.job where jobname ~* '(ship|sped)' or command ~* '(shipping|spedizion)') then
    raise exception 'c''e'' un cron della catena spedizioni: stato diverso dall''atteso, niente da toccare';
  end if;

  select string_agg(jobname || '|' || schedule || '|' || active::text, ';' order by jobname) into orari_prima from cron.job;

  select array_agg(jobname::text order by jobname) into trovati
    from cron.job where command ~* 'net\.http_post' and command !~* 'timeout_milliseconds';

  if trovati is null and not exists (
       select 1 from unnest(attesi) a(nome)
        where not exists (select 1 from cron.job c where c.jobname = a.nome and c.command ~* 'timeout_milliseconds')) then
    raise notice '0232: timeout gia'' presenti sugli 11 cron, nessun cambio';
  elsif trovati is distinct from attesi then
    raise exception '0232: cron senza timeout diversi dall''atteso: %', trovati;
  else
    for j in select jobid, jobname, command from cron.job where jobname = any (attesi) order by jobname loop
      t := case when j.jobname = any (lunghi) then 120000 else 60000 end;
      cmd := regexp_replace(j.command, '\)\)(\s*\)\s*;?\s*)$', ')),' || E'\n' || '       timeout_milliseconds := ' || t || '\1');
      if cmd = j.command or position('timeout_milliseconds := ' || t in cmd) = 0 or cmd !~ 'server_pin' then
        raise exception '0232: cron %: comando non riscritto', j.jobname;
      end if;
      perform cron.alter_job(j.jobid, command := cmd);
      n := n + 1;
    end loop;
    if n <> 11 then raise exception '0232: riscritti % cron invece di 11', n; end if;
    if exists (select 1 from cron.job where command ~* 'net\.http_post' and command !~* 'timeout_milliseconds') then
      raise exception '0232: resta un cron con net.http_post senza timeout';
    end if;
    raise notice '0232: timeout aggiunto a % cron', n;
  end if;

  select jobid, command into j from cron.job where jobname = 'health-daily';
  if j.jobid is null then raise exception '0232: health-daily non esiste'; end if;
  if position('job_run_details' in j.command) > 0 then
    raise notice '0232: pulizia gia'' presente in health-daily, nessun cambio';
  elsif j.command !~ '^\s*select refresh_health_log\(\)\s*;?\s*$' then
    raise exception '0232: health-daily ha un comando diverso dall''atteso';
  else
    perform cron.alter_job(j.jobid, command := 'select refresh_health_log(); ' || pulizia);
    raise notice '0232: pulizia a 14 giorni accodata a health-daily';
  end if;

  select string_agg(jobname || '|' || schedule || '|' || active::text, ';' order by jobname) into orari_dopo from cron.job;
  if orari_dopo is distinct from orari_prima then raise exception '0232: schedule o stato dei cron cambiati'; end if;
end $$;

commit;
