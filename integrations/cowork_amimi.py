"""
cowork_amimi.py — ponte Cowork (o qualsiasi Python/Node) ↔ app Amimì (Supabase).

Dal 2026-12-07 (login del team su tutta l'app, migr 0226-0228) la chiave pubblica non legge piu' le tabelle e il PIN
pubblico non apre piu' write-api. Questo modulo funziona solo con due variabili d'ambiente, mai scritte nel codice:
  SUPABASE_KEY      chiave di servizio del progetto (per read)
  AMIMI_SERVER_PIN  PIN di servizio (app_flags.server_pin, per write)
Dove non ci sono (Cowork, task schedulati) si usano i connettori: Supabase execute_sql in SOLA lettura per leggere e
i tool del connettore "Amimi App" (propose_expense, register_count, correct_sale, ...) per scrivere.

Esempi:
    from cowork_amimi import read, write, inventory
    inv = inventory()                                  # lista magazzino
    bassi = [p for p in inv if p["disponibili_da_vendere"] <= 2]
    write("expense_propose", {"operazione": "Meta Ads", "costo": 50, "categoria": "MARKETING",
                              "amimi": "si", "date_paid": "2026-06-25"}, chi="Cowork")
    ce = read("v_ce_amimi_summary", {"year": "eq.2026", "order": "month"})
"""
import json
import os
import urllib.parse
import urllib.request

BASE = "https://imszbjeyplaiovylhkgl.supabase.co"
PUBLIC = "sb_publishable_DP66FFObEGagJknhGOz8xw_8KO8WIgD"


def _env(name: str, uso: str) -> str:
    v = (os.environ.get(name) or "").strip()
    if not v:
        raise RuntimeError(f"manca {name}: dal 2026-12-07 {uso}. Senza, usa i connettori (vedi docstring).")
    return v


def read(view_or_table: str, params: dict | None = None) -> list:
    """GET via PostgREST. params = filtri PostgREST, es. {'year':'eq.2026','order':'month','limit':'50'}.
    Default select=* se non specificato."""
    q = dict(params or {})
    q.setdefault("select", "*")
    url = f"{BASE}/rest/v1/{view_or_table}?{urllib.parse.urlencode(q)}"
    key = _env("SUPABASE_KEY", "la chiave pubblica non legge piu' le tabelle")
    req = urllib.request.Request(url, headers={"apikey": key, "authorization": f"Bearer {key}"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode())


def write(action: str, payload: dict, chi: str = "Cowork") -> dict:
    """POST a write-api. action ∈ {purchase,count,gift,b2b,product,order,order_multi,arrival,
    product_verify,expense_manual,expense_propose,expense_approve,sale_correct,return,qromo_sale}.
    Solleva RuntimeError sull'errore applicativo (es. validazione)."""
    pin = _env("AMIMI_SERVER_PIN", "write-api vuole il PIN di servizio")
    body = json.dumps({"action": action, "payload": payload, "pin": pin, "chi": chi}).encode()
    req = urllib.request.Request(f"{BASE}/functions/v1/write-api", data=body,
                                 headers={"apikey": PUBLIC, "content-type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        detail = e.read().decode()
        raise RuntimeError(f"write-api {e.code}: {detail}") from None


# --- convenienze comuni ---
def inventory() -> list:
    return read("v_inventory", {"order": "giacenza_attuale"})


def reorder() -> list:
    """Cosa riprodurre: venduto 60g + stock + in arrivo."""
    return read("v_reorder", {"venduto_60d": "gt.0", "order": "venduto_60d.desc"})


def expenses_pending() -> list:
    return read("v_expenses_pending")


def propose_expense(operazione: str, costo: float, categoria: str, amimi: bool = True,
                    date_paid: str | None = None, note: str = "") -> dict:
    return write("expense_propose", {"operazione": operazione, "costo": costo, "categoria": categoria,
                                     "amimi": "si" if amimi else "no", "date_paid": date_paid, "note": note})


if __name__ == "__main__":
    # smoke test: lettura sola
    inv = inventory()
    print(f"OK — {len(inv)} prodotti in inventario; primo: {inv[0]['codice'] if inv else 'n/d'}")
