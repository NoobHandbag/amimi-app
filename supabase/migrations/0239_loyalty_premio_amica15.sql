-- 0239 (Premia, 11-12-2026): il premio Amica passa dal 12% al 15%, per sempre (decisione dell'owner dell'11-12:
-- "sconto al 15", poi "lascialo sempre al 15"). Regola del runbook Premia (sez. 12, "per cambiare un premio si crea una
-- chiave nuova"): nuova riga `amica15` (100 punti, 15%) e lotto nuovo di 300 codici `AMICA15-XXXXXX` creati in Shopify
-- dal connettore l'11-12 (un discount per codice, 15%, uso singolo, nessuna scadenza, non cumulabile, titolo
-- "Premia - Amica 15% (lotto 2026-12-11) <codice>"). `amica12` si spegne ma resta: i suoi codici gia' riscattati
-- restano validi al 12% e la pagina li mostra ancora come 12% (valore della loro riga). I 963 codici AMICA12 liberi
-- restano nel pool, inutilizzati, e in Shopify.
-- I codici NON stanno in questo file (repo pubblico): il pool si carica a parte con SQL come i lotti di prima (runbook
-- Premia sez. 4), DOPO questa migrazione (la riga serve alla chiave esterna) e PRIMA della 0240, che accende il premio.
-- Questa migrazione crea solo la riga, SPENTA. L'accensione e' la 0240.

insert into loyalty_rewards (key, label, cost_points, kind, value, active, sort) values
  ('amica15', 'Amica Amimì: 15% sul tuo prossimo ordine (non cumulabile con altri codici)', 100, 'percentage', 15, false, 4)
on conflict (key) do nothing;
