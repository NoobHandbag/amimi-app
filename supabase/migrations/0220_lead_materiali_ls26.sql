-- 0220: voce "Materiali e origine" di lead_knowledge allineata alla line sheet 2026 (pagina amimi-trade v8,
-- migr 0203 e 0206). Residuo del caso 24 di CASI_APERTI, chiuso il 07-12-2026 su incarico di Dan.
-- La voce del 25-09 (migr 0145) nominava Maria, Valentina e le cover, che dal 20-11 non sono piu' nella line sheet:
-- un'email poteva proporre a un negozio modelli che non puo' ordinare. Restano i sei modelli della line sheet e la
-- regola del cotone (mai Italia, mai India), che vale anche per gli accessori in cotone se un negozio li nomina.
-- Solo dati del modulo lead_* (Regola Ferrea 19): una riga. Le bozze gia' scritte in lead_drafts non si toccano.
-- Rieseguibile: update per titolo, controllo finale con RAISE.

update lead_knowledge set updated_at = now(),
  contenuto = 'Le borse in pelle della line sheet (Lea, Lea in cavallino, Lea Maxi) e Agata e Annie sono fatte in Italia con artigiani italiani. Nina e Nina Maxi sono fatte a mano in cotone 100% naturale: NON scrivere mai che sono fatte in Italia e NON nominare mai l''India. La stessa regola vale per gli accessori in cotone, che non sono nella line sheet: nelle email non si propongono. Tratti distintivi: forme essenziali, colore, materiali scelti uno per uno, prezzo pensato per l''acquisto d''impulso.'
where titolo like 'Materiali e origine%';

do $$
declare n_ok int; n_old int;
begin
  select count(*) into n_ok from lead_knowledge
    where attiva and titolo like 'Materiali e origine%'
      and contenuto like 'Le borse in pelle della line sheet (Lea, Lea in cavallino, Lea Maxi)%'
      and contenuto like '%NON nominare mai l''India%';
  select count(*) into n_old from lead_knowledge
    where titolo like 'Materiali e origine%' and contenuto ~ 'Maria|Valentina|Laptop Cover|Sunglass Cover|Airpod Cover';
  if n_ok <> 1 then raise exception '0220: attesa 1 voce "Materiali e origine" allineata, trovate %', n_ok; end if;
  if n_old <> 0 then raise exception '0220: restano % voci "Materiali e origine" con Maria, Valentina o le cover', n_old; end if;
end $$;
