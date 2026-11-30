/* =====================================================================
   ScriptGen - FIX BILLING CAMPAIGN 2026, tab "Cancellation" (RJ 2026-11-29).
   RJ: "here i will input several hundreds of accounts. then we need to cancel by script the fix billing
   for them ... EWA_GCCOM_FIXED_BILLING ind_active = 0, withdrwal = today, to_ID_BILLING_PERIOD = SAME AS
   FROM ID_BILLING_PERIOD ... EWA_GCCOM_SUBSIDY_WALLET cod_behaviour to RCCSCRDU03".
   Data: POST /api/fix-billing-campaign/cancel/scan + /generate (generate re-scans the ticked accounts).
   ===================================================================== */
(function () {
  const S = { data: null, items: [], sel: new Set(), filter: [], kpi: null };
  const SHOW_MAX = 2000;
  const esc = (s) => escapeHtml(String(s ?? ""));
  const fmt = (n) => Number(n || 0).toLocaleString();
  const el = (id) => document.getElementById(id);
  const day = (s) => String(s || "").slice(0, 10);
  const STATE = {
    to_cancel: ["Will cancel", "#ef4444"],
    already_inactive: ["Fixed billing already inactive", "#94a3b8"],
    no_fixed_billing: ["No fixed billing", "#f59e0b"],
    not_found: ["Account not found", "#64748b"],
  };
  const isOne = (v) => ["1", "1.0", "true"].includes(String(v ?? "").trim().toLowerCase());

  function filtered() {
    let rows = S.items;
    if (S.kpi === "wallet") rows = rows.filter((i) => i.wallet_change > 0);
    else if (S.kpi) rows = rows.filter((i) => i.state === S.kpi);
    if (S.filter.length) {
      const set = new Set(S.filter.map((x) => x.toLowerCase()));
      const one = S.filter.length === 1 ? S.filter[0].toLowerCase() : null;
      rows = rows.filter((i) => {
        const keys = [i.account, i.id_payment_form, ...i.wallets.map((w) => w.id_wallet), ...i.fixed_billing.map((f) => f.id_fixed_billing)]
          .map((x) => String(x ?? "").toLowerCase());
        return keys.some((k) => set.has(k)) || (one && keys.some((k) => k.includes(one)));
      });
    }
    return rows;
  }

  function renderKpis() {
    const d = S.data; if (!d) { el("fbx-kpi-row").innerHTML = ""; return; }
    const card = (key, icon, label, val, tip, color) => `<div class="kpi-card${S.kpi === key ? " is-active" : ""}" data-fbx-kpi="${key}" style="--k:${color};cursor:pointer;" title="${esc(tip)} - click to filter">` +
      `<div class="kpi-value">${val}</div><div class="kpi-label"><span class="kpi-card-icon">${icon}</span>${esc(label)}</div></div>`;
    el("fbx-kpi-row").innerHTML =
      card("", "📋", "Accounts pasted", fmt(d.count), "Unique accounts in the input", "#6366f1") +
      card("to_cancel", "⛔", "Active fixed billing - will cancel", fmt(d.to_cancel), "IND_ACTIVE = 1 -> 0, WITHDRAWAL_DATE today, TO = FROM period", "#ef4444") +
      card("wallet", "👛", `Wallets → ${d.target_behaviour}`, fmt(d.wallet_change), `Wallet COD_BEHAVIOUR not ${d.target_behaviour} yet (${fmt(d.wallet_already)} already ${d.target_behaviour}, ${fmt(d.no_wallet)} account(s) without wallet)`, "#8b5cf6") +
      card("already_inactive", "💤", "Already inactive", fmt(d.already_inactive), "Fixed billing row(s) exist but none is active", "#94a3b8") +
      card("no_fixed_billing", "❔", "No fixed billing", fmt(d.no_fixed_billing), "Account found, no EWA_GCCOM_FIXED_BILLING row", "#f59e0b") +
      card("not_found", "🚫", "Not found", fmt(d.not_found), "No GCCOM_PAYMENT_FORM.REFERENCE equal to this value", "#64748b") +
      card("", "☑", "Selected", fmt(S.sel.size), "Accounts that go in the script", "#16a34a");
  }

  function fbCell(i) {
    if (!i.fixed_billing.length) return `<span class="hint-text">none</span>`;
    return i.fixed_billing.map((f) => {
      const act = isOne(f.ind_active);
      return `<div style="${act ? "" : "opacity:.6;"}"><b>${esc(f.id_fixed_billing)}</b> ` +
        `<span style="font-weight:700;color:${act ? "#16a34a" : "#94a3b8"};">${act ? "ACTIVE" : "inactive"}</span>` +
        ` <small class="hint-text">from ${esc(f.from_id_billing_period ?? "-")}${f.from_period_name ? ` (${esc(f.from_period_name)})` : ""}` +
        ` → to ${esc(f.to_id_billing_period ?? "null")}${f.to_period_name ? ` (${esc(f.to_period_name)})` : ""}` +
        ` · enrolled ${esc(day(f.enrollment_date) || "-")} · monthly ${esc(f.monthly_amount ?? "-")}` +
        ` · withdrawal ${esc(day(f.withdrawal_date) || "null")}</small>` +
        (act ? `<br><small style="color:#ef4444;">→ IND_ACTIVE 0 · WITHDRAWAL today · TO ${esc(f.from_id_billing_period ?? "")}</small>` : "") + `</div>`;
    }).join("");
  }

  function walletCell(i) {
    if (!i.wallets.length) return `<span class="hint-text">no wallet</span>`;
    const tgt = S.data.target_behaviour;
    return i.wallets.map((w) => {
      const same = String(w.cod_behaviour || "").trim() === tgt;
      return `<div><b>${esc(w.id_wallet)}</b> <small class="hint-text">balance ${esc(w.balance ?? "-")} · active ${esc(w.ind_active ?? "-")}</small><br>` +
        `${esc(w.cod_behaviour || "null")} <small class="hint-text">${esc(w.behaviour_desc || "")}</small>` +
        (same ? ` <small class="hint-text">(already ${esc(tgt)})</small>` : ` <small style="color:#8b5cf6;font-weight:600;">→ ${esc(tgt)}</small>`) + `</div>`;
    }).join("");
  }

  function renderTable() {
    const rows = filtered();
    const tb = document.querySelector("#fbx-table tbody");
    tb.innerHTML = rows.slice(0, SHOW_MAX).map((i) => {
      const [lbl, col] = STATE[i.state] || [i.state, "#94a3b8"];
      return `<tr style="box-shadow: inset 4px 0 0 ${col};">
        <td>${i.actionable ? `<input type="checkbox" data-fbx-acc="${esc(i.account)}" ${S.sel.has(i.account) ? "checked" : ""} />` : ""}</td>
        <td><b>${esc(i.account)}</b></td>
        <td><span style="font-weight:700;color:${col};">${esc(lbl)}</span>${!i.actionable && i.state !== "not_found" ? `<br><small class="hint-text">nothing to update</small>` : ""}</td>
        <td>${esc(i.id_payment_form ?? "-")}</td><td>${fbCell(i)}</td><td>${walletCell(i)}</td></tr>`;
    }).join("") || `<tr><td colspan="6" class="hint-text">${S.data ? "No account matches the filters." : "Paste accounts and press Scan."}</td></tr>`;
    el("fbx-filtered-count").textContent = S.data ? `${fmt(rows.length)} of ${fmt(S.items.length)} account(s) shown${rows.length > SHOW_MAX ? ` (first ${fmt(SHOW_MAX)} rendered)` : ""}` : "";
    el("fbx-active-filters").textContent = [S.kpi ? `card: ${S.kpi === "wallet" ? "wallets to change" : (STATE[S.kpi] || [S.kpi])[0]}` : "", S.filter.length ? `${fmt(S.filter.length)} search value(s)` : ""].filter(Boolean).join(" · ");
    const act = rows.filter((i) => i.actionable);
    el("fbx-check-all").checked = act.length > 0 && act.every((i) => S.sel.has(i.account));
    el("fbx-gen-btn").disabled = !S.sel.size;
    el("fbx-gen-btn").textContent = `🛠 Generate script (${fmt(S.sel.size)} account${S.sel.size === 1 ? "" : "s"})`;
    el("fbx-copy-btn").disabled = el("fbx-export-btn").disabled = !rows.length;
    renderKpis();
  }

  async function scan() {
    const inputs = (el("fbx-inputs").value || "").trim();
    if (!inputs) { showToast("Paste at least one account.", true); return; }
    const btn = el("fbx-detect-btn"); if (btn.disabled) return;
    btn.disabled = true; el("fbx-summary").textContent = "Scanning…"; el("fbx-out-wrap").hidden = true;
    try {
      const d = await api("/api/fix-billing-campaign/cancel/scan", { method: "POST", body: { accounts: inputs } });
      S.data = d; S.items = d.items || []; S.kpi = null;
      S.sel = new Set(S.items.filter((i) => i.actionable).map((i) => i.account));   // pre-tick everything that changes
      el("fbx-filter-row").hidden = false;
      el("fbx-summary").innerHTML = `${fmt(d.count)} account(s) · ${fmt(d.to_cancel)} with active fixed billing · ${fmt(d.wallet_change)} wallet(s) to ${esc(d.target_behaviour)} · ` +
        `${(d.elapsed_ms / 1000).toFixed(1)}s · read only` +
        `<br><small>Audit columns stamped - fixed billing: ${esc((d.fb_audit || []).join(", ") || "none")} · wallet: ${esc((d.wallet_audit || []).join(", ") || "none")}</small>`;
      renderTable();
    } catch (err) {
      el("fbx-summary").textContent = `⚠ ${err.message}`; showToast(err.message, true);
    } finally { btn.disabled = false; }
  }

  async function generate() {
    if (!S.sel.size) return;
    const btn = el("fbx-gen-btn"); btn.disabled = true;
    el("fbx-out-wrap").hidden = false; el("fbx-out").textContent = "Re-checking live and generating…"; el("fbx-rb-out").textContent = "";
    try {
      const d = await api("/api/fix-billing-campaign/cancel/generate", { method: "POST", body: {
        accounts: [...S.sel], program: el("fbx-program").value.trim() || "FB_CANCEL",
        audit_user: el("fbx-user").value.trim() || "RMA", clean: el("fbx-clean").checked } });
      el("fbx-out").textContent = d.sql; el("fbx-rb-out").textContent = d.rollback_sql;
      el("fbx-out-info").textContent = `${fmt(d.accounts)} account(s) · ${fmt(d.fb_rows)} fixed billing row(s) → inactive · ${fmt(d.wallets)} wallet(s) → RCCSCRDU03 · saved in History`;
    } catch (err) {
      el("fbx-out").textContent = `⚠ ${err.message}`; showToast(err.message, true);
    } finally { btn.disabled = !S.sel.size; }
  }

  function download(text, name, type = "text/plain") {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text || ""], { type }));
    a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  function exportCsv() {
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const head = ["ACCOUNT", "STATUS", "ID_PAYMENT_FORM", "ID_FIXED_BILLING", "FB_IND_ACTIVE", "FROM_ID_BILLING_PERIOD", "TO_ID_BILLING_PERIOD",
      "ENROLLMENT_DATE", "WITHDRAWAL_DATE", "MONTHLY_AMOUNT", "ID_WALLET", "BALANCE", "COD_BEHAVIOUR", "BEHAVIOUR_DESC", "SELECTED"];
    const lines = [head.join(",")];
    filtered().forEach((i) => {
      const fbs = i.fixed_billing.length ? i.fixed_billing : [{}];
      const w = i.wallets[0] || {};
      fbs.forEach((f) => lines.push([i.account, (STATE[i.state] || [i.state])[0], i.id_payment_form, f.id_fixed_billing, f.ind_active,
        f.from_id_billing_period, f.to_id_billing_period, f.enrollment_date, f.withdrawal_date, f.monthly_amount,
        w.id_wallet, w.balance, w.cod_behaviour, w.behaviour_desc, S.sel.has(i.account) ? "YES" : "NO"].map(q).join(",")));
    });
    download(lines.join("\r\n"), "fix_billing_cancellation.csv", "text/csv");
  }

  function bind() {
    if (!el("fbx-detect-btn")) return;
    el("fbx-detect-btn").addEventListener("click", scan);
    el("fbx-inputs").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); scan(); } });
    el("fbx-kpi-row").addEventListener("click", (e) => {
      const c = e.target.closest("[data-fbx-kpi]"); if (!c) return;
      const k = c.dataset.fbxKpi || null;
      S.kpi = S.kpi === k ? null : k; renderTable();
    });
    el("fbx-filter-search").addEventListener("input", () => {
      S.filter = (el("fbx-filter-search").value || "").split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
      el("fbx-filter-search-count").textContent = S.filter.length > 1 ? `${fmt(S.filter.length)} values` : "";
      renderTable();
    });
    el("fbx-clear-btn").addEventListener("click", () => {
      S.kpi = null; S.filter = []; el("fbx-filter-search").value = ""; el("fbx-filter-search-count").textContent = ""; renderTable();
    });
    el("fbx-table").addEventListener("change", (e) => {
      const cb = e.target.closest("[data-fbx-acc]"); if (!cb) return;
      if (cb.checked) S.sel.add(cb.dataset.fbxAcc); else S.sel.delete(cb.dataset.fbxAcc);
      renderTable();
    });
    el("fbx-check-all").addEventListener("change", (e) => {
      filtered().filter((i) => i.actionable).forEach((i) => { if (e.target.checked) S.sel.add(i.account); else S.sel.delete(i.account); });
      renderTable();
    });
    el("fbx-gen-btn").addEventListener("click", generate);
    el("fbx-copy-btn").addEventListener("click", () => { navigator.clipboard.writeText(filtered().map((i) => i.account).join("\n")); showToast("Accounts copied"); });
    el("fbx-export-btn").addEventListener("click", exportCsv);
    const prog = () => (el("fbx-program").value.trim() || "FB_CANCEL");
    el("fbx-copy-sql-btn").addEventListener("click", () => { navigator.clipboard.writeText(el("fbx-out").textContent || ""); showToast("Script copied"); });
    el("fbx-rb-copy-btn").addEventListener("click", () => { navigator.clipboard.writeText(el("fbx-rb-out").textContent || ""); showToast("Rollback copied"); });
    el("fbx-download-btn").addEventListener("click", () => download(el("fbx-out").textContent, `${prog()}_fix_billing_cancellation.sql`));
    el("fbx-rb-download-btn").addEventListener("click", () => download(el("fbx-rb-out").textContent, `${prog()}_fix_billing_cancellation_ROLLBACK.sql`));
    renderTable();
  }
  bind();
  window.fbcCancel = { scan, state: S };
})();
