-- 0231: ask_select in sola lettura (2026-12-08, piano dell'audit di dicembre, B16 punto e).
-- ask_select esegue l'SQL scritto dal modello (ask-data, assistant, tool ask_data di mcp) come ruolo ask_ro. La
-- denylist a parole non basta da sola a escludere le scritture: i diritti di pg_net sono dati a PUBLIC da
-- supabase_admin e postgres non li puo' togliere (vedi 0227). Da qui la transazione passa in sola lettura PRIMA
-- dell'execute: qualunque scrittura, coda di pg_net compresa, fallisce con 25006 qualunque sia il grant.
-- Tutto il resto e' identico alla definizione viva letta con pg_get_functiondef il 08-12: guardie, timeout 5 s,
-- tetto 200 righe. create or replace tiene proprietario (ask_ro) e grant (ask_ro e service_role); postgres e' membro
-- di ask_ro (0121), quindi puo' sostituirla.
-- Ogni chiamata RPC di PostgREST e' una transazione sua: la sola lettura vale fino alla fine di quella chiamata e non
-- tocca nessun altro. Nessun'altra funzione e nessun cron chiamano ask_select (verificato sul vivo il 08-12).
begin;

create or replace function public.ask_select(q text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare r jsonb;
begin
  if q !~* '^\s*select' then raise exception 'solo query SELECT sono consentite'; end if;
  if q ~* ';\s*\S' then raise exception 'una sola query alla volta'; end if;
  if q like '%--%' or q like '%/*%' then raise exception 'commenti non consentiti nella query'; end if;
  if q ~* '\m(insert|update|delete|drop|alter|truncate|grant|revoke|create|comment|copy|vacuum|merge|call|do)\M'
    then raise exception 'query non consentita'; end if;
  if q ~* '\m(net|cron|vault|dblink|lo_import|lo_export|pg_read_file|pg_read_binary_file|pg_ls_dir|pg_sleep|pg_settings|current_setting|set_config|http_get|http_post|pg_stat_file|pg_authid|pg_shadow)\M'
    then raise exception 'riferimento non consentito'; end if;
  perform set_config('transaction_read_only', 'on', true);
  perform set_config('statement_timeout', '5000', true);
  execute 'select coalesce(jsonb_agg(t), ''[]''::jsonb) from (select * from (' || q || ') sub limit 200) t' into r;
  return r;
end $function$;

do $$
declare
  f record;
begin
  select pg_get_userbyid(p.proowner) as owner, p.prosecdef, p.proacl::text as acl, p.prosrc
    into f
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'ask_select';
  if f.owner <> 'ask_ro' then raise exception 'ask_select: proprietario % invece di ask_ro', f.owner; end if;
  if not f.prosecdef then raise exception 'ask_select: non e'' piu'' security definer'; end if;
  if position('transaction_read_only' in f.prosrc) = 0 then raise exception 'ask_select: manca la sola lettura'; end if;
  if has_function_privilege('anon', 'public.ask_select(text)', 'execute')
     or has_function_privilege('authenticated', 'public.ask_select(text)', 'execute') then
    raise exception 'ask_select: eseguibile da anon o authenticated (acl %)', f.acl;
  end if;
  if not has_function_privilege('service_role', 'public.ask_select(text)', 'execute') then
    raise exception 'ask_select: service_role ha perso l''execute (acl %)', f.acl;
  end if;
end $$;

commit;
