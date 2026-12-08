-- Prova viva della migr 0231: ask_select lascia la transazione in sola lettura, quindi nessuna scrittura (coda di
-- pg_net compresa) puo' partire dall'SQL dell'assistente. Non gira in CI (come gli altri tests/*.sql): si lancia a mano
-- dopo l'apply, con execute_sql o psql, come postgres (membro di ask_ro). SOLA LETTURA: l'unica scrittura tentata e'
-- un update con "where false" su una tabella senza dati sensibili, che deve fallire con 25006; il blocco finisce SEMPRE
-- con raise 'TEST_OK ...' (o con l'errore del controllo fallito), quindi torna indietro intero.
-- Atteso: ERROR "TEST_OK ask_select sola lettura".
do $$
declare
  r jsonb;
  bloccata boolean := false;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'la prova parte gia'' in sola lettura: lanciarla in una transazione normale';
  end if;

  -- A: una lettura normale funziona ancora, con lo stesso risultato di prima
  r := public.ask_select('select 1 as uno');
  if r is distinct from '[{"uno": 1}]'::jsonb then raise exception 'A: ask_select ha risposto %', r; end if;

  -- B: dopo la chiamata la transazione e' in sola lettura
  if current_setting('transaction_read_only') <> 'on' then
    raise exception 'B: dopo ask_select transaction_read_only = %', current_setting('transaction_read_only');
  end if;

  -- C: una scrittura nella stessa transazione fallisce con 25006
  begin
    update public.app_guides set updated_at = updated_at where false;
  exception when read_only_sql_transaction then
    bloccata := true;
  end;
  if not bloccata then raise exception 'C: la scrittura dopo ask_select non e'' stata bloccata'; end if;

  -- D: le guardie di testo ci sono ancora
  begin
    perform public.ask_select('delete from public.app_guides');
    raise exception 'D: una query non SELECT e'' passata';
  exception when raise_exception then
    if sqlerrm not like 'solo query SELECT%' then raise; end if;
  end;

  raise exception 'TEST_OK ask_select sola lettura';
end $$;
