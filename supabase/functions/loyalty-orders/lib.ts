// loyalty-orders/lib.ts: logica PURA della scelta del lotto del giro normale (nessuna rete, nessun DB).
// Provata offline da tests/loyalty_orders_core.mjs (Node 24 importa il .ts togliendo i tipi).

// v4 (audit 2026-12, B13): prima si tagliava a `max` e poi si chiamava la RPC anche per gli ordini gia' accreditati,
// quindi con piu' di `max` ordini aggiornati nella finestra (spedizioni, consegne) i nuovi restavano fuori per giorni.
// Ora si tolgono prima i gia' accreditati e il tetto vale solo per quelli da fare. La guardia vera resta la PK di
// loyalty_order_credits dentro loyalty_credit_order: un id sfuggito al filtro viene comunque saltato dalla RPC.
export function lottoAccrediti<T extends { id: string }>(cands: T[], giaAccreditati: ReadonlySet<string>, max: number) {
  const daFare = cands.filter((o) => !giaAccreditati.has(o.id));
  const batch = daFare.slice(0, Math.max(0, max));
  return { batch, gia: cands.length - daFare.length, resto: daFare.length - batch.length };
}

// id in blocchi per le letture .in() (URL corte, sotto il tetto di righe di PostgREST)
export const chunk = <T>(xs: T[], n: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
};
