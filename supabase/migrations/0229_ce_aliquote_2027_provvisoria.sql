-- 0229: riga 2027 di ce_imposte_aliquote, copia provvisoria della 2026 (2026-12-08, piano audit B18a, CASI_APERTI n.64 a).
-- v_ce_imposte_stimate fa JOIN interno su a.anno = t.year: senza la riga dell'anno, dal 1 gennaio 2027 le righe IRES e
-- IRAP stimate sparirebbero dal CE Totale senza nessun errore. Le aliquote 2027 restano quelle del 2026 finche' lo
-- Studio non le conferma; si cambiano con una migrazione sulla riga 2027. Nessun cambio di grant, nessuna vista toccata.
-- Idempotente: se la riga 2027 c'e' gia' non la tocca.
begin;

do $$
declare n2026 int; n2027_prima int; n2027 int;
begin
  select count(*) into n2026 from public.ce_imposte_aliquote where anno = 2026;
  if n2026 <> 1 then
    raise exception '0229: attesa 1 riga 2026 in ce_imposte_aliquote, trovate %', n2026;
  end if;
  select count(*) into n2027_prima from public.ce_imposte_aliquote where anno = 2027;

  insert into public.ce_imposte_aliquote (anno, ires, irap, note)
  select 2027, ires, irap,
         'Provvisoria, da confermare: copia delle aliquote 2026 (migr 0229, 08-12-2026). Da confermare con lo Studio CSSF.'
    from public.ce_imposte_aliquote
   where anno = 2026
  on conflict (anno) do nothing;

  select count(*) into n2027 from public.ce_imposte_aliquote where anno = 2027;
  if n2027 <> 1 then
    raise exception '0229: attesa 1 riga 2027 dopo l''insert, trovate % (prima %)', n2027, n2027_prima;
  end if;
  raise notice '0229: riga 2027 %', case when n2027_prima = 0 then 'inserita' else 'gia'' presente, non toccata' end;
end $$;

commit;
