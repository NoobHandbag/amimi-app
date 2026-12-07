-- 0218_reclose_giugno_vendita_matrimonio.sql (2026-12-07, OK owner in chat: "Yes, it was the wedding")
--
-- CASI_APERTI n.3: nella situazione contabile del commercialista al 30/06 c'e' una fattura "vendite Italia" da 1.316,00
-- netto che l'app non aveva. E' la vendita delle 14 Annie personalizzate per un matrimonio del 09-06 (14 x 94,00), che
-- l'import dal Foglio aveva scritto in gifts_offline come omaggio e la 0156 come 'vendita_fuori_fatturato' a 1.040,00
-- lordi (852,46 netti, fuori dalla base del compenso soci). Il dato e' stato corretto PRIMA di questa migrazione con due
-- chiamate write-api (Regola Ferrea 13, force per il mese chiuso, before-image in change_log):
--   1. `gift` kind 'vendita_manuale', prezzo 1.605,52 lordi (= 1.316,00 x 1,22), cogs 15,00 x 14 = 210,00 (invariato);
--   2. `row_delete` della riga vecchia d8bb3b78-c823-4c7c-94eb-98e0d943b9cf.
-- 'vendita_manuale' e' il tipo per una vendita fuori Qromo/Shopify che entra nella base del compenso soci
-- (Regole_Finanziarie.md). Il CE Amimi non legge gifts_offline: si muove solo il CE Totale.
--
-- Qui si ri-chiude giugno in ce_snapshots. Guardie: prima, le uniche righe di giugno diverse dal live sono quelle attese
-- (solo CE Totale); dopo, nessuna riga di nessun mese chiuso diversa dal live. Before/after in change_log.

create temp table _ce0218 on commit drop as
select s.id, s.ce, s.year, s.month, s.snapshot, s.closed_at, s.closed_by, l.j
  from ce_snapshots s
  join (select 'amimi'::text ce, year, month, to_jsonb(a) j from v_ce_amimi_summary a
        union all
        select 'totale', year, month, to_jsonb(t) from v_ce_totale t) l
    on l.ce = s.ce and l.year = s.year and l.month = s.month
 where s.year = 2026 and s.month = 6;

do $$
declare v_n int; v_diff text;
begin
  select count(*) into v_n from _ce0218;
  if v_n <> 2 then raise exception '0218: attesi 2 snapshot di giugno (amimi, totale), trovati %', v_n; end if;

  select string_agg(ce || ':' || k || ' ' || round((j->>k)::numeric - (snapshot->>k)::numeric, 2), ', ' order by ce, k)
    into v_diff
    from _ce0218, jsonb_object_keys(snapshot) k
   where k not in ('year', 'month')
     and abs((j->>k)::numeric - (snapshot->>k)::numeric) > 0.005;
  if v_diff is distinct from 'totale:base_compenso_soci 1316.00, totale:compenso_soci -32.90, totale:mc1 430.64, totale:mc2 430.64, totale:offline_lordo 565.52, totale:offline_netto 463.54, totale:omni_netto 463.54' then
    raise exception '0218: giugno non si muove della sola vendita del matrimonio attesa: %', coalesce(v_diff, '(nessuna differenza)');
  end if;
end $$;

insert into change_log (tbl, row_id, op, before, after, chi, source)
select 'ce_snapshots', ce || '-' || year || '-' || month, 'reclose',
       snapshot || jsonb_build_object('_closed_at', closed_at, '_closed_by', closed_by),
       snapshot || (j - 'year' - 'month'),
       'reclose-giugno-vendita-matrimonio-2026-12-07', 'claude-code-migration'
  from _ce0218
 where ce = 'totale';

update ce_snapshots s
   set snapshot = s.snapshot || (t.j - 'year' - 'month'),
       closed_at = now(), closed_by = 'claude-code (0218: vendita matrimonio fatturata a giugno, caso 3, OK owner 07-12)'
  from _ce0218 t
 where s.id = t.id and t.ce = 'totale';

do $$
declare v_diff text;
begin
  select string_agg(s.ce || '-' || s.month || ' ' || k, ', ') into v_diff
    from ce_snapshots s
    join (select 'amimi'::text ce, year, month, to_jsonb(a) j from v_ce_amimi_summary a
          union all
          select 'totale', year, month, to_jsonb(t) from v_ce_totale t) l
      on l.ce = s.ce and l.year = s.year and l.month = s.month,
         jsonb_object_keys(s.snapshot) k
   where k not in ('year', 'month')
     and abs((l.j->>k)::numeric - (s.snapshot->>k)::numeric) > 0.005;
  if v_diff is not null then raise exception '0218: dopo la ri-chiusura restano righe diverse dal live: %', v_diff; end if;
end $$;
