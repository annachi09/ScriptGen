/* =====================================================================
   ScriptGen - OUC Atlas engine (RJ 2026-12-10).
   A menu page "OUC Atlas": the knowledge in docs/ouc_knowledge, shown as an animated, presentable atlas.
   Tabs: Overview (read-me-first, numbers, journey), Entity map, Process flows, State machines, Troubleshoot, Code explorer,
   Traps & facts, Batches, Glossary. Plain-language text comes from sg-ouc-atlas-plain.js (shown first); technical detail sits
   under "Under the hood". A "Present" button opens a full-screen slide show (keys: right/left/space, Esc, A = auto).
   Reads window.OUC_ATLAS from sg-ouc-atlas-data.js / -data2.js / -data3.js / -plain.js (load those first). No API calls, no DB.
   Pure front end: it never touches the server. Every item has an "Open in All About OUC" link that jumps to that
   page and fills its search box (#ouckb-q). Respects prefers-reduced-motion. Styles: sg-ouc-atlas.css (prefix atl-).
   Everything shown is CODE-DERIVED from the notes, not DB-verified.
   ===================================================================== */
(function () {
  "use strict";
  const PAGE = "oucatlas";
  const A = window.OUC_ATLAS;
  if (!A) { console.warn("OUC Atlas: data files not loaded"); return; }
  const reduce = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const NS = "http://www.w3.org/2000/svg";

  // ---------------------------------------------------------------- helpers
  function add(el, kids) {
    for (const k of kids.flat(Infinity)) {
      if (k == null || k === false) continue;
      el.append(k.nodeType ? k : document.createTextNode(String(k)));
    }
  }
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    if (props) for (const k in props) {
      const v = props[k];
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "style") el.style.cssText = v;
      else if (k.slice(0, 2) === "on" && typeof v === "function") el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    }
    add(el, kids);
    return el;
  }
  function s(tag, props, ...kids) {
    const el = document.createElementNS(NS, tag);
    if (props) for (const k in props) {
      const v = props[k];
      if (v == null || v === false) continue;
      if (k === "class") el.setAttribute("class", v);
      else if (k.slice(0, 2) === "on" && typeof v === "function") el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v);
    }
    add(el, kids);
    return el;
  }
  const lc = (lane) => (A.lanes[lane] || { color: "#6d7cff" }).color;
  const lname = (lane) => (A.lanes[lane] || { name: lane }).name;
  const esc = (t) => String(t == null ? "" : t);
  const toast = (m, err) => { try { window.showToast ? window.showToast(m, !!err) : console.log(m); } catch (_) {} };
  const lower = (t) => String(t || "").toLowerCase();

  function copyText(t) {
    const done = () => toast("Copied " + t);
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(done, () => fallback());
    else fallback();
    function fallback() {
      const ta = h("textarea", { style: "position:fixed;opacity:0" });
      ta.value = t; document.body.append(ta); ta.select();
      try { document.execCommand("copy"); done(); } catch (_) { toast("Copy failed", true); }
      ta.remove();
    }
  }

  // code -> plain meaning, collected from every list in the data
  let _mean = null;
  function meaning(code) {
    if (!_mean) {
      _mean = {};
      (A.codes || []).forEach((f) => f.items.forEach((i) => { _mean[i[0]] = i[1]; }));
      (A.machines || []).forEach((m) => m.nodes.forEach((n) => { if (n.label && n.sub && !_mean[n.label]) _mean[n.label] = n.sub; }));
      (A.graph.nodes || []).forEach((n) => (n.codes || []).forEach((c) => { if (!_mean[c[0]]) _mean[c[0]] = c[1]; }));
    }
    return _mean[code] || "";
  }
  function codeChip(code) { const m = meaning(code); return h("span", { class: "atl-codepair" }, chip(code, "atl-chip--code"), m ? h("em", null, m) : null); }
  function statusPill(code) { const m = meaning(code); return h("span", { class: "atl-status" }, m ? h("b", null, m) : null, h("code", null, code)); }
  const plainStage = (id) => (A.plain && A.plain.stages && A.plain.stages[id]) || {};

  let closePresentFn = null;
  function openKB(q) {
    if (closePresentFn) closePresentFn();
    const nav = document.querySelector('.nav-item[data-page="oucknowledge"]');
    if (!nav) { toast("All About OUC is not available in your menu", true); return; }
    nav.click();
    if (!q) return;
    setTimeout(() => {
      if (window.oucKb && window.oucKb.search) { window.oucKb.search(q); return; }   // RJ 2026-12-20 redesigned page
      const i = document.getElementById("ouckb-q") || document.getElementById("okb-q");
      if (i) { i.value = q; i.dispatchEvent(new Event("input", { bubbles: true })); }
    }, 300);
  }
  function kbLink(q, label) {
    return h("button", { class: "atl-link", type: "button", onclick: () => openKB(q), title: "Opens All About OUC and searches for it" }, label || "Open in All About OUC →");
  }
  function chip(text, cls, onclick) {
    return h("button", { class: "atl-chip " + (cls || ""), type: "button", onclick: onclick || (() => copyText(text)), title: "Click to copy" }, text);
  }

  // ---------------------------------------------------------------- count-up
  function fmtNum(n) {
    if (n >= 1e6 && n % 100000 === 0) { const m = n / 1e6; return "≈" + (Number.isInteger(m) ? m : m.toFixed(1)) + "M"; }
    return Math.round(n).toLocaleString("en-US");
  }
  function countUp(el, to, ms) {
    if (reduce) { el.textContent = fmtNum(to); return; }
    const t0 = performance.now();
    const step = (t) => {
      const p = Math.min(1, (t - t0) / ms);
      const e = 1 - Math.pow(1 - p, 3);
      el.textContent = fmtNum(to * e);
      if (p < 1) requestAnimationFrame(step); else el.textContent = fmtNum(to);
    };
    requestAnimationFrame(step);
  }

  // ---------------------------------------------------------------- graph renderer
  // cfg: nodes[{id,label,sub,col,row,kind,lane}], edges[{f,t,l,kind,tip}], nodeW,nodeH,colW,rowH,padX,padY, laneColor(node)->css, onSelect(node)
  function graph(cfg) {
    const nodeW = cfg.nodeW || 150, nodeH = cfg.nodeH || 52, colW = cfg.colW || 190, rowH = cfg.rowH || 90;
    const padX = cfg.padX == null ? 18 : cfg.padX, padY = cfg.padY == null ? 16 : cfg.padY;
    const byId = {};
    cfg.nodes.forEach((n) => { byId[n.id] = n; n._x = padX + n.col * colW; n._y = padY + n.row * rowH; });
    const maxX = Math.max(...cfg.nodes.map((n) => n._x)) + nodeW + padX;
    const maxY = Math.max(...cfg.nodes.map((n) => n._y)) + nodeH + padY;
    const svg = s("svg", { class: "atl-graph", viewBox: "0 0 " + maxX + " " + maxY, role: "img", "aria-label": cfg.aria || "diagram", preserveAspectRatio: "xMidYMid meet" });
    const gE = s("g", { class: "atl-edges" }), gN = s("g", { class: "atl-nodes" }), gL = s("g", { class: "atl-lbls" }), gT = s("g", { class: "atl-tok" });
    svg.append(gE, gN, gL, gT);

    const edgeEls = [];
    function anchor(a, b) {
      const ax = a._x + nodeW / 2, ay = a._y + nodeH / 2, bx = b._x + nodeW / 2, by = b._y + nodeH / 2;
      const dx = bx - ax, dy = by - ay;
      const vertical = Math.abs(dy) > Math.abs(dx) * 0.55;
      let x1, y1, x2, y2, d;
      if (vertical) {
        const sg = dy >= 0 ? 1 : -1;
        x1 = ax; y1 = ay + sg * nodeH / 2; x2 = bx; y2 = by - sg * nodeH / 2;
        const k = Math.max(24, Math.abs(y2 - y1) * 0.45) * sg;
        d = "M" + x1 + " " + y1 + " C" + x1 + " " + (y1 + k) + "," + x2 + " " + (y2 - k) + "," + x2 + " " + y2;
      } else {
        const sg = dx >= 0 ? 1 : -1;
        x1 = ax + sg * nodeW / 2; y1 = ay; x2 = bx - sg * nodeW / 2; y2 = by;
        const k = Math.max(24, Math.abs(x2 - x1) * 0.45) * sg;
        d = "M" + x1 + " " + y1 + " C" + (x1 + k) + " " + y1 + "," + (x2 - k) + " " + y2 + "," + x2 + " " + y2;
      }
      const sgn = vertical ? (dy >= 0 ? 1 : -1) : (dx >= 0 ? 1 : -1);
      const A5 = 7, B5 = 4.5;
      const ah = vertical ? (x2 + "," + y2 + " " + (x2 - B5) + "," + (y2 - sgn * A5) + " " + (x2 + B5) + "," + (y2 - sgn * A5))
                          : (x2 + "," + y2 + " " + (x2 - sgn * A5) + "," + (y2 - B5) + " " + (x2 - sgn * A5) + "," + (y2 + B5));
      return { d: d, ah: ah, mx: (x1 + x2) / 2, my: (y1 + y2) / 2, vertical: vertical, gap: Math.abs(x2 - x1) };
    }
    cfg.edges.forEach((e, i) => {
      const a = byId[e.f], b = byId[e.t];
      if (!a || !b) return;
      const g = anchor(a, b);
      const path = s("path", { d: g.d, class: "atl-edge" + (e.kind ? " atl-edge--" + e.kind : "") + (reduce ? "" : " atl-flow") });
      const lw = String(e.l || "").length * 6.5 + 14;
      const ly = (!g.vertical && g.gap < lw + 8) ? g.my + nodeH / 2 + 14 : g.my;
      const lbl = e.l ? s("g", { class: "atl-elabel" }, s("rect", { rx: "4", ry: "4" }), s("text", { x: g.mx, y: ly + 3, "text-anchor": "middle" }, e.l)) : null;
      const grp = s("g", { class: "atl-edgeg", "data-f": e.f, "data-t": e.t }, path, s("polygon", { class: "atl-ah", points: g.ah }));
      if (lbl) gL.append(lbl);
      if (e.tip) grp.append(s("title", null, e.tip));
      gE.append(grp);
      edgeEls.push({ e: e, grp: grp, path: path, lbl: lbl, mx: g.mx, my: ly });
    });
    const nodeEls = {};
    cfg.nodes.forEach((n) => {
      const col = cfg.laneColor ? cfg.laneColor(n) : lc(n.lane);
      const sub = esc(n.sub);
      const g = s("g", { class: "atl-n" + (n.kind ? " atl-n--" + n.kind : ""), transform: "translate(" + n._x + "," + n._y + ")", style: "--c:" + col, tabindex: "0", role: "button", "aria-label": n.label + (sub ? ", " + sub : "") });
      g.append(
        s("rect", { class: "atl-n-box", width: nodeW, height: nodeH, rx: "12", ry: "12" }),
        s("rect", { class: "atl-n-bar", width: "5", height: nodeH - 16, x: "0", y: "8", rx: "2.5" }),
        s("text", { class: "atl-n-t", x: "16", y: sub ? nodeH / 2 - 4 : nodeH / 2 + 4, style: "font-size:" + Math.max(10, Math.min(13, 13 * (nodeW - 26) / (String(n.label).length * 7.3))).toFixed(1) + "px" }, n.label),
        sub ? s("text", { class: "atl-n-s", x: "16", y: nodeH / 2 + 13 }, sub.length > 31 ? sub.slice(0, 30) + "…" : sub) : null,
        s("title", null, n.label + (sub ? " - " + sub : ""))
      );
      const pick = () => { api.select(n.id); if (cfg.onSelect) cfg.onSelect(n); };
      g.addEventListener("click", pick);
      g.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); pick(); } });
      g.addEventListener("mouseenter", () => api.focus(n.id, true));
      g.addEventListener("mouseleave", () => api.focus(null, true));
      gN.append(g);
      nodeEls[n.id] = g;
    });
    // label pills: width is estimated (getBBox returns 0 while the tab is hidden)
    edgeEls.forEach((x) => {
      if (!x.lbl) return;
      const w = String(x.e.l).length * 6.5 + 14;
      const r = x.lbl.querySelector("rect");
      r.setAttribute("x", x.mx - w / 2); r.setAttribute("y", x.my - 9); r.setAttribute("width", w); r.setAttribute("height", 18);
    });
    let selected = null;
    const api = {
      el: svg, byId: byId, nodeEls: nodeEls,
      focus(id, soft) {
        const id2 = id || selected;
        svg.classList.toggle("is-focus", !!id2);
        const near = new Set(id2 ? [id2] : []);
        edgeEls.forEach((x) => {
          const hot = !!id2 && (x.e.f === id2 || x.e.t === id2);
          x.grp.classList.toggle("is-hot", hot);
          if (x.lbl) x.lbl.classList.toggle("is-hot", hot);
          if (hot) { near.add(x.e.f); near.add(x.e.t); }
        });
        for (const k in nodeEls) nodeEls[k].classList.toggle("is-near", near.has(k));
        for (const k in nodeEls) nodeEls[k].classList.toggle("is-sel", k === selected);
      },
      select(id) { selected = id; api.focus(id); },
      visited(ids) {
        const set = new Set(ids || []);
        for (const k in nodeEls) nodeEls[k].classList.toggle("is-done", set.has(k));
        edgeEls.forEach((x) => x.grp.classList.toggle("is-done", set.has(x.e.f) && set.has(x.e.t)));
      },
      hotEdge(f, t) {
        edgeEls.forEach((x) => { const on = !!f && x.e.f === f && x.e.t === t; x.grp.classList.toggle("is-hot", on); if (x.lbl) x.lbl.classList.toggle("is-hot", on); });
      },
      current(id) { for (const k in nodeEls) nodeEls[k].classList.toggle("is-cur", k === id); },
      reveal(ids) {
        if (!ids) { svg.classList.remove("is-reveal"); for (const k in nodeEls) nodeEls[k].classList.remove("is-hidden"); edgeEls.forEach((x) => { x.grp.classList.remove("is-hidden"); if (x.lbl) x.lbl.classList.remove("is-hidden"); }); return; }
        svg.classList.add("is-reveal");
        const set = new Set(ids);
        for (const k in nodeEls) nodeEls[k].classList.toggle("is-hidden", !set.has(k));
        edgeEls.forEach((x) => { const hid = !(set.has(x.e.f) && set.has(x.e.t)); x.grp.classList.toggle("is-hidden", hid); if (x.lbl) x.lbl.classList.toggle("is-hidden", hid); });
      },
      token(f, t, ms) {
        gT.textContent = "";
        const x = edgeEls.find((q) => q.e.f === f && q.e.t === t);
        const dot = s("circle", { class: "atl-token", r: "6" });
        gT.append(dot);
        const a = byId[f], b = byId[t];
        if (!a || !b) return;
        if (reduce) { const p = x ? x.path.getPointAtLength(x.path.getTotalLength()) : { x: b._x + nodeW / 2, y: b._y + nodeH / 2 }; dot.setAttribute("cx", p.x); dot.setAttribute("cy", p.y); return; }
        const len = x ? x.path.getTotalLength() : 0;
        const t0 = performance.now(), dur = ms || 900;
        const step = (now) => {
          if (!dot.isConnected) return;
          const p = Math.min(1, (now - t0) / dur), e = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
          let pt;
          if (x) pt = x.path.getPointAtLength(len * e);
          else pt = { x: (a._x + (b._x - a._x) * e) + nodeW / 2, y: (a._y + (b._y - a._y) * e) + nodeH / 2 };
          dot.setAttribute("cx", pt.x); dot.setAttribute("cy", pt.y);
          if (p < 1) requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      },
      clearToken() { gT.textContent = ""; },
    };
    return api;
  }

  // ---------------------------------------------------------------- shared views
  function legend(items) {
    return h("div", { class: "atl-legend" }, items.map((i) => h("span", { class: "atl-leg" }, h("i", { style: "background:" + i[1] + (i[2] ? ";border-radius:50%" : "") }), i[0])));
  }
  function laneLegend() {
    return h("div", { class: "atl-legend" }, Object.keys(A.lanes).map((k) => h("span", { class: "atl-leg" }, h("i", { style: "background:" + lc(k) }), lname(k))));
  }

  // process flow stepper. opts.present = true for the slide show (no controls, no technical block).
  function flowView(flow, opts) {
    opts = opts || {};
    const pf = (A.plain && A.plain.flows && A.plain.flows[flow.id]) || {};
    const ps = (i) => (pf.steps && pf.steps[i]) || {};
    let cur = 0, timer = null;
    const list = h("ol", { class: "atl-steps" });
    const detail = h("div", { class: "atl-step-detail" });
    const items = flow.steps.map((st, i) => {
      const p = ps(i);
      const li = h("li", { class: "atl-step", onclick: () => { stop(); go(i); } },
        h("span", { class: "atl-step-dot" }, String(i + 1)),
        h("span", { class: "atl-step-txt" }, h("b", null, p.t || st.t), h("small", null, p.short || st.who || "")));
      list.append(li);
      return li;
    });
    const playBtn = opts.present ? null : h("button", { class: "atl-btn", type: "button", onclick: () => (timer ? stop() : play()) }, "\u25B6 Play");
    function stop() { if (timer) { clearInterval(timer); timer = null; } if (playBtn) playBtn.textContent = "\u25B6 Play"; }
    function play() {
      if (timer) return;
      if (cur >= flow.steps.length - 1) go(0);
      if (playBtn) playBtn.textContent = "\u275A\u275A Pause";
      timer = setInterval(() => { if (cur >= flow.steps.length - 1) { stop(); return; } go(cur + 1); }, reduce ? 4500 : 3600);
    }
    function go(i) {
      cur = Math.max(0, Math.min(flow.steps.length - 1, i));
      items.forEach((li, k) => { li.classList.toggle("is-on", k === cur); li.classList.toggle("is-done", k < cur); });
      list.style.setProperty("--p", flow.steps.length > 1 ? (cur / (flow.steps.length - 1)) : 0);
      const st = flow.steps[cur], p = ps(cur);
      detail.textContent = "";
      detail.style.setProperty("--c", lc(flow.lane));
      detail.classList.remove("atl-pop"); void detail.offsetWidth; detail.classList.add("atl-pop");
      const hood = (!opts.present && ((st.who) || (st.tb && st.tb.length) || (st.st && st.st.length)))
        ? h("details", { class: "atl-tech" }, h("summary", null, "Under the hood"),
            st.who ? h("div", { class: "atl-who" }, h("span", null, "Done by"), h("code", null, st.who)) : null,
            st.tb && st.tb.length ? h("div", { class: "atl-row" }, h("span", { class: "atl-rl" }, "Tables"), st.tb.map((t) => chip(t, "atl-chip--tbl"))) : null,
            st.st && st.st.length ? h("div", { class: "atl-row" }, h("span", { class: "atl-rl" }, "Codes"), st.st.map((t) => codeChip(t))) : null)
        : null;
      add(detail, [
        h("div", { class: "atl-sd-k" }, "Step " + (cur + 1) + " of " + flow.steps.length),
        h("h3", null, p.t || st.t),
        h("p", { class: "atl-say" }, p.say || st.d),
        st.from ? h("div", { class: "atl-trans" }, statusPill(st.from), h("span", { class: "atl-arrow" }, "\u2192"), statusPill(st.to)) : null,
        p.why ? h("div", { class: "atl-why" }, h("b", null, "Why it matters"), h("p", null, p.why)) : null,
        p.look ? h("div", { class: "atl-lookin" }, h("b", null, "Where to look"), h("p", null, p.look)) : null,
        st.alt ? h("div", { class: "atl-alt" }, h("b", null, "\u2937 " + st.alt.t), h("p", null, st.alt.d)) : null,
        (!p.say && st.warn) ? h("div", { class: "atl-warn" }, h("b", null, "Watch out"), h("p", null, st.warn)) : null,
        hood,
        opts.present ? null : h("div", { class: "atl-nav2" },
          h("button", { class: "atl-btn atl-btn--ghost", type: "button", disabled: cur === 0 ? "" : null, onclick: () => { stop(); go(cur - 1); } }, "\u2190 Back"),
          h("button", { class: "atl-btn atl-btn--ghost", type: "button", disabled: cur === flow.steps.length - 1 ? "" : null, onclick: () => { stop(); go(cur + 1); } }, "Next \u2192")),
      ]);
    }
    const head = opts.present ? null : h("div", { class: "atl-flow-head" },
      h("div", null, h("p", { class: "atl-intro" }, pf.intro || flow.intro), h("div", { class: "atl-meta" }, h("span", { class: "atl-lane", style: "--c:" + lc(flow.lane) }, lname(flow.lane)), flow.tag ? h("code", null, flow.tag) : null, kbLink(flow.q, "Open in All About OUC \u2192"))),
      playBtn);
    const body = h("div", { class: "atl-flow-body" }, list, detail);
    const root = h("div", { class: "atl-flow", style: "--c:" + lc(flow.lane) }, head, body);
    if (!opts.present && flow.extra) {
      root.append(h("div", { class: "atl-extra" }, h("h4", null, flow.extra.title),
        h("div", { class: "atl-extra-grid" }, flow.extra.rows.map((r) => h("div", { class: "atl-extra-row" }, h("b", null, r[0]), h("span", null, r[1]), h("em", null, r[2]))))));
    }
    go(0);
    return { el: root, go: go, play: play, stop: stop, get cur() { return cur; }, get n() { return flow.steps.length; } };
  }

  // state machine view
  function machineView(m, opts) {
    opts = opts || {};
    let idx = -1, timer = null;
    const swap = (n) => (n.sub && /\d/.test(n.label) && !/\s/.test(n.label) && n.label.length >= 8) ? Object.assign({}, n, { label: n.sub, sub: n.label }) : n;
    const g = graph({ nodes: m.nodes.map((n) => Object.assign({}, swap(n), { lane: m.lane })), edges: m.edges, nodeW: 170, nodeH: 52, colW: 204, rowH: 92, laneColor: (n) => (n.kind === "warn" ? "#f59e0b" : n.kind === "end" ? "#34d399" : n.kind === "start" ? "#6d7cff" : lc(m.lane)), aria: m.title });
    const status = h("div", { class: "atl-mstatus" }, "Press Play to follow the usual road.");
    const playBtn = opts.present ? null : h("button", { class: "atl-btn", type: "button", onclick: () => (timer ? stop() : play()) }, "▶ Play");
    function stop() { if (timer) { clearInterval(timer); timer = null; } if (playBtn) playBtn.textContent = "▶ Play"; }
    function go(i) {
      idx = Math.max(-1, Math.min(m.play.length - 1, i));
      if (idx < 0) { g.visited([]); g.current(null); g.hotEdge(null); g.clearToken(); status.textContent = "Press Play to follow the usual road."; return; }
      g.visited(m.play.slice(0, idx + 1)); g.current(m.play[idx]);
      if (idx > 0) { g.token(m.play[idx - 1], m.play[idx], 900); g.hotEdge(m.play[idx - 1], m.play[idx]); } else { g.clearToken(); g.hotEdge(null); }
      const n = g.byId[m.play[idx]], e = idx > 0 ? m.edges.find((x) => x.f === m.play[idx - 1] && x.t === m.play[idx]) : null;
      status.textContent = (n.label || "") + (n.sub ? " - " + n.sub : "") + (e && e.l ? "   (" + e.l + ")" : "");
    }
    function play() {
      if (timer) return;
      if (idx >= m.play.length - 1) go(-1);
      if (playBtn) playBtn.textContent = "❚❚ Pause";
      go(idx + 1);
      timer = setInterval(() => { if (idx >= m.play.length - 1) { stop(); return; } go(idx + 1); }, reduce ? 3500 : 1500);
    }
    const root = h("div", { class: "atl-machine", style: "--c:" + lc(m.lane) },
      opts.present ? null : h("div", { class: "atl-flow-head" }, h("div", null, h("p", { class: "atl-intro" }, m.intro), h("div", { class: "atl-meta" }, h("span", { class: "atl-lane", style: "--c:" + lc(m.lane) }, lname(m.lane)), h("code", null, m.col), kbLink(m.q))), playBtn),
      h("div", { class: "atl-graph-wrap" }, g.el),
      status,
      legend([["start", "#6d7cff"], ["end", "#34d399"], ["caution", "#f59e0b"], ["normal", lc(m.lane)]]),
      m.id === "debt" ? h("div", { class: "atl-warn" }, h("b", null, "Inferred"), h("p", null, "The meanings come from Java names. The real transitions are rows in GCSM_TRANSITION that no note has read. Treat every arrow as a likely path.")) : null);
    return { el: root, go: go, play: play, stop: stop, g: g, get n() { return m.play.length; } };
  }

  // ---------------------------------------------------------------- tabs
  function tabOverview(ctx) {
    const root = h("div", { class: "atl-tab" });
    // hero
    const hero = h("section", { class: "atl-hero" },
      h("div", { class: "atl-orbs" }, h("i"), h("i"), h("i")),
      h("div", { class: "atl-hero-in" },
        h("span", { class: "atl-kicker" }, "OUC ATLAS · learned from the code, " + A.asOf),
        h("h2", null, "From a customer to a collected bill"),
        h("p", null, "Ten stages in one account's life: what happens, why it matters, and where to look when something is stuck. Click, play, or present it."),
        h("div", { class: "atl-cta" },
          h("button", { class: "atl-btn atl-btn--hero", type: "button", onclick: () => ctx.present() }, "▶ Start presentation"),
          h("button", { class: "atl-btn atl-btn--glass", type: "button", onclick: () => ctx.go("entity") }, "Explore the map"),
          h("button", { class: "atl-btn atl-btn--glass", type: "button", onclick: () => ctx.go("flows") }, "Follow a process")),
        h("div", { class: "atl-honest" }, "Code-derived, not database-verified. Counts are from the PRE snapshot.")));
    // numbers
    const tiles = h("div", { class: "atl-tiles" }, A.numbers.map((n, i) => h("div", { class: "atl-tile", style: "--c:" + lc(n.lane) + ";--d:" + (i * 70) + "ms" },
      h("b", { class: "atl-num", "data-n": n.n }, "0"), h("span", null, n.label), h("code", null, n.tbl))));
    const ideas = (A.plain && A.plain.readFirst) || [];
    root.append(hero,
      ideas.length ? h("section", { class: "atl-read" }, h("h3", { class: "atl-h" }, "Read this first: five ideas"), h("div", { class: "atl-ideas" }, ideas.map((x, i) => h("div", { class: "atl-idea", style: "--d:" + (i * 80) + "ms" }, h("span", { class: "atl-idea-n" }, x.n), h("b", null, x.h), h("p", null, x.p))))) : null,
      h("h3", { class: "atl-h" }, "The scale of it"), tiles);
    // journey
    const jWrap = h("section", { class: "atl-journey" });
    const jRow = h("div", { class: "atl-jrow" });
    const jDetail = h("div", { class: "atl-jdetail" });
    let jIdx = 0, jTimer = null, jUser = false;
    const stageEls = A.journey.map((st, i) => {
      const el = h("button", { class: "atl-stage", type: "button", style: "--c:" + lc(st.lane) + ";--d:" + (i * 60) + "ms", onclick: () => { jUser = true; stopJ(); showJ(i); } },
        h("span", { class: "atl-stage-n" }, String(i + 1)), h("b", null, st.title), h("small", null, lname(st.lane)));
      jRow.append(el);
      return el;
    });
    function showJ(i) {
      jIdx = i;
      stageEls.forEach((e, k) => { e.classList.toggle("is-on", k === i); e.classList.toggle("is-done", k < i); });
      jRow.style.setProperty("--p", A.journey.length > 1 ? i / (A.journey.length - 1) : 0);
      const st = A.journey[i];
      jDetail.textContent = "";
      jDetail.style.setProperty("--c", lc(st.lane));
      jDetail.classList.remove("atl-pop"); void jDetail.offsetWidth; jDetail.classList.add("atl-pop");
      const pl = plainStage(st.id);
      add(jDetail, [
        h("div", { class: "atl-jd-l" },
          h("div", { class: "atl-sd-k" }, "Stage " + (i + 1) + " of " + A.journey.length + " \u00B7 " + lname(st.lane)),
          h("h3", null, st.title), h("p", { class: "atl-say" }, pl.story || st.short),
          pl.forYou ? h("div", { class: "atl-why" }, h("b", null, "What to remember"), h("p", null, pl.forYou)) : null,
          pl.look ? h("div", { class: "atl-lookin" }, h("b", null, "Where to look"), h("p", null, pl.look)) : null,
          kbLink(st.q, "Open in All About OUC \u2192")),
        h("div", { class: "atl-jd-r" }, h("div", { class: "atl-sd-k" }, "Under the hood"),
          h("ul", { class: "atl-hood-list" }, st.tables.map((t) => h("li", null, chip(t[0], "atl-chip--tbl"), h("em", null, t[1])))),
          st.codes.length ? h("div", { class: "atl-row" }, st.codes.map((c) => h("span", { class: "atl-codepair" }, chip(c[0], "atl-chip--code"), h("em", null, c[1])))) : null,
          st.batches.length ? h("ul", { class: "atl-hood-list" }, st.batches.map((b2) => h("li", null, chip(b2[0], "atl-chip--code"), h("em", null, b2[1])))) : null,
          st.watch ? h("div", { class: "atl-warn" }, h("b", null, "Good to know"), h("p", null, st.watch)) : null),
      ]);
    }
    function stopJ() { if (jTimer) { clearInterval(jTimer); jTimer = null; } }
    function startJ() {
      stopJ();
      if (reduce || jUser) return;
      jTimer = setInterval(() => { if (!root.isConnected || !root.offsetParent) return; showJ((jIdx + 1) % A.journey.length); }, 4200);
    }
    jWrap.append(h("h3", { class: "atl-h" }, "The journey of one account"), h("p", { class: "atl-sub" }, "Click a stage, or let it run. It stops when you take over."), laneLegend(), jRow, jDetail);
    jWrap.addEventListener("mouseenter", stopJ); jWrap.addEventListener("mouseleave", startJ);
    root.append(jWrap);
    showJ(0);
    // explore grid
    const cards = [
      ["entity", "🗺️", "Entity map", "How the tables hang together, with the join keys."],
      ["flows", "⚙️", "Process flows", "Step by step: move-in, billing, payment, rebilling, dunning."],
      ["machines", "🔀", "State machines", "Every status family as a diagram you can play."],
      ["codes", "🔎", "Code explorer", "Search any status or type code and copy it."],
      ["traps", "⚠️", "Traps and facts", "What looks one way and is another."],
      ["batches", "⏱️", "Batches", "Who runs what, by area."],
    ];
    root.append(h("h3", { class: "atl-h" }, "Dive in"), h("div", { class: "atl-cards" }, cards.map((c, i) => h("button", { class: "atl-card", type: "button", style: "--d:" + (i * 60) + "ms", onclick: () => ctx.go(c[0]) }, h("span", { class: "atl-card-i" }, c[1]), h("b", null, c[2]), h("small", null, c[3])))));
    return {
      el: root,
      onShow() {
        root.querySelectorAll(".atl-num").forEach((el, i) => setTimeout(() => countUp(el, Number(el.getAttribute("data-n")), 1700), reduce ? 0 : i * 80));
        jUser = false; startJ();
      },
      onHide() { stopJ(); },
    };
  }

  function usedIn(n) {
    const names = (n.tables || []).map((t) => t[0]);
    const fl = A.flows.filter((f) => f.steps.some((st) => (st.tb || []).some((t) => names.includes(t))));
    if (!fl.length) return null;
    return h("div", { class: "atl-row" }, h("span", { class: "atl-rl" }, "Used in workflows"), fl.map((f) => h("button", { class: "atl-chipbtn", type: "button", onclick: () => { const b = document.querySelector('.atl-tabbtn[data-tab="flows"]'); if (b) b.click(); tabViews.flows.open(f.id); } }, f.title)));
  }

  function tabEntity(ctx) {
    const root = h("div", { class: "atl-tab" });
    const panel = h("aside", { class: "atl-panel" });
    function showNode(n) {
      panel.textContent = "";
      panel.style.setProperty("--c", lc(n.lane));
      panel.classList.remove("atl-pop"); void panel.offsetWidth; panel.classList.add("atl-pop");
      const edgesOut = A.graph.edges.filter((e) => e.f === n.id || e.t === n.id);
      const pe = (A.plain && A.plain.entities && A.plain.entities[n.id]) || {};
      add(panel, [
        h("div", { class: "atl-sd-k" }, lname(n.lane)),
        h("h3", null, n.label),
        pe.what ? h("p", { class: "atl-say" }, pe.what) : null,
        pe.ask ? h("div", { class: "atl-lookin" }, h("b", null, "When you look here"), h("p", null, pe.ask)) : null,
        n.notes && n.notes.length ? h("ul", { class: "atl-notes" }, n.notes.map((t) => h("li", null, t))) : null,
        edgesOut.length ? h("div", { class: "atl-row" }, h("span", { class: "atl-rl" }, "Joins"), edgesOut.map((e) => {
          const o = e.f === n.id ? e.t : e.f, on = A.graph.nodes.find((x) => x.id === o);
          return h("span", { class: "atl-join", title: e.tip || "" }, h("b", null, (on ? on.label : o)), h("code", null, e.l));
        })) : null,
        usedIn(n),
        h("details", { class: "atl-tech" }, h("summary", null, "Tables, columns and codes"),
          h("div", { class: "atl-tbls" }, (n.tables || []).map((t) => h("div", { class: "atl-tbl" },
            h("div", { class: "atl-tbl-h" }, chip(t[0], "atl-chip--tbl"), t[1] ? h("span", { class: "atl-rows" }, t[1] + " rows") : null),
            t[2] ? h("p", { class: "atl-cols" }, t[2]) : null))),
          n.codes && n.codes.length ? h("div", { class: "atl-row" }, h("span", { class: "atl-rl" }, "Codes"), n.codes.map((c) => h("span", { class: "atl-codepair" }, chip(c[0], "atl-chip--code"), h("em", null, c[1])))) : null),
        kbLink(n.q, "Open in All About OUC \u2192"),
      ]);
    }
    const g = graph({ nodes: A.graph.nodes, edges: A.graph.edges, nodeW: 178, nodeH: 54, colW: 216, rowH: 88, onSelect: showNode, aria: "Entity map" });
    root.append(
      h("div", { class: "atl-tab-head" }, h("h2", null, "Entity map"), h("p", null, "Hover a table to light up what it joins. Click it for what it is, when to look at it, and its columns. Dashed lines are weak links.")),
      laneLegend(),
      h("div", { class: "atl-stack" }, h("div", { class: "atl-graph-wrap" }, g.el), panel));
    showNode(A.graph.nodes.find((n) => n.id === "cs"));
    g.select("cs");
    return { el: root, open(id) { const n = A.graph.nodes.find((x) => x.id === id); if (n) { g.select(id); showNode(n); } } };
  }

  function tabFlows(ctx) {
    const root = h("div", { class: "atl-tab" });
    const pick = h("div", { class: "atl-pills" });
    const holder = h("div", { class: "atl-holder" });
    let view = null, curId = null;
    function show(id) {
      if (view) view.stop();
      curId = id;
      const f = A.flows.find((x) => x.id === id);
      pick.querySelectorAll(".atl-pill").forEach((p) => p.classList.toggle("is-on", p.getAttribute("data-id") === id));
      holder.textContent = "";
      view = flowView(f);
      holder.append(view.el);
    }
    A.flows.forEach((f) => pick.append(h("button", { class: "atl-pill", type: "button", "data-id": f.id, style: "--c:" + lc(f.lane), onclick: () => show(f.id) }, f.title)));
    root.append(h("div", { class: "atl-tab-head" }, h("h2", null, "Process flows"), h("p", null, "Each flow tells one story step by step: what happens, why it matters, and where to look. Open \u201CUnder the hood\u201D for the tables, codes and programs.")), pick, holder);
    show(A.flows[0].id);
    return { el: root, onHide() { if (view) view.stop(); }, open(id) { if (A.flows.some((f) => f.id === id)) show(id); } };
  }

  // ---------------------------------------------------------------- workflow map (workflows x tables)
  const WM_POS = { movein: [0, 0], addservice: [0, 1], dd: [0, 2], meter: [1, 0], hierarchy: [1, 1], fare: [1, 2], estimate: [2, 0], reading2bill: [2, 1], price: [2, 2], prepaid: [3, 0], otc: [3, 1], issuance: [3, 2], payment: [4, 0], rebill: [4, 1], dunning: [5, 1] };
  const WM_STAGE = ["1 Set up", "2 Meters and rules", "3 Usage and price", "4 Bill", "5 Pay and fix", "6 Chase"];
  const WM_EDGES = [["movein", "meter", "needs a meter"], ["movein", "fare", "gets a tariff"], ["addservice", "fare", "gets a tariff"], ["meter", "reading2bill", "readings"], ["hierarchy", "reading2bill", "child usage"], ["estimate", "reading2bill", "missing value"], ["fare", "price", "price rule"], ["price", "issuance", "priced lines"], ["reading2bill", "issuance", "bill ready"], ["otc", "issuance", "extra charge"], ["issuance", "payment", "notice paid"], ["dd", "payment", "auto-collect"], ["issuance", "rebill", "wrong bill"], ["rebill", "payment", "new notice"], ["payment", "dunning", "unpaid"]];
  function flowTouch(f) {
    const byTable = {}; A.graph.nodes.forEach((n) => (n.tables || []).forEach((t) => { byTable[t[0]] = n.id; }));
    const hit = {}, other = {};
    f.steps.forEach((st, i) => (st.tb || []).forEach((t) => { const id = byTable[t]; if (id) (hit[id] = hit[id] || []).push(i); else (other[t] = other[t] || []).push(i); }));
    return { hit: hit, other: other };
  }
  function tabWorkmap(ctx) {
    const root = h("div", { class: "atl-tab" });
    const touch = {}; A.flows.forEach((f) => { touch[f.id] = flowTouch(f); });
    const panel = h("aside", { class: "atl-panel atl-mpanel" });
    const mpanel = h("aside", { class: "atl-panel atl-mpanel" });
    const ptxt = (f) => (A.plain && A.plain.flows && A.plain.flows[f.id] && A.plain.flows[f.id].intro) || f.intro;
    const nlabel = (id) => (A.graph.nodes.find((n) => n.id === id) || {}).label || id;
    function openFlow(id) { ctx.go("flows"); tabViews.flows.open(id); }
    let g = null;
    function showFlow(f) {
      panel.textContent = ""; panel.style.setProperty("--c", lc(f.lane));
      panel.classList.remove("atl-pop"); void panel.offsetWidth; panel.classList.add("atl-pop");
      const t = touch[f.id], ids = Object.keys(t.hit), oth = Object.keys(t.other);
      const prev = WM_EDGES.filter((e) => e[1] === f.id).map((e) => e[0]), next = WM_EDGES.filter((e) => e[0] === f.id).map((e) => e[1]);
      const fl = (id) => A.flows.find((x) => x.id === id);
      const link = (id) => h("button", { class: "atl-chipbtn", type: "button", onclick: () => { g.select(id); showFlow(fl(id)); } }, fl(id).title);
      add(panel, [
        h("div", { class: "atl-sd-k" }, lname(f.lane) + " · " + WM_STAGE[WM_POS[f.id][0]]),
        h("h3", null, f.title),
        h("p", { class: "atl-say" }, ptxt(f)),
        h("div", { class: "atl-row" }, h("span", { class: "atl-rl" }, "Comes after"), prev.length ? prev.map(link) : h("em", null, "this is a starting point")),
        h("div", { class: "atl-row" }, h("span", { class: "atl-rl" }, "Leads to"), next.length ? next.map(link) : h("em", null, "end of the line")),
        h("div", { class: "atl-row" }, h("span", { class: "atl-rl" }, "Main tables"), ids.length ? ids.map((id) => h("button", { class: "atl-chipbtn", type: "button", onclick: () => { ctx.go("entity"); tabViews.entity.open(id); } }, nlabel(id))) : h("em", null, "none on the entity map")),
        oth.length ? h("div", { class: "atl-row" }, h("span", { class: "atl-rl" }, "Other tables"), oth.map((x) => chip(x, "atl-chip--tbl"))) : null,
        h("button", { class: "atl-btn", type: "button", onclick: () => openFlow(f.id) }, "Open the full story (" + f.steps.length + " steps) →"),
      ]);
    }
    const nodes = A.flows.map((f) => ({ id: f.id, label: f.title, sub: WM_STAGE[WM_POS[f.id][0]], col: WM_POS[f.id][0], row: WM_POS[f.id][1], lane: f.lane }));
    const edges = WM_EDGES.map((e) => ({ f: e[0], t: e[1], l: e[2] }));
    g = graph({ nodes: nodes, edges: edges, nodeW: 168, nodeH: 54, colW: 212, rowH: 100, aria: "Workflow map", onSelect: (n) => showFlow(A.flows.find((x) => x.id === n.id)) });

    const cols = A.graph.nodes;
    const head = h("tr", null, h("th", { class: "atl-mx-corner" }, "Workflow"), cols.map((n) => h("th", { class: "atl-mx-col", style: "--c:" + lc(n.lane) }, h("button", { type: "button", title: "Open " + n.label, onclick: () => { ctx.go("entity"); tabViews.entity.open(n.id); } }, n.label))), h("th", { class: "atl-mx-col atl-mx-oth" }, h("button", { type: "button", style: "border-right-color:transparent" }, "Other tables")));
    const rows = [];
    function showCell(f, n) {
      mpanel.textContent = ""; mpanel.style.setProperty("--c", lc(f.lane));
      mpanel.classList.remove("atl-pop"); void mpanel.offsetWidth; mpanel.classList.add("atl-pop");
      const t = touch[f.id];
      if (n) {
        add(mpanel, [h("div", { class: "atl-sd-k" }, f.title + " → " + n.label), h("h3", null, "Steps that touch " + n.label),
          h("ol", { class: "atl-notes" }, t.hit[n.id].map((i) => h("li", null, h("b", null, f.steps[i].t), f.steps[i].d ? " — " + f.steps[i].d : ""))),
          h("button", { class: "atl-btn", type: "button", onclick: () => openFlow(f.id) }, "Open this workflow →")]);
      } else {
        add(mpanel, [h("div", { class: "atl-sd-k" }, f.title), h("h3", null, "Other tables in this workflow"), h("p", { class: "atl-say" }, "These are not on the entity map. The number in brackets is the step."),
          h("div", { class: "atl-row" }, Object.keys(t.other).map((x) => h("span", { class: "atl-codepair" }, chip(x, "atl-chip--tbl"), h("em", null, "[" + t.other[x].map((i) => i + 1).join(", ") + "]")))),
          h("button", { class: "atl-btn", type: "button", onclick: () => openFlow(f.id) }, "Open this workflow →")]);
      }
    }
    Object.keys(A.lanes).forEach((ln) => {
      const fl = A.flows.filter((f) => f.lane === ln); if (!fl.length) return;
      rows.push(h("tr", { class: "atl-mx-lane" }, h("td", { colspan: cols.length + 2, style: "--c:" + lc(ln) }, lname(ln))));
      fl.forEach((f) => {
        const t = touch[f.id], nOth = Object.keys(t.other).length;
        rows.push(h("tr", null, h("th", { class: "atl-mx-row", style: "--c:" + lc(f.lane) }, h("button", { type: "button", onclick: () => openFlow(f.id) }, f.title)),
          cols.map((n) => t.hit[n.id] ? h("td", { class: "atl-mx-on", style: "--c:" + lc(f.lane) }, h("button", { type: "button", title: f.title + " uses " + n.label, onclick: () => showCell(f, n) }, String(t.hit[n.id].length))) : h("td", null)),
          h("td", { class: "atl-mx-on atl-mx-oth", style: "--c:" + lc(f.lane) }, nOth ? h("button", { type: "button", title: Object.keys(t.other).join(", "), onclick: () => showCell(f, null) }, String(nOth)) : null)));
      });
    });
    mpanel.append(h("p", { class: "atl-say" }, "Click a number in the grid to see which steps of that workflow touch that table."));

    root.append(
      h("div", { class: "atl-tab-head" }, h("h2", null, "Workflow map"), h("p", null, "Top: how the 15 workflows hand over to each other, left to right. Click one to see where it sits. Bottom: which tables each workflow touches. This is our reading of the code, not a database check.")),
      laneLegend(),
      h("h3", { class: "atl-sec" }, "1 · The workflows, in order"),
      h("div", { class: "atl-stack" }, h("div", { class: "atl-graph-wrap" }, g.el), panel),
      h("h3", { class: "atl-sec" }, "2 · Which workflow touches which table"),
      h("div", { class: "atl-mx-wrap" }, h("table", { class: "atl-mx" }, h("thead", null, head), h("tbody", null, rows))),
      mpanel);
    const first = A.flows.find((f) => f.id === "reading2bill");
    showFlow(first); g.select(first.id);
    return { el: root, open(id) { const f = A.flows.find((x) => x.id === id); if (f) { g.select(id); showFlow(f); } } };
  }

  function tabMachines(ctx) {
    const root = h("div", { class: "atl-tab" });
    const pick = h("div", { class: "atl-pills" });
    const holder = h("div", { class: "atl-holder" });
    let view = null;
    function show(id) {
      if (view) view.stop();
      const m = A.machines.find((x) => x.id === id);
      pick.querySelectorAll(".atl-pill").forEach((p) => p.classList.toggle("is-on", p.getAttribute("data-id") === id));
      holder.textContent = "";
      view = machineView(m);
      holder.append(view.el);
    }
    A.machines.forEach((m) => pick.append(h("button", { class: "atl-pill", type: "button", "data-id": m.id, style: "--c:" + lc(m.lane), onclick: () => show(m.id) }, m.title)));
    root.append(h("div", { class: "atl-tab-head" }, h("h2", null, "State machines"), h("p", null, "How each thing moves from state to state. The plain meaning is in bold, the code underneath. The solid road is the usual one; dashed lines are side roads. Press Play to walk it.")), pick, holder);
    show(A.machines[0].id);
    return { el: root, onHide() { if (view) view.stop(); }, open(id) { if (A.machines.some((m) => m.id === id)) show(id); } };
  }

  function tabTrouble(ctx) {
    const root = h("div", { class: "atl-tab" });
    const T = (A.plain && A.plain.trouble) || [];
    const q = h("input", { class: "atl-search text-input", type: "search", placeholder: "Describe what you see: bill not issued, reading stuck, payment...", "aria-label": "Search problems" });
    const out = h("div", { class: "atl-trouble" });
    function draw() {
      const t = lower(q.value.trim()); out.textContent = "";
      let n = 0;
      T.forEach((x, idx) => {
        const hay = lower([x.sym, x.see, x.where].concat(x.causes.map((c) => c.join(" "))).join(" "));
        if (t && !hay.includes(t)) return;
        n++;
        out.append(h("details", { class: "atl-tr", open: (t || idx === 0) ? "" : null },
          h("summary", null, h("b", null, x.sym), h("span", { class: "atl-tr-w" }, x.where)),
          h("div", { class: "atl-tr-b" },
            h("p", { class: "atl-tr-see" }, h("span", null, "What you see"), x.see),
            h("ol", { class: "atl-tr-list" }, x.causes.map((c) => h("li", null, h("b", null, c[0]), h("span", null, c[1])))),
            h("div", { class: "atl-meta" }, h("span", { class: "atl-lane", style: "--c:#f59e0b" }, "Look in: " + x.where), kbLink(x.q, "Open in All About OUC \u2192")))));
      });
      if (!n) out.append(h("div", { class: "atl-empty" }, "No match. Try another word."));
    }
    q.addEventListener("input", draw);
    root.append(h("div", { class: "atl-tab-head" }, h("h2", null, "Troubleshoot"), h("p", null, "Start from what you see. Each problem lists the usual causes in the order worth checking. These come from the code, so confirm them against the data before acting.")), q, out);
    draw();
    return { el: root, search(v) { q.value = v; q.dispatchEvent(new Event("input")); } };
  }

  function tabCodes(ctx) {
    const root = h("div", { class: "atl-tab" });
    const q = h("input", { class: "atl-search text-input", type: "search", placeholder: "Search a code or a meaning: 5000STSRED, overdue, prepaid...", "aria-label": "Search codes" });
    const chips = h("div", { class: "atl-pills" });
    const out = h("div", { class: "atl-codes" });
    const count = h("div", { class: "atl-count" });
    let lane = "";
    ["", "com", "tech", "bill", "pay", "debt"].forEach((k) => chips.append(h("button", { class: "atl-pill" + (k === "" ? " is-on" : ""), type: "button", "data-lane": k, style: "--c:" + (k ? lc(k) : "#8b95b5"), onclick: () => { lane = k; chips.querySelectorAll(".atl-pill").forEach((p) => p.classList.toggle("is-on", p.getAttribute("data-lane") === k)); draw(); } }, k ? lname(k) : "All")));
    function draw() {
      const t = lower(q.value.trim());
      out.textContent = ""; let shown = 0, fam = 0;
      A.codes.forEach((f) => {
        if (lane && f.lane !== lane) return;
        const famHit = !t || lower(f.f).includes(t) || lower(f.k).includes(t);
        const items = f.items.filter((it) => famHit || lower(it[0]).includes(t) || lower(it[1]).includes(t));
        if (!items.length) return;
        fam++; shown += items.length;
        out.append(h("section", { class: "atl-fam", style: "--c:" + lc(f.lane) },
          h("header", null, h("b", null, f.f), h("code", null, f.k)),
          h("div", { class: "atl-fam-b" }, items.map((it) => h("button", { class: "atl-code", type: "button", title: "Click to copy " + it[0], onclick: () => copyText(it[0]) }, h("code", null, it[0]), h("span", null, it[1]))))));
      });
      count.textContent = shown + " codes in " + fam + " families" + (t ? " matching “" + q.value.trim() + "”" : "");
      if (!shown) out.append(h("div", { class: "atl-empty" }, "No code matches. ", t ? kbLink(q.value.trim(), "Search All About OUC for it →") : null));
    }
    q.addEventListener("input", draw);
    root.append(h("div", { class: "atl-tab-head" }, h("h2", null, "Code explorer"), h("p", null, "Status and type codes found in the code. Meanings come from Java constant names, so confirm important ones with Verify against DB in All About OUC.")), q, chips, count, out);
    draw();
    return { el: root, search(v) { q.value = v; q.dispatchEvent(new Event("input")); } };
  }

  function tabTraps(ctx) {
    const root = h("div", { class: "atl-tab" });
    root.append(h("div", { class: "atl-tab-head" }, h("h2", null, "Traps and facts"), h("p", null, "Things that look one way and are another. These are the ones that cost time.")));
    root.append(h("div", { class: "atl-traps" }, A.traps.map((t, i) => h("article", { class: "atl-trap", style: "--c:" + lc(t.lane) + ";--d:" + (i * 50) + "ms" },
      h("h3", null, t.t), h("div", { class: "atl-lk" }, h("span", null, "Looks like"), h("p", null, t.looks)),
      h("div", { class: "atl-is" }, h("span", null, "Actually"), h("p", null, t.is)), t.q ? kbLink(t.q, "Dig deeper →") : null))));
    return { el: root, search() {} };
  }

  function tabBatches(ctx) {
    const root = h("div", { class: "atl-tab" });
    const q = h("input", { class: "atl-search text-input", type: "search", placeholder: "Search a batch: INCMSBID10, billing, letters...", "aria-label": "Search batches" });
    const out = h("div", { class: "atl-batches" });
    function draw() {
      const t = lower(q.value.trim()); out.textContent = "";
      A.batches.forEach((g) => {
        const rows = g.items.filter((r) => !t || lower(r.join(" ")).includes(t) || lower(g.area).includes(t));
        if (!rows.length) return;
        out.append(h("section", { class: "atl-bgrp", style: "--c:" + lc(g.lane) }, h("h3", null, g.area), (A.plain && A.plain.batchIntro && A.plain.batchIntro[g.area]) ? h("p", { class: "atl-bintro" }, A.plain.batchIntro[g.area]) : null,
          h("div", { class: "atl-btable" }, rows.map((r) => h("div", { class: "atl-brow" }, chip(r[0], "atl-chip--code"), h("div", null, h("b", null, r[2]), r[1] ? h("small", null, r[1]) : null), kbLink(r[0], "Open →"))))));
      });
      if (!out.children.length) out.append(h("div", { class: "atl-empty" }, "No batch matches."));
    }
    q.addEventListener("input", draw);
    root.append(h("div", { class: "atl-tab-head" }, h("h2", null, "Batches"), h("p", null, "Process names as they appear in the logs, with the Java class that runs them.")), q, out);
    draw();
    return { el: root, search(v) { q.value = v; q.dispatchEvent(new Event("input")); } };
  }

  function tabGlossary(ctx) {
    const root = h("div", { class: "atl-tab" });
    const q = h("input", { class: "atl-search text-input", type: "search", placeholder: "Search a term: NISS, ITB, hierarchy...", "aria-label": "Search glossary" });
    const out = h("div", { class: "atl-gloss" });
    function draw() {
      const t = lower(q.value.trim()); out.textContent = "";
      A.glossary.filter((g) => !t || lower(g.join(" ")).includes(t)).forEach((g) => out.append(h("div", { class: "atl-g" }, h("b", null, g[0]), h("span", null, g[1]))));
      if (!out.children.length) out.append(h("div", { class: "atl-empty" }, "No term matches."));
    }
    q.addEventListener("input", draw);
    root.append(h("div", { class: "atl-tab-head" }, h("h2", null, "Glossary"), h("p", null, "Where the sources do not give an expansion, it says so rather than guess.")), q, out);
    draw();
    return { el: root, search(v) { q.value = v; q.dispatchEvent(new Event("input")); } };
  }

  // ---------------------------------------------------------------- present mode
  function present(ctx) {
    if (document.getElementById("atl-present")) return;
    const flowById = (id) => A.flows.find((f) => f.id === id);
    const machById = (id) => A.machines.find((m) => m.id === id);
    const slides = [];
    // each slide: {kicker,title,sub,build(c)->{n,show(i),stop?}}
    slides.push({ kicker: "OUC ATLAS", title: "How EWA bills a customer", sub: "From a customer to a collected bill, learned from the code. " + A.asOf, cover: true, build() { return { n: 1, show() {} }; } });
    const ideas = (A.plain && A.plain.readFirst) || [];
    if (ideas.length) slides.push({ kicker: "FIVE IDEAS", title: "Everything rests on five ideas", build(c) {
      const wrap = h("div", { class: "atl-ideas atl-ideas--p" }, ideas.map((x) => h("div", { class: "atl-idea is-off" }, h("span", { class: "atl-idea-n" }, x.n), h("b", null, x.h), h("p", null, x.p))));
      c.append(wrap);
      return { n: ideas.length, show(i) { [...wrap.children].forEach((e, k) => e.classList.toggle("is-off", k > i)); } };
    } });
    slides.push({ kicker: "THE SCALE", title: "Hundreds of millions of rows", sub: "Counts from the PRE snapshot.", build(c) {
      const t = h("div", { class: "atl-tiles atl-tiles--p" }, A.numbers.map((n, i) => h("div", { class: "atl-tile", style: "--c:" + lc(n.lane) + ";--d:" + (i * 90) + "ms" }, h("b", { class: "atl-num", "data-n": n.n }, "0"), h("span", null, n.label), h("code", null, n.tbl))));
      c.append(t);
      return { n: 1, show() { t.querySelectorAll(".atl-num").forEach((el, i) => setTimeout(() => countUp(el, Number(el.getAttribute("data-n")), 1500), reduce ? 0 : i * 90)); } };
    } });
    slides.push({ kicker: "THE JOURNEY", title: "Ten stages in one account's life", build(c) {
      const row = h("div", { class: "atl-jrow atl-jrow--p" });
      const els = A.journey.map((st, i) => { const e = h("div", { class: "atl-stage", style: "--c:" + lc(st.lane) }, h("span", { class: "atl-stage-n" }, String(i + 1)), h("b", null, st.title), h("small", null, lname(st.lane))); row.append(e); return e; });
      const det = h("div", { class: "atl-jdetail atl-jdetail--p" });
      c.append(row, det);
      return { n: A.journey.length, show(i) {
        els.forEach((e, k) => { e.classList.toggle("is-on", k === i); e.classList.toggle("is-done", k < i); });
        row.style.setProperty("--p", i / (A.journey.length - 1));
        const st = A.journey[i]; det.textContent = ""; det.style.setProperty("--c", lc(st.lane)); det.classList.remove("atl-pop"); void det.offsetWidth; det.classList.add("atl-pop");
        const pl = plainStage(st.id); add(det, [h("h3", null, st.title), h("p", { class: "atl-say" }, pl.story || st.short), pl.forYou ? h("div", { class: "atl-why" }, h("b", null, "What to remember"), h("p", null, pl.forYou)) : null]);
      } };
    } });
    const groups = [["customer", "account", "contract", "cs", "bs", "fare"], ["offered", "supply", "ss", "mp", "device"], ["period", "reading", "itb"], ["bill", "notice"], ["payment", "credit", "debt"]];
    const gtitle = ["Who pays for what", "Where it is supplied", "How usage is measured", "How it is billed", "Money and debt"];
    slides.push({ kicker: "THE MAP", title: "How the tables hang together", build(c) {
      const g = graph({ nodes: A.graph.nodes, edges: A.graph.edges, nodeW: 178, nodeH: 54, colW: 216, rowH: 88, aria: "Entity map" });
      const cap = h("div", { class: "atl-cap" });
      c.append(h("div", { class: "atl-graph-wrap atl-graph-wrap--p" }, g.el), cap);
      return { n: groups.length + 1, show(i) {
        if (i >= groups.length) { g.reveal(null); g.select(null); cap.textContent = "Hover or click any table on the live map for columns and codes."; return; }
        const ids = groups.slice(0, i + 1).flat(); g.reveal(ids); g.select(null); g.current(null);
        groups[i].forEach((id) => g.nodeEls[id].classList.add("is-pulse"));
        cap.textContent = gtitle[i];
      } };
    } });
    const flowSlide = (id, kicker, title) => ({ kicker: kicker, title: title, build(c) { const v = flowView(flowById(id), { present: true }); c.append(v.el); return { n: v.n, show: (i) => v.go(i) }; } });
    const machSlide = (id, kicker, title) => ({ kicker: kicker, title: title, build(c) { const v = machineView(machById(id), { present: true }); c.append(v.el); return { n: v.n + 1, show: (i) => v.go(i - 1) }; } });
    slides.push(flowSlide("movein", "PROCESS 1", "Move-in: a new account goes live"));
    slides.push(flowSlide("reading2bill", "PROCESS 2", "A reading becomes a bill"));
    slides.push(machSlide("reading", "STATUS", "The life of a reading"));
    slides.push(flowSlide("price", "PRICING", "How a bill line is priced"));
    slides.push(flowSlide("issuance", "PROCESS 3", "Issuance: from conformed to a notice"));
    slides.push(machSlide("bill", "STATUS", "The life of a bill"));
    slides.push(flowSlide("payment", "PROCESS 4", "A payment is applied"));
    slides.push(flowSlide("rebill", "PROCESS 5", "Cancel and rebill"));
    slides.push(flowSlide("dunning", "PROCESS 6", "Overdue and dunning"));
    slides.push(flowSlide("hierarchy", "SPECIAL CASE", "Hierarchy: main and child meters"));
    const top = A.traps.slice(0, 5);
    slides.push({ kicker: "TRAPS", title: "Five things that look wrong and are not", build(c) {
      const wrap = h("div", { class: "atl-traps atl-traps--p" }, top.map((t) => h("article", { class: "atl-trap is-off", style: "--c:" + lc(t.lane) }, h("h3", null, t.t), h("div", { class: "atl-lk" }, h("span", null, "Looks like"), h("p", null, t.looks)), h("div", { class: "atl-is" }, h("span", null, "Actually"), h("p", null, t.is)))));
      c.append(wrap);
      return { n: top.length, show(i) { [...wrap.children].forEach((e, k) => e.classList.toggle("is-off", k > i)); } };
    } });
    const tr = ((A.plain && A.plain.trouble) || []).slice(0, 3);
    if (tr.length) slides.push({ kicker: "TROUBLESHOOTING", title: "Start from what you see", sub: "Each symptom lists its usual causes, in the order worth checking.", build(c) {
      const wrap = h("div", { class: "atl-trouble atl-trouble--p" }, tr.map((x) => h("div", { class: "atl-tr atl-tr--p is-off" }, h("b", null, x.sym), h("ol", { class: "atl-tr-list" }, x.causes.slice(0, 4).map((cc) => h("li", null, h("b", null, cc[0])))))));
      c.append(wrap);
      return { n: tr.length, show(i) { [...wrap.children].forEach((e, k) => e.classList.toggle("is-off", k > i)); } };
    } });
    slides.push({ kicker: "NEXT", title: "Now explore it yourself", sub: "Every item links to All About OUC for the full note, and to Verify against DB for the real lookup tables.", build() { return { n: 1, show() {} }; }, close: true });

    // shell
    const stage = h("div", { class: "atl-stage-p" });
    const bar = h("div", { class: "atl-pbar" }, h("i"));
    const counter = h("span", { class: "atl-pcount" });
    const autoBtn = h("button", { class: "atl-pbtn", type: "button", title: "Auto-advance (A)", onclick: () => toggleAuto() }, "Auto");
    const root = h("div", { id: "atl-present", class: "atl atl-present", role: "dialog", "aria-label": "OUC Atlas presentation" },
      h("div", { class: "atl-orbs" }, h("i"), h("i"), h("i")), stage, bar,
      h("div", { class: "atl-pctl" },
        h("button", { class: "atl-pbtn", type: "button", onclick: () => prev(), title: "Back (Left)" }, "←"),
        counter,
        h("button", { class: "atl-pbtn", type: "button", onclick: () => next(), title: "Next (Right / Space)" }, "→"),
        autoBtn,
        h("button", { class: "atl-pbtn", type: "button", onclick: () => fs(), title: "Full screen (F)" }, "⛶"),
        h("button", { class: "atl-pbtn atl-pbtn--x", type: "button", onclick: () => close(), title: "Close (Esc)" }, "✕")));
    document.body.append(root);
    document.body.classList.add("atl-noscroll");

    let si = 0, ss = 0, cur = null, autoT = null;
    function total() { return slides.reduce((a, s2) => a + (s2._n || 1), 0); }
    function mount(i, step) {
      si = i;
      const sl = slides[i];
      stage.textContent = "";
      const c = h("div", { class: "atl-slide" + (sl.cover ? " atl-slide--cover" : "") + " atl-slide-in" });
      add(c, [h("div", { class: "atl-sl-k" }, sl.kicker), h("h1", null, sl.title), sl.sub ? h("p", { class: "atl-sl-sub" }, sl.sub) : null]);
      const body = h("div", { class: "atl-sl-body" });
      c.append(body); stage.append(c);
      cur = sl.build(body);
      sl._n = cur.n;
      if (sl.close) body.append(h("div", { class: "atl-cta" }, h("button", { class: "atl-btn atl-btn--hero", type: "button", onclick: () => close() }, "Open the Atlas"), h("button", { class: "atl-btn atl-btn--glass", type: "button", onclick: () => openKB("") }, "Open All About OUC")));
      ss = Math.max(0, Math.min(cur.n - 1, step || 0));
      cur.show(ss);
      progress();
    }
    function progress() {
      counter.textContent = (si + 1) + " / " + slides.length + (cur && cur.n > 1 ? "  ·  " + (ss + 1) + "/" + cur.n : "");
      bar.firstChild.style.width = ((si + (cur && cur.n > 1 ? (ss + 1) / cur.n : 1)) / slides.length * 100) + "%";
    }
    function next() { if (!cur) return; if (ss < cur.n - 1) { ss++; cur.show(ss); progress(); } else if (si < slides.length - 1) mount(si + 1, 0); else stopAuto(); }
    function prev() { if (!cur) return; if (ss > 0) { ss--; cur.show(ss); progress(); } else if (si > 0) { mount(si - 1, 9999); } }
    function toggleAuto() { if (autoT) stopAuto(); else { autoBtn.classList.add("is-on"); autoT = setInterval(next, 3600); } }
    function stopAuto() { if (autoT) { clearInterval(autoT); autoT = null; } autoBtn.classList.remove("is-on"); }
    function fs() { try { if (document.fullscreenElement) document.exitFullscreen(); else root.requestFullscreen && root.requestFullscreen(); } catch (_) {} }
    function key(e) {
      if (e.key === "Escape") { e.preventDefault(); close(); }
      else if (e.key === "ArrowRight" || e.key === " " || e.key === "PageDown") { e.preventDefault(); next(); }
      else if (e.key === "ArrowLeft" || e.key === "PageUp") { e.preventDefault(); prev(); }
      else if (e.key === "a" || e.key === "A") toggleAuto();
      else if (e.key === "f" || e.key === "F") fs();
    }
    function close() {
      stopAuto();
      document.removeEventListener("keydown", key, true);
      try { if (document.fullscreenElement) document.exitFullscreen(); } catch (_) {}
      root.remove(); document.body.classList.remove("atl-noscroll");
      closePresentFn = null;
    }
    closePresentFn = close;
    document.addEventListener("keydown", key, true);
    mount(0, 0);
    root.focus && root.setAttribute("tabindex", "-1");
  }

  // ---------------------------------------------------------------- search the whole Atlas
  function atlasSearch(goTab, tabViews) {
    let idx = null;
    function build() {
      idx = [];
      const add2 = (kind, title, text, go) => idx.push({ kind: kind, title: title, hay: lower(title + " " + text), go: go });
      (A.flows || []).forEach((f) => {
        const pf = (A.plain && A.plain.flows && A.plain.flows[f.id]) || {};
        add2("Flow", f.title, [f.intro, f.tag, pf.intro].concat((pf.steps || []).map((x) => [x.t, x.say].join(" "))).concat(f.steps.map((x) => x.t + " " + (x.who || "") + " " + (x.st || []).join(" ") + " " + (x.tb || []).join(" "))).join(" "), () => { goTab("flows"); tabViews.flows.open(f.id); });
      });
      ((A.plain && A.plain.trouble) || []).forEach((x) => add2("Problem", x.sym, x.see + " " + x.causes.map((c) => c.join(" ")).join(" "), () => { goTab("trouble"); tabViews.trouble.search(x.sym.split(" ").slice(0, 3).join(" ")); }));
      (A.machines || []).forEach((m) => add2("Status", m.title, m.intro + " " + m.col + " " + m.nodes.map((n) => n.label + " " + (n.sub || "")).join(" "), () => { goTab("machines"); tabViews.machines.open(m.id); }));
      (A.graph.nodes || []).forEach((n) => { const pe = (A.plain && A.plain.entities && A.plain.entities[n.id]) || {}; add2("Table", n.label, (pe.what || "") + " " + (n.tables || []).map((t) => t[0] + " " + (t[2] || "")).join(" "), () => { goTab("entity"); tabViews.entity.open(n.id); }); });
      (A.codes || []).forEach((f) => f.items.forEach((i) => add2("Code", i[0], i[1] + " " + f.f + " " + f.k, () => { goTab("codes"); tabViews.codes.search(i[0]); })));
      (A.batches || []).forEach((g) => g.items.forEach((r) => add2("Batch", r[0], r[1] + " " + r[2] + " " + g.area, () => { goTab("batches"); tabViews.batches.search(r[0]); })));
      (A.glossary || []).forEach((g) => add2("Term", g[0], g[1], () => { goTab("glossary"); tabViews.glossary.search(g[0]); }));
      (A.traps || []).forEach((t) => add2("Trap", t.t, t.looks + " " + t.is, () => goTab("traps")));
    }
    const input = h("input", { class: "atl-gsearch text-input", type: "search", placeholder: "Search the Atlas...", "aria-label": "Search the Atlas", autocomplete: "off" });
    const drop = h("div", { class: "atl-gdrop", hidden: "" });
    const wrap = h("div", { class: "atl-gwrap" }, input, drop);
    let hits = [];
    function run() {
      const t = lower(input.value.trim());
      drop.textContent = "";
      if (!t) { drop.hidden = true; return; }
      if (!idx) build();
      const terms = t.split(/\s+/);
      hits = idx.filter((e) => terms.every((w) => e.hay.includes(w)))
        .map((e) => ({ e: e, score: (lower(e.title).includes(t) ? 0 : 1) + (lower(e.title).startsWith(t) ? -1 : 0) }))
        .sort((a, b) => a.score - b.score).slice(0, 14).map((x) => x.e);
      if (!hits.length) drop.append(h("div", { class: "atl-gnone" }, "Nothing found. Try All About OUC for the full notes.", h("button", { class: "atl-link", type: "button", onclick: () => openKB(input.value.trim()) }, "Search there \u2192")));
      hits.forEach((e) => drop.append(h("button", { class: "atl-ghit", type: "button", onclick: () => pick(e) }, h("span", { class: "atl-gk" }, e.kind), h("b", null, e.title))));
      drop.hidden = false;
    }
    function pick(e) { drop.hidden = true; input.value = ""; e.go(); }
    input.addEventListener("input", run);
    input.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && hits[0]) { ev.preventDefault(); pick(hits[0]); } else if (ev.key === "Escape") { input.value = ""; drop.hidden = true; } });
    document.addEventListener("click", (ev) => { if (!wrap.contains(ev.target)) drop.hidden = true; });
    return wrap;
  }

  // ---------------------------------------------------------------- page shell
  let built = false, host = null, tabViews = {}, activeTab = "overview";
  const TABS = [
    ["overview", "Overview", tabOverview, "Start"],
    ["entity", "Entity map", tabEntity, "Maps"], ["workmap", "Workflow map", tabWorkmap, "Maps"],
    ["flows", "Process flows", tabFlows, "Stories"], ["machines", "State machines", tabMachines, "Stories"],
    ["trouble", "Troubleshoot", tabTrouble, "Fix"],
    ["codes", "Code explorer", tabCodes, "Reference"], ["traps", "Traps and facts", tabTraps, "Reference"], ["batches", "Batches", tabBatches, "Reference"], ["glossary", "Glossary", tabGlossary, "Reference"],
  ];
  function build() {
    host = document.getElementById("atlas-root");
    if (!host) return false;
    host.classList.add("atl");
    const ctx = { go: goTab, present: () => present(ctx) };
    const bar = h("div", { class: "atl-tabs", role: "tablist" });
    const body = h("div", { class: "atl-body" });
    const groups = [];
    TABS.forEach((t) => {
      let gr = groups.find((x) => x.name === t[3]);
      if (!gr) { gr = { name: t[3], el: h("div", { class: "atl-tg" }, h("span", { class: "atl-tg-l" }, t[3]), h("div", { class: "atl-tg-b" })) }; groups.push(gr); bar.append(gr.el); }
      gr.el.querySelector(".atl-tg-b").append(h("button", { class: "atl-tabbtn", type: "button", role: "tab", "data-tab": t[0], onclick: () => goTab(t[0]) }, t[1]));
    });
    bar.append(h("span", { class: "atl-gslot" }));
    bar.append(h("button", { class: "atl-btn atl-btn--present", type: "button", onclick: () => ctx.present() }, "▶ Present"));
    host.append(bar, body);
    TABS.forEach((t) => {
      let v;
      try { v = t[2](ctx); } catch (err) { console.error("OUC Atlas tab failed:", t[0], err); v = { el: h("div", { class: "atl-empty" }, "This tab failed to build: " + err.message) }; }
      v.el.classList.add("atl-pane"); v.el.setAttribute("data-pane", t[0]); v.el.hidden = true;
      tabViews[t[0]] = v; body.append(v.el);
    });
    bar.querySelector(".atl-gslot").replaceWith(atlasSearch(goTab, tabViews));
    function goTab(id) {
      if (tabViews[activeTab] && tabViews[activeTab].onHide) tabViews[activeTab].onHide();
      activeTab = id;
      bar.querySelectorAll(".atl-tabbtn").forEach((b) => b.classList.toggle("is-on", b.getAttribute("data-tab") === id));
      for (const k in tabViews) tabViews[k].el.hidden = k !== id;
      const v = tabViews[id];
      v.el.classList.remove("atl-pane-in"); void v.el.offsetWidth; v.el.classList.add("atl-pane-in");
      if (v.onShow) v.onShow();
      host.scrollIntoView && 0;
    }
    built = true;
    goTab("overview");
    return true;
  }
  function onOpen() {
    if (!built) { if (!build()) return; }
    else { const v = tabViews[activeTab]; if (v && v.onShow) v.onShow(); }
  }
  const nav = document.querySelector('.nav-item[data-page="' + PAGE + '"]');
  if (nav) nav.addEventListener("click", () => setTimeout(onOpen, 0));
  const pg = document.getElementById("page-" + PAGE);
  if (pg) {
    if (pg.classList.contains("is-active")) onOpen();
    try {
      new MutationObserver(() => { if (pg.classList.contains("is-active") && !built) onOpen(); }).observe(pg, { attributes: true, attributeFilter: ["class"] });
    } catch (_) {}
  }
  window.OUC_ATLAS_UI = { open: onOpen, present: () => { if (!built) onOpen(); present({ go: () => {} }); } };
})();
