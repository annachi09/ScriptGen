/* =====================================================================
   ScriptGen - app watch (RJ 2026-12-03)
   RJ: "i want also to have a notification if it is not connected to tunnel or db" + the auto-update from GitHub.
   1. Connection: polls /api/connection/health (every 90 s while OK, every 20 s while down, and when the
      tab gets focus). Tells TUNNEL down (nothing listening on localhost:1433) apart from DB login/query failure.
      Down -> red bar at the top + desktop notification (once per outage) + sidebar dot; back -> green toast.
   2. Version: /api/app/version (GitHub latest release, cached 1 h on the server). When the app was started with
      ScriptGen.bat and a newer release exists -> blue bar "restart ScriptGen.bat to update" (dismiss per version).
   Plain fetch (not api()) so the global loader / "Query used" tracking ignore these background calls.
   ===================================================================== */
(function () {
  const OK_EVERY = 90000, BAD_EVERY = 20000, VERSION_EVERY = 3 * 3600000;
  const S = { last: null, timer: null, busy: false, lastCheck: 0, notified: false };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const loggedIn = () => { const sh = document.getElementById("app-shell"); return !!sh && !sh.hidden; };
  const store = { get(k) { try { return localStorage.getItem(k); } catch (_) { return null; } },
                  set(k, v) { try { localStorage.setItem(k, v); } catch (_) { /* ignore */ } } };

  // ---------- top bars ----------
  function bar(id, color) {
    let el = document.getElementById(id);
    if (!el) {
      el = document.createElement("div");
      el.id = id;
      el.setAttribute("role", "alert");
      el.style.cssText = `position:fixed;left:0;right:0;z-index:9999;display:flex;gap:12px;align-items:center;` +
        `padding:9px 16px;font:600 13px/1.35 system-ui,Segoe UI,sans-serif;color:#fff;background:${color};` +
        `box-shadow:0 2px 10px rgba(0,0,0,.25);`;
      document.body.appendChild(el);
    }
    return el;
  }
  function placeBars() {   // stack: connection bar on top, version bar under it
    const c = document.getElementById("aw-conn-bar"), v = document.getElementById("aw-ver-bar");
    let top = 0;
    if (c && !c.hidden) { c.style.top = "0px"; top = c.offsetHeight; }
    if (v && !v.hidden) { v.style.top = top + "px"; top += v.offsetHeight; }
    // push the page down instead of covering the logo / page header
    document.body.style.paddingTop = top ? top + "px" : "";
    document.body.style.boxSizing = "border-box";
  }
  const btn = (label, act) => `<button type="button" data-aw="${act}" style="margin-left:4px;padding:3px 10px;border-radius:6px;` +
    `border:1px solid rgba(255,255,255,.6);background:rgba(255,255,255,.15);color:#fff;font:600 12px system-ui;cursor:pointer;">${label}</button>`;

  // ---------- desktop notifications ----------
  function notify(title, body) {
    try {
      if (!("Notification" in window)) return;
      if (Notification.permission === "granted") new Notification(title, { body, tag: "scriptgen-" + title });
    } catch (_) { /* ignore */ }
  }
  const canAskNotify = () => "Notification" in window && Notification.permission === "default";

  // ---------- 1. connection health ----------
  function hint(h) {
    if (h.stage === "tunnel") return h.ssh_enabled
      ? "Start the tunnel in Settings → SSH tunnel (or check your VPN)."
      : "Open your tunnel (MobaXterm / SSH) - or set up the built-in tunnel in Settings → SSH tunnel.";
    if (h.stage === "db") return "Check the user / password / database in Settings → Connections.";
    if (h.stage === "config") return "Add the connection in Settings → Connections.";
    return "Check your network / VPN.";
  }
  function setSidebar(h) {
    const dot = document.getElementById("dot-db"), txt = document.getElementById("db-status-text");
    if (!dot || !txt) return;
    dot.className = "status-dot " + (h.ok ? "is-ok" : "is-bad");
    txt.textContent = h.ok ? `Connected (${Math.round(h.elapsed_ms || 0)} ms)`
      : (h.stage === "tunnel" ? "Tunnel not open" : h.stage === "db" ? "Database not reachable" : "Not connected");
    txt.title = h.message || "";
  }
  function showDown(h) {
    const el = bar("aw-conn-bar", "#dc2626");
    const title = h.stage === "tunnel" ? "🔌 Not connected to the tunnel" : h.stage === "db" ? "🛢 Database not reachable" : "⚠ Not connected";
    el.innerHTML = `<span>${title}</span><span style="font-weight:400;opacity:.95;">${esc(h.message)} - ${esc(hint(h))}</span>` +
      `<span style="margin-left:auto;white-space:nowrap;">${canAskNotify() ? btn("🔔 Desktop alerts", "perm") : ""}${btn("Retry now", "retry")}</span>`;
    el.hidden = false;
    placeBars();
  }
  function hideDown() { const el = document.getElementById("aw-conn-bar"); if (el) el.hidden = true; placeBars(); }

  async function checkConn(force) {
    if (!loggedIn() || S.busy) return schedule();
    if (!force && Date.now() - S.lastCheck < 10000) return schedule();
    S.busy = true; S.lastCheck = Date.now();
    let h;
    try {
      let r = await fetch("/api/connection/health", { credentials: "same-origin" });
      if (r.status === 401) { S.busy = false; return schedule(); }   // logged out
      if (r.status === 404) {   // server not restarted since this file was added: use the old status route
        r = await fetch("/api/connection/status", { credentials: "same-origin" });
        const s = await r.json();
        h = { ok: !!s.connected, stage: s.connected ? "ok" : "db", message: s.message, elapsed_ms: s.elapsed_ms };
      } else {
        h = await r.json();
        if (!r.ok) h = { ok: false, stage: "server", message: (h && h.detail) || `HTTP ${r.status}` };
      }
    } catch (err) {
      h = { ok: false, stage: "server", message: "ScriptGen itself is not responding (was the window closed?)" };
    }
    S.busy = false;
    setSidebar(h);
    const wasOk = S.last === null ? null : S.last.ok;
    if (!h.ok) {
      showDown(h);
      if (wasOk !== false || !S.notified) {   // new outage -> one desktop notification
        notify(h.stage === "tunnel" ? "ScriptGen: tunnel not open" : "ScriptGen: database not reachable", `${h.message}\n${hint(h)}`);
        S.notified = true;
      }
    } else {
      hideDown();
      if (wasOk === false) {
        if (typeof showToast === "function") showToast("✅ Connection is back");
        notify("ScriptGen: connected again", h.message || "");
      }
      S.notified = false;
    }
    S.last = h;
    schedule();
  }
  function schedule() {
    clearTimeout(S.timer);
    S.timer = setTimeout(() => checkConn(true), S.last && !S.last.ok ? BAD_EVERY : OK_EVERY);
  }

  // ---------- 2. new version ----------
  async function checkVersion() {
    if (!loggedIn()) return setTimeout(checkVersion, 15000);
    try {
      const r = await fetch("/api/app/version", { credentials: "same-origin" });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const v = await r.json();
      const info = document.getElementById("sidebar-server-info");
      if (info && v.current && !info.dataset.awVer) {
        info.dataset.awVer = "1";
        const tag = document.createElement("div");
        tag.className = "server-info-line"; tag.id = "aw-version-line";
        tag.textContent = `Version ${v.current}` + (v.update_available ? ` · ${v.latest} available` : "");
        info.after(tag);
      } else if (document.getElementById("aw-version-line") && v.current) {
        document.getElementById("aw-version-line").textContent = `Version ${v.current}` + (v.update_available ? ` · ${v.latest} available` : "");
      }
      if (v.update_available && v.launcher && store.get("aw_dismiss_ver") !== v.latest) {
        const el = bar("aw-ver-bar", "#2563eb");
        el.innerHTML = `<span>⬆ ScriptGen ${esc(v.latest)} is available</span>` +
          `<span style="font-weight:400;">You have ${esc(v.current)}. Install it from <b>Settings &gt; Updates</b> (admins / allowed users), or restart <b>ScriptGen.bat</b> - your data is kept.</span>` +
          `<span style="margin-left:auto;white-space:nowrap;">${btn("Open Updates", "open-upd")}${btn("What's new", "notes")}${btn("Later", "later")}</span>`;
        el.dataset.ver = v.latest; el.dataset.url = v.url || ""; el.dataset.notes = v.notes || "";
        el.hidden = false;
        placeBars();
      }
    } catch (_) { /* offline: no banner */ }
    setTimeout(checkVersion, VERSION_EVERY);
  }

  // ---------- events ----------
  document.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-aw]"); if (!b) return;
    const act = b.dataset.aw;
    if (act === "retry") { b.textContent = "Checking…"; checkConn(true); }
    if (act === "perm") { try { await Notification.requestPermission(); } catch (_) { /* ignore */ } b.remove(); }
    if (act === "later") { const el = document.getElementById("aw-ver-bar"); store.set("aw_dismiss_ver", el.dataset.ver); el.hidden = true; placeBars(); }
    if (act === "open-upd") {   // RJ 2026-12-04 Settings > Updates
      document.querySelector('.nav-item[data-page="settings"]')?.click();
      setTimeout(() => document.querySelector('.set-nav-btn[data-set="updates"]')?.click(), 150);
    }
    if (act === "notes") { const el = document.getElementById("aw-ver-bar"); if (el.dataset.url) window.open(el.dataset.url, "_blank", "noopener"); }
  });
  window.addEventListener("focus", () => checkConn(false));
  window.addEventListener("resize", placeBars);
  // first checks a few seconds after load (the page's own status check runs first)
  setTimeout(() => checkConn(true), 8000);
  setTimeout(checkVersion, 12000);
  window.appWatch = { checkConn: () => checkConn(true), checkVersion, state: S };
})();
