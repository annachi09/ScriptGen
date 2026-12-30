/* =====================================================================
   ScriptGen Menu v2 - prototype shell, take 2 (RJ 2026-12-11: "this is so bad, you can do better")

   What changed from take 1 (a sidebar re-skin of the classic menu):
     - No sidebar. A top app bar holds the 8 AREAS; the tools of the current area sit in one row right under it and the
       tabs of the current tool in a segmented control - three levels, all visible, content gets the full width
       (tables are the main thing in ScriptGen).
     - Hover an area = mega-menu with all its tools, one line each + live count: jump anywhere in one move.
     - Home = a ranked WORKLIST (critical first, then biggest) across every tool, plus pinned / recent / areas.
     - The classic page inside gets a calmer skin (flat cards, no gradients, tighter header) so the whole screen reads
       as one product.
   How it works (unchanged): the classic app runs untouched in <iframe src="/">; v2 drives it with its public
   overviewNavigateTo(page, subAttr, subValue) and only adds a <style> inside the frame. Counts = the classic Overview
   counters (overviewLive) - no new queries. Clicks inside the page are followed.
   Routes: #/ (home) · #/t/<tool>[/<view>] · #/map (what changed)
   ===================================================================== */
(function () {
  "use strict";
  const { ICONS, SECTIONS, OVERVIEW_TOOL } = window.SG_V2;
  Object.assign(ICONS, {
    chev: '<path d="m6 9 6 6 6-6"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    arrow: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
    star: '<path d="M11.5 2.9a.6.6 0 0 1 1 0l2.6 5.3 5.8.9a.6.6 0 0 1 .3 1l-4.2 4.1 1 5.8a.6.6 0 0 1-.8.6L12 17.8l-5.2 2.8a.6.6 0 0 1-.8-.6l1-5.8L2.8 10.1a.6.6 0 0 1 .3-1l5.8-.9z"/>',
    moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
    back: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  });
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const icon = (k, cls = "") => `<svg class="ic ${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[k] || ICONS.overview}</svg>`;
  const fmt = (n) => Number(n).toLocaleString();
  const compact = (n) => n < 1000 ? String(n) : n < 1e6 ? (n < 10000 ? (n / 1000).toFixed(1).replace(/\.0$/, "") : Math.round(n / 1000)) + "k" : (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (_) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) { /* private mode */ } },
  };

  // ---------------- indexes ----------------
  const TOOLS = {};            // id -> {tool, section}
  const VIEW_KEY = {};         // "page|attr|val" -> {tool, view}
  const PAGE_FIRST = {};       // page -> {tool, view}
  const MANAGED = {};          // page -> Set(attr) of the classic tab rows v2 draws itself
  function indexTool(tool, section) {
    TOOLS[tool.id] = { tool, section };
    tool.views.forEach((vw) => {
      VIEW_KEY[`${vw.page}|${vw.attr}|${vw.val}`] = { tool, view: vw };
      if (!PAGE_FIRST[vw.page] || PAGE_FIRST[vw.page].tool.hidden) PAGE_FIRST[vw.page] = { tool, view: vw };
      if (vw.attr) (MANAGED[vw.page] = MANAGED[vw.page] || new Set()).add(vw.attr);
    });
  }
  indexTool(OVERVIEW_TOOL, null);
  SECTIONS.forEach((s) => s.tools.forEach((t) => indexTool(t, s)));
  const toolsOf = (s) => s.tools.filter((t) => !t.hidden && !toolLocked(t));
  const TOOL_TOTAL = SECTIONS.reduce((n, s) => n + s.tools.filter((t) => !t.hidden).length, 0);

  // ---------------- state ----------------
  let route = { kind: "home" };
  let pins = store.get("sgv2_pins", []);
  let recent = store.get("sgv2_recent", []);
  const lastView = store.get("sgv2_lastview", {});     // tool -> view
  const areaLast = store.get("sgv2_arealast", {});     // area -> tool

  // ---------------- classic app bridge (iframe) ----------------
  const frame = $("#v2-frame");
  const win = () => { try { return frame.contentWindow; } catch (_) { return null; } };
  const doc = () => { try { return frame.contentDocument; } catch (_) { return null; } };
  const ready = () => {
    const w = win(), d = doc();
    return !!(w && d && typeof w.overviewNavigateTo === "function" && d.getElementById("app-shell") && !d.getElementById("app-shell").hidden);
  };
  let pendingView = null, suppressSyncUntil = 0, expect = null;

  // Inside the frame: hide what v2 replaces + a calmer skin on top of the classic tokens (sg-theme.css stays loaded).
  const EMBED_CSS = `
    #sidebar, #sg-taskbar { display: none !important; }
    .sgv2-hide { display: none !important; }
    :root { --sgt-grad: var(--accent); --sgt-radius: 12px; --sgt-shadow: none; --content-bg: #f6f7f9;
      --accent: #4f46e5; --accent-hover: #4338ca; --accent-bg-soft: #eef2ff; --focus-ring: 0 0 0 3px rgba(79,70,229,.28); }
    :root[data-theme="dark"] { --content-bg: #0b0f19; --accent: #818cf8; --accent-hover: #a5b4fc; --accent-bg-soft: rgba(129,140,248,.14); }
    #app-shell > .content, main.content { padding: 20px 32px 40px !important; background: var(--content-bg) !important; }
    /* page header: the title / eyebrow / purpose are in the v2 bar - keep only the actions, as a plain row */
    .page > .page-header h1, .page > .page-header .sg-eyebrow, .page > .page-header .sg-hero-desc,
    .page > .page-header .page-subtitle { display: none !important; }
    .page > .page-header { background: none !important; box-shadow: none !important; border: 0 !important; color: inherit !important;
      padding: 0 !important; margin: 0 0 14px !important; min-height: 0 !important; display: flex !important; flex-wrap: wrap; gap: 8px; align-items: center; }
    .page > .page-header:not(:has(button, a, select, input, details, .btn)) { display: none !important; }
    .page > .page-header::before, .page > .page-header::after { display: none !important; }
    .page > .page-header.hx-has-refresh { padding-right: 0 !important; }
    .page > .page-header .hx-refresh-btn { position: static !important; order: 99; margin-left: auto; }
    .page > .page-header .hint-text, .page > .page-header label, .page > .page-header small { color: var(--text-secondary) !important; }
    .page > .page-header details.hx-hint > summary, .page > .page-header .btn, .page > .page-header .btn-pill,
    .page > .page-header .btn-pill-sm, .page > .page-header .hx-refresh-btn { background: var(--card-bg) !important;
      border: 1px solid var(--card-border) !important; color: var(--text-primary) !important; box-shadow: none !important; }
    .page > .page-header details.hx-hint[open] { background: var(--card-bg) !important; border: 1px solid var(--card-border); }
    /* RJ 2026-12-21 button standard (sg-buttons.css): header buttons are flat here, so their icons follow the text colour */
    .page > .page-header [data-sg-btn] .sg-ico { color: currentColor !important; }
    .page > .page-header [data-sg-btn="excel"] .sg-ico { color: #16a34a !important; } .page > .page-header [data-sg-btn="csv"] .sg-ico { color: #0284c7 !important; }
    /* surfaces: flat, 1px border, no lift */
    .page .card { box-shadow: none !important; border-radius: 12px !important; padding: 18px 20px !important; }
    .page .card:hover { box-shadow: none !important; }
    .page .card-header h2 { font-size: 15px !important; font-weight: 650 !important; letter-spacing: -.01em; }
    .page .kpi-card, .page .sg-kpi { box-shadow: none !important; border-radius: 12px !important; }
    .page .sg-kpi:hover:not([disabled]) { transform: none !important; }
    .page .kpi-card .kpi-value, .page .sg-kpi-value { font-size: 24px !important; font-weight: 700 !important; }
    .page .kpi-card .kpi-label, .page .sg-kpi-label { font-weight: 600 !important; }
    .page .btn-primary { background: var(--accent) !important; box-shadow: none !important; }
    .page .btn-primary:hover:not(:disabled) { background: var(--accent-hover) !important; }
    .page .grid-wrap { border-radius: 10px !important; }
    .page .data-grid thead th { background: var(--surface-2, #f8f9fb) !important; }
    :root[data-theme="dark"] .page .data-grid thead th { background: #121827 !important; }`;
  function prepareFrame() {
    const d = doc(); if (!d || !d.head) return;
    let st = d.getElementById("sgv2-embed");
    if (!st) { st = d.createElement("style"); st.id = "sgv2-embed"; d.head.appendChild(st); }
    if (st.textContent !== EMBED_CSS) st.textContent = EMBED_CSS;
    Object.entries(MANAGED).forEach(([page, attrs]) => attrs.forEach((attr) => {
      $$(`#page-${page} [${attr}]`, d).forEach((b) => {
        if (b.tagName !== "BUTTON") return;
        const row = b.closest(".da-subnav"); if (row) row.classList.add("sgv2-hide");
      });
    }));
    if (!frame.dataset.observed && d.body) {
      frame.dataset.observed = "1";
      new (win().MutationObserver)(() => scheduleSync()).observe(d.body, { subtree: true, attributes: true, attributeFilter: ["class", "hidden"] });
      d.addEventListener("pointerdown", () => { expect = null; closeMega(); }, true);   // the user navigates inside: follow, never undo
      d.addEventListener("keydown", (e) => { expect = null; onKey(e); }, true);
    }
  }
  const classicNav = (page) => doc()?.querySelector(`.nav-item[data-page="${page}"]`) || null;
  function toolLocked(tool) {   // role menu access: every page of the tool is hidden in the classic menu
    if (!ready()) return false;
    return tool.views.every((vw) => { const b = classicNav(vw.page); return b && b.hidden; });
  }
  const activePage = () => (doc()?.querySelector(".page.is-active")?.id || "").replace(/^page-/, "");

  let goTries = 0;
  function go(vw) {
    if (!ready()) { pendingView = vw; return; }
    prepareFrame();
    const d = doc(), w = win();
    const nav = classicNav(vw.page);
    if (nav && nav.hidden && goTries < 10) { goTries++; pendingView = vw; setTimeout(flushPending, 500); return; }   // menu access loads late
    goTries = 0;
    suppressSyncUntil = Date.now() + 900;
    expect = { view: vw, at: Date.now(), redo: 0 };
    if (activePage() === vw.page) {
      if (vw.attr) {
        const b = $$(`#page-${vw.page} [${vw.attr}="${vw.val}"]`, d).find((x) => x.tagName === "BUTTON");
        if (b && !b.classList.contains("is-active")) b.click();
      }
    } else {
      w.overviewNavigateTo(vw.page, vw.attr || null, vw.val || null);
    }
    setTimeout(() => { prepareFrame(); d.querySelector("main.content")?.scrollTo?.(0, 0); }, 50);
    setBusy(true); setTimeout(() => setBusy(false), 450);
  }
  function flushPending() { if (pendingView && ready()) { const v = pendingView; pendingView = null; go(v); } }

  let syncTimer = null;
  function scheduleSync() { clearTimeout(syncTimer); syncTimer = setTimeout(sync, 120); }
  function sync() {
    if (!ready()) return;
    prepareFrame();
    if (route.kind !== "tool" || Date.now() < suppressSyncUntil) return;
    const page = activePage(); if (!page) return;
    if (expect && Date.now() - expect.at < 5000 && page !== expect.view.page && expect.redo < 2) { const n = expect.redo + 1, v = expect.view; go(v); if (expect) expect.redo = n; return; }
    let hit = null;
    (MANAGED[page] ? [...MANAGED[page]] : []).some((attr) => {
      const b = $$(`#page-${page} [${attr}].is-active`, doc()).find((x) => x.tagName === "BUTTON");
      if (b) hit = VIEW_KEY[`${page}|${attr}|${b.getAttribute(attr)}`];
      return !!hit;
    });
    hit = hit || VIEW_KEY[`${page}||`] || PAGE_FIRST[page];
    if (!hit || (hit.tool.id === route.tool && hit.view.id === route.view)) return;
    route = { kind: "tool", tool: hit.tool.id, view: hit.view.id };
    history.replaceState(null, "", hashOf(route));
    remember(route); render();
  }

  // ---------------- live counts (classic Overview counters) ----------------
  let cards = [], live = {};
  function readCounts() {
    try {
      cards = win().eval("typeof OVERVIEW_CARDS !== 'undefined' ? OVERVIEW_CARDS : []") || [];
      live = win().eval("typeof overviewLive !== 'undefined' ? overviewLive : ({})") || {};
    } catch (_) { cards = []; live = {}; }
  }
  const isCritical = (c) => !!c.critical || c.group === "Critical";
  function cardsOf(vw) {
    const pc = cards.filter((c) => c.page === vw.page && !c.nocount && !c.localValue);
    if (vw.attr) {
      const exact = pc.filter((c) => c.subAttr === vw.attr && c.subValue === vw.val);
      if (!exact.length && PAGE_FIRST[vw.page]?.view === vw) return pc.filter((c) => !c.subAttr);   // page-level counter -> first tab
      return exact;
    }
    const plain = pc.filter((c) => !c.subAttr);
    if (plain.length) return plain;
    const managed = MANAGED[vw.page] || new Set();
    return pc.filter((c) => !managed.has(c.subAttr));
  }
  function countOf(vw) {   // -> {state: none|loading|err|ok, n, crit}
    const cs = cardsOf(vw);
    if (!cs.length) return { state: "none" };
    let n = 0, loading = false, err = false;
    cs.forEach((c) => { const x = live[c.key]; if (x === undefined) loading = true; else if (x === null) err = true; else n += Number(x) || 0; });
    const crit = cs.some(isCritical);
    if (loading && !n) return { state: "loading", crit };
    if (err && !n) return { state: "err", crit };
    return { state: "ok", n, crit };
  }
  function toolCount(t) {
    let n = 0, any = false, crit = false;
    t.views.forEach((vw) => { const c = countOf(vw); if (c.state === "ok") { n += c.n; any = true; if (c.crit && c.n > 0) crit = true; } });
    return any ? { n, crit } : null;
  }
  function areaCrit(s) { return toolsOf(s).some((t) => toolCount(t)?.crit); }
  function badge(c, { small = false } = {}) {
    if (!c || c.state === "none") return "";
    if (c.state === "loading") return `<span class="cnt is-wait"></span>`;
    if (c.state === "err") return `<span class="cnt is-na" title="Count not available">–</span>`;
    const cls = c.n > 0 ? (c.crit ? " is-crit" : " is-on") : "";
    return `<span class="cnt${cls}" title="${fmt(c.n)}">${small ? compact(c.n) : fmt(c.n)}</span>`;
  }

  // ---------------- routing ----------------
  const hashOf = (r) => r.kind === "tool" ? `#/t/${r.tool}${r.view ? "/" + r.view : ""}` : r.kind === "map" ? "#/map" : "#/";
  function parseHash() {
    const p = (location.hash || "#/").replace(/^#\/?/, "").split("/").filter(Boolean);
    if (p[0] === "t" && TOOLS[p[1]]) {
      const t = TOOLS[p[1]].tool;
      const has = (id) => id && t.views.some((x) => x.id === id);
      return { kind: "tool", tool: t.id, view: has(p[2]) ? p[2] : has(lastView[t.id]) ? lastView[t.id] : t.views[0].id };
    }
    if (p[0] === "s") {   // take-1 area links -> the area's first tool
      const s = SECTIONS.find((x) => x.id === p[1]);
      if (s) return { kind: "tool", tool: areaLast[s.id] || s.tools[0].id, view: null };
    }
    if (p[0] === "map") return { kind: "map" };
    return { kind: "home" };
  }
  function remember(r) {
    if (r.kind !== "tool") return;
    lastView[r.tool] = r.view; store.set("sgv2_lastview", lastView);
    const s = TOOLS[r.tool].section; if (s) { areaLast[s.id] = r.tool; store.set("sgv2_arealast", areaLast); }
    recent = [r.tool, ...recent.filter((x) => x !== r.tool)].slice(0, 6); store.set("sgv2_recent", recent);
  }
  function onRoute() {
    route = parseHash();
    if (route.kind === "tool" && !route.view) route.view = TOOLS[route.tool].tool.views[0].id;
    remember(route); render(); closeMega();
    if (route.kind === "tool") {
      const t = TOOLS[route.tool].tool;
      go(t.views.find((x) => x.id === route.view) || t.views[0]);
    }
  }
  const areaHref = (s) => `#/t/${areaLast[s.id] && toolsOf(s).some((t) => t.id === areaLast[s.id]) ? areaLast[s.id] : (toolsOf(s)[0] || s.tools[0]).id}`;
  const curArea = () => route.kind === "tool" ? TOOLS[route.tool].section : null;

  // ---------------- top bar (areas) ----------------
  function renderTop() {
    const a = curArea();
    const html =
      `<a class="area${route.kind === "home" ? " is-active" : ""}" href="#/" style="--c:#4f46e5"><span class="area-ic">${icon("home")}</span><span class="area-l">Home</span></a>` +
      SECTIONS.map((s) => {
        if (!toolsOf(s).length) return "";
        return `<a class="area${a && a.id === s.id ? " is-active" : ""}" href="${areaHref(s)}" data-area="${s.id}" style="--c:${s.color}" aria-haspopup="true">` +
          `<span class="area-ic">${icon(s.icon)}</span><span class="area-l">${esc(s.short)}</span>${areaCrit(s) ? `<i class="area-dot" title="Critical counters above zero"></i>` : ""}</a>`;
      }).join("");
    const box = $("#v2-areas");
    if (box.dataset.sig !== html) {
      const open = megaFor;
      box.dataset.sig = html; box.innerHTML = html;
      if (open) $(`.area[data-area="${open}"]`, box)?.classList.add("is-open");
    }
    const nm = (doc()?.getElementById("profile-name")?.textContent || "").trim();
    $("#v2-avatar").textContent = nm ? nm[0].toUpperCase() : "?";
    $("#v2-avatar").title = nm ? `Signed in as ${nm}` : "";
  }

  // ---------------- sub bar: tools of the area + tabs of the tool ----------------
  function renderBars() {
    const bar = $("#v2-bar");
    if (route.kind !== "tool") { bar.hidden = true; bar.dataset.sig = ""; return; }
    bar.hidden = false;
    const { tool, section } = TOOLS[route.tool];
    const color = section ? section.color : "#4f46e5";
    const vw = tool.views.find((x) => x.id === route.view) || tool.views[0];
    const tools = section ? toolsOf(section) : [tool];
    const pinned = pins.includes(tool.id);
    const classicName = (p) => (classicNav(p)?.querySelector(".nav-label")?.textContent || p).trim();
    const was = vw.legacy && vw.legacy.includes("›") ? vw.legacy : `${classicName(vw.page)}${vw.attr && vw.legacy ? " › " + vw.legacy : ""}`;
    const desc = tool.views.length > 1 && vw.desc ? vw.desc : tool.desc;
    const html =
      `<div class="tools" role="tablist" aria-label="${esc(section ? section.name : "")} tools">` +
        (section ? `<span class="tools-area" style="--c:${color}">${icon(section.icon)}${esc(section.name)}</span>` : "") +
        tools.map((t) => {
          const c = toolCount(t);
          return `<a class="tool${t.id === tool.id ? " is-active" : ""}" href="#/t/${t.id}" role="tab" aria-selected="${t.id === tool.id}" title="${esc(t.desc)}">` +
            `${icon(t.icon)}<span>${esc(t.name)}</span>${c && c.n > 0 ? `<span class="cnt is-mini${c.crit ? " is-crit" : ""}">${compact(c.n)}</span>` : ""}</a>`;
        }).join("") +
      `</div>` +
      `<div class="ctx">` +
        `<div class="ctx-main">` +
          (tool.views.length > 1
            ? `<div class="seg" role="tablist">${tool.views.map((x) => `<a class="seg-i${x.id === vw.id ? " is-active" : ""}" href="#/t/${tool.id}/${x.id}" role="tab" aria-selected="${x.id === vw.id}" title="${esc(x.desc || x.label)}">${esc(x.label)}${badge(countOf(x), { small: true })}</a>`).join("")}</div>`
            : `<h1 class="ctx-title">${esc(tool.name)}</h1>`) +
          `<p class="ctx-desc">${esc(desc)}</p>` +
        `</div>` +
        `<div class="ctx-act">` +
          `<span class="was" title="Same function in the classic menu">${icon("back")}${esc(was)}</span>` +
          `<button type="button" class="ibtn${pinned ? " is-on" : ""}" data-pin="${tool.id}" title="${pinned ? "Unpin from Home" : "Pin to Home"}">${icon("star")}</button>` +
          `<button type="button" class="ibtn" id="v2-copy" title="Copy a link to this tab">${icon("link")}</button>` +
        `</div>` +
      `</div>`;
    bar.style.setProperty("--c", color);
    if (html !== bar.dataset.sig) {
      const sx = $(".tools", bar)?.scrollLeft || 0, gx = $(".seg", bar)?.scrollLeft || 0;
      bar.dataset.sig = html; bar.innerHTML = html;
      const tl = $(".tools", bar), sg = $(".seg", bar);
      if (tl) tl.scrollLeft = sx; if (sg) sg.scrollLeft = gx;
      $(".tool.is-active", bar)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }

  // ---------------- mega menu ----------------
  const mega = $("#v2-mega");
  let megaFor = null, megaT = null;
  function openMega(areaId, anchor) {
    const s = SECTIONS.find((x) => x.id === areaId); if (!s) return;
    megaFor = areaId;
    const tools = toolsOf(s);
    mega.style.setProperty("--c", s.color);
    mega.innerHTML =
      `<div class="mega-hd"><span class="tile">${icon(s.icon)}</span><div><b>${esc(s.name)}</b><p>${esc(s.desc)}</p></div></div>` +
      `<div class="mega-grid">${tools.map((t) => {
        const c = toolCount(t), cur = route.kind === "tool" && route.tool === t.id;
        return `<a class="mega-i${cur ? " is-cur" : ""}" href="#/t/${t.id}"><span class="mega-ic">${icon(t.icon)}</span>` +
          `<span class="mega-t"><b>${esc(t.name)}${t.views.length > 1 ? `<small>${t.views.length} tabs</small>` : ""}</b><span>${esc(t.desc)}</span></span>` +
          `${c ? `<span class="cnt${c.n > 0 ? (c.crit ? " is-crit" : " is-on") : ""}">${fmt(c.n)}</span>` : ""}</a>`;
      }).join("")}</div>`;
    mega.hidden = false;
    const r = anchor.getBoundingClientRect(), w = mega.offsetWidth;
    mega.style.left = `${Math.round(Math.max(12, Math.min(r.left - 16, innerWidth - w - 12)))}px`;
    $$(".area").forEach((x) => x.classList.toggle("is-open", x === anchor));
  }
  function closeMega() { clearTimeout(megaT); megaFor = null; mega.hidden = true; $$(".area.is-open").forEach((x) => x.classList.remove("is-open")); }
  $("#v2-areas").addEventListener("mouseover", (e) => {
    const a = e.target.closest(".area[data-area]");
    clearTimeout(megaT);
    if (!a) { if (!e.target.closest(".area")) return; megaT = setTimeout(closeMega, 120); return; }
    if (megaFor === a.dataset.area) return;
    megaT = setTimeout(() => openMega(a.dataset.area, a), megaFor ? 40 : 220);
  });
  $("#v2-top").addEventListener("mouseleave", (e) => { if (!e.relatedTarget?.closest?.("#v2-mega")) { clearTimeout(megaT); megaT = setTimeout(closeMega, 160); } });
  mega.addEventListener("mouseenter", () => clearTimeout(megaT));
  mega.addEventListener("mouseleave", (e) => { if (!e.relatedTarget?.closest?.("#v2-top")) { megaT = setTimeout(closeMega, 160); } });
  mega.addEventListener("click", (e) => { if (e.target.closest("a")) closeMega(); });

  // ---------------- pages drawn by v2 (home / what changed) ----------------
  function worklist() {
    const rows = [];
    SECTIONS.filter((s) => s.id !== "insights").forEach((s) => toolsOf(s).forEach((t) => t.views.forEach((x) => {   // statistics are not work
      const c = countOf(x);
      if (c.state === "ok" && c.n > 0) rows.push({ s, t, x, n: c.n, crit: c.crit });
    })));
    return rows.sort((a, b) => (b.crit - a.crit) || (b.n - a.n));
  }
  let showAll = false;
  function homeHtml() {
    const name = (doc()?.getElementById("profile-name")?.textContent || "").trim();
    const hr = new Date().getHours();
    const hello = hr < 5 ? "Working late" : hr < 12 ? "Good morning" : hr < 18 ? "Good afternoon" : "Good evening";
    const rows = worklist();
    const loading = SECTIONS.some((s) => toolsOf(s).some((t) => t.views.some((x) => countOf(x).state === "loading")));
    const nCrit = rows.filter((r) => r.crit).length;
    const max = Math.max(1, ...rows.map((r) => r.n));
    const bar = (n) => `${Math.max(4, Math.round(100 * Math.log10(n + 1) / Math.log10(max + 1)))}%`;
    const shown = showAll ? rows : rows.slice(0, 12);
    const toolLink = (t, s) => `<a class="mini" href="#/t/${t.id}" style="--c:${s ? s.color : "#4f46e5"}"><span class="tile is-sm">${icon(t.icon)}</span><span><b>${esc(t.name)}</b><small>${esc(s ? s.name : "Home")}</small></span></a>`;
    const pinned = pins.map((id) => TOOLS[id]).filter((x) => x && !x.tool.hidden);
    const rec = recent.map((id) => TOOLS[id]).filter((x) => x && !x.tool.hidden && !pins.includes(x.tool.id)).slice(0, 5);
    return `<div class="home">` +
      `<header class="home-hd"><div><h1>${hello}${name ? `, ${esc(name)}` : ""}</h1>` +
        `<p>${rows.length ? `<b>${fmt(rows.length)}</b> open lists across ${new Set(rows.map((r) => r.t.id)).size} tools${nCrit ? ` · <b class="t-crit">${nCrit} critical</b>` : ""}` : loading ? "Counting open items…" : "Nothing open right now."}${loading && rows.length ? ` <span class="muted">· still counting</span>` : ""}</p></div>` +
        `<button type="button" class="bigsearch" id="v2-bigsearch">${icon("search")}<span>Find a tool, a tab, an old menu name…</span><kbd>Ctrl K</kbd></button></header>` +
      `<div class="home-grid">` +
        `<section class="panel work"><div class="panel-hd"><h2>Worklist</h2><span class="muted">Critical first, then largest · live from the Overview counters</span></div>` +
          (shown.length ? `<ol class="wl">${shown.map((r) => `<li><a href="#/t/${r.t.id}/${r.x.id}" style="--c:${r.s.color}" class="${r.crit ? "is-crit" : ""}">` +
            `<span class="wl-sev"></span><span class="wl-n">${fmt(r.n)}</span>` +
            `<span class="wl-t"><b>${esc(r.t.name)}${r.t.views.length > 1 ? `<span> › ${esc(r.x.label)}</span>` : ""}</b><small><i style="background:${r.s.color}"></i>${esc(r.s.name)}${(r.x.desc || r.t.desc) ? " · " + esc(r.x.desc || r.t.desc) : ""}</small></span>` +
            `<span class="wl-bar"><i style="width:${bar(r.n)}"></i></span>${r.crit ? `<span class="tag-crit">Critical</span>` : `<span></span>`}${icon("arrow", "wl-go")}</a></li>`).join("")}</ol>` +
            (rows.length > 12 ? `<button type="button" class="more" id="v2-more">${showAll ? "Show top 12" : `Show all ${rows.length}`}</button>` : "")
            : `<div class="empty">${loading ? `<span class="spin"></span>The Overview counters are loading - this fills in as they arrive.` : "No open items."}</div>`) +
        `</section>` +
        `<aside class="home-side">` +
          `<section class="panel"><div class="panel-hd"><h2>Pinned</h2></div>${pinned.length ? `<div class="minis">${pinned.map((x) => toolLink(x.tool, x.section)).join("")}</div>` : `<p class="hint">Open a tool and press ${icon("star", "inline")} to keep it here.</p>`}</section>` +
          (rec.length ? `<section class="panel"><div class="panel-hd"><h2>Recent</h2></div><div class="minis">${rec.map((x) => toolLink(x.tool, x.section)).join("")}</div></section>` : "") +
          `<section class="panel"><div class="panel-hd"><h2>Areas</h2><a class="muted lnk" href="#/map">What changed ${icon("arrow", "inline")}</a></div><div class="areas-l">` +
            SECTIONS.map((s) => {
              const ts = toolsOf(s); if (!ts.length) return "";
              const tot = ts.reduce((n, t) => n + (toolCount(t)?.n || 0), 0);
              return `<a href="${areaHref(s)}" style="--c:${s.color}"><span class="tile is-sm">${icon(s.icon)}</span><span><b>${esc(s.name)}</b><small>${ts.length} tools</small></span>${tot ? `<span class="cnt is-on">${compact(tot)}</span>` : ""}</a>`;
            }).join("") + `</div></section>` +
          `<a class="classic-l" href="#/t/overview">${icon("overview")}<span><b>Live Overview</b><small>The classic Overview cards, unchanged</small></span>${icon("arrow", "inline")}</a>` +
        `</aside>` +
      `</div></div>`;
  }
  function mapHtml() {
    const classicName = (p) => (classicNav(p)?.querySelector(".nav-label")?.textContent || p).trim();
    const groups = SECTIONS.map((s) => {
      const rows = [];
      s.tools.forEach((t) => t.views.forEach((x) => rows.push({ t, x })));
      return `<section class="panel map-sec" style="--c:${s.color}"><div class="panel-hd"><h2><span class="tile is-sm">${icon(s.icon)}</span>${esc(s.name)}</h2><span class="muted">${esc(s.desc)}</span></div>` +
        `<table class="map"><tbody>${rows.map(({ t, x }) => {
          const classic = `${classicName(x.page)}${x.attr ? " › " + x.legacy.split("›").pop().trim() : ""}`;
          const nu = t.hidden ? `<i class="muted">replaced by the ${esc(s.short)} menu</i>` : `<a href="#/t/${t.id}${t.views.length > 1 ? "/" + x.id : ""}"><b>${esc(t.name)}</b>${t.views.length > 1 ? ` <span class="muted">›</span> ${esc(x.label)}` : ""}</a>`;
          return `<tr><td class="old">${esc(classic)}</td><td class="arr">${icon("arrow")}</td><td>${nu}</td></tr>`;
        }).join("")}</tbody></table></section>`;
    }).join("");
    return `<div class="home"><header class="home-hd"><div><h1>What changed</h1><p>Same tools, same data, same scripts - new structure, names and descriptions. The classic menu is untouched.</p></div></header>` +
      `<section class="panel rules"><ol>` +
      `<li><b>8 areas, by problem.</b> Readings → Issuance → Accuracy follow the billing chain; Sanitary and Accounts get their own; Insights, Workbench and Admin hold the rest.</li>` +
      `<li><b>Related tabs live together.</b> A tool can take tabs from several classic menus - every sanitary blocker, every hierarchy problem, the SR quick fix next to the check it fixes.</li>` +
      `<li><b>Names say the problem.</b> No "Wrong", "DOUBLE", "Case N" or capitals. The classic name is on every page (top right) and search finds it.</li>` +
      `<li><b>Three levels, all on screen.</b> Area (top bar, hover for every tool) → tool (row) → tab (segmented, with its count). No sidebar: the tables get the full width.</li>` +
      `<li><b>Home is a worklist</b>, not a menu: every open list, critical first.</li></ol></section>` +
      `<div class="map-grid">${groups}</div></div>`;
  }
  let pageSig = "";
  function renderPage(force) {
    const box = $("#v2-page");
    const show = route.kind !== "tool";
    box.hidden = !show; frame.classList.toggle("is-off", show);
    if (!show) { pageSig = ""; return; }
    const html = route.kind === "map" ? mapHtml() : homeHtml();
    if (!force && html === pageSig) return;
    const keep = box.scrollTop;
    pageSig = html; box.innerHTML = html;
    box.scrollTop = force ? 0 : keep;
  }

  function render() {
    renderTop(); renderBars(); renderPage(true);
    const t = route.kind === "tool" ? TOOLS[route.tool].tool : null;
    document.title = `${t ? t.name : route.kind === "map" ? "What changed" : "Home"} · ScriptGen`;
  }
  let busyT = null;
  function setBusy(on) { clearTimeout(busyT); $("#v2-progress").classList.toggle("is-on", on); }

  // ---------------- command palette (Ctrl K) ----------------
  const pal = $("#v2-pal"), palIn = $("#v2-pal-in"), palList = $("#v2-pal-list");
  let palItems = [], palSel = 0;
  function palIndex() {
    const out = [];
    SECTIONS.forEach((s) => toolsOf(s).forEach((t) => {
      const c = toolCount(t);
      out.push({ kind: "Tool", tid: t.id, s, name: t.name, sub: `${s.name}${t.legacy.length ? " · was " + t.legacy[0] : ""}`, href: `#/t/${t.id}`, ico: t.icon, n: c ? c.n : null,
        text: `${t.name} ${t.legacy.join(" ")} ${t.keywords || ""} ${s.name} ${s.short} ${t.desc}`.toLowerCase() });
      if (t.views.length > 1) t.views.forEach((x) => {
        const cx = countOf(x);
        out.push({ kind: "Tab", tid: t.id, main: `#/t/${t.id}/${t.views[0].id}`, s, name: x.label, sub: `${t.name} · ${s.short}${x.legacy ? " · was " + x.legacy.split("›").pop().trim() : ""}`, href: `#/t/${t.id}/${x.id}`, ico: t.icon,
          n: cx.state === "ok" ? cx.n : null, text: `${x.label} ${t.name} ${x.legacy} ${x.desc} ${s.short}`.toLowerCase() });
      });
    }));
    out.push({ kind: "Page", s: null, name: "Live Overview", sub: "The classic Overview cards", href: "#/t/overview", ico: "overview", text: "live overview home classic counters cards" });
    out.push({ kind: "Page", s: null, name: "What changed", sub: "Classic → v2 map", href: "#/map", ico: "map", text: "what changed map classic old new rename" });
    return out;
  }
  function palRender() {
    const q = palIn.value.trim().toLowerCase();
    const all = palIndex();
    if (!q) {
      const rec = recent.map((id) => all.find((a) => a.kind === "Tool" && a.href === `#/t/${id}`)).filter(Boolean);
      const work = worklist().slice(0, 5).map((r) => all.find((a) => a.href === (r.t.views.length > 1 ? `#/t/${r.t.id}/${r.x.id}` : `#/t/${r.t.id}`))).filter(Boolean);
      palItems = [...rec.map((r) => ({ ...r, group: "Recent" })), ...work.filter((w) => !rec.includes(w)).map((r) => ({ ...r, group: "Top of the worklist" }))];
    } else {
      const words = q.split(/\s+/);
      palItems = all.filter((a) => words.every((w) => a.text.includes(w)))
        .map((a) => ({ ...a, score: (a.name.toLowerCase().startsWith(q) ? 0 : a.name.toLowerCase().includes(q) ? 1 : 2) + (a.kind === "Tool" ? 0 : 0.5) }))
        .sort((a, b) => a.score - b.score);
      // RJ 2026-12-30: one block per tool (best match first) - the tool in bold, its matching tabs in blue under it;
      // a tab opens the tool on its main (first) tab
      const blocks = new Map();
      palItems.forEach((a) => {
        const k = a.tid || a.href;
        if (!blocks.has(k)) blocks.set(k, [a.kind === "Tab" ? all.find((x) => x.kind === "Tool" && x.tid === a.tid) : a]);
        if (a.kind === "Tab") blocks.get(k).push({ ...a, href: a.main });
      });
      palItems = [...blocks.values()].flat().slice(0, 30).map((a) => ({ ...a, group: "Results" }));
    }
    palSel = Math.min(palSel, Math.max(0, palItems.length - 1));
    let g = "";
    palList.innerHTML = palItems.map((a, i) => {
      const hd = a.group !== g ? `<div class="pal-g">${esc(a.group)}</div>` : ""; g = a.group;
      return hd + `<a class="pal-i ${a.kind === "Tab" ? "is-sub" : "is-main"}${i === palSel ? " is-sel" : ""}" href="${a.href}" style="--c:${a.s ? a.s.color : "#4f46e5"}"><span class="tile is-sm">${icon(a.ico)}</span>` +
        `<span class="pal-t"><b>${esc(a.name)}</b><small>${esc(a.sub)}</small></span>${a.n ? `<span class="cnt is-on">${fmt(a.n)}</span>` : ""}<span class="pal-k">${a.kind}</span></a>`;
    }).join("") || `<div class="pal-empty">Nothing matches "${esc(palIn.value)}"</div>`;
    palList.querySelector(".is-sel")?.scrollIntoView({ block: "nearest" });
  }
  function palOpen() { closeMega(); pal.hidden = false; palIn.value = ""; palSel = 0; palRender(); setTimeout(() => palIn.focus(), 0); }
  function palClose() { pal.hidden = true; }
  palIn.addEventListener("input", () => { palSel = 0; palRender(); });
  palIn.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); palSel = (palSel + (e.key === "ArrowDown" ? 1 : -1) + palItems.length) % Math.max(1, palItems.length); palRender(); }
    else if (e.key === "Enter") { e.preventDefault(); const a = palItems[palSel]; if (a) { palClose(); location.hash = a.href; } }
    else if (e.key === "Escape") palClose();
  });
  palList.addEventListener("click", (e) => { if (e.target.closest("a")) palClose(); });
  pal.addEventListener("mousedown", (e) => { if (e.target === pal) palClose(); });
  function onKey(e) {
    if ((e.ctrlKey || e.metaKey) && (e.key === "k" || e.key === "K")) { e.preventDefault(); e.stopPropagation(); pal.hidden ? palOpen() : palClose(); }
    else if (e.key === "Escape") { if (!pal.hidden) palClose(); closeMega(); }
  }
  document.addEventListener("keydown", onKey);

  // ---------------- events ----------------
  document.addEventListener("click", (e) => {
    const pin = e.target.closest("[data-pin]");
    if (pin) {
      e.preventDefault();
      const id = pin.dataset.pin;
      pins = pins.includes(id) ? pins.filter((x) => x !== id) : [...pins, id];
      store.set("sgv2_pins", pins); renderBars(); toast(pins.includes(id) ? "Pinned to Home" : "Unpinned"); return;
    }
    if (e.target.closest("#v2-copy")) { navigator.clipboard?.writeText(location.href).then(() => toast("Link copied"), () => toast(location.href)); return; }
    if (e.target.closest("#v2-search, #v2-bigsearch")) { palOpen(); return; }
    if (e.target.closest("#v2-more")) { showAll = !showAll; renderPage(false); return; }
    if (e.target.closest("#v2-theme")) { toggleTheme(); return; }
    if (!e.target.closest("#v2-mega, .area")) closeMega();
  });
  window.addEventListener("hashchange", onRoute);
  window.addEventListener("resize", closeMega);

  let toastT = null;
  function toast(msg) { const t = $("#v2-toast"); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 1600); }

  // ---------------- theme (shared with the classic app: localStorage scriptgen_theme) ----------------
  function applyTheme() {
    let t = null; try { t = localStorage.getItem("scriptgen_theme"); } catch (_) { /* private mode */ }
    if (t === "dark") document.documentElement.setAttribute("data-theme", "dark"); else document.documentElement.removeAttribute("data-theme");
  }
  function toggleTheme() {
    const b = doc()?.getElementById("theme-toggle-btn");
    if (b) b.click();
    else { try { const t = localStorage.getItem("scriptgen_theme"); localStorage.setItem("scriptgen_theme", t === "dark" ? "light" : "dark"); } catch (_) { /* ignore */ } }
    setTimeout(applyTheme, 30);
  }
  window.addEventListener("storage", (e) => { if (e.key === "scriptgen_theme") applyTheme(); });

  // ---------------- boot ----------------
  applyTheme();
  $("#v2-mark").innerHTML = icon("s_workbench");
  frame.addEventListener("load", () => { frame.dataset.observed = ""; setTimeout(() => { prepareFrame(); flushPending(); }, 50); });
  onRoute();
  let lastLocked = "";
  setInterval(() => {
    const d = doc(), shell = d?.getElementById("app-shell");
    document.body.classList.toggle("v2-auth", !!(shell && shell.hidden && (d.getElementById("login-screen")?.hidden === false || d.getElementById("force-password-screen")?.hidden === false)));
    document.body.classList.toggle("v2-booting", !ready());
    if (!ready()) return;
    flushPending(); prepareFrame(); readCounts();
    const locked = SECTIONS.map((s) => s.tools.filter(toolLocked).map((t) => t.id).join()).join("|");
    if (locked !== lastLocked) { lastLocked = locked; render(); return; }
    renderTop();
    if (route.kind === "tool") renderBars(); else renderPage(false);
    if (megaFor) { const a = $(`.area[data-area="${megaFor}"]`); if (a && !mega.matches(":hover")) openMega(megaFor, a); }
  }, 1500);
  void TOOL_TOTAL;
})();
