#!/usr/bin/env python3
"""Generate the Kundli date correction from the original workbook.

The first import (build_legacy_kundli.py) took the Date cell as the truth.
It is not: Excel had turned many "dd-mm-yy" texts into real dates with the
day and the month swapped (1 Sep became 9 Jan, 6 Sep became 9 Jun 2027 ...),
and a few dates carry a typed year like 22-09-27 on a 2026 row. The sheet's
own Year and Month columns are right, so they decide:

  1. the year is the Year column;
  2. a cell Excel had converted to a date has its day and month swapped back
     (101 of the 102 such rows that have a Month agree once swapped);
  3. where the Month column is filled in, it decides the month: day and month
     are swapped if that matches it, else the month is set from it;
  4. a date that is still in the future gets its day and month swapped.

Only rows whose date changes are written. Amounts are untouched, so every
balance stays as it was; only the month an entry falls in moves.

Usage:  python3 scripts/build_legacy_date_fix.py <workbook.xlsx> [as-of yyyy-mm-dd]
"""
from __future__ import annotations

import datetime as dt
import pathlib
import re
import sys

MONTHS = {m.lower(): i for i, m in enumerate(
    ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
     'September', 'October', 'November', 'December'], 1)}


def raw_parts(v):
    """The (day, month, year) as written, and whether Excel had converted it."""
    if isinstance(v, dt.datetime):
        return v.day, v.month, v.year, True
    m = re.match(r"^(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{2,4})$", str(v or "").strip())
    if not m:
        return None
    d, mo, y = (int(x) for x in m.groups())
    return d, mo, y + (2000 if y < 100 else 0), False


def make(y, m, d):
    try:
        return dt.date(y, m, d)
    except ValueError:
        return None


def corrected(cells, as_of):
    parts = raw_parts(cells[0])
    if not parts:
        return None, None
    d, m, y, converted = parts
    old = make(y, m, d)                      # what the first import stored
    year = int(cells[1]) if isinstance(cells[1], (int, float)) else y
    if converted:                            # Excel read dd-mm as mm-dd
        d, m = m, d
    sheet_month = MONTHS.get(str(cells[2] or "").strip().lower())
    if sheet_month and m != sheet_month:
        if d == sheet_month:
            d, m = m, d
        else:
            m = sheet_month
    new = make(year, m, d) or make(year, d, m) or old
    if new and new > as_of:
        swapped = make(year, new.day, new.month)
        if swapped and swapped <= as_of:
            new = swapped
    return old, new


def sql_text(s):
    return "'" + s.replace("'", "''") + "'"


def main():
    import openpyxl
    src = pathlib.Path(sys.argv[1])
    as_of = dt.date.fromisoformat(sys.argv[2]) if len(sys.argv) > 2 else dt.date(2026, 12, 21)
    ws = openpyxl.load_workbook(src, data_only=True)["Scrap Sale Kundli"]

    fixes: dict[tuple, dt.date] = {}
    clash = []
    for xr in ws.iter_rows(min_row=4, values_only=True):
        for side, cells in (("credit", xr[0:7]), ("debit", xr[8:16])):
            amount = cells[6]
            if not isinstance(amount, (int, float)) or amount == 0:
                continue
            raw_item = cells[3]
            raw_item = raw_item.strip() if isinstance(raw_item, str) else str(raw_item or "").strip()
            old, new = corrected(cells, as_of)
            if not old or not new or old == new:
                continue
            key = (side, old.isoformat(), raw_item or "(blank)", repr(round(float(amount), 3)))
            if key in fixes and fixes[key] != new:
                clash.append(key)
            fixes[key] = new
    if clash:
        sys.exit(f"ambiguous rows, refusing to write: {clash}")

    values = ",\n".join(
        f"  ({sql_text(s)}::ledger_side, date '{o}', {sql_text('workbook item: ' + item)}, "
        f"{amt}::numeric, date '{n.isoformat()}')"
        for (s, o, item, amt), n in sorted(fixes.items()))
    print(f"{len(fixes)} distinct corrections", file=sys.stderr)
    return values


if __name__ == "__main__":
    print(main())
