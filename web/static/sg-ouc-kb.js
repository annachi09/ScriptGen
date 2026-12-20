/* =====================================================================
   ScriptGen - All About OUC, redesigned (RJ 2026-12-20): "redo the knowledge base, it is not engaging so plain. make
   good format and good layouts.. illustrations, workflow, examples drawings.. labels, like a professional website
   presentation using modern way of design." Scope chosen: All About OUC only (OUC Atlas stays as it is).

   Views
   - Home: hero with search + OUC in numbers, "Start here" journey (10 stages, click = topic), "Read this first" cards,
     then the topics grouped (Readings, Billing, Payments ...) as cards.
   - Topic: banner (group colour, icon, plain intro, source), "At a glance" (tables / codes / batches / watch out),
     "How it works" workflow timeline, "Status lifecycle" drawing with a Play button, "Common traps", then the note
     itself as numbered chapters: tables styled, codes / tables / batches as labelled chips, "A -> B -> C" chains drawn
     as flows, "001 x; 002 y; ..." code lists as chip grids, numbered lists as step timelines, SQL in code blocks with
     Copy. Sticky contents on the side, previous / next and related topics at the end.
   - Search: matches grouped per topic with the words highlighted; click = open the topic at that chapter.
   Data: GET /api/ouc-knowledge/topics | topic?id= | search (web/ouc_knowledge.py); drawings from window.OUC_ATLAS
   (sg-ouc-atlas-data*.js, matched by `note` = topic id); icons / plain lines from window.OUC_KB (sg-ouc-kb-meta.js).
   "Verify against DB" and "Who sets NOTEMP?" are kept (POST /api/ouc-knowledge/verify | notemp-writers, read only).
   ===================================================================== */
(function () {
  const PAGE = "oucknowledge";
  const root = () => document.getElementById("okb-root");
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const fmt = (n) => Number(n || 0).toLocaleString();
  const st = { list: null, view: "home", topic: null, cache: {}, codes: null, q: "", searchSeq: 0, loaded: false };
  const K = () => window.OUC_KB || { groups: {}, topics: {} };
  const A = () => window.OUC_ATLAS || {};
  const LANE_COLOR = { com: "#6366f1", tech: "#14b8a6", bill: "#f59e0b", pay: "#22c55e", debt: "#ef4444" };

  const gmeta = (g) => K().groups[g] || { label: g, icon: "📘", color: "#64748b", blurb: "" };
  const tmeta = (t) => K().topics[t.id] || ["📘", t.summary || ""];
  const splitTitle = (title) => {
    let t = String(title || "").replace(/[`*]/g, "").trim();
    t = t.charAt(0).toUpperCase() + t.slice(1);
    const m = /^(.*?)\s*\(([a-z]{2,6}(?:\/[a-z]{1,6})?(?:[ ,+][a-z /+]{0,24})?)\)\s*$/.exec(t);   // module tag like (gccc/cs)
    return m ? [m[1], m[2]] : [t, ""];
  };

  // ---------------------------------------------------------------- inline formatting
  const RX_TABLE = /^(?:OUC_[A-Z_]+\.)?(?:GC[A-Z]{1,5}|EWA|SUPPORT)_[A-Z0-9_]+$/;
  const RX_BATCH = /^(?:INCMS[A-Z]{3}\d{2,3}|EWA[A-Z]{3,7}\d{2,3})$/;
  const RX_CODE = /^(?=(?:\D*\d){2})(?=[A-Z0-9]*[A-Z])[A-Z0-9]{6,12}$/;
  function chip(raw) {
    const s = raw.trim();
    if (RX_TABLE.test(s)) return `<span class="okb-c okb-tbl" title="Table">${esc(s)}</span>`;
    if (RX_BATCH.test(s)) return `<span class="okb-c okb-bat" title="Batch">${esc(s)}</span>`;
    if (RX_CODE.test(s)) {
      const hit = st.codes && (st.codes[s] || st.codes[s.toUpperCase()]);
      return hit ? `<span class="okb-c okb-code okb-ok" title="${esc(hit.table)}: ${esc(hit.name)} (checked in the DB)">${esc(s)} <i>${esc(hit.name)}</i></span>`
        : `<span class="okb-c okb-code" title="Code">${esc(s)}</span>`;
    }
    return `<code class="okb-mono">${esc(s)}</code>`;
  }
  function inline(md) {
    const keep = [];
    let s = String(md ?? "").replace(/`([^`]+)`/g, (_, c) => { keep.push(chip(c)); return `\u0000${keep.length - 1}\u0000`; });
    s = esc(s)
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s).,;:]|$)/g, "$1<em>$2</em>")
      .replace(/\s(?:-&gt;|→)\s/g, ' <span class="okb-arr">→</span> ')
      .replace(/\b(INCMS[A-Z]{3}\d{2,3}|[0-9]{4}[A-Z]{6}|EST[A-Z]{2,3}\d{4,5}|STTOBILL\d{2}|COMPLST\d{3})\b/g, (m) => {
        keep.push(chip(m)); return `\u0000${keep.length - 1}\u0000`;
      });
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => keep[+i]);
  }
  const plain = (md) => String(md ?? "").replace(/[`*]/g, "");

  // "A -> B -> C" with short parts = a little flow
  function chain(text) {
    const parts = String(text).split(/\s*(?:->|→)\s*/);
    let tail = "";
    if (parts.length >= 3) {   // "a -> b -> c; and a remark" : the remark goes under the drawing
      const last = parts[parts.length - 1], cut = last.search(/[;.]\s/);
      if (plain(last).length > 70 && cut > 0) { parts[parts.length - 1] = last.slice(0, cut); tail = last.slice(cut + 1).trim(); }
    }
    if (parts.length < 3 || parts.some((p) => !p.trim() || plain(p).length > 70)) return null;
    return `<div class="okb-chain">${parts.map((p, i) => `<span class="okb-chain-step"><b>${i + 1}</b>${inline(p)}</span>`)
      .join('<span class="okb-chain-arr" aria-hidden="true"></span>')}</div>${tail ? `<p class="okb-muted">${inline(tail)}</p>` : ""}`;
  }
  // "001 cancelled; 002 in resolution; ..." = a grid of code chips
  function codeGrid(text) {
    const parts = String(text).replace(/\.$/, "").split(/;\s+/);
    if (parts.length < 5) return null;
    const rx = /^\s*\**`?([0-9A-Z][0-9A-Z/._-]{1,14})`?\**[\s:=]+(.+)$/;
    const ok = parts.map((p) => rx.exec(p)).filter(Boolean);
    if (ok.length < parts.length * 0.7) return null;
    return `<div class="okb-codes">${ok.map((m) => `<div class="okb-codecell"><span>${esc(m[1])}</span>${inline(m[2])}</div>`).join("")}</div>`;
  }

  // ---------------------------------------------------------------- note blocks -> chapters
  function callout(kind, icon, title, html) {
    return `<div class="okb-call okb-call-${kind}"><span class="okb-call-ic" aria-hidden="true">${icon}</span><div>${title ? `<b>${title}</b>` : ""}${html}</div></div>`;
  }
  function para(text) {
    const t = text.trim();
    if (/^>/.test(t)) return callout("tip", "💡", "Good to know", `<p>${inline(t.replace(/^>\s*/, ""))}</p>`);
    if (/^\W*(not verified|gap|unconfirmed|caution|warning|important)\b/i.test(t)) return callout("warn", "⚠️", "", `<p>${inline(t)}</p>`);
    if (/^\*\*.{3,}?\*\*/.test(t) && t.length < 700) return callout("key", "🔑", "", `<p>${inline(t)}</p>`);
    return codeGrid(t) || chain(t) || `<p>${inline(t)}</p>`;
  }
  function block(b) {
    if (b.t === "p") return para(b.text);
    if (b.t === "code") {
      return `<div class="okb-pre"><div class="okb-pre-h"><span>SQL / code</span><button type="button" class="okb-copy">Copy</button></div><pre>${esc(b.text)}</pre></div>`;
    }
    if (b.t === "table") {
      return `<div class="okb-tablewrap"><table class="okb-table"><thead><tr>${b.head.map((h) => `<th>${inline(h)}</th>`).join("")}</tr></thead>
        <tbody>${b.rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
    }
    if (b.t === "ol") {
      return `<ol class="okb-steps">${b.items.map((it, i) => `<li><span class="okb-step-n">${(b.nums && b.nums[i]) || i + 1}</span><div>${codeGrid(it) || chain(it) || inline(it)}</div></li>`).join("")}</ol>`;
    }
    if (b.t === "ul") {
      return `<ul class="okb-list">${b.items.map((it) => {
        const m = /^\*\*([^*]{2,60})\*\*\s*[:\-–]?\s*(.*)$/.exec(it);
        const body = m ? `<b class="okb-li-k">${inline(m[1])}</b> ${codeGrid(m[2]) || inline(m[2])}` : (codeGrid(it) || chain(it) || inline(it));
        return `<li>${body}</li>`;
      }).join("")}</ul>`;
    }
    if (b.t === "h") return `<h4 class="okb-h${b.level}">${inline(b.text)}</h4>`;
    return "";
  }
  function chapters(blocks) {
    const intro = [], chs = [];
    let cur = null;
    for (const b of blocks) {
      if (b.t === "h" && b.level === 2) { cur = { title: b.text, blocks: [] }; chs.push(cur); continue; }
      (cur ? cur.blocks : intro).push(b);
    }
    return { intro, chs };
  }
  const slug = (s, i) => `okb-ch-${i}-${plain(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40)}`;

  // ---------------------------------------------------------------- drawings from the Atlas data
  function atlasFor(id, rawText) {
    const a = A(), P = a.plain || {};
    const stage = (a.journey || []).find((s) => s.note === id);
    const flows = (a.flows || []).filter((f) => f.note === id);
    const machines = (a.machines || []).filter((m) => m.note === id);
    const hay = String(rawText || "").toUpperCase();
    const traps = (a.traps || []).filter((t) => t.q && hay.includes(String(t.q).toUpperCase())).slice(0, 4);
    return { stage, story: stage && P.stages && P.stages[stage.id], flows, plainFlows: P.flows || {}, machines, traps };
  }
  function glance(stage, story) {
    if (!stage) return "";
    const col = (title, icon, items, render) => items && items.length ? `<div class="okb-glance-col"><div class="okb-glance-h">${icon} ${title}</div>${items.map(render).join("")}</div>` : "";
    return `<section class="okb-sec okb-glance"><h3 class="okb-sec-h"><span>At a glance</span></h3>
      ${story ? `<p class="okb-story">${esc(story.story)}${story.forYou ? `<span class="okb-foryou"><b>For you:</b> ${esc(story.forYou)}</span>` : ""}</p>` : ""}
      <div class="okb-glance-grid">
        ${col("Tables", "🗄️", stage.tables, ([t, d]) => `<div class="okb-gi">${chip(t)}<small>${esc(d)}</small></div>`)}
        ${col("Status codes", "🏷️", stage.codes, ([t, d]) => `<div class="okb-gi">${chip(t)}<small>${esc(d)}</small></div>`)}
        ${col("Batches", "⚙️", stage.batches, ([t, d]) => `<div class="okb-gi">${chip(t)}<small>${esc(d)}</small></div>`)}
      </div>
      ${stage.watch ? callout("warn", "👀", "Watch out", `<p>${esc(stage.watch)}</p>`) : ""}</section>`;
  }
  function workflow(f, pf) {
    const ps = (pf && pf.steps) || [];
    return `<section class="okb-sec okb-flow" style="--lane:${LANE_COLOR[f.lane] || "#6366f1"}">
      <h3 class="okb-sec-h"><span>How it works · ${esc(f.title)}</span>${f.tag ? `<em>${esc(f.tag)}</em>` : ""}</h3>
      ${pf && pf.intro ? `<p class="okb-story">${esc(pf.intro)}</p>` : f.intro ? `<p class="okb-story">${esc(f.intro)}</p>` : ""}
      <ol class="okb-timeline">${f.steps.map((s, i) => {
        const p = ps[i] || {};
        return `<li class="okb-tl">
          <span class="okb-tl-dot">${i + 1}</span>
          <div class="okb-tl-card">
            <div class="okb-tl-t">${esc(p.t || s.t)}</div>
            <p>${esc(p.say || s.d || "")}</p>
            ${p.why ? `<p class="okb-tl-why"><b>Why it matters:</b> ${esc(p.why)}</p>` : ""}
            <div class="okb-tl-tags">
              ${s.who ? `<span class="okb-who" title="Who does it">👤 ${esc(s.who)}</span>` : ""}
              ${s.from && s.to ? `<span class="okb-move">${chip(s.from)}<span class="okb-arr">→</span>${chip(s.to)}</span>` : ""}
              ${(s.tb || []).map(chip).join("")}${(s.st || []).filter((c) => c !== s.from && c !== s.to).map(chip).join("")}
            </div>
            ${p.look ? `<p class="okb-tl-look">🔎 In ScriptGen: ${esc(p.look)}</p>` : ""}
            ${s.alt ? callout("alt", "↪️", esc(s.alt.t), `<p>${esc(s.alt.d)}</p>`) : ""}
            ${s.warn ? callout("warn", "⚠️", "", `<p>${esc(s.warn)}</p>`) : ""}
          </div></li>`;
      }).join("")}</ol></section>`;
  }
  function machineSvg(m) {
    const W = 150, H = 50, GX = 185, GY = 82, P = 18;
    const nodes = m.nodes || [];
    const pos = {};
    nodes.forEach((n) => { pos[n.id] = { x: P + n.col * GX, y: P + n.row * GY }; });
    const maxX = Math.max(...nodes.map((n) => pos[n.id].x)) + W + P;
    const maxY = Math.max(...nodes.map((n) => pos[n.id].y)) + H + P + 10;
    const lane = LANE_COLOR[m.lane] || "#6366f1";
    const tone = (k) => ({ start: "#6366f1", end: "#22c55e", warn: "#f59e0b", infer: "#94a3b8" }[k] || lane);
    const labels = [];
    const edge = (e, i) => {
      const a = pos[e.f], b = pos[e.t];
      if (!a || !b) return "";
      const ax = a.x + W / 2, ay = a.y + H / 2, bx = b.x + W / 2, by = b.y + H / 2;
      const dx = bx - ax, dy = by - ay;
      const clip = (x, y, sx, sy) => { // from centre toward (sx,sy) to the box edge
        const tx = Math.abs(sx) > 1e-6 ? (W / 2 + 4) / Math.abs(sx) : Infinity, ty = Math.abs(sy) > 1e-6 ? (H / 2 + 4) / Math.abs(sy) : Infinity;
        const t = Math.min(tx, ty); return [x + sx * t, y + sy * t];
      };
      const len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len;
      const [x1, y1] = clip(ax, ay, ux, uy), [x2, y2] = clip(bx, by, -ux, -uy);
      const bend = (e.kind === "weak" ? 18 : 0) * (i % 2 ? 1 : -1);
      const mx = (x1 + x2) / 2 - uy * bend, my = (y1 + y2) / 2 + ux * bend;
      labels.push(e.l ? `<g class="okb-elabel"><title>${esc(e.l)}</title><text x="${mx}" y="${my + 3}" text-anchor="middle">${esc(e.l.length > 26 ? e.l.slice(0, 25) + "…" : e.l)}</text></g>` : "");
      return `<g class="okb-edge${e.kind ? ` is-${e.kind}` : ""}"><path d="M${x1},${y1} Q${mx},${my} ${x2},${y2}" marker-end="url(#okb-arrow)"/><title>${esc(e.l || "")}</title></g>`;
    };
    return `<svg class="okb-sm" viewBox="0 0 ${maxX} ${maxY}" role="img" aria-label="${esc(m.title)} state diagram">
      <defs><marker id="okb-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="currentColor"/></marker></defs>
      ${(m.edges || []).map(edge).join("")}
      ${nodes.map((n) => `<g class="okb-node" data-n="${esc(n.id)}" style="--t:${tone(n.kind)}"><title>${esc(n.label)} - ${esc(n.sub || "")}</title>
        <rect x="${pos[n.id].x}" y="${pos[n.id].y}" width="${W}" height="${H}" rx="12"/>
        <text class="okb-node-c" x="${pos[n.id].x + W / 2}" y="${pos[n.id].y + 21}" text-anchor="middle">${esc(n.label)}</text>
        <text class="okb-node-s" x="${pos[n.id].x + W / 2}" y="${pos[n.id].y + 38}" text-anchor="middle">${esc((n.sub || "").slice(0, 26))}</text></g>`).join("")}
      ${labels.join("")}
    </svg>`;
  }
  function lifecycle(m, i) {
    return `<section class="okb-sec okb-life" data-m="${i}">
      <h3 class="okb-sec-h"><span>Status lifecycle · ${esc(m.title)}</span><em>${esc(m.col || "")}</em>
        ${m.play && m.play.length ? `<button type="button" class="okb-play" data-play="${i}">▶ Play the usual road</button>` : ""}</h3>
      ${m.intro ? `<p class="okb-story">${esc(m.intro)}</p>` : ""}
      <div class="okb-sm-wrap">${machineSvg(m)}</div>
      <div class="okb-legend"><span style="--t:#6366f1">start</span><span style="--t:#22c55e">end</span><span style="--t:#f59e0b">needs attention</span><span class="dash">dashed = exception road</span></div>
    </section>`;
  }
  function trapsHtml(traps) {
    if (!traps.length) return "";
    return `<section class="okb-sec"><h3 class="okb-sec-h"><span>Common traps</span></h3><div class="okb-traps">${traps.map((t) => `
      <div class="okb-trap"><div class="okb-trap-t">🪤 ${esc(t.t)}</div>
        <div class="okb-trap-row"><span class="okb-trap-k no">Looks like</span><p>${esc(t.looks)}</p></div>
        <div class="okb-trap-row"><span class="okb-trap-k yes">Actually</span><p>${inline(t.is)}</p></div></div>`).join("")}</div></section>`;
  }

  // ---------------------------------------------------------------- views
  function hero() {
    const n = st.list ? st.list.topics.length : 0;
    const nums = (A().numbers || []).slice(0, 4);
    return `<header class="okb-hero">
      <div class="okb-hero-txt">
        <div class="okb-eyebrow">ScriptGen knowledge base</div>
        <h1>All About OUC</h1>
        <p>How OUC / EWA really works: the records, the statuses, the batches and the traps, explained with drawings and examples.</p>
        <div class="okb-search"><span aria-hidden="true">🔎</span>
          <input id="okb-q" type="search" autocomplete="off" placeholder="Search a code, table, batch or word… e.g. ESTFAC0012, NOTEMP, move-in" value="${esc(st.q)}" />
        </div>
        <div class="okb-hero-actions">
          <button type="button" class="okb-btn" data-act="verify" title="Read only: reads the lookup tables and labels every code with its real name">✔ Verify against DB</button>
          <button type="button" class="okb-btn" data-act="writers" title="Read only: GCCOM_NOTICE_TMP grouped by status / program / user">🔍 Who sets NOTEMP?</button>
          <a class="okb-btn" href="https://cencoclaw.cencoapps.com/" target="_blank" rel="noopener">💬 Ask CencoClaw ↗</a>
        </div>
        <div class="okb-stats"><span><b>${fmt(n)}</b> topics</span><span><b>${fmt(st.list?.total_facts)}</b> facts</span><span><b>${(A().flows || []).length}</b> workflows</span><span><b>${(A().machines || []).length}</b> lifecycles</span>${st.codes ? `<span class="ok">✔ codes checked in DB</span>` : ""}</div>
      </div>
      <div class="okb-hero-art" aria-hidden="true">${heroArt()}</div>
      ${nums.length ? `<div class="okb-numbers">${nums.map((x) => `<div><b>${x.n >= 1e6 ? (x.n / 1e6).toFixed(x.n >= 1e8 ? 0 : 1) + "M" : fmt(x.n)}</b><span>${esc(x.label)}</span><small>${esc(x.tbl)}</small></div>`).join("")}<em>PRE snapshot row counts</em></div>` : ""}
    </header>
    <div id="okb-panel"></div>`;
  }
  function heroArt() {
    const pts = [[40, 60, "#a5b4fc"], [120, 30, "#5eead4"], [200, 70, "#fcd34d"], [150, 130, "#86efac"], [70, 150, "#fca5a5"], [230, 150, "#c4b5fd"]];
    const links = [[0, 1], [1, 2], [1, 3], [0, 4], [3, 4], [2, 5], [3, 5]];
    return `<svg viewBox="0 0 270 190">${links.map(([a, b]) => `<line x1="${pts[a][0]}" y1="${pts[a][1]}" x2="${pts[b][0]}" y2="${pts[b][1]}"/>`).join("")}
      ${pts.map(([x, y, c], i) => `<circle cx="${x}" cy="${y}" r="${i === 1 ? 16 : 11}" fill="${c}"><animate attributeName="r" values="${i === 1 ? "15;18;15" : "10;12;10"}" dur="${3 + i * 0.4}s" repeatCount="indefinite"/></circle>`).join("")}</svg>`;
  }
  function journey() {
    const a = A(), J = a.journey || [], P = (a.plain || {}).stages || {};
    if (!J.length) return "";
    return `<section class="okb-block"><div class="okb-block-h"><h2>Start here: one account's life</h2><p>Ten stages, from a customer to an unpaid notice. Click a stage to open its topic.</p></div>
      <div class="okb-journey">${J.map((s, i) => `<button type="button" class="okb-stage" data-open="${esc(s.note)}" style="--lane:${LANE_COLOR[s.lane] || "#6366f1"}">
        <span class="okb-stage-n">${i + 1}</span><span class="okb-stage-lane">${esc((a.lanes || {})[s.lane]?.name || "")}</span>
        <b>${esc(s.title)}</b><small>${esc(((P[s.id] || {}).story || s.short || "").split(". ")[0])}.</small></button>`).join('<span class="okb-stage-arr" aria-hidden="true"></span>')}</div></section>`;
  }
  function readFirst() {
    const R = ((A().plain || {}).readFirst) || [];
    if (!R.length) return "";
    return `<section class="okb-block"><div class="okb-block-h"><h2>Read this first</h2><p>Five ideas that answer most "why" questions.</p></div>
      <div class="okb-ideas">${R.map((r) => `<div class="okb-idea"><span>${esc(r.n)}</span><b>${esc(r.h)}</b><p>${esc(r.p)}</p></div>`).join("")}</div></section>`;
  }
  function topicCard(t) {
    const [icon, line] = tmeta(t), g = gmeta(t.group), [main, tag] = splitTitle(t.title);
    const at = atlasFor(t.id, "");
    const badges = [at.flows.length ? "🔀 workflow" : "", at.machines.length ? "🔄 lifecycle" : "", t.tables ? `▦ ${t.tables} table${t.tables > 1 ? "s" : ""}` : "", `⏱ ${Math.max(1, Math.round(t.words / 200))} min`].filter(Boolean);
    return `<button type="button" class="okb-card" data-open="${esc(t.id)}" style="--g:${g.color}">
      <span class="okb-card-ic">${icon}</span>
      <span class="okb-card-t">${esc(main)}</span>${tag ? `<span class="okb-card-tag">${esc(tag)}</span>` : ""}
      <span class="okb-card-p">${esc(line || t.summary)}</span>
      <span class="okb-card-b">${badges.map((b) => `<i>${esc(b)}</i>`).join("")}</span></button>`;
  }
  function home() {
    const L = st.list;
    const groups = (L.groups || []).map((g) => ({ ...g, items: L.topics.filter((t) => t.group === g.id) })).filter((g) => g.items.length);
    return `${hero()}${journey()}${readFirst()}
      <nav class="okb-groupnav">${groups.map((g) => `<a href="#okb-g-${g.id}" style="--g:${gmeta(g.id).color}">${gmeta(g.id).icon} ${esc(gmeta(g.id).label)} <i>${g.items.length}</i></a>`).join("")}</nav>
      ${groups.map((g) => { const m = gmeta(g.id); return `<section class="okb-block okb-group" id="okb-g-${g.id}" style="--g:${m.color}">
        <div class="okb-group-h"><span class="okb-group-ic">${m.icon}</span><div><h2>${esc(m.label)}</h2><p>${esc(m.blurb)}</p></div><em>${g.items.length} topics</em></div>
        <div class="okb-cards">${g.items.map(topicCard).join("")}</div></section>`; }).join("")}
      ${trust()}`;
  }
  function trust() {
    const t = st.list.trust || [];
    return `<details class="okb-trust"><summary>ℹ How far to trust these notes</summary>
      ${t.map((x) => x.startsWith("§") ? `<h4>${esc(x.slice(1))}</h4>` : `<p>${inline(x)}</p>`).join("") || "<p>No reliability note found.</p>"}
      <p class="okb-src">Source: ${esc(st.list.source)}. Code-derived from the OUC repository, not production data, until checked with Verify against DB.</p></details>`;
  }

  function topicView(d) {
    const t = st.list.topics.find((x) => x.id === d.id) || { id: d.id, title: d.title, group: d.group, summary: d.summary };
    const g = gmeta(d.group), [icon, line] = tmeta(t), [main, tag] = splitTitle(d.title);
    const raw = JSON.stringify(d.blocks);
    const at = atlasFor(d.id, raw);
    const { intro, chs } = chapters(d.blocks);
    const source = intro.find((b) => b.t === "p" && /^\W*source\b/i.test(b.text));
    const related = intro.find((b) => b.t === "p" && /^\W*related\b/i.test(b.text));
    const introRest = intro.filter((b) => b !== source && b !== related);
    const same = st.list.topics.filter((x) => x.group === d.group);
    const idx = same.findIndex((x) => x.id === d.id);
    const prev = same[idx - 1], next = same[idx + 1];
    const words = Math.max(1, Math.round(raw.length / 1200));
    const toc = [
      at.stage ? ["okb-s-glance", "At a glance"] : null,
      ...at.flows.map((f, i) => [`okb-s-flow-${i}`, `How it works: ${f.title}`]),
      ...at.machines.map((m, i) => [`okb-s-life-${i}`, `Lifecycle: ${m.title}`]),
      at.traps.length ? ["okb-s-traps", "Common traps"] : null,
      ...chs.map((c, i) => [slug(c.title, i), plain(c.title)]),
    ].filter(Boolean);
    return `<div class="okb-topic" style="--g:${g.color}">
      <div class="okb-crumbs"><button type="button" data-home>All About OUC</button><span>›</span><button type="button" data-home data-group="${esc(d.group)}">${esc(g.label)}</button><span>›</span><b>${esc(main)}</b></div>
      <header class="okb-banner">
        <span class="okb-banner-ic">${icon}</span>
        <div><div class="okb-eyebrow">${g.icon} ${esc(g.label)}${tag ? ` · <span class="okb-mono-l">${esc(tag)}</span>` : ""}</div>
          <h1>${esc(main)}</h1><p class="okb-lead">${esc(line || d.summary)}</p>
          <div class="okb-meta"><span>⏱ ${words} min read</span><span>📚 ${chs.length} chapters</span>${at.flows.length ? `<span>🔀 ${at.flows.length} workflow</span>` : ""}${at.machines.length ? `<span>🔄 ${at.machines.length} lifecycle</span>` : ""}
            <span class="${st.codes ? "ok" : "warn"}">${st.codes ? "✔ codes checked in DB" : "Code-derived, not DB-verified"}</span></div>
          ${source ? `<p class="okb-source">${inline(source.text)}</p>` : ""}${related ? `<p class="okb-source">${inline(related.text)}</p>` : ""}
        </div></header>
      <div class="okb-layout">
        <article class="okb-article">
          ${introRest.length ? `<section class="okb-sec okb-intro">${introRest.map(block).join("")}</section>` : ""}
          ${at.stage ? `<div id="okb-s-glance">${glance(at.stage, at.story)}</div>` : ""}
          ${at.flows.map((f, i) => `<div id="okb-s-flow-${i}">${workflow(f, at.plainFlows[f.id])}</div>`).join("")}
          ${at.machines.map((m, i) => `<div id="okb-s-life-${i}">${lifecycle(m, i)}</div>`).join("")}
          ${at.traps.length ? `<div id="okb-s-traps">${trapsHtml(at.traps)}</div>` : ""}
          ${chs.map((c, i) => `<section class="okb-sec okb-ch" id="${slug(c.title, i)}"><h3 class="okb-sec-h"><span class="okb-ch-n">${String(i + 1).padStart(2, "0")}</span><span>${inline(c.title)}</span></h3>
            ${c.blocks.map(block).join("") || `<p class="okb-muted">-</p>`}</section>`).join("")}
          <nav class="okb-pn">${prev ? `<button type="button" data-open="${esc(prev.id)}"><small>← Previous</small><b>${esc(splitTitle(prev.title)[0])}</b></button>` : "<span></span>"}
            ${next ? `<button type="button" data-open="${esc(next.id)}" class="r"><small>Next →</small><b>${esc(splitTitle(next.title)[0])}</b></button>` : "<span></span>"}</nav>
          <section class="okb-block"><div class="okb-block-h"><h2>More in ${esc(g.label)}</h2></div>
            <div class="okb-cards">${same.filter((x) => x.id !== d.id).slice(0, 6).map(topicCard).join("")}</div></section>
        </article>
        <aside class="okb-toc"><div class="okb-toc-h">On this page</div>${toc.map(([id, label]) => `<a href="#${id}" data-toc="${id}">${esc(label)}</a>`).join("")}
          <button type="button" class="okb-top" data-top>↑ Back to top</button></aside>
      </div></div>`;
  }

  function hl(text, q) {
    const words = q.split(/\s+/).filter((w) => w.length > 1).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    let h = esc(plain(text));
    if (words.length) h = h.replace(new RegExp(`(${words.join("|")})`, "gi"), "<mark>$1</mark>");
    return h;
  }
  function searchView(d) {
    const q = st.q.trim();
    const by = {};
    (d.entries || []).forEach((e) => { (by[e.module] = by[e.module] || []).push(e); });
    const tq = q.toLowerCase();
    const titleHits = st.list.topics.filter((t) => t.title.toLowerCase().includes(tq) || (tmeta(t)[1] || "").toLowerCase().includes(tq));
    const ids = Object.keys(by).sort((a, b) => by[b].length - by[a].length);
    return `${hero()}<section class="okb-block"><div class="okb-block-h"><h2>Results for “${esc(q)}”</h2>
        <p>${fmt(d.total)} matching facts in ${ids.length} topics${d.total > d.shown ? ` · best ${fmt(d.shown)} shown` : ""}. <button type="button" class="okb-link" data-clear>Clear search</button></p></div>
      ${titleHits.length ? `<div class="okb-cards">${titleHits.slice(0, 6).map(topicCard).join("")}</div>` : ""}
      <div class="okb-results">${ids.map((id) => {
        const t = st.list.topics.find((x) => x.id === id) || { id, title: id, group: "platform" };
        const g = gmeta(t.group);
        return `<div class="okb-res" style="--g:${g.color}"><button type="button" class="okb-res-h" data-open="${esc(id)}"><span>${tmeta(t)[0]}</span><b>${esc(splitTitle(t.title)[0])}</b><i>${by[id].length} match${by[id].length > 1 ? "es" : ""}</i><em>${esc(g.label)}</em></button>
          ${by[id].slice(0, 4).map((e) => `<button type="button" class="okb-res-row" data-open="${esc(id)}" data-sec="${esc(e.section)}"><small>${esc(e.section || "Intro")}</small><span>${hl(e.text, q).slice(0, 600)}</span></button>`).join("")}</div>`;
      }).join("") || `<div class="okb-empty">Nothing found. Try a shorter word or a code (e.g. <b>0012</b>, <b>NISS</b>).</div>`}</div></section>`;
  }

  // ---------------------------------------------------------------- render + events
  function draw(html) {
    const r = root(); if (!r) return;
    r.innerHTML = html;
    const q = r.querySelector("#okb-q");
    if (q && st.view === "search") { q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
  }
  async function showHome(groupId) {
    st.view = "home"; draw(home());
    if (groupId) document.getElementById(`okb-g-${groupId}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
    else root()?.scrollIntoView({ block: "start" });
  }
  async function openTopic(id, sec) {
    try {
      const d = st.cache[id] || (st.cache[id] = await api(`/api/ouc-knowledge/topic?id=${encodeURIComponent(id)}`, { quiet: true }));
      if (!d.found) { showToast("Topic not found.", true); return; }
      st.view = "topic"; st.topic = id; draw(topicView(d));
      let target = null;
      if (sec) {
        const want = plain(sec).split(" › ")[0].toLowerCase();
        target = [...root().querySelectorAll(".okb-ch")].find((c) => c.querySelector(".okb-sec-h").textContent.toLowerCase().includes(want));
      }
      (target || root()).scrollIntoView({ behavior: target ? "smooth" : "auto", block: "start" });
      spyToc();
    } catch (err) { showToast(err.message, true); }
  }
  let tmr = null;
  function onSearchInput(v) {
    st.q = v;
    clearTimeout(tmr);
    tmr = setTimeout(async () => {
      const q = st.q.trim();
      if (q.length < 2) { if (st.view === "search") showHome(); return; }
      const seq = ++st.searchSeq;
      try {
        const d = await api(`/api/ouc-knowledge/search?q=${encodeURIComponent(q)}`, { quiet: true });
        if (seq !== st.searchSeq) return;
        st.view = "search"; draw(searchView(d));
      } catch (err) { showToast(err.message, true); }
    }, 280);
  }
  function spyToc() {
    const links = [...root().querySelectorAll("[data-toc]")];
    if (!links.length || !("IntersectionObserver" in window)) return;
    const io = new IntersectionObserver((ents) => {
      ents.forEach((e) => { if (e.isIntersecting) links.forEach((l) => l.classList.toggle("is-on", l.dataset.toc === e.target.id)); });
    }, { rootMargin: "-20% 0px -70% 0px" });
    links.forEach((l) => { const t = document.getElementById(l.dataset.toc); if (t) io.observe(t); });
  }
  function play(btn) {
    const sec = btn.closest(".okb-life"), m = ((A().machines || []).filter((x) => x.note === st.topic))[+btn.dataset.play];
    if (!m || !sec) return;
    const nodes = sec.querySelectorAll(".okb-node");
    let i = 0;
    btn.disabled = true;
    const tick = () => {
      nodes.forEach((n) => n.classList.toggle("is-lit", n.dataset.n === m.play[i]));
      if (++i <= m.play.length) setTimeout(tick, 900);
      else { nodes.forEach((n) => n.classList.remove("is-lit")); btn.disabled = false; }
    };
    tick();
  }

  async function verify(btn) {
    btn.disabled = true; const old = btn.textContent; btn.textContent = "⏳ Reading lookup tables…";
    try {
      const d = await api("/api/ouc-knowledge/verify", { method: "POST", body: {} });
      st.codes = d.codes;
      showToast(`Verified: ${d.found} of ${d.total} lookup tables read. Codes now show their real name.`);
      const panel = `<details class="okb-vpanel" open><summary>✔ ${d.found} of ${d.total} lookup tables read - codes in the notes now carry their DB name</summary><div class="okb-vgrid">${d.tables.map((t) => `
        <div class="okb-vcard ${t.rows.length ? "" : "bad"}"><b>${esc(t.label)}</b><small>${esc(t.schema ? `${t.schema}.${t.table}` : t.table)}</small>
          <span>${t.rows.length ? `${t.rows.length} codes · ${t.missing_in_notes.length ? `${t.missing_in_notes.length} not in the notes` : "all in the notes"}` : esc(t.note || "not read")}</span></div>`).join("")}</div></details>`;
      if (st.view === "topic") await openTopic(st.topic); else if (st.view === "home") showHome();
      const p = document.getElementById("okb-panel"); if (p) p.innerHTML = panel;
    } catch (err) { showToast(err.message, true); }
    finally { btn.disabled = false; btn.textContent = old; }
  }
  async function writers(btn) {
    btn.disabled = true;
    const p = document.getElementById("okb-panel");
    try {
      const d = await api("/api/ouc-knowledge/notemp-writers", { method: "POST", body: {} });
      const cols = d.columns || (d.rows[0] ? Object.keys(d.rows[0]) : []);
      if (p) p.innerHTML = `<div class="card okb-wcard"><div class="card-header"><h2>GCCOM_NOTICE_TMP: who sets which status</h2></div>${d.note ? `<p class="okb-muted">${esc(d.note)}</p>` : ""}
        ${d.rows.length ? `<div class="grid-wrap"><table class="data-grid"><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${d.rows.map((r) => `<tr>${cols.map((c) => `<td>${esc(r[c])}</td>`).join("")}</tr>`).join("")}</tbody></table></div>` : ""}</div>`;
      if (typeof sgAddQueryButtons === "function") sgAddQueryButtons();
    } catch (err) { showToast(err.message, true); }
    finally { btn.disabled = false; }
  }

  function bind() {
    const r = root(); if (!r || r.dataset.bound) return;
    r.dataset.bound = "1";
    r.addEventListener("input", (e) => { if (e.target.id === "okb-q") onSearchInput(e.target.value); });
    r.addEventListener("keydown", (e) => { if (e.target.id === "okb-q" && e.key === "Escape") { e.target.value = ""; onSearchInput(""); } });
    r.addEventListener("click", (e) => {
      const o = e.target.closest("[data-open]");
      if (o) { e.preventDefault(); openTopic(o.dataset.open, o.dataset.sec); return; }
      const h = e.target.closest("[data-home]");
      if (h) { st.q = ""; showHome(h.dataset.group); return; }
      if (e.target.closest("[data-clear]")) { st.q = ""; showHome(); return; }
      if (e.target.closest("[data-top]")) { root().scrollIntoView({ behavior: "smooth" }); return; }
      const a = e.target.closest("[data-act]");
      if (a) { (a.dataset.act === "verify" ? verify : writers)(a); return; }
      const pl = e.target.closest("[data-play]");
      if (pl) { play(pl); return; }
      const cp = e.target.closest(".okb-copy");
      if (cp) {
        const txt = cp.closest(".okb-pre").querySelector("pre").textContent;
        navigator.clipboard.writeText(txt).then(() => { cp.textContent = "Copied ✓"; setTimeout(() => { cp.textContent = "Copy"; }, 1500); }, () => showToast("Could not copy.", true));
        return;
      }
      const t = e.target.closest("[data-toc], .okb-groupnav a");
      if (t) { e.preventDefault(); document.getElementById((t.getAttribute("href") || "").slice(1))?.scrollIntoView({ behavior: "smooth", block: "start" }); }
    });
  }

  function onOpen() {
    if (st.loading) return st.loading;
    if (!root()) return Promise.resolve();
    return (st.loading = load());
  }
  async function load() {
    st.loaded = true;
    bind();
    root().innerHTML = `<div class="okb-loading"><span></span><span></span><span></span></div>`;
    try {
      st.list = await api("/api/ouc-knowledge/topics", { quiet: true });
      showHome();
    } catch (err) {
      st.loaded = false; st.loading = null;
      root().innerHTML = `<div class="okb-empty">⚠ ${esc(err.message)}</div>`;
    }
  }
  document.querySelector(`.nav-item[data-page="${PAGE}"]`)?.addEventListener("click", () => setTimeout(onOpen, 0));
  const sec = document.getElementById(`page-${PAGE}`);
  if (sec) {
    new MutationObserver(() => { if (sec.classList.contains("is-active") || sec.classList.contains("active") || sec.offsetParent) onOpen(); })
      .observe(sec, { attributes: true, attributeFilter: ["class", "style", "hidden"] });
    if (sec.offsetParent) onOpen();
  }
  async function searchFor(q) {   // used by the OUC Atlas "Open in All About OUC" links
    await onOpen();
    if (!st.list) return;
    st.q = String(q || "");
    if (st.view !== "search") showHome();
    const i = root()?.querySelector("#okb-q"); if (i) i.value = st.q;
    onSearchInput(st.q);
  }
  window.oucKb = { open: openTopic, home: showHome, search: searchFor };
})();
