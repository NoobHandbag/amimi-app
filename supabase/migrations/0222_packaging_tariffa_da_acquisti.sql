-- 0222_packaging_tariffa_da_acquisti.sql (2026-12-07, decisione di Dan, casi aperti 2 e 21 dell'hub)
--
-- Il packaging del CE era una formula con costanti scritte a mano nel 2026 (3,71 a pezzo + 1,00 a ordine online:
-- adesivi 0,50, velina 0,10, sacchetto 1,85, nastro 0,76, scatola 1,00). Gli acquisti veri feb-nov 2026 sono stati
-- 3.193,45 contro 8.153,57 modellati (1,71 a pezzo); il sacchetto in fattura SIPEC del 31-10 costa 0,525 + IVA.
-- Rapporto: hub `Cowork12/projects/CE_Spedizioni_Packaging_2026-12/`.
--
-- Regola nuova, DA LUGLIO 2026 (i mesi chiusi gen-giu non si riaprono: tengono la formula vecchia):
--   tariffa a pezzo = acquisti PACKAGING approvati degli ultimi 12 mesi / pezzi venduti negli stessi 12 mesi
--                     (finestra che finisce nel mese stesso), x 1,25 di margine di prudenza (idea di Dan: copre il
--                     packaging finito in altre categorie). Niente piu' quota a ordine.
--   Si ricalcola da sola: e' una vista viva, quindi cambia quando il carico mensile delle spese registra gli acquisti
--   del mese; un mese chiuso resta fermo nel suo snapshot.
--   Pezzi = gli stessi del CE Totale: righe Shopify senza GIFT_CARD + Qromo + gifts_offline.
--
-- 1) v_ce_packaging_tariffa: mese per mese pezzi, acquisti, finestre di 12 mesi, tariffa base e tariffa con margine,
--    e due segnali di taratura letti da ce-guard: variazione della tariffa sul mese prima e mesi senza acquisti.
--    (Un confronto accantonato contro acquisti sui 12 mesi era stato provato: con la storia corta del 2026, gennaio
--    ha 6 pezzi e tariffa 15,76, suonava da subito senza dire niente di utile.)
-- 2) ce_packaging_costo(year, month, pezzi, ordini): costo POSITIVO del packaging del mese; tariffa x pezzi dove la
--    regola e' in uso, altrimenti la formula vecchia.
-- 3) v_ce_totale e v_ce_amimi usano la funzione; v_margine_ordine e v_margine_sku la stessa tariffa via join.
-- Guardie in fondo: mesi chiusi fermi al centesimo, giugno con la formula vecchia, luglio con la nuova.

------------------------------------------------------------------------------------------------ 1) tariffa
create or replace view public.v_ce_packaging_tariffa as
with pz as (
  select year, month, sum(q) as pezzi from (
    select year, month, quantita as q from public.shopify_line_items
     where year is not null and codice_norm is distinct from 'GIFT_CARD'
    union all select year, month, quantita from public.qromo_sales where year is not null
    union all select year, month, quantita from public.gifts_offline where year is not null
  ) u group by year, month
), acq as (
  select year, month, -sum(costo) as acquisti
    from public.expenses
   where status = 'approved' and categoria = 'PACKAGING' and year is not null
   group by year, month
), mesi as (
  select year, month from pz union select year, month from acq
), base as (
  select m.year, m.month, coalesce(pz.pezzi, 0)::numeric as pezzi, coalesce(acq.acquisti, 0)::numeric as acquisti
    from mesi m
    left join pz on pz.year = m.year and pz.month = m.month
    left join acq on acq.year = m.year and acq.month = m.month
   where m.month between 1 and 12
), win as (
  select b.*,
         sum(b.acquisti) over w as acquisti_12m,
         sum(b.pezzi) over w as pezzi_12m
    from base b
  window w as (order by b.year * 12 + b.month range between 11 preceding and current row)
), tar as (
  select win.*,
         round(win.acquisti_12m / nullif(win.pezzi_12m, 0), 4) as tariffa_base
    from win
)
select tar.year, tar.month, tar.pezzi, tar.acquisti, tar.acquisti_12m, tar.pezzi_12m,
       tar.tariffa_base,
       1.25::numeric as margine,
       round(tar.tariffa_base * 1.25, 2) as tariffa,
       (tar.year * 12 + tar.month) >= (2026 * 12 + 7) as in_uso,
       round(tar.tariffa_base / nullif(lag(tar.tariffa_base) over o, 0) - 1, 4) as variazione_tariffa,
       (tar.year * 12 + tar.month) - max(case when tar.acquisti > 0 then tar.year * 12 + tar.month end) over o as mesi_senza_acquisti
  from tar
window o as (order by tar.year * 12 + tar.month rows between unbounded preceding and current row);

comment on view public.v_ce_packaging_tariffa is
  'Packaging del CE dal 2026-07 (migr 0222): tariffa = acquisti PACKAGING 12 mesi / pezzi 12 mesi x 1,25. Taratura letta da ce-guard (ce_packaging_taratura) sull''ultimo mese finito: variazione_tariffa oltre +-25% sul mese prima (una spesa sbagliata in PACKAGING o un grosso ordine di scorta) o mesi_senza_acquisti >= 4 (acquisti finiti in altre categorie: la tariffa si svuota).';

grant select on public.v_ce_packaging_tariffa to anon, authenticated, service_role, ask_ro;

------------------------------------------------------------------------------------------------ 2) funzione
create or replace function public.ce_packaging_costo(p_year integer, p_month integer, p_pezzi numeric, p_ordini numeric)
returns numeric language sql stable as $$
  select coalesce(
    (select t.tariffa * coalesce(p_pezzi, 0) from public.v_ce_packaging_tariffa t
      where t.year = p_year and t.month = p_month and t.in_uso and t.tariffa is not null),
    3.71 * coalesce(p_pezzi, 0) + 1.00 * coalesce(p_ordini, 0))
$$;

comment on function public.ce_packaging_costo(integer, integer, numeric, numeric) is
  'Costo positivo del packaging di un mese (migr 0222): tariffa di v_ce_packaging_tariffa x pezzi dal 2026-07, prima 3,71 x pezzi + 1,00 x ordini online.';

------------------------------------------------------------------------------------------------ 3) viste
do $$
declare
  def text;
  r record;
begin
  -- v_ce_totale
  def := pg_get_viewdef('public.v_ce_totale'::regclass);
  for r in select * from (values
      ('(- ((3.71 * ((COALESCE(sl.pezzi, (0)::numeric) + COALESCE(qr.pezzi, (0)::numeric)) + COALESCE(gf.pezzi, (0)::numeric))) + (COALESCE(so.ordini, (0)::bigint))::numeric))',
       '(- ce_packaging_costo(p.year, p.month, ((COALESCE(sl.pezzi, (0)::numeric) + COALESCE(qr.pezzi, (0)::numeric)) + COALESCE(gf.pezzi, (0)::numeric)), (COALESCE(so.ordini, (0)::bigint))::numeric))')
    ) v(vecchio, nuovo) loop
    if (length(def) - length(replace(def, r.vecchio, ''))) / length(r.vecchio) <> 1 then
      raise exception '0222: in v_ce_totale "%" non compare esattamente una volta', r.vecchio;
    end if;
    def := replace(def, r.vecchio, r.nuovo);
  end loop;
  execute 'create or replace view public.v_ce_totale as ' || def;

  -- v_ce_amimi (brand: online + Qromo, senza gift)
  def := pg_get_viewdef('public.v_ce_amimi'::regclass);
  for r in select * from (values
      ('(- ((3.71 * (COALESCE(sl.pezzi, (0)::numeric) + COALESCE(qr.pezzi, (0)::numeric))) + (COALESCE(so.ordini, (0)::bigint))::numeric))',
       '(- ce_packaging_costo(p.year, p.month, (COALESCE(sl.pezzi, (0)::numeric) + COALESCE(qr.pezzi, (0)::numeric)), (COALESCE(so.ordini, (0)::bigint))::numeric))')
    ) v(vecchio, nuovo) loop
    if (length(def) - length(replace(def, r.vecchio, ''))) / length(r.vecchio) <> 1 then
      raise exception '0222: in v_ce_amimi "%" non compare esattamente una volta', r.vecchio;
    end if;
    def := replace(def, r.vecchio, r.nuovo);
  end loop;
  execute 'create or replace view public.v_ce_amimi as ' || def;

  -- v_margine_ordine: stessa tariffa del mese dell'ordine (join, non la funzione: una chiamata per ordine)
  def := pg_get_viewdef('public.v_margine_ordine'::regclass);
  if (length(def) - length(replace(def, '((3.71 * li.pezzi) + 1.00)', ''))) / length('((3.71 * li.pezzi) + 1.00)') <> 3 then
    raise exception '0222: in v_margine_ordine la formula del packaging non compare esattamente tre volte';
  end if;
  def := replace(def, '((3.71 * li.pezzi) + 1.00)', 'COALESCE((pt.tariffa * li.pezzi), ((3.71 * li.pezzi) + 1.00))');
  for r in select * from (values
      ('JOIN li ON ((li.order_id = o.order_id))',
       'JOIN li ON ((li.order_id = o.order_id)) LEFT JOIN v_ce_packaging_tariffa pt ON (((pt.year = o.year) AND (pt.month = o.month) AND pt.in_uso AND (pt.tariffa IS NOT NULL)))')
    ) v(vecchio, nuovo) loop
    if (length(def) - length(replace(def, r.vecchio, ''))) / length(r.vecchio) <> 1 then
      raise exception '0222: in v_margine_ordine "%" non compare esattamente una volta', r.vecchio;
    end if;
    def := replace(def, r.vecchio, r.nuovo);
  end loop;
  execute 'create or replace view public.v_margine_ordine as ' || def;

  -- v_margine_sku: ramo online (quota a ordine allocata sulla riga) e ramo Qromo
  def := pg_get_viewdef('public.v_margine_sku'::regclass);
  for r in select * from (values
      ('((3.71 * l.quantita) + (1.00 * q.quota)) AS packaging',
       'COALESCE((pt.tariffa * l.quantita), ((3.71 * l.quantita) + (1.00 * q.quota))) AS packaging'),
      ('CROSS JOIN LATERAL',
       'LEFT JOIN v_ce_packaging_tariffa pt ON (((pt.year = l.year) AND (pt.month = l.month) AND pt.in_uso AND (pt.tariffa IS NOT NULL))) CROSS JOIN LATERAL'),
      ('(3.71 * s.quantita),',
       'COALESCE((pt2.tariffa * s.quantita), (3.71 * s.quantita)),'),
      ('FROM qromo_sales s',
       'FROM (qromo_sales s LEFT JOIN v_ce_packaging_tariffa pt2 ON (((pt2.year = s.year) AND (pt2.month = s.month) AND pt2.in_uso AND (pt2.tariffa IS NOT NULL))))')
    ) v(vecchio, nuovo) loop
    if (length(def) - length(replace(def, r.vecchio, ''))) / length(r.vecchio) <> 1 then
      raise exception '0222: in v_margine_sku "%" non compare esattamente una volta', r.vecchio;
    end if;
    def := replace(def, r.vecchio, r.nuovo);
  end loop;
  execute 'create or replace view public.v_margine_sku as ' || def;
end $$;

------------------------------------------------------------------------------------------------ guardie
do $$
declare
  v_diff text;
  v_giu numeric;
  v_lug numeric;
  v_pz numeric;
  v_ord numeric;
  v_tar numeric;
begin
  -- (a) i mesi chiusi non si muovono: ogni colonna numerica del CE vivo uguale allo snapshot
  select string_agg(format('%s %s-%s %s', s.ce, s.year, s.month, k), ', ') into v_diff
  from ce_snapshots s
  join lateral (
    select to_jsonb(t) as j from v_ce_totale t where s.ce = 'totale' and t.year = s.year and t.month = s.month
    union all
    select to_jsonb(a) from v_ce_amimi_summary a where s.ce = 'amimi' and a.year = s.year and a.month = s.month
  ) l on true
  cross join lateral jsonb_object_keys(l.j) k
  where k not in ('year', 'month')
    and jsonb_typeof(l.j->k) = 'number' and jsonb_typeof(s.snapshot->k) = 'number'
    and abs((l.j->>k)::numeric - (s.snapshot->>k)::numeric) > 0.005;
  if v_diff is not null then raise exception '0222: i mesi chiusi si muovono: %', v_diff; end if;

  -- (b) giugno 2026 (chiuso) con la formula vecchia, luglio con la tariffa
  select -packaging into v_giu from v_ce_totale where year = 2026 and month = 6;
  select online_pezzi + offline_pezzi into v_pz from v_ce_totale where year = 2026 and month = 6;
  select count(*) into v_ord from shopify_orders where year = 2026 and month = 6;
  if abs(v_giu - (3.71 * v_pz + v_ord) + coalesce((select packaging from ce_totale_manual where year = 2026 and month = 6), 0)) > 0.005 then
    raise exception '0222: giugno non e'' piu'' 3,71 x pezzi + ordini (% contro %)', v_giu, 3.71 * v_pz + v_ord;
  end if;
  select -packaging, online_pezzi + offline_pezzi into v_lug, v_pz from v_ce_totale where year = 2026 and month = 7;
  select tariffa into v_tar from v_ce_packaging_tariffa where year = 2026 and month = 7;
  if v_tar is null or v_tar < 1 or v_tar > 4 or abs(v_lug - v_tar * v_pz) > 0.005 then
    raise exception '0222: luglio non usa la tariffa (packaging %, tariffa %, pezzi %)', v_lug, v_tar, v_pz;
  end if;
end $$;
