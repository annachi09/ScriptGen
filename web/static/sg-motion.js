/* =====================================================================
   ScriptGen - animated KPIs (RJ 2026-12-06: "i want the dashboards kpi to be animated").
   App-wide, no page changes needed:
   - Count-up: every KPI number (sg-kpi, kpi-card, hx-tile, hx-share, rbo-kpi, tnbx-kpi, billing-stats KPIs...)
     counts from its previous value (0 the first time) to the new one when it appears or changes, starting when it
     scrolls into view. Keeps the number's own format: thousands separators, decimals, %, prefixes / suffixes.
   - Cards fade-and-rise in the first time a KPI row renders; bars grow (sg-motion.css).
   ===================================================================== */
(function () {
  // Runs even with Windows "Show animations" off (prefers-reduced-motion): RJ's PC has it off and he asked for
  // animated KPIs. The motion is short and small (0.75 s count-up, 10 px rise).

  const VALUE_SEL = [
    ".sg-kpi-value", ".kpi-card .kpi-value", ".hx-tile-value", ".hx-share-value", ".rbo-kpi-value",
    ".tnbx-kpi-n", ".tnbx-kpi b", ".bst-kpi-value", ".kpi-value", ".as-kpi-value", ".stat-value",
  ].join(", ");
  const CARD_SEL = ".sg-kpi, .kpi-card, .hx-tile, .hx-share, .rbo-kpi, .tnbx-kpi";
  const NUM = /-?\d[\d,]*(?:\.\d+)?|-?\.\d+/;
  const PURE = /^[^\dA-Za-z]{0,3}-?\d[\d,]*(?:\.\d+)?\s?[%A-Za-z]{0,3}$/;   // "1,234" "97.4" "-410.01" "12%" "3 s"
  const DURATION = 750;
  const last = new Map();          // slot key -> last numeric value shown
  const state = new WeakMap();     // text node -> { frame, raf }
  const ease = (t) => 1 - Math.pow(1 - t, 3);

  function firstNumberText(el) {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (n.parentElement?.closest("small, sup, sub") && n.parentElement !== el) continue;
      if (PURE.test(n.data.trim())) return n;
      if (n.data.trim()) return null;      // first real text is not a plain number (a date, "Nov 2026", "38 of 38") - leave it
    }
    return null;
  }

  function slotKey(el) {
    const card = el.closest(CARD_SEL) || el.parentElement;
    const id = card?.dataset?.sgKpi || card?.dataset?.kpi || "";
    const label = (card?.querySelector(".sg-kpi-label, .kpi-label, .hx-tile-label, .hx-share-label, .rbo-kpi-label")?.textContent || "").trim();
    const page = el.closest(".page")?.id || "";
    const box = card?.parentElement?.id || "";
    return `${page}|${box}|${id}|${label}`;
  }

  function parse(text) {
    const m = text.match(NUM);
    if (!m) return null;
    const raw = m[0];
    const dec = (raw.split(".")[1] || "").length;
    return { value: Number(raw.replace(/,/g, "")), dec, commas: raw.includes(",") || Math.abs(Number(raw.replace(/,/g, ""))) >= 10000,
      pre: text.slice(0, m.index), post: text.slice(m.index + raw.length) };
  }

  function fmt(v, p) {
    const s = p.commas
      ? v.toLocaleString(undefined, { minimumFractionDigits: p.dec, maximumFractionDigits: p.dec })
      : v.toFixed(p.dec);
    return p.pre + s + p.post;
  }

  function run(el) {
    const node = firstNumberText(el);
    if (!node) return;
    const st = state.get(node);
    if (st && node.data === st.frame) return;          // our own frame
    const target = node.data;
    const p = parse(target);
    if (!p || !isFinite(p.value)) return;
    const key = slotKey(el);
    const from = last.has(key) ? last.get(key) : 0;
    last.set(key, p.value);
    if (from === p.value) return;
    if (st?.raf) cancelAnimationFrame(st.raf);
    const s = { frame: null, raf: 0, target };
    state.set(node, s);
    const t0 = performance.now();
    const step = (now) => {
      if (node.data !== s.frame && s.frame !== null) return;     // the page wrote a new value - stop
      const k = Math.min(1, (now - t0) / DURATION);
      const v = from + (p.value - from) * ease(k);
      s.frame = k >= 1 ? target : fmt(v, p);
      node.data = s.frame;
      if (k < 1) s.raf = requestAnimationFrame(step);
    };
    s.frame = fmt(from, p);
    node.data = s.frame;
    s.raf = requestAnimationFrame(step);
    // safety net: frames pause in a hidden / background window - never leave a half-counted number
    setTimeout(() => { if (node.data === s.frame && s.frame !== target) { cancelAnimationFrame(s.raf); s.frame = target; node.data = target; } }, DURATION + 150);
  }

  // start when visible (a KPI on a page you have not opened yet counts up when you open it)
  const pending = new Set();
  const io = new IntersectionObserver((entries) => entries.forEach((e) => {
    if (!e.isIntersecting) return;
    io.unobserve(e.target);
    pending.delete(e.target);
    run(e.target);
  }));
  function queue(el) {
    if (el.offsetParent !== null && el.getBoundingClientRect().bottom > 0 && el.getBoundingClientRect().top < innerHeight) run(el);
    else if (!pending.has(el)) { pending.add(el); io.observe(el); }
  }

  // first render of a KPI row: cards rise in, staggered
  function enter(card) {
    const row = card.parentElement;
    if (!row || row.dataset.sgEntered) return;
    row.dataset.sgEntered = "1";
    [...row.children].forEach((c, i) => { c.style.setProperty("--sg-i", i); c.classList.add("sg-enter"); });
    setTimeout(() => row.querySelectorAll(".sg-enter").forEach((c) => c.classList.remove("sg-enter")), 1200);
  }

  let batch = new Set(), scheduled = false;
  function collect(node) {
    const el = node.nodeType === 3 ? node.parentElement : node;
    if (!el || el.nodeType !== 1) return;
    const v = el.closest(VALUE_SEL);
    if (v) batch.add(v);
    el.querySelectorAll?.(VALUE_SEL).forEach((x) => batch.add(x));
    if (el.matches?.(CARD_SEL)) enter(el);
    el.querySelectorAll?.(CARD_SEL).forEach((c) => enter(c));
  }
  function flush() {
    scheduled = false;
    const list = batch; batch = new Set();
    list.forEach((v) => queue(v));
  }
  new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === "characterData") {
        const st = state.get(m.target);
        if (st && m.target.data === st.frame) continue;
        collect(m.target);
      } else {
        m.addedNodes.forEach(collect);
        if (m.target.nodeType === 1 && m.target.matches(VALUE_SEL)) batch.add(m.target);
      }
    }
    if (batch.size && !scheduled) { scheduled = true; requestAnimationFrame(flush); }
  }).observe(document.body, { childList: true, characterData: true, subtree: true });

  // values already on the page at load
  document.querySelectorAll(VALUE_SEL).forEach(queue);
})();
