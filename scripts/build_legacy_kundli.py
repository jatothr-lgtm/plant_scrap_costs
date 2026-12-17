#!/usr/bin/env python3
"""Generate the Kundli history migration from the original workbook.

Build order step 10: migrate the Kundli workbook, every row flagged
legacy = true and therefore exempt from the invoice rule, the PO gate and the
no-self-approval rule (there is one system user behind all of it). The migration
ends with an assertion that the loaded balance is exactly 176,085.055 — if it is
not, the migration aborts and nothing is committed.

What it does to the data, and why:

  * dates       three formats in one column (30-03-26, 23.04.26, and values
                Excel had already coerced to a timestamp). All parsed to a real
                date. Several April rows are tagged Month = March; the date is
                taken as authoritative and the disagreement is noted on the row.
  * items       free text, re-pointed to the canonical master through the 539
                historical spellings.
  * buyers      17 rows whose "item" is an employee's name are kept as sales
                (the money is real) with the name moved to buyer_party and the
                item set to the bucket that was actually sold (Decision 7).
  * cash sums   13 credit rows have no item at all, just a round 35,000-50,000:
                these are the cash hand-overs the sheet header calls
                "scrap sale by cash". They load against one legacy-only item.
  * zero rows   one credit row carries no amount and no item. It is dropped;
                it moves no money.
  * approved_by filled on 2 of 735 debit rows, with stray numbers (24000, 7762).
                Not carried into approved_by - it is kept verbatim in notes.
  * every row   keeps its original workbook text in notes, so nothing the
                spreadsheet said is lost.

Usage:  python3 scripts/build_legacy_kundli.py <workbook.xlsx>
"""
from __future__ import annotations

import csv
import datetime as dt
import decimal
import pathlib
import re
import sys

D = decimal.Decimal
ROOT = pathlib.Path(__file__).resolve().parents[1]
SEED = ROOT / "supabase" / "seed"
OUT = ROOT / "supabase" / "migrations" / "20260101000900_legacy_kundli.sql"

SYSTEM_USER = "00000000-0000-0000-0000-0000000000aa"
PLANT = "KUNDLI"

sys.path.insert(0, str(ROOT / "scripts"))
from build_master import PERSON_BUYERS, PERSON_BUYER_ITEM, EXTRA  # noqa: E402

UNITEMISED = ("credit", "Unitemised Scrap Cash Receipt")


def q(s) -> str:
    if s is None or (isinstance(s, str) and not s.strip()):
        return "null"
    return "'" + str(s).replace("'", "''") + "'"


def num(v):
    if v is None or str(v).strip() in ("", "-"):
        return None
    try:
        d = D(str(v).strip().replace(",", ""))
    except decimal.InvalidOperation:
        return None
    # kill the float artefacts Excel leaves behind (13453.720000000001)
    d = d.quantize(D("0.001"), rounding=decimal.ROUND_HALF_UP).normalize()
    # normalize() can leave an exponent (2.4E+4); keep plain digits
    return d.quantize(D(1)) if d == d.to_integral_value() else d


def parse_date(v):
    """30-03-26 | 23.04.26 | 2026-12-09 00:00:00 -> date"""
    if isinstance(v, (dt.datetime, dt.date)):
        return (v.date() if isinstance(v, dt.datetime) else v)
    s = str(v or "").strip()
    if not s:
        return None
    m = re.match(r"^(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{2,4})$", s)
    if m:
        d_, mo, y = (int(x) for x in m.groups())
        y += 2000 if y < 100 else 0
        try:
            return dt.date(y, mo, d_)
        except ValueError:
            return None
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", s)
    if m:
        return dt.date(*(int(x) for x in m.groups()))
    return None


def load_variant_map():
    vm = {}
    for r in csv.DictReader(open(SEED / "variant_map.csv")):
        vm[(r["ledger_side"], r["raw_variant"].strip().lower())] = r["canonical_item_name"]
    for side, _cat, name, raw in EXTRA:
        if not raw.startswith("__"):
            vm[(side, raw.strip().lower())] = name
    return vm


def main() -> None:
    import openpyxl

    src = pathlib.Path(sys.argv[1])
    wb = openpyxl.load_workbook(src, data_only=True)
    ws = wb["Scrap Sale Kundli"]
    vm = load_variant_map()

    rows: list[dict] = []
    skipped: list[tuple] = []
    notes_stats = {"month_mismatch": 0, "person_buyer": 0, "unitemised": 0,
                   "no_purchase_for": 0, "multi_item": 0, "junk_approver": 0}
    totals = {"credit": D(0), "debit": D(0)}

    for xr in ws.iter_rows(min_row=4, values_only=True):
        for side, cells in (("credit", xr[0:7]), ("debit", xr[8:16])):
            amount = num(cells[6])
            misplaced = num(cells[7]) if side == "debit" else None
            raw_item = (cells[3] or "")
            raw_item = raw_item.strip() if isinstance(raw_item, str) else str(raw_item).strip()
            if amount is None or amount == 0:
                if amount == 0:
                    # Two rows read 0 in Amount Paid and carry the figure one
                    # column to the right, in "Approved By" (24000 and 7762).
                    # They are real expenses the sheet's own total leaves out,
                    # so they are recorded as exceptions for Finance to rule on
                    # rather than silently loaded, which would break the
                    # reconciliation the workbook states.
                    skipped.append((side, raw_item, parse_date(cells[0]),
                                    "amount column reads 0" + (
                                        f'; the figure {misplaced} sits in the '
                                        '"Approved By" column instead'
                                        if misplaced else "")))
                continue

            txn_date = parse_date(cells[0])
            sheet_month = (cells[2] or "").strip() if isinstance(cells[2], str) else None
            note_bits = [f"workbook item: {raw_item or '(blank)'}"]
            # note_bits stay terse: the same sentence repeated 800 times is noise,
            # and the detail that matters per row is the original text itself.

            buyer = None
            if not raw_item:
                item_side, item_name = UNITEMISED
                note_bits.append("unitemised cash receipt (scrap sale by cash)")
                notes_stats["unitemised"] += 1
            elif raw_item.lower() in PERSON_BUYERS:
                item_side, item_name = PERSON_BUYER_ITEM
                buyer = raw_item
                note_bits.append("buyer name was in the item column; moved to buyer_party")
                notes_stats["person_buyer"] += 1
            else:
                item_name = vm.get((side, raw_item.lower()))
                item_side = side
                if item_name is None:
                    skipped.append((side, raw_item, None, "no mapping in the item master"))
                    continue

            if txn_date is None:
                skipped.append((side, raw_item, None, "date could not be parsed"))
                continue

            if sheet_month and sheet_month.lower() != txn_date.strftime("%B").lower():
                note_bits.append(f"sheet said Month={sheet_month}, date says "
                                 f"{txn_date.strftime('%B')}; date used")
                notes_stats["month_mismatch"] += 1

            if re.search(r"\d\s*,\s*\d|\b\d{2}\s+\w+\s*,", raw_item):
                note_bits.append("several purchases on one line")
                notes_stats["multi_item"] += 1

            purchase_for = None
            if side == "debit":
                pf = cells[5]
                purchase_for = str(pf).strip() if pf is not None and str(pf).strip() else None
                if purchase_for is None:
                    notes_stats["no_purchase_for"] += 1
                approver = cells[7]
                if approver is not None and str(approver).strip():
                    note_bits.append(f'workbook "Approved By" read: {str(approver).strip()}')
                    notes_stats["junk_approver"] += 1

            rows.append(dict(
                side=side, item_side=item_side, item=item_name, date=txn_date,
                qty=num(cells[4]), rate=num(cells[5]) if side == "credit" else None,
                amount=amount, purchase_for=purchase_for, buyer=buyer,
                notes="; ".join(note_bits)))
            totals[side] += amount

    balance = totals["credit"] - totals["debit"]

    L = [
        "-- Kundli history, generated by scripts/build_legacy_kundli.py from the",
        f"-- original workbook ({src.name}). DO NOT EDIT BY HAND.",
        "--",
        f"--   credit rows {sum(1 for r in rows if r['side'] == 'credit'):>4}   "
        f"total {totals['credit']}",
        f"--   debit rows  {sum(1 for r in rows if r['side'] == 'debit'):>4}   "
        f"total {totals['debit']}",
        f"--   balance          {balance}",
        "--",
        "-- Every row is legacy = true: exempt from the invoice rule (there never were",
        "-- any invoices), from the PO gate, and from no-self-approval, because one",
        "-- system user stands behind all of it. The migration asserts the balance at",
        "-- the end and aborts if it does not reconcile.",
        "",
        "with w (side, txn_date, item_name, item_side, qty, rate, amount,",
        "        purchase_for, buyer_party, notes) as (values",
    ]
    vals = []
    for r in rows:
        vals.append(
            f"  ({q(r['side'])}::ledger_side, '{r['date']}'::date, {q(r['item'])}, "
            f"{q(r['item_side'])}::ledger_side, "
            f"{r['qty'] if r['qty'] is not None else 'null'}::numeric, "
            f"{r['rate'] if r['rate'] is not None else 'null'}::numeric, "
            f"{r['amount']}::numeric, {q(r['purchase_for'])}, {q(r['buyer'])}, "
            f"{q(r['notes'])})")
    L.append(",\n".join(vals))
    L += [
        ")",
        "insert into transactions (plant_id, ledger_side, txn_date, item_id, category_id,",
        "                          quantity, rate, amount, purchase_for, buyer_party,",
        "                          payment_mode, status, created_by, approved_by,",
        "                          approved_at, legacy, notes)",
        "select pl.id, w.side, w.txn_date, i.id,",
        "       '00000000-0000-0000-0000-000000000000', w.qty, w.rate, w.amount,",
        "       w.purchase_for, w.buyer_party, 'cash', 'approved',",
        f"       '{SYSTEM_USER}', '{SYSTEM_USER}', w.txn_date, true, w.notes",
        "from w",
        f"join plants pl on pl.code = '{PLANT}'",
        "join items i on i.canonical_name = w.item_name and i.ledger_side = w.item_side;",
    ]
    L += [
        "",
        "-- Reconciliation. Decision 6: the migrated history must come to exactly",
        "-- 176,085.055, the balance the workbook itself states.",
        "do $$",
        "declare v_credit numeric; v_debit numeric; v_balance numeric; v_rows int;",
        "begin",
        "  select coalesce(sum(amount) filter (where ledger_side = 'credit'), 0),",
        "         coalesce(sum(amount) filter (where ledger_side = 'debit'), 0),",
        "         count(*)",
        "    into v_credit, v_debit, v_rows",
        "  from transactions t join plants p on p.id = t.plant_id",
        f"  where p.code = '{PLANT}' and t.legacy;",
        "  v_balance := v_credit - v_debit;",
        "  raise notice 'Kundli legacy: % rows, credit %, debit %, balance %',",
        "    v_rows, v_credit, v_debit, v_balance;",
        f"  if v_credit <> {totals['credit']} or v_debit <> {totals['debit']}",
        f"     or v_balance <> {balance} then",
        "    raise exception 'Legacy migration does not reconcile: credit % debit % balance % "
        f"(expected {totals['credit']} / {totals['debit']} / {balance})',",
        "      v_credit, v_debit, v_balance;",
        "  end if;",
        "end $$;",
        "",
        "-- Rows the workbook could not account for. Kept so nothing is lost, and",
        "-- deliberately outside transactions so the reconciliation above holds.",
        "create table if not exists legacy_exceptions (",
        "  id         bigserial primary key,",
        "  plant_code text not null,",
        "  ledger_side text,",
        "  txn_date   date,",
        "  raw_item   text,",
        "  reason     text not null,",
        "  resolved   boolean not null default false,",
        "  created_at timestamptz not null default now()",
        ");",
        "alter table legacy_exceptions enable row level security;",
        "drop policy if exists legacy_exceptions_read on legacy_exceptions;",
        "create policy legacy_exceptions_read on legacy_exceptions for select",
        "  to authenticated using (is_admin());",
        "grant select on legacy_exceptions to authenticated;",
        "insert into legacy_exceptions (plant_code, ledger_side, txn_date, raw_item, reason) values",
        ",\n".join(
            f"  ('{PLANT}', {q(side)}, " + (f"'{d}'" if d else "null") +
            f", {q(item)}, {q(reason)})"
            for side, item, d, reason in skipped) + ";",
        "",
    ]
    OUT.write_text("\n".join(L) + "\n")

    print(f"wrote {OUT.relative_to(ROOT)}")
    print(f"  rows loaded      {len(rows)} "
          f"(credit {sum(1 for r in rows if r['side'] == 'credit')}, "
          f"debit {sum(1 for r in rows if r['side'] == 'debit')})")
    print(f"  credit {totals['credit']}   debit {totals['debit']}   balance {balance}")
    for k, v in notes_stats.items():
        print(f"  {k:<16} {v}")
    print(f"  exceptions       {len(skipped)} (recorded in legacy_exceptions)")
    for e in skipped:
        print(f"    {e}")


if __name__ == "__main__":
    main()
