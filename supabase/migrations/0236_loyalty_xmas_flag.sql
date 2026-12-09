-- 0236: flag della veste di Natale 2026 dell'Area Membri ("Mimi' sotto la neve", brief del 09-12-2026).
-- Flag a valore, letto da loyalty-proxy v17 con readFlagFor: 'false' = spento per tutte (default), 'true' = acceso per
-- tutte, una lista di shopify_customer_id separati da virgola = acceso solo per loro (prova del team prima del lancio).
-- Solo grafica: nessun punto, nessuna scrittura. Rollback = 'false', effetto alla prossima apertura della pagina.
-- Dal 7 gennaio 2027 (data di Roma) proxy e pagina la spengono da sole anche a flag acceso.
insert into app_flags (key, value) values ('loyalty_xmas_enabled', 'false') on conflict (key) do nothing;
