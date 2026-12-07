-- 0226: l'assistente non legge dati personali delle clienti, e igiene di grant e policy (2026-12-07, decisioni di Dan).
-- (1) ask_ro (il ruolo di ask_select, dietro ask-data, assistant e il tool ask_data di mcp) perde nomi, cognomi ed email:
--     SELECT per colonna su tabelle e viste che li hanno, senza quelle colonne. Una colonna nuova non entra da sola.
-- (2) igiene: cs_knowledge solo service_role; due policy SELECT senza il filtro del dominio del team lo prendono;
--     funzioni di trigger e refresh_health_log non eseguibili da anon e authenticated.
-- (3) uptime_stato() per il monitor uptime.
begin;

do $$
declare
  r record;
  cols text;
  -- relazione -> colonne personali escluse per ask_ro
  escl constant jsonb := jsonb_build_object(
    'shopify_orders',          jsonb_build_array('customer_name', 'email'),
    'qromo_sales',             jsonb_build_array('nome', 'cognome'),
    'gifts_offline',           jsonb_build_array('nome', 'cognome'),
    'v_clienti_rfm',           jsonb_build_array('email'),
    'v_digest_ordini_14gg',    jsonb_build_array('customer_name'),
    'v_spedizioni_eccezioni',  jsonb_build_array('customer_name'),
    'loyalty_ugc',             jsonb_build_array('testo', 'consenso_testo', 'firma')
  );
begin
  for r in select key as rel, value as ex from jsonb_each(escl) loop
    if not has_table_privilege('ask_ro', ('public.' || r.rel)::regclass, 'SELECT') then
      raise notice '%: ask_ro non la legge, niente da fare', r.rel;
      continue;
    end if;
    select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into cols
      from information_schema.columns
     where table_schema = 'public' and table_name = r.rel
       and not (column_name = any (select jsonb_array_elements_text(r.ex)));
    if (select count(*) from information_schema.columns c where c.table_schema = 'public' and c.table_name = r.rel
          and c.column_name = any (select jsonb_array_elements_text(r.ex))) <> jsonb_array_length(r.ex) then
      raise exception '%: colonne attese % non tutte presenti', r.rel, r.ex;
    end if;
    execute format('revoke select on public.%I from ask_ro', r.rel);
    execute format('grant select (%s) on public.%I to ask_ro', cols, r.rel);
  end loop;
end $$;

-- prova: ask_ro non legge piu' nessuna delle colonne escluse, e legge ancora le altre
do $$
begin
  if has_column_privilege('ask_ro', 'public.shopify_orders', 'email', 'SELECT')
     or has_column_privilege('ask_ro', 'public.shopify_orders', 'customer_name', 'SELECT')
     or has_column_privilege('ask_ro', 'public.qromo_sales', 'cognome', 'SELECT')
     or has_column_privilege('ask_ro', 'public.gifts_offline', 'nome', 'SELECT')
     or has_column_privilege('ask_ro', 'public.v_clienti_rfm', 'email', 'SELECT')
     or has_column_privilege('ask_ro', 'public.v_spedizioni_eccezioni', 'customer_name', 'SELECT')
     or has_column_privilege('ask_ro', 'public.loyalty_ugc', 'firma', 'SELECT') then
    raise exception 'ask_ro legge ancora dati personali';
  end if;
  if not has_column_privilege('ask_ro', 'public.shopify_orders', 'net_total', 'SELECT')
     or not has_column_privilege('ask_ro', 'public.qromo_sales', 'prezzo', 'SELECT') then
    raise exception 'ask_ro ha perso colonne che servono';
  end if;
end $$;

-- (2) igiene
revoke all on public.cs_knowledge from anon, authenticated;

-- (3) per il monitor uptime di GitHub, che dalla 0228 non legge piu' shopify_stock con la chiave pubblica: solo l'ora
--     dell'ultimo giro dello stock
create or replace function public.uptime_stato()
returns timestamptz
language sql stable security definer set search_path = public
as $$ select max(synced_at) from public.shopify_stock $$;
revoke execute on function public.uptime_stato() from public;
grant execute on function public.uptime_stato() to anon, authenticated, service_role;

alter policy cs_sends_sel on public.cs_sends
  using ((select public.email_del_team((auth.jwt() ->> 'email'::text))));
alter policy shipping_status_read_authenticated on public.shipping_status
  using ((select public.email_del_team((auth.jwt() ->> 'email'::text))));

revoke execute on function public.lead_reviews_apply() from public, anon, authenticated;
revoke execute on function public.lead_touches_apply() from public, anon, authenticated;
revoke execute on function public.refresh_health_log() from public, anon, authenticated;

commit;
