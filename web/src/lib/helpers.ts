// Pricing + SEO helpers (pure logic, from the brand rules in CLAUDE.md).

// 2026-09-14 (audit gate, B39): la data di riferimento e' quella di Roma, non UTC ne' il fuso del
// telefono: fra le 00:00 e le 02:00 i form venivano retrodatati a ieri e il primo del mese la
// scrittura cadeva nel mese prima (magari chiuso). Modulo PURO: niente import di api/supabase.
export const todayRome = (now: Date = new Date()): string => {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
};
export const oggi = (): string => todayRome();

/** Current month (1-12) and year, derived from the clock — never hardcode (it rots at month/year change). */
export const nowMonth = (): number => Number(todayRome().slice(5, 7));
export const nowYear = (): number => Number(todayRome().slice(0, 4));

// 2026-12-08 (B18a, cambio anno): dal 1 gennaio le pagine del CE leggevano solo l'anno in corso e il 2026, con
// dicembre ancora da chiudere, spariva dall'app. Le pagine scelgono fra anno prima e anno in corso; questi helper
// sono PURI (data passata da fuori) e li prova tests/cambio_anno.mjs con una data finta di gennaio 2027.
export const anniCe = (now: Date = new Date()): number[] => { const y = Number(todayRome(now).slice(0, 4)); return [y - 1, y]; };
/** Mese "in corso" dell'anno mostrato: per un anno passato 13 (tutti i 12 mesi chiusi, nessun asterisco). */
export const meseInCorso = (anno: number, now: Date = new Date()): number => {
  const t = todayRome(now); const y = Number(t.slice(0, 4));
  if (anno < y) return 13;
  if (anno > y) return 0;
  return Number(t.slice(5, 7));
};
/** Primo mese del CE Amimì: il brand parte da febbraio 2026 (gennaio 2026 e' solo nel Totale); dal 2027 gennaio c'e'. */
export const primoMeseAmimi = (anno: number): number => (anno <= 2026 ? 2 : 1);
export const mesePrima = (year: number, month: number): { year: number; month: number } =>
  (month > 1 ? { year, month: month - 1 } : { year: year - 1, month: 12 });
/** Mese in corso e mese prima per il confronto a pari giorni della Home: a gennaio il mese prima e' dicembre dell'anno prima. */
export function finestraMtd(now: Date = new Date()): { cur: { year: number; month: number }; prev: { year: number; month: number }; day: number } {
  const t = todayRome(now);
  const cur = { year: Number(t.slice(0, 4)), month: Number(t.slice(5, 7)) };
  return { cur, prev: mesePrima(cur.year, cur.month), day: Number(t.slice(8, 10)) };
}

// 2026-09-14 (audit gate, B43): tokenizer identico al tok v2 del server (write-api): NFD senza
// diacritici, MAIUSCOLO, ogni sequenza non alfanumerica -> un solo '_', niente '_' ai bordi.
// Il CODICE lo deriva il server; qui serve solo per l'anteprima nei form.
export const tok = (s: unknown) => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
export const deriveCodice = (model: string, variant: string) => tok(model) + '_' + tok(variant);
const MESI_FULL = ['', 'gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
export const meseNome = (m: number): string => MESI_FULL[m] ?? '';

/** Human product name: strip underscores, de-dup a model prefix the variant repeats, and
 *  render in Title Case (regola condivisa: display Title Case, storage MAIUSCOLO). */
export function prettyName(item: string | null, variant: string | null, codice?: string | null): string {
  const deUnder = (s: string) => s.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  const titleCase = (s: string) => s.split(' ').map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w)).join(' ');
  const it = titleCase(deUnder(item ?? ''));
  let va = titleCase(deUnder(variant ?? ''));
  if (it && va) {
    const low = va.toLowerCase(), ilow = it.toLowerCase();
    if (low === ilow) va = '';
    else if (low.startsWith(ilow + ' ')) va = va.slice(it.length).trim();
  }
  return [it, va].filter(Boolean).join(' ').trim() || deUnder(codice ?? '') || '—';
}

// 2026-10-03: nel pannello arrivi il numero che si scrive e' quanto e' arrivato ADESSO; il server (arrival_set)
// vuole il TOTALE della riga. Fino al 03-10 il campo chiedeva il totale, e "10 arrivate oggi" scritto su una riga
// con 20 gia' arrivate ne toglieva 10 dal magazzino (LEA BAG COCCO GREEN, 02-10). Il totale si scrive solo in
// modo 'totale' (correzione esplicita). Modulo PURO: lo prova tests/arrivo_adesso.mjs.
export type ModoArrivo = 'adesso' | 'totale';
export const ARRIVO_MAX_PEZZI = 9999;
export type PianoArrivo = { ok: true; target: number; delta: number } | { ok: false; errore: string };
export function pianoArrivo(modo: ModoArrivo, valore: string, giaArrivati: number): PianoArrivo {
  const s = valore.trim();
  if (!/^\d+$/.test(s)) return { ok: false, errore: 'Scrivi un numero intero di pezzi' };
  const v = Number(s);
  if (v > ARRIVO_MAX_PEZZI) return { ok: false, errore: `Numero troppo alto (massimo ${ARRIVO_MAX_PEZZI} pezzi): controlla` };
  if (modo === 'adesso') {
    if (v < 1) return { ok: false, errore: 'Scrivi quanti pezzi sono arrivati adesso (almeno 1)' };
    return { ok: true, target: giaArrivati + v, delta: v };
  }
  return { ok: true, target: v, delta: v - giaArrivati };
}

// 2026-12-07 (Regola Ferrea 20 b): senza range PostgREST restituisce al massimo 1.000 righe SENZA errore. v_clienti_rfm
// ne aveva 1.217 e la pagina Clienti, i segmenti e l'export per Klaviyo si fermavano a 1.000; v_margine_ordine del 2026
// ne aveva 1.314 e Margini perdeva i 314 piu' vecchi (febbraio-maggio interi e 53 di giugno). `pagina(from, to)` costruisce la lettura con
// `.range(from, to)` e un ordine STABILE la cui ultima colonna e' la chiave unica che `chiave` restituisce.
// Ci si ferma solo su una pagina VUOTA e l'offset avanza delle righe ricevute: un db-max-rows piu' basso di `dim`
// renderebbe corta anche una pagina di mezzo, e fermarsi li' rifarebbe il taglio in silenzio. Una riga che scivola alla
// pagina dopo (ordine nuovo fra due letture) si legge una volta sola. Limite noto (Gate 2 del 07-12, C1): se fra due
// pagine SPARISCE una riga gia' letta (ordine cancellato), la prima della pagina dopo scivola indietro e si perde; le
// pagine sono a un secondo l'una dall'altra, e se mai contasse serve il keyset (gt sull'ultima chiave) al posto
// dell'offset. Una chiave doppia DENTRO una pagina non e' uno scivolamento ma una vista con la chiave non unica (C2:
// v_margine_sku con un codice_norm doppio in products): lancia, invece di tenerne una in silenzio. Errore di una
// pagina = lancia: una lista a meta' non e' mai "tutti". Oltre `maxPagine` lancia (un server che ignora l'offset non
// fa girare il ciclo per sempre). Modulo PURO: lo prova tests/letture_pagine_guardie.mjs.
export const PAGINA_LETTURA = 1000;
export type PaginaLetta<T> = { data: T[] | null; error: { message: string } | null };
export async function leggiTutto<T>(
  pagina: (from: number, to: number) => PromiseLike<PaginaLetta<T>>,
  chiave: (r: T) => string,
  dim = PAGINA_LETTURA,
  maxPagine = 200,
): Promise<T[]> {
  const out: T[] = [];
  const visti = new Set<string>();
  let from = 0;
  for (let n = 0; n < maxPagine; n++) {
    const { data, error } = await pagina(from, from + dim - 1);
    if (error) throw new Error(error.message);
    const righe = data ?? [];
    if (!righe.length) return out;
    from += righe.length;
    const inPagina = new Set<string>();
    for (const r of righe) {
      const k = chiave(r);
      if (inPagina.has(k)) throw new Error(`chiave doppia nella stessa pagina (${k}): la vista non ha una chiave unica, dati da controllare`);
      inPagina.add(k);
      if (!visti.has(k)) { visti.add(k); out.push(r); }
    }
  }
  throw new Error(`lettura interrotta dopo ${maxPagine} pagine: la lista sarebbe incompleta`);
}

/** Suggest a VAT-inclusive retail price from COGS at a target net margin. Prices are IVA 22% inclusive. */
export function suggestPrice(cogs: number, margin = 0.62): number {
  if (!(cogs > 0)) return 0;
  const netto = cogs / (1 - margin);     // net margin = (netto - cogs) / netto
  const lordo = netto * 1.22;            // add IVA
  // round to a clean retail ending: nearest 10 above ~100, nearest 5 below
  if (lordo >= 100) return Math.round(lordo / 10) * 10 - 0.1;   // e.g. 119.90
  return Math.round(lordo / 5) * 5 - 0.1;                       // e.g. 64.90
}

/** Effective net margin for a given VAT-inclusive price + COGS. */
export function marginOf(priceLordo: number, cogs: number): number {
  const netto = priceLordo / 1.22;
  return netto > 0 ? (netto - cogs) / netto : 0;
}

const CLEAN = (s: string) => s.replace(/_/g, ' ').trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * SEO title to the Amimì formula (60–70 chars target).
 * Leather (Lea/Valentina/Maria/Annie/Agata/Isabella/Lola): "...in vera pelle Made in Italy".
 * Nina (cotton/textile): NO "Made in Italy".
 */
export function genSeoTitle(item: string, variant: string | null): string {
  const model = (item || '').replace(/\s*bag.*/i, '').trim() || item || '';
  const colore = CLEAN(variant || '');
  const isNina = /nina/i.test(item || '');
  if (isNina) {
    return `Borsa in cotone AMIMI Nina ${colore} - borsa fatta a mano in cotone naturale`.replace(/\s+/g, ' ').trim();
  }
  return `Borsa a tracolla AMIMI ${model} in ${colore} - borsa fatta a mano in vera pelle Made in Italy`.replace(/\s+/g, ' ').trim();
}
