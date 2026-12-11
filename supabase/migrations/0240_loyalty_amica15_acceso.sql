-- 0240 (Premia, 11-12-2026): accende `amica15` (15%) al posto di `amica12` (12%), decisione dell'owner dell'11-12 ("lascialo
-- sempre al 15"). Prima: 0239 (riga) e lotto di 300 codici AMICA15 caricato a parte (repo pubblico, runbook Premia sez. 4).
-- Rollback: update loyalty_rewards set active = (key = 'amica12') where key in ('amica12','amica15');

do $$
begin
  if (select count(*) from loyalty_reward_codes where reward_key = 'amica15' and claimed_by is null) < 300 then
    raise exception 'pre-check: il lotto AMICA15 non e'' completo';
  end if;
end $$;

update loyalty_rewards set active = (key = 'amica15') where key in ('amica12', 'amica15');

insert into change_log (tbl, row_id, op, before, after, chi, source) values
  ('loyalty_rewards', 'amica15', 'activate', '{"attivo":"amica12","valore":12}'::jsonb,
   '{"attivo":"amica15","valore":15,"codici":300,"motivo":"owner 11-12: sconto Amica al 15% per sempre"}'::jsonb,
   'claude-code', 'migration_0240');
