-- 0242 (Premia, 12-12-2026): decisione dell'owner, anche i codici AMICA12 gia' riscattati e non ancora usati
-- valgono il 15%. Su Shopify i 32 codici aperti sono stati portati al 15% il 12-12 (i 5 gia' usati e i 963
-- liberi del lotto restano al 12%: i liberi non si possono ritirare, amica12 e' spento dalla 0240).
-- Qui: (1) il premio amica12 dice 15%, cosi' la pagina punti mostra "15% di sconto" sui codici aperti
-- (loyalty_redemptions_for prende kind/value dal premio); (2) i testi della chat non dicono piu' che i vecchi
-- AMICA12 restano al 12%.
-- Rollback: valori di prima in change_log (source migration_0242). Se mai si riaccende amica12, rimettere
-- value = 12 e label al 12%: i codici liberi del suo lotto su Shopify sono ancora al 12%.

insert into change_log (tbl, row_id, op, before, after, chi, source)
select 'loyalty_rewards', key, 'update', jsonb_build_object('label', label, 'value', value), null::jsonb, 'claude-code', 'migration_0242'
  from loyalty_rewards where key = 'amica12'
union all
select 'cs_knowledge', id::text, 'update', jsonb_build_object('contenuto', contenuto), null::jsonb, 'claude-code', 'migration_0242'
  from cs_knowledge where id in (9, 20);

update loyalty_rewards set
  label = 'Amica Amimì: 15% sul tuo prossimo ordine (non cumulabile con altri codici)',
  value = 15
 where key = 'amica12' and active = false;

update cs_knowledge set contenuto =
  replace(contenuto,
    '(dall''11 dicembre 2026; i codici AMICA12 presi prima restano validi al 12%)',
    '(dall''11 dicembre 2026; dal 12 dicembre 2026 anche i codici AMICA12 presi prima e non ancora usati valgono il 15%)')
 where id = 20;

update cs_knowledge set contenuto =
  replace(contenuto,
    '(15%, i vecchi AMICA12 12%)',
    '(15%; dal 12 dicembre 2026 anche i vecchi AMICA12 non ancora usati valgono il 15%)')
 where id = 9;

update change_log c set after = jsonb_build_object('label', r.label, 'value', r.value)
  from loyalty_rewards r where c.source = 'migration_0242' and c.tbl = 'loyalty_rewards' and c.row_id = r.key;
update change_log c set after = jsonb_build_object('contenuto', k.contenuto)
  from cs_knowledge k where c.source = 'migration_0242' and c.tbl = 'cs_knowledge' and c.row_id = k.id::text;
