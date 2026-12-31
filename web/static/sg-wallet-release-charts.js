/* =====================================================================
   ScriptGen - Monthly Credit Wallet release: charts (RJ 2026-12-30, 18:20: "i want graphs not just card, for the whole month,
   make dashboard you know better base on the data that we have").
   Five questions, all from the rows already loaded (no extra query) and all following the page's filters:
     1 when was credit released (per day, by origin)      4 which fix days are released
     2 which behaviours are released (% of wallets)       5 how big are the credits
     3 who released it and is it used (per origin)
   Clicking a bar sets the same filter as the dropdown; the clicked chart keeps its other bars, faded.
   Cancelled credits are left out, as in "Released". Called by sg-wallet-release.js: sgWalletCharts.render(root, ctx).
   ===================================================================== */
(function () {
  const esc = (v) => escapeHtml(String(v ?? ""));
  const fmt = (n) => Math.round(n || 0).toLocaleString();
  const money = (n) => Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  const short = (n) => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${+(n / 1e3).toFixed(1)}K` : fmt(n));
  const pct = (a, b) => (b ? `${((a / b) * 100).toFixed(1)}%` : "0%");
  const ORIGINS = { MOBILE: "var(--s1)", "EWA Portal": "var(--s2)", PORTAL: "var(--s3)", "(no origin)": "var(--s4)" };
  const originColor = (o) => ORIGINS[o] || "var(--text-muted)";
  const SIZES = [[5, "0 - 5"], [10, "5 - 10"], [25, "10 - 25"], [50, "25 - 50"], [100, "50 - 100"], [250, "100 - 250"], [Infinity, "250+"]];
  let metric = "amount", last = null, tips = [];

  const tip = document.createElement("div");
  tip.className = "fwrc-tip fwrc"; tip.style.margin = 0; tip.hidden = true; document.body.appendChild(tip);
  const tipHtml = (title, rows, foot) => `<b>${esc(title)}</b>` + rows.map(([n, v, c]) => `<div><span>${c ? `<i style="background:${c}"></i>` : ""}${esc(n)}</span><span>${esc(v)}</span></div>`).join("") + (foot ? `<small>${esc(foot)}</small>` : "");
  const tipId = (html) => tips.push(html) - 1;
  function place(x, y) {
    const r = tip.getBoundingClientRect();
    tip.style.left = `${Math.max(8, Math.min(x + 14, innerWidth - r.width - 8))}px`;
    tip.style.top = `${y + 16 + r.height > innerHeight ? y - r.height - 12 : y + 16}px`;
  }

  const legend = (series) => `<div class="fwrc-leg">${series.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join("")}</div>`;
  const table = (head, rows) => `<details><summary>Show as table</summary><div><table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead>` +
    `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div></details>`;
  const box = (cls, title, sub, body) => `<div class="fwrc-ch ${cls}"><h3>${esc(title)}</h3><p>${esc(sub)}</p>${body}</div>`;
  const EMPTY = `<div class="fwrc-empty">No credit matches the filters.</div>`;

  /** Stacked columns. cats = [{ key, label, vals, tip, cap }]; pick = filter name, active = picked key. */
  function columns(width, cats, series, { pick = "", active = "", every = 1, H = 220 } = {}) {
    const L = 48, T = 18, B = 22, W = Math.max(280, width), ph = H - T - B, tot = (c) => c.vals.reduce((a, v) => a + v, 0);
    const max = Math.max(...cats.map(tot), 1), raw = max / 4, p = 10 ** Math.floor(Math.log10(raw));
    const step = Math.max(1, [1, 2, 2.5, 5, 10].map((k) => k * p).find((k) => k >= raw)), top = Math.ceil(max / step) * step;
    const y = (v) => T + ph - (v / top) * ph, band = (W - L) / cats.length, bw = Math.min(24, Math.max(3, band - 4));
    let g = "";
    for (let v = 0; v <= top + 1e-9; v += step) g += `<line class="fwrc-grid-line" x1="${L}" x2="${W}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 7}" y="${y(v) + 4}" text-anchor="end">${short(v)}</text>`;
    cats.forEach((c, i) => {
      const x = L + i * band + (band - bw) / 2, topIdx = c.vals.reduce((a, v, k) => (v > 0 ? k : a), -1);
      let at = 0, m = "";
      c.vals.forEach((v, k) => {
        if (v <= 0) return;
        const y0 = y(at), y1 = y(at + v), h = Math.max(1, y0 - y1 - (at > 0 ? 2 : 0)), r = k === topIdx ? Math.min(4, h, bw / 2) : 0, b = y1 + h;
        m += `<path fill="${series[k].color}" d="M${x} ${b}V${y1 + r}Q${x} ${y1} ${x + r} ${y1}H${x + bw - r}Q${x + bw} ${y1} ${x + bw} ${y1 + r}V${b}Z"/>`;
        at += v;
      });
      g += `<g class="fwrc-m${active && active !== c.key ? " fwrc-dim" : ""}">${m}</g>`;
      if (c.cap) g += `<text class="cap" x="${Math.min(x + bw / 2, W - 20)}" y="${y(at) - 5}" text-anchor="middle">${esc(c.cap)}</text>`;
      if (i % every === 0) g += `<text x="${x + bw / 2}" y="${H - 6}" text-anchor="middle">${esc(c.label)}</text>`;
      g += `<rect class="fwrc-hit${pick ? " can" : ""}" x="${L + i * band}" y="${T}" width="${band}" height="${ph}" tabindex="0" data-tip="${tipId(c.tip)}" aria-label="${esc(c.aria)}"` +
        (pick ? ` role="button" data-pick="${pick}" data-key="${esc(c.key)}"` : "") + `/>`;
    });
    return `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="group">${g}</svg>`;
  }
  /** Horizontal rows. rows = [{ key, name, parts: [[value, color]], max, end, tip }]. */
  const bars = (rows, pick, active) => rows.map((r) => `<button type="button" class="fwrc-row${active && active !== r.key ? " fwrc-dim" : ""}" data-sg-btn="off" data-pick="${pick}" data-key="${esc(r.key)}" data-tip="${tipId(r.tip)}">` +
    `<span>${esc(r.name)}</span><span class="fwrc-bar">${r.parts.filter(([v]) => v > 0).map(([v, c]) => `<i style="background:${c};width:${(v / (r.max || 1)) * 100}%"></i>`).join("")}</span><b>${esc(r.end)}</b></button>`).join("");

  const credits = (rows) => rows.flatMap((r) => r.releases.filter((x) => !x.cancelled));
  const val = (x) => (metric === "amount" ? x.total || 0 : 1);
  const show = (n) => (metric === "amount" ? money(n) : fmt(n));

  function dayChart(ctx, w) {
    const xs = credits(ctx.rows("cday")), [Y, M] = ctx.month.split("-").map(Number), n = new Date(Y, M, 0).getDate();
    const names = [...new Set([...Object.keys(ORIGINS), ...xs.map((x) => x.origin || "(no origin)")])].filter((o) => xs.some((x) => (x.origin || "(no origin)") === o));
    const series = names.map((o) => ({ name: o, color: originColor(o) }));
    const cats = Array.from({ length: n }, (_, i) => ({ key: String(i + 1).padStart(2, "0"), label: i + 1, vals: names.map(() => 0), n: 0, amt: 0 }));
    xs.forEach((x) => { const c = cats[Number(x.created.slice(8, 10)) - 1]; if (!c) return; c.vals[names.indexOf(x.origin || "(no origin)")] += val(x); c.n++; c.amt += x.total || 0; });
    const peak = cats.reduce((a, c) => (c.amt > a.amt ? c : a), cats[0]), top = cats.reduce((a, c) => (c.vals.reduce((p, v) => p + v, 0) > a.vals.reduce((p, v) => p + v, 0) ? c : a), cats[0]);
    top.cap = top.n ? short(top.vals.reduce((p, v) => p + v, 0)) : "";
    cats.forEach((c) => { c.aria = `Day ${c.label}: ${fmt(c.n)} credits, ${money(c.amt)}`; c.tip = tipHtml(`${c.label} ${ctx.monthName}`, series.map((s, k) => [s.name, show(c.vals[k]), s.color]).filter((_, k) => c.vals[k]), `${fmt(c.n)} credits · ${money(c.amt)}`); });
    return box("is-wide", metric === "amount" ? "Released amount per day, by origin" : "Credits released per day, by origin",
      xs.length ? `Busiest day by amount: ${peak.label} ${ctx.monthName}, ${money(peak.amt)} in ${fmt(peak.n)} credits. Click a day to filter.` : "", xs.length
        ? legend(series) + columns(w, cats, series, { pick: "cday", active: ctx.active.cday, every: w < 640 ? 3 : 1, H: 250 }) +
          table(["Day", ...names, "Credits", "Amount"], cats.filter((c) => c.n).map((c) => [c.label, ...c.vals.map(show), fmt(c.n), money(c.amt)])) : EMPTY);
  }
  function behaviourChart(ctx) {
    const m = new Map();
    ctx.rows("beh").forEach((r) => { const o = m.get(r.behaviour) || { n: 0, rel: 0 }; o.n++; if (r.released) o.rel++; m.set(r.behaviour, o); });
    const list = [...m].sort((a, b) => b[1].n - a[1].n);
    return box("", "Released or not, by behaviour", "Share of each behaviour's wallets with a release this month. Click to filter.", list.length
      ? legend([{ name: "Released", color: "var(--s1)" }, { name: "Not released", color: "var(--rest)" }]) +
        bars(list.map(([k, o]) => ({ key: k, name: k, max: o.n, end: pct(o.rel, o.n), parts: [[o.rel, "var(--s1)"], [o.n - o.rel, "var(--rest)"]],
          tip: tipHtml(k, [["Released", fmt(o.rel), "var(--s1)"], ["Not released", fmt(o.n - o.rel), "var(--rest)"]], `${fmt(o.n)} wallets`) })), "beh", ctx.active.beh) +
        table(["Behaviour", "Wallets", "Released", "Not released", "Released %"], list.map(([k, o]) => [k, fmt(o.n), fmt(o.rel), fmt(o.n - o.rel), pct(o.rel, o.n)])) : EMPTY);
  }
  function originChart(ctx) {
    const m = new Map(), amt = metric === "amount";
    credits(ctx.rows("origin")).forEach((x) => { const k = x.origin || "(no origin)", o = m.get(k) || { n: 0, open: 0, total: 0, rem: 0 }; o.n++; if (x.remaining > 0) o.open++; o.total += x.total || 0; o.rem += x.remaining || 0; m.set(k, o); });
    const all = (o) => (amt ? o.total : o.n), left = (o) => (amt ? o.rem : o.open), list = [...m].sort((a, b) => all(b[1]) - all(a[1])), max = Math.max(...list.map(([, o]) => all(o)), 1);
    const A = amt ? "Used" : "Fully used", B = amt ? "Still remaining" : "With amount remaining";
    return box("", amt ? "Is the released amount used, by origin" : "Are the credits used, by origin", "How much each origin released, and how much of it is still open. Click to filter.", list.length
      ? legend([{ name: A, color: "var(--s1)" }, { name: B, color: "var(--rest)" }]) +
        bars(list.map(([k, o]) => ({ key: k, name: k, max, end: short(all(o)), parts: [[all(o) - left(o), "var(--s1)"], [left(o), "var(--rest)"]],
          tip: tipHtml(k, [[A, show(all(o) - left(o)), "var(--s1)"], [B, show(left(o)), "var(--rest)"]], `${fmt(o.n)} credits · ${money(o.total)}`) })), "origin", ctx.active.origin) +
        table(["Origin", "Credits", "Amount", "Used", "Remaining"], list.map(([k, o]) => [k, fmt(o.n), money(o.total), money(o.total - o.rem), money(o.rem)])) : EMPTY);
  }
  function fixDayChart(ctx, w) {
    const m = new Map();
    ctx.rows("day").forEach((r) => { const k = String(r.fixed_day ?? "none"), o = m.get(k) || { n: 0, rel: 0 }; o.n++; if (r.released) o.rel++; m.set(k, o); });
    const list = [...m].sort((a, b) => (a[0] === "none") - (b[0] === "none") || a[0] - b[0]), big = Math.max(...list.map(([, o]) => o.n));
    const series = [{ name: "Released", color: "var(--s1)" }, { name: "Not released", color: "var(--rest)" }], nm = (k) => (k === "none" ? "No fix day" : `Fix day ${k}`);
    const best = list.filter(([, o]) => o.n >= 100).sort((a, b) => b[1].rel / b[1].n - a[1].rel / a[1].n)[0];
    return box("is-wide", "Wallets by fix day", list.length ? `Released or not in ${ctx.monthName}, whatever the fix day.${best && best[1].rel ? ` Highest share: ${nm(best[0]).toLowerCase()}, ${pct(best[1].rel, best[1].n)} released.` : ""} Click a day to filter.` : "", list.length
      ? legend(series) + columns(w, list.map(([k, o]) => ({ key: k, label: k === "none" ? "None" : k, vals: [o.rel, o.n - o.rel], cap: o.n === big ? fmt(o.n) : "", aria: `${nm(k)}: ${fmt(o.rel)} of ${fmt(o.n)} released`,
        tip: tipHtml(nm(k), [["Released", fmt(o.rel), "var(--s1)"], ["Not released", fmt(o.n - o.rel), "var(--rest)"]], `${fmt(o.n)} wallets · ${pct(o.rel, o.n)} released`) })), series, { pick: "day", active: ctx.active.day, every: w < 640 ? 3 : 1 }) +
        table(["Fix day", "Wallets", "Released", "Not released", "Released %"], list.map(([k, o]) => [k === "none" ? "None" : k, fmt(o.n), fmt(o.rel), fmt(o.n - o.rel), pct(o.rel, o.n)])) : EMPTY);
  }
  function sizeChart(ctx, w) {
    const xs = credits(ctx.rows()), b = SIZES.map(([hi, label]) => ({ hi, label, n: 0, amt: 0 }));
    xs.forEach((x) => { const o = b.find((s) => (x.total || 0) <= s.hi); o.n++; o.amt += x.total || 0; });
    const v = (o) => (metric === "amount" ? o.amt : o.n), s = [...xs].map((x) => x.total || 0).sort((a, c) => a - c), mid = s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : 0;
    return box("is-wide", metric === "amount" ? "Released amount by credit size" : "Credits by size", xs.length ? `Amount of one credit. Half of the credits are ${money(mid)} or less.` : "", xs.length
      ? columns(w, b.map((o) => ({ key: o.label, label: o.label, vals: [v(o)], cap: v(o) ? short(v(o)) : "", aria: `${o.label}: ${fmt(o.n)} credits, ${money(o.amt)}`,
        tip: tipHtml(`Credit of ${o.label}`, [["Credits", fmt(o.n)], ["Amount", money(o.amt)]], `${pct(o.n, xs.length)} of the credits`) })), [{ color: "var(--s1)" }], { H: 190 }) +
        table(["Credit size", "Credits", "Amount"], b.map((o) => [o.label, fmt(o.n), money(o.amt)])) : EMPTY);
  }

  function render(root, ctx, isNew = false) {
    last = [root, ctx]; tips = []; tip.hidden = true;
    const open = [...root.querySelectorAll("details")].map((d) => d.open), w = root.clientWidth - 34;   // a chart box's padding + border
    root.classList.add("fwrc"); root.classList.toggle("is-new", isNew);
    root.innerHTML = `<div class="fwrc-top"><b>${esc(ctx.monthName)} at a glance</b><small>follows the filters above</small><span class="fwrc-seg" role="group" aria-label="Measure">` +
      [["amount", "Amount"], ["credits", "Credits"]].map(([k, l]) => `<button type="button" data-sg-btn="off" data-metric="${k}" aria-pressed="${metric === k}" class="${metric === k ? "is-active" : ""}">${l}</button>`).join("") +
      `</span></div><div class="fwrc-grid">${dayChart(ctx, w)}${behaviourChart(ctx)}${originChart(ctx)}${fixDayChart(ctx, w)}${sizeChart(ctx, w)}</div>`;
    root.querySelectorAll("details").forEach((d, i) => { d.open = !!open[i]; });
    if (root.dataset.bound) return;
    root.dataset.bound = "1";
    const pick = (e) => {
      const m = e.target.closest("[data-metric]"), p = e.target.closest("[data-pick]");
      if (m) { metric = m.dataset.metric; render(...last); }
      if (p) last[1].onPick(p.dataset.pick, p.dataset.key);
    };
    root.addEventListener("click", pick);
    root.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target.matches("rect[data-pick]")) { e.preventDefault(); pick(e); } });
    const showTip = (t, x, y) => { tip.innerHTML = tips[Number(t.dataset.tip)] || ""; tip.hidden = false; place(x, y); };
    root.addEventListener("pointermove", (e) => { const t = e.target.closest("[data-tip]"); if (t) showTip(t, e.clientX, e.clientY); else tip.hidden = true; });
    root.addEventListener("pointerleave", () => { tip.hidden = true; });
    root.addEventListener("focusin", (e) => { const t = e.target.closest("[data-tip]"); if (t && t.matches(":focus-visible")) { const r = t.getBoundingClientRect(); showTip(t, r.left + r.width / 2, r.top); } });
    root.addEventListener("focusout", () => { tip.hidden = true; });
    let width = root.clientWidth, timer;
    new ResizeObserver(() => { if (!root.clientWidth || Math.abs(root.clientWidth - width) < 8) return; width = root.clientWidth; clearTimeout(timer); timer = setTimeout(() => render(...last), 120); }).observe(root);
  }
  window.sgWalletCharts = { render };
})();
