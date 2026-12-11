-- 0241 (Assistenza, 11-12-2026): la chat e le bozze dicevano ancora che il premio Amica e' il 12% con codici AMICA12.
-- Dalla 0240 il premio attivo e' amica15 (15%, codici AMICA15-). Testi aggiornati con replace mirati (nessun altro
-- cambio), tenendo i vecchi AMICA12 gia' riscattati, che restano validi al 12%. Righe: cs_faq 21, cs_knowledge 9 e 20.
-- Rollback: i testi di prima sono in change_log (source migration_0241).

insert into change_log (tbl, row_id, op, before, after, chi, source)
select 'cs_faq', id::text, 'update', jsonb_build_object('titolo', titolo, 'testo_it', testo_it, 'testo_en', testo_en), null::jsonb, 'claude-code', 'migration_0241'
  from cs_faq where id = 21
union all
select 'cs_knowledge', id::text, 'update', jsonb_build_object('contenuto', contenuto), null::jsonb, 'claude-code', 'migration_0241'
  from cs_knowledge where id in (9, 20);

update cs_faq set
  titolo   = replace(titolo, 'codice AMICA12', 'codice Amica (AMICA15 o AMICA12)'),
  testo_it = replace(testo_it, 'Il codice AMICA12 è personale', 'Il codice Amica (AMICA15, o AMICA12 se l''hai preso prima) è personale'),
  testo_en = replace(testo_en, 'Your AMICA12 code is personal', 'Your Amica code (AMICA15, or AMICA12 if you got it earlier) is personal')
 where id = 21;

update cs_knowledge set contenuto =
  replace(replace(replace(contenuto,
    'o codici AMICA12.', 'o codici Amica (AMICA15 o AMICA12).'),
    'ogni 100 punti uno sconto del 12% sul prossimo ordine, dalla pagina; il codice AMICA12-XXXXXX e'' personale',
    'ogni 100 punti uno sconto del 15% sul prossimo ordine, dalla pagina (dall''11 dicembre 2026; i codici AMICA12 presi prima restano validi al 12%); il codice AMICA15-XXXXXX e'' personale'),
    'reso di un ordine pagato col 12%', 'reso di un ordine pagato con un codice Amica')
 where id = 20;

update cs_knowledge set contenuto =
  replace(replace(contenuto,
    'CODICI AMICA12-XXXXXX: sono i premi personali dell''Area Membri (12%)',
    'CODICI AMICA15-XXXXXX (e AMICA12-XXXXXX presi prima dell''11 dicembre 2026): sono i premi personali dell''Area Membri (15%, i vecchi AMICA12 12%)'),
    'Se una cliente dice che un AMICA12 non funziona', 'Se una cliente dice che un codice Amica non funziona')
 where id = 9;

update change_log c set after = jsonb_build_object('titolo', f.titolo, 'testo_it', f.testo_it, 'testo_en', f.testo_en)
  from cs_faq f where c.source = 'migration_0241' and c.tbl = 'cs_faq' and c.row_id = f.id::text;
update change_log c set after = jsonb_build_object('contenuto', k.contenuto)
  from cs_knowledge k where c.source = 'migration_0241' and c.tbl = 'cs_knowledge' and c.row_id = k.id::text;
