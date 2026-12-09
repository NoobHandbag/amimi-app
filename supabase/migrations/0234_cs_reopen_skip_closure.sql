-- 0234_cs_reopen_skip_closure.sql (2026-12-08): accende app_flags.cs_reopen_skip_closure (piano audit B12a,
-- decisione 6 di Dan; CASI_APERTI n.22 b). Nessun codice cambia: il ramo esiste in cs-sync dalla v34 (14-09).
--
-- Cosa fa il flag (cs-sync processMessage): quando arriva un nuovo messaggio della cliente che e' una pura chiusura
-- (isClosure: un "grazie", "perfetto", "ok" sotto i 160 caratteri e senza domande o parole di problema), cs-sync NON
-- riapre la conversazione chiusa dall'automatismo e scrive l'evento cs_events 'reopen_skipped_closure'.
-- Cosa NON fa: non riapre nulla, non manda email, non tocca le conversazioni gia' chiuse, non cambia le chiusure a
-- mano (quelle non si riaprono comunque, setStatoAuto). Agisce solo sui messaggi che arrivano dopo l'accensione.
-- Misura al 08-12: 110 riaperture automatiche in tutto, 32 su un solo "grazie"; ultimi 30 giorni 26 e 10.
-- Rollback: value = 'false' (o delete della chiave), senza deploy.

do $$
declare v text;
begin
  select value into v from public.app_flags where key = 'cs_reopen_skip_closure';
  if v is not null and v not in ('false', 'true') then
    raise exception '0234: cs_reopen_skip_closure ha un valore inatteso, nessuna scrittura';
  end if;
end $$;

-- Tocca solo questa chiave. Se e' gia' 'true' (rieseguita) non scrive nulla e non aggiunge righe di change_log.
with prima as (
  select value from public.app_flags where key = 'cs_reopen_skip_closure'
), scritto as (
  insert into public.app_flags (key, value) values ('cs_reopen_skip_closure', 'true')
  on conflict (key) do update set value = excluded.value
    where public.app_flags.value is distinct from excluded.value
  returning key
)
insert into public.change_log (tbl, row_id, op, before, after, chi, source)
select 'app_flags', 'cs_reopen_skip_closure', 'flag_on',
       jsonb_build_object('value', (select value from prima)),
       '{"value":"true","migr":"0234_cs_reopen_skip_closure"}'::jsonb,
       'claude-code', 'migrazione (piano audit B12a, decisione 6)'
from scritto;

do $$
begin
  if (select value from public.app_flags where key = 'cs_reopen_skip_closure') is distinct from 'true' then
    raise exception '0234: flag non acceso';
  end if;
  if (select count(*) from public.change_log where tbl = 'app_flags' and row_id = 'cs_reopen_skip_closure' and op = 'flag_on') < 1 then
    raise exception '0234: manca la riga di change_log';
  end if;
end $$;
