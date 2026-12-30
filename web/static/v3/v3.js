/* =====================================================================
   ScriptGen Menu v3 - prototype (RJ 2026-12-11 05:19: "give me v3 make it nicer")
   Same structure as v2 (areas -> tools -> tabs, data in /v2/v2-map.js - one source for both prototypes), new look:
     - Colour hero per area (the Billing Statistics feel RJ liked): tools of the area as glass pills, the tool's title and
       purpose, and its tabs as CARDS with their live count + one line (the classic "tab cards", option 3).
     - The hero folds into a slim bar as soon as you scroll the page, so tables still get the room.
     - Home = dashboard: gradient greeting with 4 live figures, pinned / recent chips, "Critical now" cards, worklist with
       bars, area tiles. Numbers count up.
     - Inside the frame the classic look is kept (cards, KPI, tables = sg-theme.css); only the classic title band is
       replaced by the v3 hero.
   Bridge unchanged: classic app untouched in <iframe src="/">, driven by overviewNavigateTo; counts = Overview counters.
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
    #app-shell > .content, main.content { padding: 22px 32px 44px !important; }
    /* the classic title band is replaced by the v3 hero - keep its actions as a plain row */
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
    .page > .page-header [data-sg-btn="excel"] .sg-ico { color: #16a34a !important; } .page > .page-header [data-sg-btn="csv"] .sg-ico { color: #0284c7 !important; }`;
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
      // fold the hero when the page scrolls (the classic page scrolls inside #app-shell > .content)
      d.addEventListener("scroll", (e) => {
        const t = e.target && e.target.nodeType === 1 ? e.target : d.scrollingElement;
        if (!t || !(t.matches?.("main.content, #app-shell > .content") || t === d.scrollingElement)) return;
        const on = document.body.classList.contains("is-scrolled");   // hysteresis: the hero height change moves the page
        if (!on && t.scrollTop > 28) document.body.classList.add("is-scrolled");
        else if (on && t.scrollTop < 4) document.body.classList.remove("is-scrolled");
      }, true);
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
      `<a class="area${route.kind !== "tool" ? " is-active" : ""}" href="#/" style="--c:#818cf8"><span class="area-ic">${icon("home")}</span><span class="area-l">Home</span></a>` +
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
    document.body.style.setProperty("--area", a ? a.color : "#6366f1");
    const nm = (doc()?.getElementById("profile-name")?.textContent || "").trim();
    $("#v2-avatar").textContent = nm ? nm[0].toUpperCase() : "?";
    $("#v2-avatar").title = nm ? `Signed in as ${nm}` : "";
  }

  // ---------------- hero: tools of the area, title, tab cards ----------------
  function renderBars() {
    const bar = $("#v2-bar");
    if (route.kind !== "tool") { bar.hidden = true; bar.dataset.sig = ""; return; }
    bar.hidden = false;
    const { tool, section } = TOOLS[route.tool];
    const color = section ? section.color : "#6366f1";
    const vw = tool.views.find((x) => x.id === route.view) || tool.views[0];
    const tools = section ? toolsOf(section) : [tool];
    const pinned = pins.includes(tool.id);
    const classicName = (p) => (classicNav(p)?.querySelector(".nav-label")?.textContent || p).trim();
    const was = vw.legacy && vw.legacy.includes("›") ? vw.legacy : `${classicName(vw.page)}${vw.attr && vw.legacy ? " › " + vw.legacy : ""}`;
    const tc = toolCount(tool);
    const multi = tool.views.length > 1;
    const html =
      `<div class="hero-in">` +
        `<nav class="tools" aria-label="${esc(section ? section.name : "")} tools">` +
          tools.map((t) => {
            const c = toolCount(t);
            return `<a class="tool${t.id === tool.id ? " is-active" : ""}" href="#/t/${t.id}" title="${esc(t.desc)}">${icon(t.icon)}<span>${esc(t.name)}</span>` +
              `${c && c.n > 0 ? `<b class="tool-n${c.crit ? " is-crit" : ""}">${compact(c.n)}</b>` : ""}</a>`;
          }).join("") +
        `</nav>` +
        `<div class="head">` +
          `<span class="head-ic">${icon(tool.icon)}</span>` +
          `<div class="head-t">` +
            `<span class="eyebrow">${section ? `${icon(section.icon)}${esc(section.name)}` : "Home"}</span>` +
            `<h1>${esc(tool.name)}${multi ? `<span class="head-sub"> · ${esc(vw.label)}</span>` : ""}</h1>` +
            `<p>${esc(multi && vw.desc ? vw.desc : tool.desc)}</p>` +
          `</div>` +
          (tc && !multi ? `<div class="head-n${tc.crit && tc.n ? " is-crit" : ""}"><b data-count="${tc.n}">${fmt(tc.n)}</b><small>open</small></div>` : "") +
          `<div class="head-act">` +
            `<span class="was" title="Same function in the classic menu">${icon("back")}<span>${esc(was)}</span></span>` +
            `<button type="button" class="gbtn${pinned ? " is-on" : ""}" data-pin="${tool.id}" title="${pinned ? "Unpin from Home" : "Pin to Home"}">${icon("star")}</button>` +
            `<button type="button" class="gbtn" id="v2-copy" title="Copy a link to this tab">${icon("link")}</button>` +
          `</div>` +
        `</div>` +
        (multi ? `<div class="vcards" role="tablist">${tool.views.map((x) => {
          const c = countOf(x);
          const n = c.state === "ok" ? `<b class="vc-n${c.n > 0 && c.crit ? " is-crit" : ""}">${fmt(c.n)}</b>` : c.state === "loading" ? `<b class="vc-n is-wait"></b>` : c.state === "err" ? `<b class="vc-n is-na">–</b>` : "";
          return `<a class="vc${x.id === vw.id ? " is-active" : ""}" href="#/t/${tool.id}/${x.id}" role="tab" aria-selected="${x.id === vw.id}" title="${esc(x.desc || x.label)}">` +
            `<span class="vc-l">${esc(x.label)}${c.crit && c.state === "ok" && c.n > 0 ? `<i class="vc-dot"></i>` : ""}</span>${n}${x.desc ? `<small>${esc(x.desc)}</small>` : ""}</a>`;
        }).join("")}</div>` : "") +
      `</div>`;
    bar.style.setProperty("--c", color);
    bar.classList.toggle("is-multi", multi);
    if (html !== bar.dataset.sig) {
      const sx = $(".tools", bar)?.scrollLeft || 0, vx = $(".vcards", bar)?.scrollLeft || 0;
      bar.dataset.sig = html; bar.innerHTML = html;
      const tl = $(".tools", bar), vc = $(".vcards", bar);
      if (tl) tl.scrollLeft = sx; if (vc) vc.scrollLeft = vx;
      $(".tool.is-active", bar)?.scrollIntoView({ block: "nearest", inline: "nearest" });
      $(".vc.is-active", bar)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }

  // ---------------- mega menu ----------------
  const mega = $("#v2-mega");
  let megaFor = null, megaT = null;
  function openMega(areaId, anchor) {
    const s = SECTIONS.find((x) => x.id === areaId); if (!s) return;
    megaFor = areaId;
    const tools = toolsOf(s);
    const tot = tools.reduce((n, t) => n + (toolCount(t)?.n || 0), 0);
    mega.style.setProperty("--c", s.color);
    mega.innerHTML =
      `<div class="mega-hd"><span class="gtile">${icon(s.icon)}</span><div><b>${esc(s.name)}</b><p>${esc(s.desc)}</p></div>${tot ? `<div class="mega-tot"><b>${fmt(tot)}</b><small>open</small></div>` : ""}</div>` +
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

  // ---------------- pages drawn by v3 (home / what changed) ----------------
  function worklist() {
    const rows = [];
    SECTIONS.filter((s) => s.id !== "insights").forEach((s) => toolsOf(s).forEach((t) => t.views.forEach((x) => {   // statistics are not work
      const c = countOf(x);
      if (c.state === "ok" && c.n > 0) rows.push({ s, t, x, n: c.n, crit: c.crit });
    })));
    return rows.sort((a, b) => (b.crit - a.crit) || (b.n - a.n));
  }
  let showAll = false;
  const viewHref = (t, x) => `#/t/${t.id}${t.views.length > 1 ? "/" + x.id : ""}`;
  function homeHtml() {
    const name = (doc()?.getElementById("profile-name")?.textContent || "").trim();
    const now = new Date(), hr = now.getHours();
    const hello = hr < 5 ? "Working late" : hr < 12 ? "Good morning" : hr < 18 ? "Good afternoon" : "Good evening";
    const rows = worklist();
    const crit = rows.filter((r) => r.crit), rest = rows.filter((r) => !r.crit);
    const loading = SECTIONS.some((s) => toolsOf(s).some((t) => t.views.some((x) => countOf(x).state === "loading")));
    const items = rows.reduce((n, r) => n + r.n, 0);
    const areasHot = SECTIONS.filter((s) => areaCrit(s)).length;
    const max = Math.max(1, ...rest.map((r) => r.n));
    const bar = (n) => `${Math.max(5, Math.round(100 * Math.log10(n + 1) / Math.log10(max + 1)))}%`;
    const shown = showAll ? rest : rest.slice(0, 10);
    const pinned = pins.map((id) => TOOLS[id]).filter((x) => x && !x.tool.hidden);
    const rec = recent.map((id) => TOOLS[id]).filter((x) => x && !x.tool.hidden && !pins.includes(x.tool.id)).slice(0, 6);
    const chip = (x, star) => `<a class="chip" href="#/t/${x.tool.id}" style="--c:${x.section ? x.section.color : "#6366f1"}">${star ? icon("star", "chip-star") : ""}<span class="chip-ic">${icon(x.tool.icon)}</span>${esc(x.tool.name)}</a>`;
    const stat = (n, l, cls = "") => `<div class="hstat ${cls}"><b data-count="${n}">${fmt(n)}</b><span>${l}</span></div>`;
    return `<div class="home">` +
      `<section class="hhero"><div class="hhero-in">` +
        `<div class="hhero-t"><span class="eyebrow">${icon("clock")}${now.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}</span>` +
          `<h1>${hello}${name ? `, ${esc(name)}` : ""}</h1>` +
          `<p>${loading && !rows.length ? "Counting open items in every tool…" : crit.length ? `${crit.length} critical list${crit.length > 1 ? "s" : ""} need${crit.length > 1 ? "" : "s"} you first.` : "Nothing critical right now."}${loading && rows.length ? " Still counting…" : ""}</p>` +
          `<button type="button" class="hsearch" id="v2-bigsearch">${icon("search")}<span>Find a tool, a tab or an old menu name</span><kbd>Ctrl K</kbd></button>` +
        `</div>` +
        `<div class="hstats">${stat(crit.length, "Critical lists", crit.length ? "is-crit" : "")}${stat(rows.length, "Open lists")}${stat(items, "Open items")}${stat(areasHot, "Areas on alert", areasHot ? "is-warn" : "")}</div>` +
      `</div></section>` +
      (pinned.length || rec.length ? `<section class="chips">${pinned.map((x) => chip(x, true)).join("")}${rec.map((x) => chip(x, false)).join("")}</section>` : "") +
      (crit.length ? `<section class="blk"><div class="blk-hd"><h2><i class="dot-crit"></i>Critical now</h2><span>Fix these first - live from the Overview counters</span></div>` +
        `<div class="crit-grid">${crit.map((r) => `<a class="crit" href="${viewHref(r.t, r.x)}" style="--c:${r.s.color}">` +
          `<span class="crit-top"><span class="crit-area">${icon(r.s.icon)}${esc(r.s.short)}</span>${icon("arrow", "crit-go")}</span>` +
          `<b class="crit-n" data-count="${r.n}">${fmt(r.n)}</b>` +
          `<span class="crit-t">${esc(r.t.views.length > 1 ? r.x.label : r.t.name)}</span>` +
          `<small>${esc(r.t.views.length > 1 ? r.t.name : r.s.name)}${r.x.desc || r.t.desc ? " · " + esc(r.x.desc || r.t.desc) : ""}</small></a>`).join("")}</div></section>` : "") +
      `<div class="hgrid">` +
        `<section class="blk"><div class="blk-hd"><h2>Worklist</h2><span>Everything else that is open, largest first</span></div><div class="card">` +
          (shown.length ? `<ol class="wl">${shown.map((r) => `<li><a href="${viewHref(r.t, r.x)}" style="--c:${r.s.color}">` +
            `<span class="wl-ic">${icon(r.t.icon)}</span>` +
            `<span class="wl-t"><b>${esc(r.t.name)}${r.t.views.length > 1 ? `<span> › ${esc(r.x.label)}</span>` : ""}</b><small>${esc(r.s.name)}${r.x.desc || r.t.desc ? " · " + esc(r.x.desc || r.t.desc) : ""}</small></span>` +
            `<span class="wl-bar"><i style="width:${bar(r.n)}"></i></span><span class="wl-n">${fmt(r.n)}</span>${icon("arrow", "wl-go")}</a></li>`).join("")}</ol>` +
            (rest.length > 10 ? `<button type="button" class="more" id="v2-more">${showAll ? "Show the top 10" : `Show all ${rest.length}`}</button>` : "")
            : `<div class="empty">${loading ? `<span class="spin"></span>Counting - the list fills in as the counters arrive.` : "Nothing else open."}</div>`) +
        `</div></section>` +
        `<section class="blk"><div class="blk-hd"><h2>Areas</h2><a href="#/map" class="lnk">What changed ${icon("arrow", "inline")}</a></div><div class="agrid">` +
          SECTIONS.map((s) => {
            const ts = toolsOf(s); if (!ts.length) return "";
            const tot = ts.reduce((n, t) => n + (toolCount(t)?.n || 0), 0);
            const top = ts.map((t) => ({ t, c: toolCount(t) })).filter((x) => x.c && x.c.n > 0).sort((a, b) => b.c.n - a.c.n).slice(0, 2);
            return `<a class="acard" href="${areaHref(s)}" style="--c:${s.color}"><span class="gtile">${icon(s.icon)}</span>` +
              `<span class="acard-t"><b>${esc(s.name)}${areaCrit(s) ? `<i class="dot-crit"></i>` : ""}</b><small>${top.length ? top.map((x) => `${esc(x.t.name)} ${compact(x.c.n)}`).join(" · ") : `${ts.length} tools`}</small></span>` +
              `${tot ? `<span class="acard-n">${compact(tot)}</span>` : ""}</a>`;
          }).join("") +
        `</div><a class="classic-l" href="#/t/overview">${icon("overview")}<span><b>Live Overview</b><small>The classic Overview cards, unchanged</small></span>${icon("arrow", "inline")}</a></section>` +
      `</div></div>`;
  }
  function mapHtml() {
    const classicName = (p) => (classicNav(p)?.querySelector(".nav-label")?.textContent || p).trim();
    const groups = SECTIONS.map((s) => {
      const rows = [];
      s.tools.forEach((t) => t.views.forEach((x) => rows.push({ t, x })));
      return `<section class="card map-sec" style="--c:${s.color}"><div class="map-hd"><span class="gtile">${icon(s.icon)}</span><div><b>${esc(s.name)}</b><p>${esc(s.desc)}</p></div></div>` +
        `<table class="map"><tbody>${rows.map(({ t, x }) => {
          const classic = `${classicName(x.page)}${x.attr ? " › " + x.legacy.split("›").pop().trim() : ""}`;
          const nu = t.hidden ? `<i class="muted">replaced by the ${esc(s.short)} menu</i>` : `<a href="${viewHref(t, x)}"><b>${esc(t.name)}</b>${t.views.length > 1 ? ` <span class="muted">›</span> ${esc(x.label)}` : ""}</a>`;
          return `<tr><td class="old">${esc(classic)}</td><td class="arr">${icon("arrow")}</td><td>${nu}</td></tr>`;
        }).join("")}</tbody></table></section>`;
    }).join("");
    return `<div class="home"><section class="hhero is-slim"><div class="hhero-in"><div class="hhero-t"><span class="eyebrow">${icon("map")}Menu v3</span><h1>What changed</h1>` +
      `<p>Same tools, same data, same scripts - new structure, names and descriptions. The classic menu is untouched.</p></div></div></section>` +
      `<section class="card rules"><ol>` +
      `<li><b>8 areas, by problem.</b> Readings → Issuance → Accuracy follow the billing chain; Sanitary and Accounts get their own; Insights, Workbench and Admin hold the rest.</li>` +
      `<li><b>Related tabs live together.</b> A tool can take tabs from several classic menus - every sanitary blocker, every hierarchy problem, the SR quick fix next to the check it fixes.</li>` +
      `<li><b>Names say the problem.</b> No "Wrong", "DOUBLE", "Case N" or capitals. The classic name is on every page and search finds it.</li>` +
      `<li><b>Three levels on one screen.</b> Area (top bar, hover for every tool) → tool → tab card with its live count. The header folds away when you scroll.</li>` +
      `<li><b>Home is a worklist:</b> critical first, then everything open, largest first.</li></ol></section>` +
      `<div class="map-grid">${groups}</div></div>`;
  }
  // numbers count up when they first appear or change (RJ liked the KPI motion of Billing Statistics)
  const seen = new Map();
  function animateCounts(root) {
    $$("[data-count]", root).forEach((el) => {
      const to = Number(el.dataset.count) || 0, key = el.closest("[href]")?.getAttribute("href") + "|" + (el.className || "") + "|" + el.nextElementSibling?.textContent;
      const from = seen.has(key) ? seen.get(key) : 0;
      seen.set(key, to);
      if (from === to || matchMedia("(prefers-reduced-motion: reduce)").matches) { el.textContent = fmt(to); return; }
      const t0 = performance.now(), dur = 700;
      const step = (t) => { const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3); el.textContent = fmt(Math.round(from + (to - from) * e)); if (k < 1) requestAnimationFrame(step); };
      requestAnimationFrame(step);
    });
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
    animateCounts(box);
  }

  function render() {
    renderTop(); renderBars(); renderPage(true);
    const t = route.kind === "tool" ? TOOLS[route.tool].tool : null;
    document.title = `${t ? t.name : route.kind === "map" ? "What changed" : "Home"} · ScriptGen`;
    document.body.classList.remove("is-scrolled");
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
    out.push({ kind: "Page", s: null, name: "What changed", sub: "Classic → v3 map", href: "#/map", ico: "map", text: "what changed map classic old new rename" });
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
