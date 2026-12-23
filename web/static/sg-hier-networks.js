/* =====================================================================
   ScriptGen - Hierarchy Analysis > Networks (difference billed to main) (RJ 2026-12-21)
   RJ: "in Hierarchy Analysis, create a new tab, here we will list all primaries with type difference billed to primary,
   regardless of the status, then have filter for status. In our internal DB, we will billed the main and all it's
   secondaries regardless of the state of the secondaries ... when we refresh(rebuild) it will just try to find what is
   not on our local db .. and add it" (+ refresh also updates status; only calculation module 1130).
   GET  /api/hier-networks/status   saved counts, last refresh, running job (polled while a refresh runs)
   POST /api/hier-networks/refresh  starts the background refresh from OUC (web/hierarchy_networks.py)
   GET  /api/hier-networks/mains    one row per network (main) with its secondaries counted by status
   GET  /api/hier-networks/network/{main_mp}   main + every secondary
   Read only on OUC; the saved copy is data/hierarchy_networks.db. Loaded after app.js + sg-std.js.
   ===================================================================== */
(function () {
  const root = document.querySelector('#page-hierarchy .da-subpage[data-hier-sub="networks"]');
  if (!root) return;
  const $id = (id) => document.getElementById(id);
  const esc = (s) => escapeHtml(String(s ?? ""));
  const fmt = (n) => (n === null || n === undefined || n === "" ? "-" : Number(n).toLocaleString());
  const day = (s) => (s ? String(s).slice(0, 10) : "");
  const S = { rows: [], loaded: false, kpi: null, poll: null, open: null };
  const TONE = { "1000STAMPO": "ok", "2000STAMPO": "warn", "3000STAMPO": "bad", "2000SSSTAT": "ok", "6000SSSTAT": "bad", "3000SSSTAT": "bad", "1000SSSTAT": "warn" };
  const pill = (code, name) => (code ? `<span class="sg-pill" data-tone="${TONE[code] || "neutral"}" title="${esc(code)}">${esc(name || code)}</span>` : "");

  // ---------------- status + refresh job ----------------
  function showStatus(st) {
    const s = st.stored, last = st.last_refresh, job = st.job || {};
    const btn = $id("hnet-refresh-btn");
    btn.textContent = s.points ? "Refresh from OUC" : "Build from OUC";
    btn.disabled = !!job.running;
    $id("hnet-meta").textContent = s.points
      ? `Saved: ${fmt(s.networks)} networks · ${fmt(s.secondaries)} secondaries${s.unlinked ? ` · ${fmt(s.unlinked)} no longer linked` : ""}` +
        (last ? ` · last refresh ${last.at} (${last.seconds} s): +${fmt(last.added)} added, ${fmt(last.updated)} updated, ${fmt(last.unlinked)} unlinked` : "")
      : "Nothing saved yet - click Build from OUC (about 1-2 minutes the first time).";
    const prog = $id("hnet-progress");
    prog.hidden = !job.running && !job.error;
    if (job.running || job.error) {
      $id("hnet-step").textContent = job.error ? `Refresh failed: ${job.error}` : job.step || "Working…";
      $id("hnet-bar").style.width = job.total ? `${Math.round((job.done / job.total) * 100)}%` : (job.running ? "15%" : "0%");
      prog.classList.toggle("is-error", !!job.error);
    }
  }
  async function poll() {
    try {
      const st = await api("/api/hier-networks/status", { quiet: true });
      showStatus(st);
      if (st.job?.running) { S.poll = setTimeout(poll, 1500); return; }
      S.poll = null;
      if (st.job?.result && st.job.finished_at !== S.lastFinished) {
        S.lastFinished = st.job.finished_at;
        const r = st.job.result;
        showToast(`Networks refreshed: +${fmt(r.added)} added, ${fmt(r.updated)} updated, ${fmt(r.unlinked)} no longer linked (${r.seconds} s).`);
        loadMains();
      }
    } catch (err) { $id("hnet-meta").textContent = /not found/i.test(err.message) ? "This tab is new - restart ScriptGen once to load it." : err.message; }
  }
  $id("hnet-refresh-btn").addEventListener("click", async () => {
    try {
      const r = await api("/api/hier-networks/refresh", { method: "POST" });
      if (!r.started) showToast("A refresh is already running.");
      clearTimeout(S.poll); poll();
    } catch (err) { showToast(err.message, true); }
  });

  // ---------------- mains ----------------
  async function loadMains() {
    try {
      const d = await api("/api/hier-networks/mains");
      S.rows = d.rows || []; S.loaded = true;
      const opts = (key, name) => [...new Map(S.rows.map((r) => [r[key], r[name]])).entries()].filter(([k]) => k)
        .map(([k, n]) => `<option value="${esc(k)}">${esc(n)} (${fmt(S.rows.filter((r) => r[key] === k).length)})</option>`).join("");
      const mp = $id("hnet-f-mp"), ss = $id("hnet-f-ss"), vmp = mp.value, vss = ss.value;
      mp.innerHTML = `<option value="">All</option>` + opts("mp_status", "mp_status_name"); mp.value = vmp;
      ss.innerHTML = `<option value="">All</option>` + opts("ss_status", "ss_status_name"); ss.value = vss;
      render();
    } catch (err) { $id("hnet-meta").textContent = err.message; }
  }
  window.hnetReload = () => { poll(); return loadMains(); };

  function visible() {
    const terms = sgStd.terms($id("hnet-search"));
    const fmp = $id("hnet-f-mp").value, fss = $id("hnet-f-ss").value, fsec = $id("hnet-f-sec").value;
    return S.rows.filter((r) => (!fmp || r.mp_status === fmp) && (!fss || r.ss_status === fss) &&
      (!S.kpi || KPI[S.kpi].f(r)) &&
      (!fsec || (fsec === "none" && !r.n_sec) || (fsec === "inactive" && (r.n_sec_inactive || r.n_sec_disconnected)) || (fsec === "unlinked" && r.n_sec_unlinked)) &&
      sgStd.matches(terms, [r.network_nr, r.niss, r.cod_premise, r.nas_code, r.id_mp, r.hierarchy_type]));
  }
  const KPI = {
    active: { label: "Main connected + active", f: (r) => r.mp_status === "1000STAMPO" && r.ss_status === "2000SSSTAT", tone: "ok" },
    notactive: { label: "Main not active", f: (r) => !(r.mp_status === "1000STAMPO" && r.ss_status === "2000SSSTAT"), tone: "warn" },
    nosec: { label: "No secondary", f: (r) => !r.n_sec, tone: "neutral" },
    secoff: { label: "With inactive secondaries", f: (r) => (r.n_sec_inactive || 0) + (r.n_sec_disconnected || 0) > 0, tone: "neutral" },
  };
  function render() {
    const all = S.rows;
    sgStd.kpis($id("hnet-kpis"), [
      { label: "Networks", value: all.length, sub: `${fmt(all.reduce((s, r) => s + (r.n_sec || 0), 0))} secondaries`, tone: "info" },
      ...Object.entries(KPI).map(([k, v]) => ({ key: k, label: v.label, value: all.filter(v.f).length, tone: v.tone })),
    ], { active: S.kpi, onPick: (k) => { S.kpi = !k || S.kpi === k ? null : k; render(); } });
    const rows = visible(), shown = rows.slice(0, 3000);
    $id("hnet-table").querySelector("tbody").innerHTML = shown.map((r) =>
      `<tr class="hnet-row${S.open === r.id_mp ? " is-selected" : ""}" data-hnet-main="${esc(r.id_mp)}">` +
      `<td class="num"><b>${esc(r.network_nr)}</b></td><td>${r.calc_module === 1130 ? esc(r.hierarchy_type) : `<span class="sg-pill" data-tone="warn">${esc(r.hierarchy_type)}</span>`}</td><td>${esc(r.cod_premise)}</td><td><b>${esc(r.niss)}</b></td><td>${esc(r.nas_code)}</td>` +
      `<td class="num">${esc(r.id_mp)}</td><td>${pill(r.mp_status, r.mp_status_name)}</td><td>${pill(r.ss_status, r.ss_status_name)}</td>` +
      `<td class="num"><b>${fmt(r.n_sec)}</b></td><td class="num">${fmt(r.n_sec_connected)}</td><td class="num">${fmt(r.n_sec_disconnected)}</td>` +
      `<td class="num">${fmt(r.n_sec_inactive)}</td><td class="num">${r.n_sec_unlinked ? `<span class="sg-pill" data-tone="warn">${fmt(r.n_sec_unlinked)}</span>` : "0"}</td>` +
      `<td>${esc(day(r.first_seen))}</td><td>${esc(day(r.last_change))}</td></tr>`).join("") ||
      `<tr><td colspan="15" class="hint-text">${S.loaded ? (S.rows.length ? "No network matches the filters." : "Nothing saved yet - click Build from OUC.") : "Loading…"}</td></tr>`;
    $id("hnet-shown").textContent = `${fmt(rows.length)} of ${fmt(all.length)} networks shown${rows.length > shown.length ? ` (first ${fmt(shown.length)} drawn - filter to narrow)` : ""} · click a row for its network`;
  }

  // ---------------- one network ----------------
  async function openNetwork(mainMp) {
    S.open = mainMp; render();
    const card = $id("hnet-net-card");
    card.hidden = false;
    $id("hnet-net-meta").textContent = "Loading…";
    try {
      const d = await api(`/api/hier-networks/network/${encodeURIComponent(mainMp)}`);
      const m = d.main;
      $id("hnet-net-title").textContent = `Network ${m.network_nr} · main ${m.niss || m.id_mp} · ${m.cod_premise || ""}`;
      const secs = d.points.filter((p) => p.role === "secondary");
      $id("hnet-net-meta").textContent = `${fmt(secs.length)} secondaries (${fmt(secs.filter((p) => p.mp_status === "1000STAMPO").length)} connected, ` +
        `${fmt(secs.filter((p) => !p.linked).length)} no longer linked) · NAS ${m.nas_code || "-"}`;
      $id("hnet-net-table").querySelector("tbody").innerHTML = d.points.map((p) =>
        `<tr class="${p.role === "main" ? "hnet-main" : ""}${p.linked ? "" : " hnet-unlinked"}"><td>${p.role === "main" ? "<b>Main</b>" : "Secondary"}</td>` +
        `<td class="num">${esc(p.network_nr)}</td><td>${esc(p.cod_premise)}</td><td><b>${esc(p.niss)}</b></td><td>${esc(p.nas_code)}</td>` +
        `<td class="num">${esc(p.id_address)}</td><td class="num">${esc(p.id_mp)}</td><td class="num">${esc(p.id_main_mp ?? "")}</td>` +
        `<td>${esc(p.mp_type_name)}</td><td>${pill(p.mp_status, p.mp_status_name)}</td><td>${pill(p.ss_status, p.ss_status_name)}</td>` +
        `<td class="num">${esc(p.id_sector_supply ?? "")}</td><td class="num">${esc(p.calc_module ?? "")}</td>` +
        `<td>${p.linked ? "Yes" : `<span class="sg-pill" data-tone="warn">No longer linked</span>`}</td><td>${esc(day(p.first_seen))}</td><td>${esc(day(p.last_change))}</td></tr>`).join("");
      card.scrollIntoView({ block: "start", behavior: "smooth" });
    } catch (err) { $id("hnet-net-meta").textContent = err.message; }
  }

  // ---------------- events ----------------
  ["hnet-f-mp", "hnet-f-ss", "hnet-f-sec"].forEach((id) => $id(id).addEventListener("change", render));
  sgStd.bindFilter($id("hnet-search"), $id("hnet-search-count"), render);
  $id("hnet-clear").addEventListener("click", () => {
    ["hnet-f-mp", "hnet-f-ss", "hnet-f-sec", "hnet-search"].forEach((id) => { $id(id).value = ""; });
    $id("hnet-search-count").textContent = ""; S.kpi = null; render();
  });
  $id("hnet-table").addEventListener("click", (e) => {
    const tr = e.target.closest("tr[data-hnet-main]");
    if (tr) openNetwork(Number(tr.dataset.hnetMain));
  });
  $id("hnet-net-close").addEventListener("click", () => { $id("hnet-net-card").hidden = true; S.open = null; render(); });

  // first time the tab shows
  let started = false;
  const shown = () => document.getElementById("page-hierarchy")?.classList.contains("is-active") && root.classList.contains("is-active");
  function onShow() { if (started || !shown()) return; started = true; poll(); loadMains(); }
  document.addEventListener("click", (e) => {
    if (e.target.closest('.da-subnav-btn[data-hier-sub="networks"], .nav-item[data-page="hierarchy"]')) setTimeout(onShow, 60);
  });
  onShow();
})();
