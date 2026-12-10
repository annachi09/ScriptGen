/* =====================================================================
   ScriptGen - Settings > Updates > "Publish a new version" (RJ 2026-12-09).
   RJ: "i want to be able to publish in the app itself, add it in settings".
   Admins, developer copy only (GET /api/updates/publish/info says available). Shows: last release, commits since,
   the files that go in, GitHub CLI state; pick patch / minor / major (or type a version), notes suggested from the
   work logs; Publish -> POST /api/updates/publish, then polls /api/updates/publish/job for the live steps
   (check, VERSION, commit, tag, push, release). Server side: web/app_publish.py.
   RJ 2026-12-10 ("2 sections, the main cool description and credits of the app, then the updates added for the
   revision"): a live preview of the full release text under the notes - Section 1 = docs/release_about.md
   (info.about), Section 2 = "What's new in vX.Y.Z" + the notes. Same layout as web/release_text.compose_body().
   ===================================================================== */
(function () {
  const el = (id) => document.getElementById(id);
  const box = el("pub-box");
  if (!box) return;
  const esc = (s) => (typeof escapeHtml === "function" ? escapeHtml(String(s ?? "")) : String(s ?? ""));
  const ICON = { running: "⏳", done: "✅", failed: "❌", manual: "👉" };
  let info = null, poll = null, loading = false;

  // ---- Release text preview (RJ 2026-12-10) ----
  function previewBox() {
    let d = el("pub-preview");
    if (d || !el("pub-notes")) return d;
    d = document.createElement("details");
    d.id = "pub-preview";
    d.style.margin = "8px 0 0";
    d.innerHTML = `<summary class="field-label" style="cursor:pointer">👁 Preview the release text (About + credits, then What's new)</summary>
      <pre id="pub-preview-text" class="hint-text" style="white-space:pre-wrap;max-height:320px;overflow:auto;margin:6px 0 0;padding:10px;border-radius:10px;background:rgba(127,127,127,.08)"></pre>
      <small class="hint-text">Section 1 comes from docs/release_about.md (edit the wording there). The team's Updates panel shows only the What's new part.</small>`;
    el("pub-notes").insertAdjacentElement("afterend", d);
    return d;
  }
  function paintPreview() {
    const d = previewBox();
    if (!d) return;
    const v = (el("pub-version")?.value || "").trim().replace(/^v/i, "") || "x.y.z";
    const day = new Date().toISOString().slice(0, 10);
    const notes = (el("pub-notes")?.value || "").trim() || "- Maintenance release.";
    el("pub-preview-text").textContent = `${(info?.about || "").trim()}\n\n---\n\n## 🆕 What's new in v${v} · ${day}\n\n${notes}`;
  }

  function paintFacts(i) {
    const fact = (label, val) => `<div><span class="field-label">${esc(label)}</span><b>${val}</b></div>`;
    el("pub-facts").innerHTML =
      fact("This copy", esc(i.current)) +
      fact("Last release", i.last_tag ? `${esc(i.last_tag)} <small class="hint-text">${esc(i.last_tag_date || "")}</small>` : "none yet") +
      fact("Commits since", esc(i.commits_since)) +
      fact("Uncommitted files", esc(i.change_count)) +
      fact("Release step", `<span class="sg-pill" data-tone="${i.gh?.ok ? "ok" : "info"}" title="${esc(i.gh?.message)}">${i.gh?.ok ? "GitHub CLI" : "GitHub login / browser"}</span>`);
    const warn = [];
    if (!i.on_main) warn.push(`This folder is on branch '${i.branch}' - releases are made from main.`);
    if ((i.secret_hits || []).length) warn.push(`Refused while these would be committed: ${i.secret_hits.join(", ")}`);
    el("pub-warn").hidden = !warn.length;
    el("pub-warn").textContent = warn.length ? `⚠ ${warn.join(" · ")}` : "";
    el("pub-changes-sum").textContent = i.change_count ? `Files in this release: ${i.change_count} uncommitted change(s) + ${i.commits_since} commit(s) since ${i.last_tag || "the start"}` : `No uncommitted files · ${i.commits_since} commit(s) since ${i.last_tag || "the start"}`;
    el("pub-changes").innerHTML = (i.changes || []).map((c) => `<div><span>${esc(c.code)}</span>${esc(c.path)}</div>`).join("") || `<span class="hint-text">Nothing uncommitted.</span>`;
  }

  // RJ 2026-12-09 "limited functionality/menu available for them" - ticked = shipped to the team copies
  let menusPainted = false;
  function paintMenus(i) {
    if (menusPainted) return;   // keep RJ's ticks between refreshes
    const chosen = i.release_menus;   // null = all
    el("pub-menus").innerHTML = (i.menus || []).map((m) => `<label class="${m.always ? "is-always" : ""}" title="${m.always ? "Always shipped" : ""}">` +
      `<input type="checkbox" value="${esc(m.id)}"${m.always || !chosen || chosen.includes(m.id) ? " checked" : ""}${m.always ? " disabled" : ""}/> ${esc(m.label)}</label>`).join("");
    menusPainted = true;
    countMenus();
  }
  function chosenMenus() { return [...el("pub-menus").querySelectorAll("input:checked")].map((c) => c.value); }
  function countMenus() {
    const all = el("pub-menus").querySelectorAll("input").length, n = chosenMenus().length;
    el("pub-menus-count").textContent = n === all ? `all ${all} menus` : `${n} of ${all} menus`;
  }

  function paintVersions(v) {
    const opts = [];
    if (v.first_release) opts.push([v.default, `First release - ${v.default}`]);
    opts.push([v.patch, `Fix - ${v.patch}`], [v.minor, `New features - ${v.minor}`], [v.major, `Big change - ${v.major}`], ["", "Other - type it"]);
    el("pub-kind").innerHTML = opts.map(([val, label]) => `<option value="${esc(val)}">${esc(label)}</option>`).join("");
    el("pub-kind").value = v.default;
    el("pub-version").value = v.default;
  }

  function paintJob(j) {
    const steps = j?.steps || [];
    el("pub-steps").hidden = !steps.length;
    el("pub-steps").innerHTML = steps.map((s) => `<li data-s="${esc(s.status)}"><span>${ICON[s.status] || "•"}</span><b>${esc(s.name)}</b><span class="hint-text">${esc(s.detail)}</span></li>`).join("");
    const done = el("pub-done");
    if (j && !j.running && j.result) {
      const manual = j.result.how === "manual";
      done.hidden = false;
      done.classList.toggle("is-manual", manual);
      done.innerHTML = manual
        ? `👉 <b>${esc(j.result.tag)} is pushed.</b> One last click: <a href="${esc(j.result.url)}" target="_blank" rel="noopener">open GitHub</a> and press <b>Publish release</b> (tag and notes are filled in).
           <br><small class="hint-text">Next time this is automatic if GitHub CLI is installed and logged in (winget install GitHub.cli, then gh auth login).</small>`
        : `✅ <b>${esc(j.result.tag)} published</b> (${esc(j.result.how)}) - <a href="${esc(j.result.url)}" target="_blank" rel="noopener">view the release</a>. The team gets it on their next ScriptGen.bat start.`;
    } else if (j && !j.running && j.error) {
      done.hidden = false; done.classList.add("is-manual");
      done.innerHTML = `❌ <b>Not published:</b> ${esc(j.error)}`;
    } else done.hidden = true;
    el("pub-go-btn").disabled = !!j?.running || !info?.on_main || !!(info?.secret_hits || []).length;
    el("pub-result").textContent = j?.running ? `Publishing ${j.version}…` : "";
  }

  async function watch() {
    clearTimeout(poll);
    try {
      const j = await api("/api/updates/publish/job", { quiet: true });
      paintJob(j);
      if (j.running) { poll = setTimeout(watch, 1200); return; }
      if (j.result) { el("pub-version").value = ""; el("pub-kind").innerHTML = ""; el("pub-notes").value = ""; }   // next load suggests the next version
      if (j.result || j.error) document.dispatchEvent(new Event("sg-updates-open"));   // Updates panel re-reads "Latest on GitHub" + the log
    } catch (err) { el("pub-result").textContent = `⚠ ${err.message}`; }
  }

  async function load() {
    if (loading) return; loading = true;
    try {
      const i = await api("/api/updates/publish/info", { quiet: true });
      info = i;
      box.hidden = !i.available;
      if (!i.available) return;
      paintFacts(i);
      paintMenus(i);
      if (!el("pub-version").value || !el("pub-kind").options.length) paintVersions(i.versions);
      if (!el("pub-notes").value.trim()) el("pub-notes").value = i.notes || "";
      paintJob(i.job);
      paintPreview();
      if (i.job?.running) watch();
    } catch (_) { box.hidden = true; /* not an admin / old server */ }
    finally { loading = false; }
  }

  el("pub-kind").addEventListener("change", () => { const v = el("pub-kind").value; if (v) el("pub-version").value = v; else el("pub-version").focus(); });
  el("pub-version").addEventListener("input", () => {
    const v = el("pub-version").value.trim();
    el("pub-kind").value = [...el("pub-kind").options].some((o) => o.value === v) ? v : "";
  });
  el("pub-suggest-btn").addEventListener("click", async () => {
    try { const i = await api("/api/updates/publish/info", { quiet: true }); el("pub-notes").value = i.notes || ""; paintPreview(); showToast(i.notes ? "Notes filled from the work logs." : "No work logs or commits since the last release."); }
    catch (err) { showToast(err.message, true); }
  });
  el("pub-go-btn").addEventListener("click", async () => {
    const version = el("pub-version").value.trim().replace(/^v/i, "");
    if (!/^\d+\.\d+\.\d+$/.test(version)) { showToast("Version must look like 1.2.0", true); el("pub-version").focus(); return; }
    const notes = el("pub-notes").value.trim();
    const menus = chosenMenus(), allMenus = el("pub-menus").querySelectorAll("input").length;
    const menuLine = menus.length === allMenus ? "All menus are shipped." : `Team copies get ${menus.length} of ${allMenus} menus - the others are locked for every user there.`;
    if (!confirm(`Publish ScriptGen v${version} to the team?\n\n` +
      `${info?.change_count || 0} uncommitted file(s) are committed with it, then it is tagged, pushed to GitHub and released.\n` +
      `${menuLine}\nTeammates get it on their next ScriptGen.bat start.${notes ? "" : "\n\n(No release notes - the team will only see the version number.)"}`)) return;
    el("pub-go-btn").disabled = true;
    el("pub-done").hidden = true;
    try {
      const j = await api("/api/updates/publish", { method: "POST", body: { version, notes, menus: menus.length === allMenus ? null : menus } });
      paintJob(j);
      watch();
    } catch (err) { el("pub-result").textContent = `⚠ ${err.message}`; showToast(err.message, true); el("pub-go-btn").disabled = false; }
  });

  ["pub-notes", "pub-version"].forEach((id) => el(id)?.addEventListener("input", paintPreview));
  el("pub-kind")?.addEventListener("change", paintPreview);
  el("pub-menus").addEventListener("change", countMenus);
  el("pub-menus-all").addEventListener("click", () => { el("pub-menus").querySelectorAll("input").forEach((c) => { c.checked = true; }); countMenus(); });
  el("pub-menus-none").addEventListener("click", () => { el("pub-menus").querySelectorAll("input:not(:disabled)").forEach((c) => { c.checked = false; }); countMenus(); });

  document.addEventListener("sg-updates-open", load);
  if (document.querySelector('.set-panel[data-set="updates"]')?.classList.contains("is-active")) load();
  window.sgPublish = { load };
})();
