-- Rollback della 0237_pulizia_a2 (piano audit A2). Da lanciare con apply_migration (nome: rollback_0237_pulizia_a2) solo
-- su decisione esplicita. La tabella torna vuota come era; flag e alias tornano dal change_log scritto dalla 0237.
-- mat-api non scrive piu' in ai_compila_log: per riaverla viva va ripristinata anche la versione precedente della edge.
begin;

create table if not exists public.ai_compila_log (
  id           uuid primary key default gen_random_uuid(),
  at           timestamptz not null default now(),
  chi          text not null,
  email        text,
  target       text not null check (target in ('materiale','fornitore','ordine_prodotti')),
  n_immagini   integer not null default 0,
  input_hash   text,
  testo        text,
  modello      text,
  ms           integer,
  output       jsonb,
  errore       text,
  esito        text check (esito in ('proposto','confermato','modificato','scartato','errore')),
  ref_tabella  text,
  ref_id       text,
  esito_at     timestamptz
);
create index if not exists ai_compila_log_at_idx on public.ai_compila_log (at desc);
alter table public.ai_compila_log enable row level security;
revoke all on public.ai_compila_log from anon, authenticated;

insert into public.app_flags (key, value)
select row_id, before->>'value' from public.change_log
 where tbl = 'app_flags' and op = 'flag_delete' and after->>'migr' = '0237_pulizia_a2'
on conflict (key) do nothing;

-- prima l'indice non univoco, poi i doppioni (con l'UNIQUE l'insert fallirebbe)
create index if not exists product_aliases_name_idx on public.product_aliases (shopify_name_norm);
drop index if exists public.product_aliases_name_uq;
insert into public.product_aliases (id, shopify_name, codice, source, created_at)
select row_id::uuid, before->>'shopify_name', before->>'codice', before->>'source', (before->>'created_at')::timestamptz
  from public.change_log
 where tbl = 'product_aliases' and op = 'alias_doppio_delete' and after->>'migr' = '0237_pulizia_a2'
on conflict (id) do nothing;

commit;
