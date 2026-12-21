/* =====================================================================
   ScriptGen - button standard (RJ 2026-12-21, see sg-buttons.css). Gives every page button one line icon and a
   clean label, from what the button says - no page needs changing, and buttons drawn later (re-renders, new menus)
   get it too:
     Refresh / Reload -> refresh icon (spins while disabled)     Scan / Detect -> zap, primary
     Search           -> magnifier                               Query used    -> code icon, ghost
     ... CSV          -> "CSV" (+ "(n ticked)")                 ... Excel / xlsx -> "Excel" (green icon)
     Copy / Download / Generate (primary) / Clear / E-mail / Filter -> their icons
   Leading emoji / symbols (⟳ ⚡ 🔎 ⬇ ℹ 📋 ✕ ▶ ⚙ ...) are dropped. Only buttons that hold plain text are touched
   (a button with its own child elements, e.g. a count badge, keeps them and gets no icon).
   Opt out: data-sg-btn="off".
   ===================================================================== */
(function () {
  const P = {
    refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/>',
    scan: '<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
    query: '<path d="m16 18 6-6-6-6"/><path d="m8 6-6 6 6 6"/>',
    csv: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 13h8M8 17h5"/>',
    excel: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 12h8v6H8zM12 12v6M8 15h8"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
    generate: '<path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 17v4M17 19h4"/>',
    clear: '<path d="M18 6 6 18M6 6l12 12"/>',
    email: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/>',
    filter: '<path d="M22 3H2l8 9.46V19l4 2v-8.54z"/>',
    run: '<path d="m6 3 14 9-14 9z"/>',
  };
  const RULES = [
    ["query", /query used|show (the )?sql/i],
    ["excel", /\b(excel|xlsx)\b/i],
    ["csv", /\bcsv\b/i],
    ["refresh", /^(refresh|reload|re-?load|update now)\b/i],
    ["scan", /^(scan|re-?scan|detect|run scan|scan all|find all)\b/i],
    ["search", /^(search|find|look ?up)\b/i],
    ["generate", /^(generate|build script|create script)\b/i],
    ["copy", /^copy\b/i],
    ["download", /^(download|save as|export)\b/i],
    ["clear", /^(clear|reset)\b/i],
    ["email", /^e-?mail\b/i],
    ["filter", /^filter\b/i],
    ["run", /^(run|execute|apply|start)\b/i],
  ];
  const LEAD = /^[\s\u2000-\u2BFF\u2E00-\u2E7F\u3000-\u303F\uFE0F\u200D\u{1F000}-\u{1FAFF}·•*+\-–—>]+/u;
  const svg = (k) => `<svg class="sg-ico" viewBox="0 0 24 24" aria-hidden="true">${P[k]}</svg>`;

  function kindOf(btn, label) {
    if (btn.classList.contains("sg-query-btn")) return "query";
    for (const [k, rx] of RULES) if (rx.test(label)) return k;
    const id = (btn.id || "").toLowerCase();
    if (/refresh/.test(id)) return "refresh";
    if (/detect|scan/.test(id)) return "scan";
    if (/csv/.test(id)) return "csv";
    if (/xlsx|excel/.test(id)) return "excel";
    if (/copy/.test(id)) return "copy";
    if (/(^|-)gen(erate)?(-|$)/.test(id)) return "generate";
    return null;
  }
  function tidy(kind, label) {
    if (kind === "csv") return label.replace(/^(export|download)\s+/i, "").replace(/^csv\b/i, "CSV");
    if (kind === "excel") return label.replace(/^(export|download)\s+(to\s+)?/i, "").replace(/^(xlsx|excel)\b/i, "Excel");
    return label;
  }
  function eligible(btn) {
    if (!btn || btn.tagName !== "BUTTON" || btn.dataset.sgBtn === "off") return false;
    if (!btn.closest(".page") || btn.closest("#okb-root, .atl-root, .sidebar, .da-subnav, .sg-find-modes, .navx-cards")) return false;
    return /\bbtn\b|btn-pill|sg-query-btn|btn-secondary/.test(btn.className);
  }
  function decorate(btn) {
    if (!eligible(btn)) return;
    const kids = [...btn.children];
    if (kids.some((c) => !c.classList.contains("sg-ico") && !c.classList.contains("sg-btn-l"))) return;   // own markup: leave
    const raw = btn.textContent.replace(/\s+/g, " ").trim();
    const label = raw.replace(LEAD, "").trim();
    if (btn.dataset.sgDone === raw && btn.querySelector(".sg-ico")) return;
    const kind = kindOf(btn, label);
    if (!kind) { if (label !== raw && label) btn.textContent = label; btn.dataset.sgDone = btn.textContent.trim(); return; }
    const text = tidy(kind, label);
    btn.dataset.sgBtn = kind;
    btn.innerHTML = svg(kind) + (text ? `<span class="sg-btn-l">${text.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]))}</span>` : "");
    if (!text && !btn.getAttribute("aria-label")) btn.setAttribute("aria-label", kind);
    btn.dataset.sgDone = btn.textContent.replace(/\s+/g, " ").trim();
  }
  function scan(rootEl) {
    if (rootEl.nodeType !== 1) return;
    if (rootEl.tagName === "BUTTON") decorate(rootEl);
    rootEl.querySelectorAll?.("button").forEach(decorate);
  }

  let queue = new Set(), raf = 0;
  const flush = () => { raf = 0; const q = queue; queue = new Set(); q.forEach(scan); };
  const push = (n) => { if (n) { queue.add(n); if (!raf) raf = requestAnimationFrame(flush); } };
  new MutationObserver((muts) => {
    for (const m of muts) {
      const t = m.target.nodeType === 3 ? m.target.parentElement : m.target;
      const b = t && t.closest && t.closest("button");
      if (b) { push(b); continue; }                                   // a button's text was changed by its page
      m.addedNodes.forEach((n) => { if (n.nodeType === 1 && (n.tagName === "BUTTON" || n.querySelector?.("button"))) push(n); });
    }
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
  scan(document.body);
  window.sgButtons = { decorate, scan: () => scan(document.body) };
})();
