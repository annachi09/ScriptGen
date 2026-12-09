# 2026-12-09 - TNB: Selected / Transferred / Default-by-system account on every RCCS case

RJ: "for tnb, always have the 3 field for 3 cases, selected account, transferred account, and default by system
(the one not yet provided how to detect)"

Applied to every RCCS-based TNB Dashboard case: Case 1 Debt not transferred, Case 2 Transferred to wrong account,
Case 3 Cancelled contract, Case 6 Continues TNB. (Cases 4, 5 are reading-based and 7 is bill-based - no RCCS.)

- app/core/tnb_dashboard.py: `build_accounts_query(ids)` + `apply_accounts(rows, acc_rows)`.
  - Selected account = GCCC_COMPLAINT_ATT TNBDESTACC (latest).
  - Transferred account = the RCCS's latest Debt Transfer (ACTI700308): negative TFGEN10027 on the source within
    +-10 min -> +same amount on the next ID_BILLs (<= +50) of another account (same pair rule as Case 1).
    Case 2 keeps its own per-bill pairs (more precise).
  - Default by system = `None` -> shown as "rule pending" until RJ gives the detection rule.
- web/server.py: `_tnb_accounts(conn, rows)` called by the 4 detect endpoints (2nd query, shows in "Query used").
- tnbdashboard.js: shared `acctTds()` - 3 cells, transferred shown green "= selected" / red "≠ selected";
  CSV exports get SELECTED_ACCOUNT, TRANSFERRED_ACCOUNT, TRANSFERRED_AMOUNT, DEFAULT_BY_SYSTEM.
  Case 1 "Destination / Proposed by system" and Case 2 "Selected destination / Actually transferred to" columns were
  replaced by the 3 standard ones.
- index.html: headers for the 4 tables.
- Live: 300 solved RCCS 1.8 s (267 with a transfer pair, all = selected); 17,011 open RCCS 21 s (87 with a selected
  account, 1 with a Debt Transfer). Case 6 Detect all gets ~10 s slower.
- Restart needed, then Ctrl+F5.
