// write-api/lib.ts — helper PURI condivisi (2026-09-14, audit gate blocco 1).
// Modulo puro: importabile sia da Deno (l'edge) sia da Node 24 (i test, che strippano i tipi).
// Niente sintassi TS esotica (no enum/namespace/parameter properties), nessun import.
//
// Perche' esiste: l'audit del 14-09 ha trovato che Number(payload.x) accetta null/''/[]  come 0 (finding A5:
// count azzera un codice, arrival_set scrive un acquisto negativo) e che new Date(x) legge le date col fuso
// (finding B4/B18/B39: a mezzanotte una scrittura cade nel giorno o nel mese sbagliato). Qui vivono le
// conversioni sicure, in un posto solo, con i loro test (tests/write_api_num.mjs).

// num: accetta SOLO un numero finito (typeof number, oppure una stringa numerica in notazione punto).
// Rifiuta (torna null) null, undefined, '', '  ', '12,50' (virgola), 'abc', [], {}, true/false, NaN, Infinity.
// opts: min, max (inclusivi), integer (deve essere intero), nonZero (diverso da 0). Fuori vincolo -> null.
export function num(
  v: unknown,
  opts?: { min?: number; max?: number; integer?: boolean; nonZero?: boolean },
): number | null {
  let n: number;
  if (typeof v === 'number') {
    n = v;
  } else if (typeof v === 'string') {
    const s = v.trim();
    if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
    n = Number(s);
  } else {
    return null;
  }
  if (!Number.isFinite(n)) return null;
  const o = opts ?? {};
  if (o.integer && !Number.isInteger(n)) return null;
  if (o.nonZero && n === 0) return null;
  if (o.min != null && n < o.min) return null;
  if (o.max != null && n > o.max) return null;
  return n;
}

// isoDate: SOLO 'YYYY-MM-DD' con data di calendario valida (nessun parsing a fuso). 2026-02-30 -> null.
export function isoDate(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dim = [31, (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (d > dim[mo - 1]) return null;
  return s;
}

// todayRome: la data di OGGI a Roma in 'YYYY-MM-DD'. Intl con timeZone, mai il fuso del server (UTC).
export function todayRome(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

// ymFromIso: {year, month} presi dalla STRINGA ISO (mai da new Date(): eviterebbe il fuso ma e' inutile).
export function ymFromIso(iso: string): { year: number; month: number } {
  return { year: Number(String(iso).slice(0, 4)), month: Number(String(iso).slice(5, 7)) };
}

// tok v2 (v21): nome -> CODICE. NFD senza diacritici, MAIUSCOLO, ogni sequenza non alfanumerica -> UN '_',
// niente '_' ai bordi. Identico al tokenizer del web (helpers.ts) per un solo codice da ogni ingresso.
export const tok = (s: unknown): string => String(s ?? '')
  .normalize('NFD').replace(/\p{M}/gu, '')
  .toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');

// cnorm: identico alla colonna generata products.codice_norm (upper + ogni spazio -> _).
export const cnorm = (s: unknown): string => String(s ?? '').toUpperCase().replace(/\s+/g, '_');

// Le 8 categorie di spesa vive in expenses (contate a DB il 14-09). EVENTI e' una categoria vera (riga
// nel CE). Una categoria fuori da questa lista sparisce da ogni riga del CE: si rifiuta all'ingresso.
export const VALID_CATEGORIE = ['COGS', 'EVENTI', 'LOGISTICA', 'MARKETING', 'OPEX', 'PACKAGING', 'SALARI', 'TASSE'];

// Modulo storico (v32, migr 0224): validazione delle righe dei due caricamenti, una riga alla volta. Restituisce la
// riga pulita oppure il motivo del rifiuto. Il motivo NON ripete mai il valore ricevuto: in clienti_storico_load un
// valore sbagliato puo' essere un'email in chiaro arrivata al posto dell'hash, e la risposta finisce nei log.
// Gli stessi vincoli stanno nella tabella (0224): qui servono a rispondere 422 leggibile prima di scrivere.
export const STORICO_HASH_RE = /^[0-9a-f]{64}$/;
export const CE_STORICO_VOCI = [
  'online_ordini', 'online_pezzi', 'online_lordo', 'online_netto',
  'offline_pezzi', 'offline_lordo', 'offline_netto',
  'b2b_pezzi', 'b2b_lordo', 'b2b_netto', 'omni_netto',
  'cogs', 'packaging', 'commissioni', 'logistica_var', 'resi',
  'salari', 'tasse', 'logistica_mag', 'opex', 'eventi', 'marketing',
  'mc1', 'mc2', 'compenso_soci',
];
// finestra di un ordine del vecchio store, uguale al vincolo clienti_storico_date della tabella: dal 2024 (apertura ad
// agosto 2024) al 15-02-2026, il giorno prima del primo ordine dell'app. Lo storico deve precedere SEMPRE l'app, perche'
// coorti e beh_canali lo danno per scontato (Gate 2 C6): un ordine del vecchio store dal 16-02 in poi non entra cosi'.
export const STORICO_PRIMO_GIORNO = '2024-01-01';
export const STORICO_ULTIMO_GIORNO = '2026-02-15';
// segni del CE, come in v_ce_totale (Gate 2 B2: un segno perso nel caricatore scriveva costi positivi senza errore)
export const CE_STORICO_COSTI = ['cogs', 'packaging', 'commissioni', 'logistica_var', 'resi', 'salari', 'tasse', 'logistica_mag', 'opex', 'eventi', 'marketing', 'compenso_soci'];
export const CE_STORICO_CONTEGGI = ['online_ordini', 'online_pezzi', 'offline_pezzi', 'b2b_pezzi'];

export type ClienteStorico = {
  email_hash: string; primo_ordine: string; secondo_ordine: string | null; ultimo_ordine: string;
  n_ordini: number; n_ordini_validi: number; lordo: number;
};
export function validaClienteStorico(r: unknown): { riga: ClienteStorico } | { motivo: string } {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { motivo: 'riga non e\' un oggetto' };
  const o = r as Record<string, unknown>;
  const h = typeof o.email_hash === 'string' ? o.email_hash : '';
  if (!STORICO_HASH_RE.test(h)) return { motivo: 'email_hash non e\' uno sha256 esadecimale minuscolo (64 caratteri)' };
  const primo = isoDate(o.primo_ordine), ultimo = isoDate(o.ultimo_ordine);
  if (!primo) return { motivo: 'primo_ordine non e\' una data YYYY-MM-DD' };
  if (!ultimo) return { motivo: 'ultimo_ordine non e\' una data YYYY-MM-DD' };
  if (ultimo < primo) return { motivo: 'ultimo_ordine prima di primo_ordine' };
  if (primo < STORICO_PRIMO_GIORNO) return { motivo: `primo_ordine prima del ${STORICO_PRIMO_GIORNO}: il vecchio store non c'era` };
  if (ultimo > STORICO_ULTIMO_GIORNO) return { motivo: `ultimo_ordine dopo il ${STORICO_ULTIMO_GIORNO}: lo storico deve precedere il primo ordine dell'app` };
  const n = num(o.n_ordini, { integer: true, min: 1 });
  if (n == null) return { motivo: 'n_ordini deve essere un intero >= 1' };
  const nv = num(o.n_ordini_validi, { integer: true, min: 0, max: n });
  if (nv == null) return { motivo: 'n_ordini_validi deve essere un intero fra 0 e n_ordini' };
  const lordo = num(o.lordo, { min: 0 });
  if (lordo == null) return { motivo: 'lordo deve essere un numero >= 0' };
  if (nv === 0 && lordo !== 0) return { motivo: 'lordo diverso da 0 senza ordini validi' };
  let secondo: string | null = null;
  if (n >= 2) {
    secondo = isoDate(o.secondo_ordine);
    if (!secondo) return { motivo: 'secondo_ordine obbligatorio (YYYY-MM-DD) con 2 o piu\' ordini' };
    if (secondo < primo || secondo > ultimo) return { motivo: 'secondo_ordine fuori da primo_ordine .. ultimo_ordine' };
  } else if (o.secondo_ordine != null && o.secondo_ordine !== '') {
    return { motivo: 'secondo_ordine presente con un solo ordine' };
  }
  return { riga: { email_hash: h, primo_ordine: primo, secondo_ordine: secondo, ultimo_ordine: ultimo, n_ordini: n, n_ordini_validi: nv, lordo: Math.round(lordo * 100) / 100 } };
}

export type CeStorico = { year: number; month: number; voce: string; importo: number };
export function validaCeStorico(r: unknown): { riga: CeStorico } | { motivo: string } {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { motivo: 'riga non e\' un oggetto' };
  const o = r as Record<string, unknown>;
  const y = num(o.year, { integer: true, min: 2024, max: 2025 });
  if (y == null) return { motivo: 'year deve essere 2024 o 2025 (dal 2026 il CE e\' vivo nell\'app)' };
  const m = num(o.month, { integer: true, min: 1, max: 12 });
  if (m == null) return { motivo: 'month deve essere un intero 1-12' };
  const voce = typeof o.voce === 'string' ? o.voce.trim() : '';
  if (!CE_STORICO_VOCI.includes(voce)) return { motivo: `voce non ammessa: ${voce.slice(0, 40)} (ammesse: ${CE_STORICO_VOCI.join(', ')})` };
  const imp = num(o.importo);
  if (imp == null) return { motivo: 'importo non e\' un numero (punto decimale, niente virgola)' };
  if (Math.abs(imp) >= 1e12) return { motivo: 'importo fuori scala' };
  if (CE_STORICO_COSTI.includes(voce) && imp > 0) return { motivo: `${voce} e' un costo: nel CE va negativo (o 0)` };
  if (CE_STORICO_CONTEGGI.includes(voce) && (!Number.isInteger(imp) || imp < 0)) return { motivo: `${voce} e' un conteggio: intero >= 0` };
  if (!CE_STORICO_COSTI.includes(voce) && !CE_STORICO_CONTEGGI.includes(voce) && !['mc1', 'mc2'].includes(voce) && imp < 0) {
    return { motivo: `${voce} e' un ricavo: non puo' essere negativo` };
  }
  return { riga: { year: y, month: m, voce, importo: Math.round(imp * 100) / 100 } };
}
