/* =====================================================================
   ScriptGen - Taskbar of opened menus (RJ 2026-12-09).
   RJ: "on the lower row, i want to have tabs of opened menu which i can swittch between, like how wondows display
   different apps that are open" -> "when hovering i want it to give small preview like the windows way".

   - Every page that becomes active (sidebar click, Overview card, search, code) is added to a bar along the bottom
     of the content area, in the order opened. Click = switch (through the page's own nav button, so its normal
     on-open logic runs) and the page's scroll position is restored. The active one has the long underline.
   - Hover = a Windows-style preview above the button: a scaled live copy of the page as it is (current tab,
     filters, results, scroll position). The copy is trimmed (40 rows per table), canvases become images and
     every id / name / for / data-*-sub attribute is stripped and the copy is inert, so it cannot clash with
     the real page (getElementById, radio groups, document-wide tab queries). Click the preview to switch.
   - x on hover / middle-click / right-click menu (Close, Close others, Close all) closes a task; drag to reorder;
     Alt+1..9 jumps to the n-th task. A moving line = a scan is running on that page; the sidebar's count badge
     is mirrored. Clock on the right. The list is remembered (localStorage) across reloads.
   RJ 2026-12-09 "use the icons of the menu": the sidebar's own line icons, the page's current tab under its name.
   RJ 2026-12-30 "the tabs looks bad and corny for the animation and color do something professional and modern":
   flat Windows 11 style (his pick, style A) - one accent colour, no tiles / glow / ring; a scan = thin line at the bottom.
   Switching only updates the buttons (tick) instead of rebuilding them, so the colour fade is not cut off.
   Pure front-end: no server change. Styles: sg-taskbar.css.
   ===================================================================== */
(function () {
  const shell = document.getElementById("app-shell");
  const content = document.querySelector("#app-shell main.content");
  if (!shell || !content) return;
  const esc = (s) => (typeof escapeHtml === "function" ? escapeHtml(String(s ?? "")) : String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`));
  const KEY = "scriptgen_taskbar";
  const MAX_ROWS = 40;
  const PV_W = 320, PV_H = 190;

  const S = { open: [], active: null, scroll: {}, snapAt: {}, snaps: {}, hoverPage: null, dragPage: null };
  try { const saved = JSON.parse(localStorage.getItem(KEY) || "{}"); if (Array.isArray(saved.open)) S.open = saved.open.filter((p) => typeof p === "string"); } catch (_) { /* private mode */ }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ open: S.open })); } catch (_) { /* ignore */ } };

  const navBtn = (p) => document.querySelector(`.sidebar .nav-item[data-page="${p}"]`);
  const pageEl = (p) => document.getElementById(`page-${p}`);
  const pageOf = (el) => (el?.id || "").replace(/^page-/, "");
  const labelOf = (p) => (navBtn(p)?.querySelector(".nav-label")?.textContent || pageEl(p)?.querySelector(".page-header h1")?.textContent || p).trim();
  const iconOf = (p) => navBtn(p)?.querySelector(".nav-icon")?.innerHTML || "•";
  // the active tab's name only (navx adds the tab card's description inside the button)
  const subOf = (p) => { const t = pageEl(p)?.querySelector(".da-subnav-btn.is-active"); return ((t?.querySelector(".navx-tab-label") || t)?.textContent || "").trim().split("\n")[0].trim(); };
  const usable = (p) => { const b = navBtn(p); return !!pageEl(p) && !!b && !b.hidden; };

  // ---------------- chrome ----------------
  const bar = document.createElement("div");
  bar.id = "sg-taskbar";
  bar.className = "sgtb";
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Opened menus");
  bar.innerHTML = `<div class="sgtb-items" id="sgtb-items"></div><div class="sgtb-clock" id="sgtb-clock" title=""></div>`;
  shell.appendChild(bar);
  document.body.classList.add("has-sg-taskbar");
  const items = bar.querySelector("#sgtb-items");
  const clock = bar.querySelector("#sgtb-clock");

  const pv = document.createElement("div");
  pv.id = "sgtb-preview";
  pv.className = "sgtb-pv";
  pv.hidden = true;
  pv.innerHTML = `<div class="sgtb-pv-head"><span class="sgtb-pv-ico"></span><span class="sgtb-pv-title"></span>
      <button type="button" class="sgtb-pv-close" title="Close">✕</button></div>
    <div class="sgtb-pv-body"><div class="sgtb-pv-stage"></div></div>`;
  shell.appendChild(pv);
  const stage = pv.querySelector(".sgtb-pv-stage");

  const menu = document.createElement("div");
  menu.className = "sgtb-menu";
  menu.hidden = true;
  shell.appendChild(menu);

  function placeBar() {
    const sb = document.getElementById("sidebar");
    const left = sb ? Math.max(0, Math.round(sb.getBoundingClientRect().right)) : 0;
    bar.style.left = `${left}px`;
    if (typeof fit === "function") requestAnimationFrame(fit);
  }
  try { new ResizeObserver(placeBar).observe(document.getElementById("sidebar")); } catch (_) { /* old browser */ }
  window.addEventListener("resize", placeBar);

  // ---------------- render ----------------
  function busy(p) {
    const el = pageEl(p); if (!el) return false;
    if (el.querySelector('button[id$="-detect-btn"]:disabled, .sg-find-go:disabled')) return true;
    const meta = [...el.querySelectorAll('[id$="-meta"]')].find((m) => /^(Scanning|Searching|Loading)(?! on open)/i.test(m.textContent.trim()));
    if (meta) return true;
    return false;
  }
  function badge(p) { return (navBtn(p)?.querySelector(".navx-badge")?.textContent || "").trim(); }

  function render() {
    const list = S.open.filter(usable);
    items.innerHTML = list.map((p, i) => {
      const sub = subOf(p), b = badge(p);
      return `<button type="button" class="sgtb-item${p === S.active ? " is-active" : ""}${busy(p) ? " is-scanning" : ""}" data-sgtb="${esc(p)}"
          draggable="true" aria-pressed="${p === S.active}"
          title="${esc(labelOf(p))}${sub ? ` - ${esc(sub)}` : ""}${i < 9 ? ` (Alt+${i + 1})` : ""}">
        <span class="sgtb-ico">${iconOf(p)}${b ? `<span class="sgtb-badge">${esc(b)}</span>` : ""}</span>
        <span class="sgtb-text"><span class="sgtb-label">${esc(labelOf(p))}</span><span class="sgtb-sub">${esc(sub)}</span></span>
        <span class="sgtb-x" data-sgtb-close="${esc(p)}" title="Close">✕</span>
      </button>`;
    }).join("");
    fit();
  }
  // icons only when the named buttons (~150 px each) do not fit
  function fit() {
    const n = items.querySelectorAll(".sgtb-item").length;
    bar.classList.toggle("is-compact", n * 152 > items.clientWidth);
  }
  window.addEventListener("resize", fit);
  // light refresh (busy dot / badge / active / sub-tab title) without rebuilding while hovering
  function tick() {
    items.querySelectorAll(".sgtb-item").forEach((btn) => {
      const p = btn.dataset.sgtb;
      btn.classList.toggle("is-scanning", busy(p));
      btn.classList.toggle("is-active", p === S.active);
      btn.setAttribute("aria-pressed", String(p === S.active));
      const sb = btn.querySelector(".sgtb-sub"), sub = subOf(p);   // the page's current tab, under its name
      if (sb && sb.textContent !== sub) sb.textContent = sub;
      const b = badge(p), el = btn.querySelector(".sgtb-badge");
      if (b && !el) btn.querySelector(".sgtb-ico").insertAdjacentHTML("beforeend", `<span class="sgtb-badge">${esc(b)}</span>`);
      else if (el && el.textContent !== b) { if (b) el.textContent = b; else el.remove(); }
    });
    const d = new Date();
    const t = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const dt = d.toLocaleDateString([], { day: "2-digit", month: "2-digit", year: "numeric" });
    if (clock.dataset.t !== t + dt) { clock.dataset.t = t + dt; clock.innerHTML = `<b>${esc(t)}</b><span>${esc(dt)}</span>`; clock.title = d.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long", year: "numeric" }); }
  }

  // ---------------- open / switch / close ----------------
  function activated(p) {
    if (!p) return;
    S.active = p;
    if (!S.open.includes(p)) { S.open.push(p); save(); }
    if (items.querySelector(`[data-sgtb="${CSS.escape(p)}"]`)) tick(); else render();   // already in the bar: keep the buttons, only their state changes
    items.querySelector(".is-active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    hidePreview(true);
  }
  function switchTo(p) {
    const b = navBtn(p);
    if (!b || b.hidden) { close(p); return; }
    hidePreview(true);
    if (p === S.active) return;
    const y = S.scroll[p] || 0;
    b.click();
    requestAnimationFrame(() => { content.scrollTop = y; setTimeout(() => { content.scrollTop = y; }, 60); });
  }
  function close(p) {
    const list = S.open.filter(usable);
    const i = list.indexOf(p);
    S.open = S.open.filter((x) => x !== p);
    delete S.snaps[p];
    save();
    if (p === S.active) {
      const next = list[i + 1] || list[i - 1];
      if (next) switchTo(next);
      else if (p !== "overview") { S.open = ["overview"]; switchTo("overview"); }
      else S.open = ["overview"];
    }
    render();
  }
  function closeOthers(p) { S.open = [p]; save(); if (p !== S.active) switchTo(p); render(); }
  function closeAll() { S.open = []; save(); if (S.active !== "overview") switchTo("overview"); else activated("overview"); render(); }

  // the page that is active now = watch every .page's class (covers sidebar, Overview cards, search, code)
  const pages = [...document.querySelectorAll("main.content > .page, .page[id^='page-']")];
  const mo = new MutationObserver((muts) => {
    for (const m of muts) {
      const el = m.target;
      if (el.classList.contains("is-active") && !String(m.oldValue || "").split(/\s+/).includes("is-active")) activated(pageOf(el));
    }
  });
  pages.forEach((el) => mo.observe(el, { attributes: true, attributeFilter: ["class"], attributeOldValue: true }));
  // scroll position per page (restored when switching back from the taskbar)
  content.addEventListener("scroll", () => { if (S.active) S.scroll[S.active] = content.scrollTop; }, { passive: true });

  // ---------------- preview ----------------
  let showT = null, hideT = null;
  function snapshot(p) {
    const src = pageEl(p); if (!src) return null;
    const now = Date.now();
    if (S.snaps[p] && now - (S.snapAt[p] || 0) < 1200) return S.snaps[p];
    const clone = src.cloneNode(true);
    // canvases do not clone their pixels - swap in an image of each
    const sc = src.querySelectorAll("canvas"), cc = clone.querySelectorAll("canvas");
    cc.forEach((c, i) => {
      const s = sc[i];
      try {
        if (!s || !s.width || !s.height) return;
        const img = document.createElement("img");
        img.src = s.toDataURL();
        img.style.width = `${s.clientWidth || s.width}px`; img.style.height = `${s.clientHeight || s.height}px`;
        img.className = c.className;
        c.replaceWith(img);
      } catch (_) { /* tainted canvas - leave blank */ }
    });
    // keep it light: the first rows of every table
    clone.querySelectorAll("tbody").forEach((tb) => { [...tb.rows].slice(MAX_ROWS).forEach((r) => r.remove()); });
    // nothing in the copy may answer document-wide lookups or join radio groups
    [clone, ...clone.querySelectorAll("*")].forEach((el) => {
      for (const a of [...el.attributes]) {
        const n = a.name;
        if (n === "id" || n === "name" || n === "for" || n === "form" || n === "autofocus" || /^on/.test(n) || /^data-[a-z0-9]+-sub$/.test(n) || /^data-sg-find$|^data-tnbx-find$/.test(n)) el.removeAttribute(n);
      }
    });
    // inputs keep what was typed / picked
    const sIn = src.querySelectorAll("input, textarea, select"), cIn = clone.querySelectorAll("input, textarea, select");
    cIn.forEach((c, i) => {
      const s = sIn[i]; if (!s) return;
      try {
        if (c.type === "checkbox" || c.type === "radio") c.checked = s.checked;
        else if (c.tagName === "SELECT") c.selectedIndex = s.selectedIndex;
        else c.value = s.value;
      } catch (_) { /* file inputs */ }
    });
    clone.classList.remove("is-active");
    clone.classList.add("sgtb-copy");
    clone.setAttribute("aria-hidden", "true");
    clone.inert = true;
    S.snaps[p] = clone; S.snapAt[p] = now;
    return clone;
  }

  function showPreview(btn) {
    const p = btn.dataset.sgtb; if (!p) return;
    clearTimeout(hideT);
    S.hoverPage = p;
    const copy = snapshot(p);
    pv.querySelector(".sgtb-pv-ico").innerHTML = iconOf(p);
    const sub = subOf(p);
    pv.querySelector(".sgtb-pv-title").innerHTML = `${esc(labelOf(p))}${sub ? `<small>${esc(sub)}</small>` : ""}`;
    pv.classList.toggle("is-active", p === S.active);
    stage.replaceChildren();
    if (copy) {
      const w = Math.max(640, content.clientWidth || 1200);
      const scale = PV_W / w;
      stage.style.width = `${w}px`;
      stage.style.transform = `scale(${scale})`;
      stage.style.background = getComputedStyle(content).backgroundColor;
      stage.style.paddingTop = getComputedStyle(content).paddingTop;
      stage.style.paddingLeft = getComputedStyle(content).paddingLeft;
      stage.style.paddingRight = getComputedStyle(content).paddingRight;
      stage.appendChild(copy);
      // show it where the user left it (scroll), never past the copy's end
      const y = p === S.active ? content.scrollTop : (S.scroll[p] || 0);
      const viewH = PV_H / scale;
      const maxY = Math.max(0, stage.scrollHeight - viewH);
      stage.style.marginTop = `${-Math.min(y, maxY) * scale}px`;
    }
    pv.hidden = false;
    // above the button, kept on screen
    const r = btn.getBoundingClientRect();
    const left = Math.min(window.innerWidth - PV_W - 28, Math.max(8, r.left + r.width / 2 - (PV_W + 20) / 2));
    pv.style.left = `${left}px`;
    pv.style.bottom = `${window.innerHeight - r.top + 8}px`;
    requestAnimationFrame(() => pv.classList.add("is-on"));
    items.querySelectorAll(".sgtb-item").forEach((b) => b.classList.toggle("is-hover", b === btn));
  }
  function hidePreview(now = false) {
    clearTimeout(showT); clearTimeout(hideT);
    const go = () => { pv.classList.remove("is-on"); pv.hidden = true; stage.replaceChildren(); S.hoverPage = null; items.querySelectorAll(".is-hover").forEach((b) => b.classList.remove("is-hover")); };
    if (now) go(); else hideT = setTimeout(go, 220);
  }

  // ---------------- events ----------------
  items.addEventListener("mouseover", (e) => {
    const btn = e.target.closest(".sgtb-item"); if (!btn || S.dragPage) return;
    clearTimeout(hideT);
    if (!pv.hidden) { if (S.hoverPage !== btn.dataset.sgtb) showPreview(btn); return; }   // already previewing: follow the mouse at once
    clearTimeout(showT);
    showT = setTimeout(() => showPreview(btn), 380);
  });
  items.addEventListener("mouseout", (e) => {
    if (e.relatedTarget && (e.relatedTarget.closest?.(".sgtb-item") || e.relatedTarget.closest?.("#sgtb-preview"))) return;
    clearTimeout(showT); hidePreview();
  });
  pv.addEventListener("mouseenter", () => clearTimeout(hideT));
  pv.addEventListener("mouseleave", (e) => { if (!e.relatedTarget?.closest?.(".sgtb-item")) hidePreview(); });
  pv.addEventListener("click", (e) => {
    const p = S.hoverPage; if (!p) return;
    if (e.target.closest(".sgtb-pv-close")) { hidePreview(true); close(p); return; }
    switchTo(p);
  });
  items.addEventListener("click", (e) => {
    const x = e.target.closest("[data-sgtb-close]");
    if (x) { e.stopPropagation(); close(x.dataset.sgtbClose); return; }
    const btn = e.target.closest(".sgtb-item"); if (btn) switchTo(btn.dataset.sgtb);
  });
  items.addEventListener("auxclick", (e) => {   // middle-click closes, like a browser / Windows taskbar
    const btn = e.target.closest(".sgtb-item"); if (btn && e.button === 1) { e.preventDefault(); close(btn.dataset.sgtb); }
  });
  items.addEventListener("contextmenu", (e) => {
    const btn = e.target.closest(".sgtb-item"); if (!btn) return;
    e.preventDefault(); hidePreview(true);
    const p = btn.dataset.sgtb;
    menu.innerHTML = `<button type="button" data-act="open">Open</button><button type="button" data-act="close">Close</button>
      <button type="button" data-act="others">Close others</button><button type="button" data-act="all">Close all</button>`;
    menu.dataset.page = p; menu.hidden = false;
    const mr = menu.getBoundingClientRect();
    menu.style.left = `${Math.min(window.innerWidth - mr.width - 8, e.clientX)}px`;
    menu.style.bottom = `${window.innerHeight - btn.getBoundingClientRect().top + 6}px`;
  });
  menu.addEventListener("click", (e) => {
    const a = e.target.closest("[data-act]")?.dataset.act, p = menu.dataset.page;
    menu.hidden = true;
    if (a === "open") switchTo(p); else if (a === "close") close(p); else if (a === "others") closeOthers(p); else if (a === "all") closeAll();
  });
  document.addEventListener("click", (e) => { if (!menu.hidden && !e.target.closest(".sgtb-menu")) menu.hidden = true; });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { menu.hidden = true; hidePreview(true); }
    if (e.altKey && !e.ctrlKey && !e.metaKey && /^[1-9]$/.test(e.key) && !shell.hidden) {
      const p = S.open.filter(usable)[Number(e.key) - 1];
      if (p) { e.preventDefault(); switchTo(p); }
    }
  });
  // drag to reorder
  items.addEventListener("dragstart", (e) => {
    const btn = e.target.closest(".sgtb-item"); if (!btn) return;
    S.dragPage = btn.dataset.sgtb; hidePreview(true);
    e.dataTransfer.effectAllowed = "move";
    try { e.dataTransfer.setData("text/plain", S.dragPage); } catch (_) { /* ignore */ }
    btn.classList.add("is-drag");
  });
  items.addEventListener("dragover", (e) => {
    if (!S.dragPage) return;
    e.preventDefault();
    const over = e.target.closest(".sgtb-item"); if (!over || over.dataset.sgtb === S.dragPage) return;
    const r = over.getBoundingClientRect();
    const after = e.clientX > r.left + r.width / 2;
    const from = S.open.indexOf(S.dragPage);
    S.open.splice(from, 1);
    let to = S.open.indexOf(over.dataset.sgtb) + (after ? 1 : 0);
    S.open.splice(to, 0, S.dragPage);
    const dragged = items.querySelector(`[data-sgtb="${CSS.escape(S.dragPage)}"]`);
    if (dragged) (after ? over.after(dragged) : over.before(dragged));
  });
  items.addEventListener("dragend", () => { S.dragPage = null; save(); render(); });

  // ---------------- start ----------------
  placeBar();
  const first = document.querySelector(".page.is-active");
  if (first) activated(pageOf(first)); else render();
  tick();
  setInterval(tick, 1000);
  setTimeout(() => { placeBar(); render(); }, 1500);   // after /api/session (role menu access, navx names / icons)
  window.sgTaskbar = { state: S, switchTo, close, render };
})();
