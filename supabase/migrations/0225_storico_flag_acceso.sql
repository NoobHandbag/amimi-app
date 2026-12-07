-- 0225_storico_flag_acceso.sql (2026-12-07): accende il modulo storico della 0224 dopo il caricamento.
-- Caricati con write-api v32 (change_log op clienti_storico_load e ce_storico_load): 1.251 clienti del vecchio store e
-- 252 righe del CE 2025 (21 voci x 12 mesi). Prova viva tests/storico_rls.sql in TEST_OK prima dell'accensione.
-- Da qui v_clienti_rfm, v_clienti_coorti e beh_canali contano anche il vecchio store. Rollback: flag a 'false'.

do $$
begin
  if (select count(*) from public.clienti_storico) <> 1251 or (select count(*) from public.ce_storico) <> 252 then
    raise exception '0225: storico non caricato come atteso (clienti %, ce %)',
      (select count(*) from public.clienti_storico), (select count(*) from public.ce_storico);
  end if;
  if (select value from public.app_flags where key = 'clienti_storico_enabled') is distinct from 'false' then
    raise exception '0225: il flag non e'' spento come lo ha lasciato la 0224';
  end if;
end $$;

update public.app_flags set value = 'true' where key = 'clienti_storico_enabled';
insert into public.change_log (tbl, row_id, op, before, after, chi, source)
values ('app_flags', 'clienti_storico_enabled', 'flag_on', '{"value":"false"}'::jsonb,
        '{"value":"true","migr":"0225_storico_flag_acceso","clienti_storico":1251,"ce_storico":252}'::jsonb, 'claude-code', 'migrazione');

do $$
begin
  if not public.clienti_storico_attivo() then raise exception '0225: flag scritto ma clienti_storico_attivo() falso'; end if;
  if (select count(*) from public.v_clienti_rfm where ordini_vecchio_store > 0) = 0 then
    raise exception '0225: a flag acceso nessuna cliente dell''app risulta del vecchio store';
  end if;
end $$;
