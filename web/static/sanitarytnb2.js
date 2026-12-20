/* =====================================================================
   ScriptGen - Sanitary tab "TNB sanitary billed twice" (RJ 2026-12-09: "for the menu of sanitary, add a new case, TNB
   Sanitary billed twice, usually same date, same amount" -> "i mean 2 TNB bill, this is sector supply 10523322-701").
   POST /api/sanitary-status/tnb-twice/detect { inputs } (app/core/sanitary_tnb_twice.py): one row per TNB bill, the bills
   of one sanitary sector supply + billing date grouped (grp_key). pair_credit = none / some / all bills already credited
   (credit note TIPFAC0004 for minus the amount). Read only. Auto-scan / Refresh: app.js HX_REFRESH.sanitarystatus.
   ===================================================================== */
(function () {
  const el = (id) => document.getElementById(id);
  if (!el("stt-detect-btn")) return;
  const esc = (s) => escapeHtml(String(s ?? ""));
  const fmt = (n) => Number(n || 0).toLocaleString();
  const day = (s) => String(s || "").slice(0, 10);
  const money = (n) => Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  const S = { rows: [], filter: null, loaded: false };
  const PRED = {
    open: (r) => r.pair_credit === "none", some: (r) => r.pair_credit === "some", all: (r) => r.pair_credit === "all",
    diff: (r) => String(r.same_amount) !== "1",
  };
  const pairs = (list) => new Set(list.map((r) => r.grp_key)).size;

  function visible() {
    const terms = sgStd.terms(el("stt-search"));
    // keep pairs together: a pair is shown when any of its bills matches the search
    const hitKeys = new Set(S.rows.filter((r) => sgStd.matches(terms, [r.reference, r.niss, r.customer_name, r.id_bill, r.bill_number,
      r.id_sector_supply, r.id_contracted_service])).map((r) => r.grp_key));
    return S.rows.filter((r) => hitKeys.has(r.grp_key) && (!S.filter || PRED[S.filter](r)));
  }

  function creditCell(r) {
    const n = Number(r.n_credit || 0);
    if (!n) return `<span class="sg-pill" data-tone="bad">Not credited</span>`;
    return `<span class="sg-pill" data-tone="${n > 1 ? "warn" : "ok"}">${n > 1 ? `Credited ${n}×` : "Credited"}</span>` +
      `<br><small class="hint-text">${esc(r.credit_bills)} · ${money(r.credit_amount)}</small>`;
  }

  function render() {
    const by = (p) => pairs(S.rows.filter(p));
    sgStd.kpis(el("stt-kpis"), [
      { key: null, label: "Pairs billed twice", value: pairs(S.rows), tone: S.rows.length ? "warn" : "ok", sub: `${fmt(S.rows.length)} TNB bills` },
      { key: "open", label: "Not credited yet", value: by(PRED.open), tone: "bad", sub: "no credit note on any bill" },
      { key: "some", label: "One side credited", value: by(PRED.some), tone: "warn" },
      { key: "all", label: "All credited", value: by(PRED.all), tone: "ok" },
      { key: "diff", label: "Different amounts", value: by(PRED.diff), tone: "info", sub: "same date, amounts differ" },
    ], { active: S.filter, onPick: (k) => { S.filter = S.filter === k ? null : k; render(); } });

    const rows = visible();
    el("stt-shown").textContent = `${fmt(pairs(rows))} of ${fmt(pairs(S.rows))} pairs shown`;
    el("stt-clear").hidden = !(S.filter || el("stt-search").value);
    let prev = null, alt = false;
    el("stt-table").querySelector("tbody").innerHTML = rows.map((r) => {
      const first = r.grp_key !== prev; if (first) alt = !alt; prev = r.grp_key;
      return `<tr class="${alt ? "stt-alt" : ""}${first ? " stt-first" : ""}">
      <td>${first ? `<b>${esc(r.niss)}</b><br><small class="hint-text">supply ${esc(r.id_sector_supply)} · billed ${esc(day(r.billing_date))} · ${esc(r.n_bills)} bills` +
        `${String(r.same_amount) === "1" ? " · same amount" : " · amounts differ"}</small>` : ""}</td>
      <td><b>${esc(r.reference)}</b><br><small class="hint-text">ID_PAYMENT_FORM ${esc(r.id_payment_form)}</small></td>
      <td>${esc(r.customer_name)}</td>
      <td>${r.tnb_rccs ? `<b>${esc(r.tnb_rccs)}</b> <small class="hint-text">${esc(r.tnb_rccs_status_en)}</small>` : '<span class="hint-text">-</span>'}</td>
      <td class="mono" title="GCCC_COMPLAINT.CREATE_DATE - latest TNB RCCS on the account (RJ 2026-12-20)">${esc(r.tnb_rccs_date) || "-"}</td>
      <td>${esc(r.bill_number)}<br><small class="hint-text">id ${esc(r.id_bill)} · created ${esc(String(r.create_date || "").slice(0, 19))} · period ${esc(r.id_billing_period)}</small></td>
      <td style="text-align:right;"><b>${money(r.total_amount)}</b></td>
      <td>CS ${esc(r.id_contracted_service)} <span class="sg-pill" data-tone="${r.cs_status === "ESTSC00002" ? "ok" : "neutral"}">${esc(r.cs_status_name)}</span>
        <br><small class="hint-text">${esc(day(r.cs_from))} → ${esc(day(r.cs_end) || "-")}</small></td>
      <td>${creditCell(r)}</td></tr>`;
    }).join("") || `<tr><td colspan="9" class="hint-text">${S.rows.length ? "No row matches the filter." : (S.loaded ? "No sanitary sector supply has two TNB bills on the same date." : "Scanning…")}</td></tr>`;
    el("stt-export-btn").disabled = el("stt-copy-btn").disabled = !S.rows.length;
  }

  async function scan(inputs = "") {
    const btn = el("stt-detect-btn"), sbtn = el("stt-find-btn"); if (btn.disabled) return;
    btn.disabled = sbtn.disabled = true; el("stt-meta").textContent = inputs ? "Searching…" : "Scanning…";
    try {
      const d = await api("/api/sanitary-status/tnb-twice/detect", { method: "POST", body: { inputs } });
      S.rows = d.rows || []; S.filter = null; S.loaded = true;
      sgStd.scanMeta(el("stt-meta"), { rows: d.pair_count, elapsedMs: d.elapsed_ms, note: `pairs · ${sgStd.scopeNote(d.searched || [])} · read only` });
      render();
    } catch (err) {
      el("stt-meta").textContent = `⚠ ${err.message}`; showToast(err.message, true);
    } finally { btn.disabled = sbtn.disabled = false; }
  }

  const COLS = ["grp_key", "niss", "id_sector_supply", "billing_date", "same_amount", "n_bills", "pair_credit", "reference", "id_payment_form",
    "customer_name", "id_bill", "bill_number", "billing_status", "create_date", "id_billing_period", "total_amount", "id_contracted_service",
    "cs_status", "cs_from", "cs_end", "n_credit", "credit_amount", "credit_bills", "tnb_rccs", "tnb_rccs_date", "tnb_rccs_status_en"];
  function exportCsv() {
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const csv = [COLS.map((c) => c.toUpperCase()).join(","), ...visible().map((r) => COLS.map((c) => q(r[c])).join(","))].join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = `sanitary_tnb_billed_twice_${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  el("stt-detect-btn").addEventListener("click", () => scan(""));
  sgStd.find(document.querySelector('[data-sg-find="stt"]'), { onSearch: (t) => scan(t) });
  el("stt-export-btn").addEventListener("click", exportCsv);
  el("stt-copy-btn").addEventListener("click", async () => {
    const accts = [...new Set(visible().map((r) => r.reference))];
    try { await navigator.clipboard.writeText(accts.join("\n")); showToast(`${accts.length} account(s) copied.`); }
    catch (_) { showToast("Could not copy.", true); }
  });
  sgStd.bindFilter(el("stt-search"), el("stt-search-count"), render);
  el("stt-clear").addEventListener("click", () => { S.filter = null; el("stt-search").value = ""; el("stt-search-count").textContent = ""; render(); });
  // first open of the tab: scan once
  document.querySelector('.da-subnav-btn[data-tnbd-sub="sanitarytwice"]')?.addEventListener("click", () => {
    setTimeout(() => { if (!S.loaded && !el("stt-detect-btn").disabled) scan(""); }, 300);
  });
  render();
  window.sanTnbTwice = { scan, loaded: () => S.loaded, state: S };
})();
