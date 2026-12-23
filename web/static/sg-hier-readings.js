/* =====================================================================
   ScriptGen - Hierarchy Analysis > Networks > Readings per billing period (RJ 2026-12-21, 18:54 / 19:12)
   RJ: "first let's build only the structure of the hierarchy. Then i will give a list of main sector supply where we will
   generate the hierarchy per billing period. give me option from when to when we are generating the readings per period
   of the hierarchy, this will be saved in our internal table." -> 1 "add it but priority is the difference billed to main.
   add also type of hierarchy and prompt me if i selected to build a percentage"; 2 cycle, distribution, usage
   adjustments, removal; 3 replace.
   GET  /api/hier-networks/periods                         From / To pickers
   POST /api/hier-networks/readings/check {niss}           main?, hierarchy type, saved?, network nr
   POST /api/hier-networks/readings/generate {niss, from_id, to_id, confirm_other}   background job
   GET  /api/hier-networks/readings/status                 job progress + last runs
   GET  /api/hier-networks/readings/run/{run_id}           summary network x period
   GET  /api/hier-networks/readings/network/{main}/{period}  every point's readings
   POST /api/hier-networks/readings/resume/{run_id}         continue a stopped run (networks not done yet)
   POST /api/hier-networks/readings/pause | cancel          stop after the network being processed (Continue resumes)
   GET  /api/hier-networks/readings/run/{id}/networks       batch panel: networks finished / pending / failed (200 per page)
   RJ 2026-12-21 (22:10): batch panel - KPIs (finished, pending, failed, rows, speed, estimated finish), "now working on"
   (network + one cell per billing period: done / being read), networks list; the job reads one year per query.
   RJ 2026-12-21 (22:00): "build first the hierarchy for all. then 1 by 1 complete the readings for all periods 1 supply first
   then the next supply, until complete. save this internally" -> step 1 structure, step 2 one network at a time (saved each).
   Server side: web/hierarchy_networks.py. Loaded after sg-hier-networks.js.
   ===================================================================== */
(function () {
  const card = document.getElementById("hnr-card");
  if (!card) return;
  const $id = (id) => document.getElementById(id);
  const esc = (s) => escapeHtml(String(s ?? ""));
  const fmt = (n) => (n === null || n === undefined || n === "" ? "-" : Number(n).toLocaleString(undefined, { maximumFractionDigits: 3 }));
  const day = (s) => (s ? String(s).slice(0, 10) : "");
  const S = { periods: [], check: null, poll: null, run: null, sum: [], lastFinished: null, inited: false };

  // ---------------- periods ----------------
  async function loadPeriods() {
    try {
      const d = await api("/api/hier-networks/periods");
      S.periods = d.periods || [];
      const opts = S.periods.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("");
      $id("hnr-from").innerHTML = opts; $id("hnr-to").innerHTML = opts;
      if (S.periods.length) {
        $id("hnr-to").value = String(S.periods[S.periods.length - 1].id);
        $id("hnr-from").value = String(S.periods[Math.max(0, S.periods.length - 12)].id);
      }
    } catch (err) {
      $id("hnr-meta").textContent = /not found/i.test(err.message) ? "This part is new - restart ScriptGen once to load it." : err.message;
    }
  }

  // ---------------- check ----------------
  function invalidate() { S.check = null; $id("hnr-gen-btn").disabled = true; }
  async function check() {
    const niss = $id("hnr-niss").value.trim();
    if (!niss) { showToast("Paste at least one main NISS.", true); return null; }
    $id("hnr-check-btn").disabled = true;
    $id("hnr-meta").textContent = "Checking the listed NISS…";
    try {
      const c = await api("/api/hier-networks/readings/check", { method: "POST", body: { niss } });
      S.check = c;
      $id("hnr-check-wrap").hidden = false;
      $id("hnr-check-table").querySelector("tbody").innerHTML = c.rows.map((r) =>
        `<tr class="${r.ok ? (r.is_diff_to_main ? "" : "hnr-warn") : "hnr-bad"}"><td><b>${esc(r.niss)}</b></td><td class="num">${esc(r.mp ?? "")}</td>` +
        `<td>${r.ok ? (r.is_diff_to_main ? esc(r.hierarchy_type) : `<span class="sg-pill" data-tone="warn">${esc(r.hierarchy_type)}</span>`) : ""}</td>` +
        `<td>${esc(r.mp_status_name || "")}</td><td class="num">${r.ok ? fmt(r.n_sec) : ""}</td>` +
        `<td>${r.ok ? (r.saved ? "Yes" : "Will be added") : ""}</td><td class="num">${esc(r.network_nr ?? "")}</td><td>${esc(r.note || "")}</td></tr>`).join("");
      $id("hnr-meta").textContent = `${fmt(c.mains)} main(s) ready` + (c.not_ok ? ` · ${fmt(c.not_ok)} skipped (not a main / not found)` : "") +
        (c.percentage ? ` · ${fmt(c.percentage)} not "difference billed to main" - you will be asked to confirm` : "") +
        (c.not_saved ? ` · ${fmt(c.not_saved)} not saved yet - their structure is added first` : "");
      $id("hnr-gen-btn").disabled = !c.mains;
      return c;
    } catch (err) {
      $id("hnr-meta").textContent = err.message; showToast(err.message, true); return null;
    } finally { $id("hnr-check-btn").disabled = false; }
  }

  // ---------------- generate ----------------
  async function generate() {
    const c = S.check || await check();
    if (!c || !c.mains) return;
    const from = Number($id("hnr-from").value), to = Number($id("hnr-to").value);
    const pFrom = S.periods.find((p) => p.id === from), pTo = S.periods.find((p) => p.id === to);
    let confirmOther = false;
    if (c.percentage) {
      const names = c.rows.filter((r) => r.ok && !r.is_diff_to_main).map((r) => `${r.niss} (${r.hierarchy_type})`);
      confirmOther = window.confirm(`${names.length} of the listed mains are NOT "difference billed to main":\n\n${names.slice(0, 15).join("\n")}` +
        `${names.length > 15 ? `\n… and ${names.length - 15} more` : ""}\n\nGenerate them too?\n(OK = include them, Cancel = stop - remove them from the list to generate the rest)`);
      if (!confirmOther) return;
    }
    try {
      const r = await api("/api/hier-networks/readings/generate", { method: "POST",
        body: { niss: $id("hnr-niss").value, from_id: from, to_id: to, confirm_other: confirmOther } });
      if (!r.started) showToast("A generation is already running.");
      else showToast(`Generating ${fmt(c.mains)} network(s), ${pFrom?.name || from} to ${pTo?.name || to} - in the background.`);
      clearTimeout(S.poll); poll();
    } catch (err) { showToast(err.message, true); }
  }

  // ---------------- job + runs ----------------
  async function poll() {
    try {
      const st = await api("/api/hier-networks/readings/status", { quiet: true });
      const job = st.job || {};
      const prog = $id("hnr-progress");
      prog.hidden = !job.running && !job.error;
      if (job.running || job.error) {
        $id("hnr-step").textContent = job.error ? `Generation failed: ${job.error}` : job.step || "Working…";
        $id("hnr-bar").style.width = job.total ? `${Math.round((job.done / job.total) * 100)}%` : "10%";
        prog.classList.toggle("is-error", !!job.error);
      }
      $id("hnr-gen-btn").disabled = !!job.running || !S.check?.mains;
      const sel = $id("hnr-run"), keep = sel.value;
      S.runs = st.runs;
      sel.innerHTML = st.runs.length ? st.runs.map((r) => `<option value="${esc(r.run_id)}">#${esc(r.run_id)} · ${esc(r.created_at)} · ` +
        `${fmt(r.n_done)} / ${fmt(r.n_mains)} network(s) done${r.n_failed ? ` (${fmt(r.n_failed)} failed)` : ""} · ` +
        `${esc(r.from_period)} → ${esc(r.to_period)} · ${esc(r.status)}${r.rows ? ` · ${fmt(r.rows)} rows` : ""}</option>`).join("")
        : `<option value="">No run yet</option>`;
      syncContinue(job);
      renderBatch(st);
      if (job.running) { S.poll = setTimeout(poll, 2000); return; }
      S.poll = null;
      if (job.result && job.finished_at !== S.lastFinished) {
        S.lastFinished = job.finished_at;
        showToast(`Readings generated: ${fmt(job.result.networks)} network(s) x ${fmt(job.result.periods)} period(s), ${fmt(job.result.rows)} rows (${job.result.seconds} s).`);
        sel.value = String(job.result.run_id); loadRun();
        if (job.result.added_networks && typeof window.hnetReload === "function") window.hnetReload();
      } else if (keep && [...sel.options].some((o) => o.value === keep)) sel.value = keep;
      else if (!S.run && sel.value) loadRun();
    } catch (err) { /* status is best effort */ }
  }

  // ---------------- batch job panel (RJ 2026-12-21 22:10: "i want to see the progress like which is finished and which
  // period is being worked on") ----------------
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const dur = (sec) => { if (sec == null) return "-"; sec = Math.round(sec); const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
    return h ? `${h} h ${String(m).padStart(2, "0")} min` : m ? `${m} min ${String(sec % 60).padStart(2, "0")} s` : `${sec} s`; };
  function runPeriods(run) {
    const a = S.periods.findIndex((p) => p.name === run.from_period), b = S.periods.findIndex((p) => p.name === run.to_period);
    return a >= 0 && b >= a ? S.periods.slice(a, b + 1) : [];
  }
  function cellLabel(p) {
    const m = /^(\d+)-(\w+) (\d{4})$/.exec(p.name || "");
    return m ? `${MON[Number(m[1]) - 1] || m[2].slice(0, 3)} ${m[3].slice(2)}` : (p.name || p.id);
  }
  function renderBatch(st) {
    const job = st.job || {};
    const runId = job.running ? job.run_id : Number($id("hnr-run").value) || null;
    const run = (st.runs || []).find((r) => r.run_id === runId);
    const box = $id("hnr-batch");
    box.hidden = !run;
    if (!run) return;
    S.batchRun = run.run_id;
    const running = !!(job.running && job.run_id === run.run_id);
    $id("hnr-batch-title").textContent = `Batch job - run #${run.run_id}`;
    $id("hnr-batch-sub").textContent = `${run.from_period} → ${run.to_period} · ${running ? (job.step || "running") : run.status} · started ${run.created_at} by ${run.user || "-"}`;
    $id("hnr-pause-btn").hidden = $id("hnr-cancel-btn").hidden = !running;
    $id("hnr-pause-btn").disabled = $id("hnr-cancel-btn").disabled = !!(job.pause || job.cancel);
    const pending = Math.max(0, run.n_mains - run.n_done - run.n_failed);
    sgStd.kpis($id("hnr-batch-kpis"), [
      { label: "Finished", value: `${fmt(run.n_done)} / ${fmt(run.n_mains)}`, sub: `${run.n_mains ? ((run.n_done / run.n_mains) * 100).toFixed(1) : 0}% of the networks`, tone: "ok" },
      { label: "Pending", value: pending, sub: running ? "processed one by one" : "Continue to resume", tone: pending ? "warn" : "ok" },
      { label: "Failed", value: run.n_failed, sub: run.n_failed ? "Continue retries them" : "", tone: run.n_failed ? "bad" : "neutral" },
      { label: "Rows saved", value: run.rows, sub: "readings + no-reading rows", tone: "info" },
      { label: "Speed", value: running && job.per_network_s ? `${job.per_network_s} s` : "-", sub: running ? `per network · running ${dur(job.elapsed_s)}` : "", tone: "neutral" },
      { label: "Estimated finish", value: running && job.eta_s != null ? dur(job.eta_s) : "-",
        sub: running && job.eta_s != null ? `around ${new Date(Date.now() + job.eta_s * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "", tone: "neutral" },
    ]);
    const now = $id("hnr-now"), cur = running ? job.current : null;
    now.hidden = !cur;
    if (cur) {
      $id("hnr-now-net").textContent = `network ${cur.network_nr ?? "-"} · ${cur.niss || ""}`;
      $id("hnr-now-sub").textContent = `${fmt(cur.k)} of ${fmt(job.total)} in this session · ${fmt(cur.points)} points · ` +
        `${fmt((cur.periods_done || []).length)} / ${fmt(cur.periods_total)} periods read${cur.label ? ` · reading ${cur.label}` : ""}`;
      const done = new Set(cur.periods_done || []), work = new Set(cur.working_ids || []);
      $id("hnr-cells").innerHTML = runPeriods(run).map((p) =>
        `<span class="hnr-cell${done.has(p.id) ? " is-done" : work.has(p.id) ? " is-work" : ""}" title="${esc(p.name)}">${esc(cellLabel(p))}</span>`).join("");
    }
    loadNets();
  }
  async function loadNets() {
    if (!S.batchRun || S.netsBusy) return;
    S.netsBusy = true;
    const qs = new URLSearchParams({ status: $id("hnr-nf-status").value, q: $id("hnr-nf-q").value.trim(), offset: String(S.netOffset || 0), limit: "200" });
    try {
      const d = await api(`/api/hier-networks/readings/run/${S.batchRun}/networks?${qs}`, { quiet: true });
      const STATUS = { done: ["Finished", "ok"], pending: ["Pending", "neutral"], failed: ["Failed", "bad"] };
      $id("hnr-nets-table").querySelector("tbody").innerHTML = d.rows.map((r) => {
        const [lbl, tone] = STATUS[r.status] || [r.status, "neutral"];
        return `<tr><td class="num"><b>${esc(r.network_nr ?? "")}</b></td><td>${esc(r.niss)}</td><td><span class="sg-pill" data-tone="${tone}">${esc(lbl)}</span></td>` +
          `<td class="num">${fmt(r.points)}</td><td class="num">${fmt(r.periods_with_readings)}</td><td class="num">${fmt(r.rows)}</td><td class="num">${fmt(r.seconds)}</td>` +
          `<td>${esc(r.done_at || "")}</td><td class="hnr-err">${esc(r.error || "")}</td></tr>`;
      }).join("") || `<tr><td colspan="9" class="hint-text">No network matches.</td></tr>`;
      const end = Math.min((S.netOffset || 0) + d.rows.length, d.total);
      $id("hnr-nf-count").textContent = d.total ? `${fmt((S.netOffset || 0) + 1)}-${fmt(end)} of ${fmt(d.total)} networks` : "";
      $id("hnr-nf-prev").disabled = !(S.netOffset > 0);
      $id("hnr-nf-next").disabled = end >= d.total;
    } catch (_) { /* best effort while polling */ } finally { S.netsBusy = false; }
  }
  async function control(action) {
    try { await api(`/api/hier-networks/readings/${action}`, { method: "POST" }); showToast(action === "pause" ? "Pausing after the current network…" : "Cancelling after the current network…"); poll(); }
    catch (err) { showToast(err.message, true); }
  }

  // RJ 2026-12-21 (22:00): one network at a time; a run that stopped (restart / error) continues with the networks not done
  function syncContinue(job) {
    const r = (S.runs || []).find((x) => String(x.run_id) === $id("hnr-run").value);
    const b = $id("hnr-continue-btn");
    b.hidden = !r || !r.can_continue;
    b.disabled = !!(job && job.running);
    if (r) b.textContent = `Continue run #${r.run_id} (${Math.max(0, r.n_mains - r.n_done)} left)`;
  }
  async function resume() {
    const id = $id("hnr-run").value; if (!id) return;
    try {
      const r = await api(`/api/hier-networks/readings/resume/${encodeURIComponent(id)}`, { method: "POST" });
      showToast(r.started ? `Continuing run #${id}: ${fmt(r.remaining)} network(s) left.` : "A generation is already running.");
      clearTimeout(S.poll); poll();
    } catch (err) { showToast(err.message, true); }
  }

  async function loadRun() {
    const id = $id("hnr-run").value;
    if (!id) return;
    try {
      const d = await api(`/api/hier-networks/readings/run/${encodeURIComponent(id)}`);
      S.run = d.run; S.sum = d.rows || [];
      $id("hnr-result-title").textContent = `Generated readings - run #${d.run.run_id} · ${d.run.from_period} → ${d.run.to_period}`;
      renderSum();
    } catch (err) { showToast(err.message, true); }
  }
  function renderSum() {
    const terms = sgStd.terms($id("hnr-filter"));
    const onlyGap = $id("hnr-only-gap").checked;
    const rows = S.sum.filter((r) => (!onlyGap || (r.check_gap != null && Math.abs(r.check_gap) > 0.001)) &&
      sgStd.matches(terms, [r.network_nr, r.main_niss, r.period_name, r.hierarchy_type]));
    $id("hnr-sum-table").querySelector("tbody").innerHTML = rows.slice(0, 5000).map((r) =>
      `<tr class="hnr-row" data-hnr-main="${esc(r.main_mp)}" data-hnr-period="${esc(r.id_billing_period)}">` +
      `<td class="num"><b>${esc(r.network_nr)}</b></td><td><b>${esc(r.main_niss)}</b></td>` +
      `<td>${r.calc_module === 1130 ? esc(r.hierarchy_type) : `<span class="sg-pill" data-tone="warn">${esc(r.hierarchy_type)}</span>`}</td>` +
      `<td>${esc(r.period_name || r.id_billing_period)}</td><td class="num">${fmt(r.n_points)}</td><td class="num">${fmt(r.n_with_reading)}</td>` +
      `<td class="num">${r.n_without_reading ? `<span class="sg-pill" data-tone="warn">${fmt(r.n_without_reading)}</span>` : "0"}</td>` +
      `<td class="num">${fmt(r.main_usage)}</td><td class="num">${fmt(r.sec_usage)}</td><td class="num"><b>${fmt(r.difference)}</b></td>` +
      `<td class="num">${r.main_distribution == null ? `<span class="hint-text">none</span>` : fmt(r.main_distribution)}</td>` +
      `<td class="num">${r.check_gap == null ? "" : Math.abs(r.check_gap) > 0.001 ? `<span class="sg-pill" data-tone="bad">${fmt(r.check_gap)}</span>` : "0"}</td></tr>`).join("") ||
      `<tr><td colspan="12" class="hint-text">${S.run ? "No row matches the filter." : "Generate readings to see them here."}</td></tr>`;
    $id("hnr-shown").textContent = `${fmt(rows.length)} of ${fmt(S.sum.length)} network x period rows shown · click a row for its readings`;
  }

  async function openPoints(main, period) {
    const c = $id("hnr-pts-card");
    c.hidden = false;
    const s = S.sum.find((r) => String(r.main_mp) === String(main) && String(r.id_billing_period) === String(period));
    $id("hnr-pts-title").textContent = `Readings - network ${s?.network_nr ?? ""} · ${s?.main_niss ?? main} · ${s?.period_name ?? period}`;
    try {
      const d = await api(`/api/hier-networks/readings/network/${encodeURIComponent(main)}/${encodeURIComponent(period)}`);
      // RJ 2026-12-21 22:12: prev date, reading date, usage type, reading type, prev value, value, reading / corrected / ready usage,
      // read status, meter number, estimated - descriptions, not codes (sg-ouc-lookups.js; the code stays in the tooltip)
      const L = (k, c) => (typeof sgLabel === "function" ? sgLabel(k, c) : c || "");
      const tip = (k, c) => (c ? `<span title="${esc(c)}">${esc(L(k, c))}</span>` : "");
      $id("hnr-pts-table").querySelector("tbody").innerHTML = d.rows.map((r) =>
        `<tr class="${r.role === "main" ? "hnet-main" : ""}"><td>${r.role === "main" ? "<b>Main</b>" : "Secondary"}</td><td><b>${esc(r.niss)}</b></td><td class="num">${esc(r.id_mp)}</td>` +
        `<td>${esc(r.meter_serial || "")}</td><td>${tip("mp_status", r.mp_status)}</td>` +
        `<td>${r.id_reading ? tip("reading_type", r.reading_type) : `<span class="sg-pill" data-tone="warn">No reading</span>`}</td><td>${tip("usage_type", r.usage_type)}</td>` +
        `<td class="num">${esc(r.id_reading ?? "")}</td><td>${esc(day(r.prev_date))}</td><td>${esc(day(r.reading_date))}</td>` +
        `<td class="num">${fmt(r.prev_value)}</td><td class="num">${fmt(r.value)}</td><td class="num">${fmt(r.reading_usage)}</td><td class="num">${fmt(r.corrected_usage)}</td>` +
        `<td class="num">${fmt(r.ready_usage)}</td><td>${r.id_reading ? (r.ind_estimate ? "Yes" : "No") : ""}</td><td>${tip("read_status", r.read_status)}</td>` +
        `<td>${tip("no_read_code", r.no_read_code)}</td></tr>`).join("");
      c.scrollIntoView({ block: "start", behavior: "smooth" });
    } catch (err) { showToast(err.message, true); }
  }

  // ---------------- events ----------------
  $id("hnr-niss").addEventListener("input", invalidate);
  $id("hnr-check-btn").addEventListener("click", check);
  $id("hnr-gen-btn").addEventListener("click", generate);
  $id("hnr-run").addEventListener("change", () => { syncContinue(null); S.netOffset = 0; loadRun(); poll(); });
  $id("hnr-continue-btn").addEventListener("click", resume);
  $id("hnr-pause-btn").addEventListener("click", () => control("pause"));
  $id("hnr-cancel-btn").addEventListener("click", () => { if (window.confirm("Cancel the batch after the network being processed? Finished networks stay saved; Continue resumes later.")) control("cancel"); });
  $id("hnr-nf-status").addEventListener("change", () => { S.netOffset = 0; loadNets(); });
  let nfT = null;
  $id("hnr-nf-q").addEventListener("input", () => { clearTimeout(nfT); nfT = setTimeout(() => { S.netOffset = 0; loadNets(); }, 300); });
  $id("hnr-nf-prev").addEventListener("click", () => { S.netOffset = Math.max(0, (S.netOffset || 0) - 200); loadNets(); });
  $id("hnr-nf-next").addEventListener("click", () => { S.netOffset = (S.netOffset || 0) + 200; loadNets(); });
  sgStd.bindFilter($id("hnr-filter"), $id("hnr-filter-count"), renderSum);
  $id("hnr-only-gap").addEventListener("change", renderSum);
  $id("hnr-sum-table").addEventListener("click", (e) => {
    const tr = e.target.closest("tr[data-hnr-main]");
    if (tr) openPoints(tr.dataset.hnrMain, tr.dataset.hnrPeriod);
  });
  $id("hnr-pts-close").addEventListener("click", () => { $id("hnr-pts-card").hidden = true; });

  const root = card.closest(".da-subpage");
  const shown = () => document.getElementById("page-hierarchy")?.classList.contains("is-active") && root?.classList.contains("is-active");
  function onShow() { if (S.inited || !shown()) return; S.inited = true; loadPeriods(); poll(); }
  document.addEventListener("click", (e) => {
    if (e.target.closest('.da-subnav-btn[data-hier-sub="networks"], .nav-item[data-page="hierarchy"]')) setTimeout(onShow, 80);
  });
  onShow();
})();
