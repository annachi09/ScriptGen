/* =====================================================================
   ScriptGen - FIX BILLING CAMPAIGN 2026 > "Monthly Credit Wallet release" (RJ 2026-12-30)
   RJ: "i want to know if a credit was already release (gccb_remaining, remaining amount, remain manage type and status)
   remember always use description. So add the account, how much is the remaining balance in subsidy wallet, what is the
   behaviour and when is the fix_day" + "only for the month ... credit is created on december".
   One row per EWA_GCCOM_SUBSIDY_WALLET row; released = a wallet credit (GCCB_REMAINING_AMOUNT) created in the month.
   RJ 2026-12-30 (17:26): "EWA_GCCOM_SUBSIDY_WALLET_MOVEMENT, show the origin of the credit, add filter for the origin" - with an
   origin, status or created day picked, only those credits count (amounts, cards, charts, CSV), also when the wallet has others.
   Charts: sg-wallet-release-charts.js.
   Data: POST /api/fix-billing-campaign/wallet-release { month, inputs }. Rule: app/core/wallet_release.py. Read only.
   ===================================================================== */
(function () {
  const el = (id) => document.getElementById(id);
  if (!el("fwr-table")) return;
  const SHOW_MAX = 1000;
  const S = { data: null, rows: [], kpi: null, beh: null, sort: null, dir: 1, open: new Set(), seq: 0, searched: "" };
  const esc = (v) => escapeHtml(String(v ?? ""));
  const fmt = (n) => Number(n || 0).toLocaleString();
  const money = (n) => (n == null ? "-" : Number(n).toLocaleString(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 3 }));
  const sum = (rows, k) => rows.reduce((a, r) => a + (r[k] || 0), 0);
  const uniq = (r, k) => [...new Set(r.releases.map((x) => x[k]).filter(Boolean))].join(", ");
  const monthName = (ym) => new Date(`${ym}-15T00:00:00`).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
  const now = new Date();
  const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  el("fwr-month").value = el("fwr-month").max = thisMonth;

  const STATUS_TONE = { ESTSOB0001: "warn", ESTSOB0002: "ok", ESTSOB0003: "neutral" };
  const pills = (r, code, text, tone) => {
    const m = new Map(r.releases.map((x) => [x[code], x[text]]));
    return [...m].filter(([c]) => c).map(([c, t]) => `<span class="sg-pill" data-tone="${tone(c)}" title="${esc(c)}">${esc(t || c)}</span>`).join(" ");
  };
  const COLS = [
    ["account", "Account", (r) => r.account],
    ["behaviour", "Behaviour", (r) => r.behaviour],
    ["balance", "Wallet balance", (r) => r.balance],
    ["fixed_day", "Fix day", (r) => r.fixed_day],
    ["released", "Credit released?", (r) => (r.released ? 1 : 0)],
    ["created", "Credit created", (r) => r.releases[0]?.created || ""],
    ["rel_total", "Released amount", (r) => (r.releases.length ? r.rel_total : null)],
    ["rel_remaining", "Credit remaining", (r) => (r.releases.length ? r.rel_remaining : null)],
    ["manage", "Manage type", (r) => uniq(r, "manage_type")],
    ["status", "Status", (r) => uniq(r, "status")],
    ["rtype", "Release type", (r) => uniq(r, "release_type")],
    ["origin", "Origin", (r) => uniq(r, "origin")],
  ];
  const KPI = {
    released: (r) => r.released,
    notreleased: (r) => !r.released,
    unused: (r) => r.released && r.rel_remaining > 0,
    balance: (r) => r.balance > 0,
  };

  const NO_ORIGIN = "(no origin)";
  const originOf = (x) => x.origin || NO_ORIGIN;
  /** The wallet with only the credits the credit filters keep (null when none); same totals rule as web/wallet_release.py. */
  function onlyCredits(r, keep) {
    const rel = r.releases.filter(keep);
    if (!rel.length) return null;
    const live = rel.filter((x) => !x.cancelled), tot = (k) => Math.round(live.reduce((a, x) => a + (x[k] || 0), 0) * 1000) / 1000;
    return { ...r, releases: rel, released: live.length > 0, rel_total: tot("total"), rel_remaining: tot("remaining") };
  }

  /** skip = filters to leave out: "kpi", "beh", "day" (fix day), "origin", "cday" (day the credit was created). */
  function filtered(...skip) {
    const f = (name, v) => (skip.includes(name) ? "" : v);
    const t = new Set(sgStd.terms(el("fwr-filter"))), one = t.size === 1 ? [...t][0] : null;
    const kpi = f("kpi", S.kpi), beh = f("beh", S.beh), day = f("day", el("fwr-day").value);
    const st = el("fwr-status").value, org = f("origin", el("fwr-origin").value), cday = f("cday", el("fwr-cday").value);
    const src = st || org || cday
      ? S.rows.map((r) => onlyCredits(r, (x) => (!st || x.status === st) && (!org || originOf(x) === org) && (!cday || x.created.slice(8, 10) === cday))).filter(Boolean) : S.rows;
    return src.filter((r) => {
      if (kpi && !KPI[kpi](r)) return false;
      if (beh && r.behaviour !== beh) return false;
      if (day && String(r.fixed_day ?? "none") !== day) return false;
      if (!t.size) return true;
      const keys = [r.account, r.id_wallet, r.id_payment_form, ...r.releases.map((x) => x.id_remaining)].map((x) => String(x ?? "").toLowerCase());
      return keys.some((k) => t.has(k)) || (one !== null && keys.some((k) => k.includes(one)));
    });
  }
  function renderCharts(isNew) {
    sgWalletCharts.render(el("fwr-charts"), {
      month: S.data.month, monthName: monthName(S.data.month),
      rows: (own) => (own === "beh" || own === "day" ? filtered(own, "kpi") : filtered(own)),   // released-or-not charts need both sides
      active: { beh: S.beh, day: el("fwr-day").value, origin: el("fwr-origin").value, cday: el("fwr-cday").value },
      onPick: (name, key) => {
        if (name === "beh") S.beh = S.beh === key ? null : key;
        else { const s = el(`fwr-${name}`); s.value = s.value === key ? "" : key; }
        render();
      },
    }, isNew);
  }
  function sorted(rows) {
    const c = COLS.find(([k]) => k === S.sort); if (!c) return rows;
    const empty = (v) => v == null || v === "";
    return [...rows].sort((a, b) => {
      const x = c[2](a), y = c[2](b);
      if (empty(x) || empty(y)) return empty(x) - empty(y);   // blanks always last
      return S.dir * (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true }));
    });
  }

  function renderCards() {
    const mon = monthName(S.data.month);
    const base = filtered("kpi"), rel = base.filter(KPI.released), not = base.filter(KPI.notreleased), un = base.filter(KPI.unused);
    const pct = (n) => (base.length ? `${((n / base.length) * 100).toFixed(1)}% of wallets` : "");
    sgStd.kpis(el("fwr-kpis"), [
      { key: "all", label: "Wallets", value: base.length, sub: "all behaviours unless one is picked below", tone: "neutral" },
      { key: "released", label: `Released in ${mon}`, value: rel.length, sub: `${pct(rel.length)} · ${money(sum(rel, "rel_total"))} released`, tone: "ok" },
      { key: "notreleased", label: `Not released in ${mon}`, value: not.length, sub: pct(not.length), tone: "warn" },
      { key: "unused", label: "Released, not fully used", value: un.length, sub: `${money(sum(un, "rel_remaining"))} of the credit still remaining`, tone: "info" },
      { key: "balance", label: "Wallets with balance", value: base.filter(KPI.balance).length, sub: `${money(sum(base, "balance"))} remaining in the wallets`, tone: "neutral" },
    ], { active: S.kpi, onPick: (k) => { S.kpi = k === "all" || S.kpi === k ? null : k; render(); } });
    const m = new Map();
    filtered("beh", "kpi").forEach((r) => { if (!m.has(r.behaviour)) m.set(r.behaviour, []); m.get(r.behaviour).push(r); });
    sgStd.kpis(el("fwr-beh"), [...m].sort((a, b) => b[1].length - a[1].length).map(([name, rows]) => ({
      key: name, label: name, value: rows.length, tone: "info", tip: `${rows[0].behaviour_code || "no code"} - click to filter`,
      sub: `${fmt(rows.filter(KPI.released).length)} released · balance ${money(sum(rows, "balance"))}`,
    })), { active: S.beh, onPick: (k) => { S.beh = S.beh === k ? null : k; render(); } });
  }

  function detailRow(r) {
    return `<tr><td colspan="${COLS.length}"><div class="hint-text">Credits created in ${esc(monthName(S.data.month))} for ${esc(r.account)}</div>` +
      r.releases.map((x) => `<div style="padding:3px 0;">${esc(x.created.slice(0, 16))} · released <b>${money(x.total)}</b> · remaining <b>${money(x.remaining)}</b> · ` +
        `${esc(x.manage_type)} · ${esc(x.status)} · ${esc(x.release_type || "no wallet movement")}${x.origin ? ` · from ${esc(x.origin)}` : ""}</div>`).join("") + `</td></tr>`;
  }
  function rowHtml(r) {
    const n = r.releases.length, open = S.open.has(r.id_wallet);
    const more = n ? `<button type="button" class="btn btn-pill-sm" data-sg-btn="off" data-fwr-open="${r.id_wallet}" aria-expanded="${open}">${n} credit${n === 1 ? "" : "s"} ${open ? "▴" : "▾"}</button>` : "";
    return `<tr><td title="Wallet ${esc(r.id_wallet)} · payment form ${esc(r.id_payment_form)}"><b>${esc(r.account || "-")}</b></td>` +
      `<td title="${esc(r.behaviour_code)}">${esc(r.behaviour)}${r.active ? "" : ` <span class="sg-pill" data-tone="neutral">Inactive wallet</span>`}</td>` +
      `<td style="text-align:right">${money(r.balance)}</td><td style="text-align:right">${r.fixed_day ?? "-"}</td>` +
      `<td><span class="sg-pill" data-tone="${r.released ? "ok" : "warn"}">${r.released ? "Released" : "Not released"}</span> ${more}</td>` +
      `<td>${esc((r.releases[0]?.created || "-").slice(0, 16))}</td>` +
      `<td style="text-align:right">${n ? money(r.rel_total) : "-"}</td><td style="text-align:right">${n ? money(r.rel_remaining) : "-"}</td>` +
      `<td>${pills(r, "manage_code", "manage_type", () => "info") || "-"}</td>` +
      `<td>${pills(r, "status_code", "status", (c) => STATUS_TONE[c] || "neutral") || "-"}</td>` +
      `<td>${pills(r, "release_code", "release_type", () => "neutral") || "-"}</td>` +
      `<td>${esc(uniq(r, "origin") || "-")}</td></tr>` + (open ? detailRow(r) : "");
  }
  function render(isNew = false) {
    if (!S.data) return;
    el("fwr-behaviour").value = S.beh || "";   // the behaviour cards and the dropdown are the same filter
    renderCards();
    renderCharts(isNew === true);
    const rows = sorted(filtered());
    el("fwr-table").tHead.innerHTML = `<tr>${COLS.map(([k, l]) => `<th data-fwr-sort="${k}" style="cursor:pointer" title="Click to sort">${esc(l)}${S.sort === k ? (S.dir > 0 ? " ▲" : " ▼") : ""}</th>`).join("")}</tr>`;
    el("fwr-table").tBodies[0].innerHTML = rows.slice(0, SHOW_MAX).map(rowHtml).join("") ||
      `<tr><td colspan="${COLS.length}" class="hint-text">No wallet matches.</td></tr>`;
    el("fwr-filtered-count").textContent = `${fmt(rows.length)} of ${fmt(S.rows.length)} wallets shown` +
      (rows.length > SHOW_MAX ? ` (first ${fmt(SHOW_MAX)} on screen, CSV / Excel has all)` : "");
    el("fwr-export-btn").disabled = !rows.length;
  }

  async function scan(inputs = S.searched) {
    const seq = ++S.seq, btn = el("fwr-detect-btn");
    btn.disabled = true; el("fwr-meta").textContent = "Loading wallets and credits…";
    try {
      const d = await api("/api/fix-billing-campaign/wallet-release", { method: "POST", body: { month: el("fwr-month").value, inputs } });
      if (seq !== S.seq) return;   // a newer month / search was asked meanwhile
      S.data = d; S.rows = d.rows; S.searched = inputs; S.open.clear(); S.kpi = S.beh = null;
      const opts = (sel, list, all) => { const v = sel.value; sel.innerHTML = `<option value="">${all}</option>` + list.map(([k, t]) => `<option value="${esc(k)}">${esc(t)}</option>`).join(""); sel.value = v; if (sel.selectedIndex < 0) sel.value = ""; };
      const days = [...new Set(d.rows.map((r) => r.fixed_day))].sort((a, b) => (a ?? 99) - (b ?? 99));
      opts(el("fwr-day"), days.map((x) => [String(x ?? "none"), x == null ? "No fix day" : `Day ${x}`]), "All fix days");
      opts(el("fwr-status"), [...new Set(d.rows.flatMap((r) => r.releases.map((x) => x.status)).filter(Boolean))].sort().map((x) => [x, x]), "All credit statuses");
      const perBeh = new Map();
      d.rows.forEach((r) => perBeh.set(r.behaviour, (perBeh.get(r.behaviour) || 0) + 1));
      opts(el("fwr-behaviour"), [...perBeh].sort((a, b) => b[1] - a[1]).map(([k, n]) => [k, `${k} (${fmt(n)})`]), "All behaviours");
      const perOrigin = new Map();
      d.rows.forEach((r) => r.releases.forEach((x) => perOrigin.set(originOf(x), (perOrigin.get(originOf(x)) || 0) + 1)));
      opts(el("fwr-origin"), [...perOrigin].sort((a, b) => b[1] - a[1]).map(([k, n]) => [k, `${k} (${fmt(n)} credits)`]), "All origins");
      const cdays = [...new Set(d.rows.flatMap((r) => r.releases.map((x) => x.created.slice(8, 10))))].sort();
      opts(el("fwr-cday"), cdays.map((x) => [x, `${Number(x)} ${monthName(d.month)}`]), "Whole month");
      el("fwr-body").hidden = false;
      sgStd.scanMeta(el("fwr-meta"), { rows: d.count, elapsedMs: d.elapsed_ms, note: `${monthName(d.month)} · ${sgStd.scopeNote(d.searched)} · ` +
        `${fmt(d.monthly_release_count)} credit(s) of release type "Monthly Credit released"` });
      render(true);
    } catch (err) {
      if (seq === S.seq) { el("fwr-meta").textContent = `⚠ ${err.message}`; showToast(err.message, true); }
    } finally { if (seq === S.seq) btn.disabled = false; }
  }

  function exportCsv() {
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const head = ["Account", "Wallet ID", "Behaviour", "Behaviour code", "Wallet active", "Remaining wallet balance", "Monthly amount", "Fix day",
      "Month", "Credit released", "Credits in month", "Last credit created", "Released amount", "Remaining amount of the credit", "Manage type", "Status", "Release type", "Origin"];
    const lines = sorted(filtered()).map((r) => [r.account, r.id_wallet, r.behaviour, r.behaviour_code, r.active ? "Yes" : "No", r.balance, r.monthly_amount, r.fixed_day,
      S.data.month, r.released ? "Yes" : "No", r.releases.length, r.releases[0]?.created, r.releases.length ? r.rel_total : "", r.releases.length ? r.rel_remaining : "",
      uniq(r, "manage_type"), uniq(r, "status"), uniq(r, "release_type"), uniq(r, "origin")].map(q).join(","));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["\uFEFF" + [head.map(q).join(","), ...lines].join("\r\n")], { type: "text/csv" }));
    a.download = `wallet_credit_release_${S.data.month}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  }

  const find = sgStd.find(document.querySelector('[data-sg-find="fwr"]'), { onSearch: (text) => scan(text) });
  el("fwr-detect-btn").addEventListener("click", () => scan(find.mode() === "search" ? S.searched : ""));
  el("fwr-refresh-btn").addEventListener("click", () => scan());
  el("fwr-month").addEventListener("change", () => { if (el("fwr-month").value) scan(); });
  sgStd.bindFilter(el("fwr-filter"), el("fwr-filter-count"), () => render());
  ["fwr-day", "fwr-status", "fwr-origin", "fwr-cday"].forEach((id) => el(id).addEventListener("change", () => render()));
  el("fwr-behaviour").addEventListener("change", () => { S.beh = el("fwr-behaviour").value || null; render(); });
  el("fwr-clear-btn").addEventListener("click", () => {
    S.kpi = S.beh = null; el("fwr-filter").value = el("fwr-day").value = el("fwr-status").value = el("fwr-origin").value = el("fwr-cday").value = ""; el("fwr-filter-count").textContent = ""; render();
  });
  el("fwr-export-btn").addEventListener("click", exportCsv);
  el("fwr-table").addEventListener("click", (e) => {
    const th = e.target.closest("[data-fwr-sort]"), b = e.target.closest("[data-fwr-open]");
    if (th) { const k = th.dataset.fwrSort; S.dir = S.sort === k ? -S.dir : 1; S.sort = k; render(); }
    if (b) { const id = Number(b.dataset.fwrOpen); if (S.open.has(id)) S.open.delete(id); else S.open.add(id); render(); }
  });
  document.querySelector('.da-subnav-btn[data-fbc-sub="walletrelease"]').addEventListener("click", () => { if (!S.data && !el("fwr-detect-btn").disabled) scan(""); });
  window.sgWalletRelease = { scan, state: S, filtered };
})();
