-- Rollback della 0230_giri_fermi: push_eventi_salute() torna alla definizione viva PRIMA dell'apply, letta con
-- pg_get_functiondef il 2026-12-08 alle 17:52 UTC (md5 741e2347908542715c38a573a8c38b03), che e' il corpo della 0185.
-- Scrive di nuovo le sole righe push_eventi_fresh e push_iscritti; la riga giri_fermi di oggi la toglie refresh_health_log
-- alle 06:00 UTC del giorno dopo (o subito: delete from health_log where k = 'giri_fermi';).
-- Da lanciare con apply_migration (nome: rollback_0230_giri_fermi) solo su decisione esplicita.
begin;

create or replace function public.push_eventi_salute() returns void
language plpgsql security definer set search_path to 'public' as $fn$
declare
  v_attivi int;
  v_n int;
  v_fermi text;
  v_mai text;
  v_senza text;
  v_perse int;
  v_perse_ev text;
  v_temi_ko int;
begin
  if exists (select 1 from app_flags where key = 'push_eventi_enabled' and lower(btrim(value, E' \t\r\n')) = 'true')
     and exists (select 1 from app_flags where key = 'push_enabled' and lower(btrim(value, E' \t\r\n')) = 'true') then
    select count(*) filter (where e.attivo),
           count(*) filter (where e.attivo and (e.ultimo_giro_at is null or e.ultimo_giro_at < now() - interval '30 minutes')),
           string_agg(e.evento, ', ' order by e.evento) filter (where e.attivo and e.ultimo_giro_at < now() - interval '30 minutes'),
           string_agg(e.evento, ', ' order by e.evento) filter (where e.attivo and e.ultimo_giro_at is null)
      into v_attivi, v_n, v_fermi, v_mai
      from push_eventi e;
    insert into health_log (day, k, label, n, severity, created_at)
    values (current_date, 'push_eventi_fresh',
            case when v_fermi is not null then 'giro fermo da oltre 30 minuti: ' || v_fermi || coalesce('; accesi e mai girati: ' || v_mai, '')
                 when v_mai is not null then 'accesi e mai girati: ' || v_mai
                 else 'eventi accesi: ' || v_attivi || ', giro visto negli ultimi 30 minuti' end,
            v_n,
            case when v_fermi is not null then 'error' when v_mai is not null then 'warn' else 'ok' end,
            now())
    on conflict (day, k) do update set label = excluded.label, n = excluded.n, severity = excluded.severity, created_at = excluded.created_at;

    -- 0185: temi degli eventi accesi senza un telefono che li riceva (come push-api: tema attivo in push_temi e almeno un
    -- telefono con quel tema), e push `nessun_iscritto` delle ultime 24 ore per evento
    with senza as (
      select x.tema from (select distinct e.tema from push_eventi e where e.attivo) x
       where not exists (select 1 from push_temi t where t.key = x.tema and t.attivo)
          or not exists (select 1 from push_subscriptions s where x.tema = any(s.temi))),
    perse as (
      select i.evento, e.tema, count(*)::int as quante
        from push_eventi_inviati i join push_eventi e on e.evento = i.evento
       where i.stato = 'nessun_iscritto' and i.updated_at >= now() - interval '24 hours'
       group by i.evento, e.tema)
    select (select string_agg(s.tema, ', ' order by s.tema) from senza s),
           (select coalesce(sum(p.quante), 0)::int from perse p),
           (select string_agg(p.evento || ' ' || p.quante, ', ' order by p.evento) from perse p),
           (select count(*)::int from (select s.tema from senza s union select p.tema from perse p) z)
      into v_senza, v_perse, v_perse_ev, v_temi_ko;
    insert into health_log (day, k, label, n, severity, created_at)
    values (current_date, 'push_iscritti',
            left(case when v_temi_ko = 0 then 'ogni tema degli eventi accesi arriva a un telefono; nessuna push senza destinatari nelle ultime 24 ore'
                      else concat_ws('; ',
                             case when v_senza is not null then 'temi senza telefoni: ' || v_senza end,
                             case when v_perse > 0 then 'push senza destinatari nelle ultime 24 ore: ' || v_perse || ' (' || v_perse_ev || ')' end) end, 500),
            v_temi_ko,
            case when v_temi_ko > 0 then 'error' else 'ok' end,
            now())
    on conflict (day, k) do update set label = excluded.label, n = excluded.n, severity = excluded.severity, created_at = excluded.created_at;
  end if;
end $fn$;
revoke all on function public.push_eventi_salute() from public, anon, authenticated;
grant execute on function public.push_eventi_salute() to service_role;

commit;
