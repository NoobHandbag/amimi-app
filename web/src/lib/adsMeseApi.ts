import { csClient, EMAIL_TEAM_TESTO } from './csClient';

// Card "Il mese contro il mese prima" della pagina Ads (migr 0221, regola di Dan del 07-12): una RPC col login del team,
// ads_mese(p_mese), che rifiuta chi non e' del team (42501) e restituisce solo aggregati del mese e del mese prima.

export type AdsMeseCampagna = {
  campagna: string; spesa: number; acquisti: number; valore: number; acquisti_click: number; valore_click: number; righe_senza_click: number;
};
export type AdsMesePeriodo = {
  from: string; to: string; giorni: number;
  spesa: number; giorni_senza_spesa: number;
  fatturato_lordo: number;                       // fatturato online del CE (IVA compresa), stesso numero della finanza
  // acquisti e valore come li attribuisce Meta (click 7 giorni + visualizzazione 1 giorno) e la sola parte da click;
  // righe_senza_click > 0 = righe lette prima di ads-sync v1.6, quindi la parte da click e' incompleta (n.d.)
  meta: { acquisti: number; valore: number; acquisti_click: number; valore_click: number; righe: number; righe_senza_click: number };
  // ordini del sito con attribuzione finita: toccati = prima o ultima visita dalle ads; ultima = solo l'ultima
  shopify: { ordini_sito: number; in_attribuzione: number; toccati: number; lordo_toccati: number; ultima: number; lordo_ultima: number };
  campagne: AdsMeseCampagna[];
};
export type AdsMese = {
  state: 'on'; mese: string; intero: boolean; oggi: string; meta_dati_al: string | null; ordini_dati_al: string | null;
  cur: AdsMesePeriodo; prev: AdsMesePeriodo;
};

export async function fetchAdsMese(mese: string): Promise<AdsMese> {
  const { data, error } = await csClient.rpc('ads_mese', { p_mese: mese });
  if (error) throw new Error(error.code === '42501' ? `Sezione riservata agli account ${EMAIL_TEAM_TESTO}.` : error.message);
  return data as AdsMese;
}
