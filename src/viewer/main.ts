// The Change Map viewer: nested boxes (system → module → file) with semantic zoom.
// ELK computes the nested-box geometry; Cytoscape draws it. Boxes are plain nodes with explicit
// sizes (not Cytoscape compounds), so ELK's padding and header space are honored exactly.

import cytoscape from "cytoscape";
import ELK from "elkjs/lib/elk.bundled.js";
import type { ElkNode } from "elkjs/lib/elk-api";
import { unchangedFileNode } from "../paths.ts";
import type { PackedGraph } from "../render.ts";
import type { GraphNode, Status, Tag } from "../types.ts";

const graph: PackedGraph = JSON.parse(document.getElementById("wadid-graph")!.textContent!);
for (const p of graph.unchangedFiles) graph.nodes.push(unchangedFileNode(p));
const elk = new ELK();

const ROOT = "__root__";
const PAGE = 40; // unchanged nodes revealed per "+N more" click
const STATUSES: Status[] = ["added", "modified", "renamed", "deleted", "unchanged"];

// ---------- index ----------

const byId = new Map<string, GraphNode>();
const kids = new Map<string, GraphNode[]>();
for (const n of graph.nodes) {
  byId.set(n.id, n);
  const key = n.parent ?? ROOT;
  if (!kids.has(key)) kids.set(key, []);
  kids.get(key)!.push(n);
}
const files = graph.nodes.filter((n) => n.kind === "file");
const isContainer = (n: GraphNode) => n.kind !== "file";

// ---------- view state ----------

const state = {
  expanded: new Set<string>(),
  revealed: new Map<string, number>(), // container (or ROOT) -> unchanged children revealed
  fullCodebase: false,
  hiddenTags: new Set<Tag>(["generated", "vendor"]),
  selected: null as string | null,
};

// ---------- stats under the current filters ----------

interface VStats {
  added: number;
  deleted: number;
  files: number;
  changedFiles: number;
  addedFiles: number;
  deletedFiles: number;
  mix: { added: number; modified: number; deleted: number };
  status: Status;
}
let vstats = new Map<string, VStats>();

const fileVisible = (f: GraphNode) => !f.tags.some((t) => state.hiddenTags.has(t));

function recomputeStats() {
  vstats = new Map();
  const get = (id: string) => {
    let s = vstats.get(id);
    if (!s) {
      s = { added: 0, deleted: 0, files: 0, changedFiles: 0, addedFiles: 0, deletedFiles: 0, mix: { added: 0, modified: 0, deleted: 0 }, status: "unchanged" };
      vstats.set(id, s);
    }
    return s;
  };
  for (const f of files) {
    if (!fileVisible(f)) continue;
    const changed = f.status !== "unchanged";
    const s = get(f.id);
    Object.assign(s, { added: f.added, deleted: f.deleted, files: 1, changedFiles: changed ? 1 : 0, status: f.status });
    const churn = f.added + f.deleted;
    const mixKey = f.status === "added" ? "added" : f.status === "deleted" ? "deleted" : "modified";
    for (let id = f.parent; id; id = byId.get(id)!.parent) {
      const c = get(id);
      c.files++;
      if (!changed) continue;
      c.changedFiles++;
      c.added += f.added;
      c.deleted += f.deleted;
      c.mix[mixKey] += churn;
      if (f.status === "added") c.addedFiles++;
      if (f.status === "deleted") c.deletedFiles++;
    }
  }
  for (const [id, s] of vstats) {
    if (byId.get(id)!.kind === "file") continue;
    s.status = s.changedFiles === 0 ? "unchanged" : s.addedFiles === s.files ? "added" : s.deletedFiles === s.files ? "deleted" : "modified";
  }
}

const vs = (id: string) => vstats.get(id);
const churnOf = (id: string) => (vs(id)?.added ?? 0) + (vs(id)?.deleted ?? 0);
const isChanged = (id: string) => (vs(id)?.changedFiles ?? 0) > 0;

// Children shown inside a container: every changed child, plus the unchanged ones revealed so far.
function visibleChildren(key: string): { shown: GraphNode[]; hidden: number } {
  const all = (kids.get(key) ?? []).filter((n) => (vs(n.id)?.files ?? 0) > 0);
  const changed = all.filter((n) => isChanged(n.id)).sort((a, b) => churnOf(b.id) - churnOf(a.id) || a.label.localeCompare(b.label));
  const unchanged = all
    .filter((n) => !isChanged(n.id))
    .sort((a, b) => Number(isContainer(b)) - Number(isContainer(a)) || a.label.localeCompare(b.label));
  const limit = Math.max(state.revealed.get(key) ?? 0, state.fullCodebase ? PAGE : 0);
  return { shown: [...changed, ...unchanged.slice(0, limit)], hidden: Math.max(0, unchanged.length - limit) };
}

// ---------- sizing ----------

const measureCtx = document.createElement("canvas").getContext("2d")!;
const FONT = 14; // graph label size in px at zoom 1

function textWidth(s: string, px = FONT, weight = "normal") {
  measureCtx.font = `${weight} ${px}px ${getComputedStyle(document.body).fontFamily}`;
  return measureCtx.measureText(s).width;
}

const fmt = (n: number) => n.toLocaleString("en-US");
function churnText(id: string) {
  const s = vs(id)!;
  return s.changedFiles ? `+${fmt(s.added)} −${fmt(s.deleted)}` : "";
}

interface Leaf {
  label: string;
  w: number;
  h: number;
}

function leafFor(n: GraphNode): Leaf {
  const s = vs(n.id)!;
  const changed = s.changedFiles > 0;
  const scale = Math.log2(1 + s.added + s.deleted); // size by churn, log scale
  let title = n.label;
  let sub = "";
  if (isContainer(n)) {
    title = `▸ ${n.label}`;
    sub = changed ? `${s.changedFiles}/${fmt(s.files)} files · ${churnText(n.id)}` : `${fmt(s.files)} files`;
  } else if (changed) {
    sub = n.binary ? "binary" : churnText(n.id);
  }
  const textW = Math.max(textWidth(title, FONT, "600"), sub ? textWidth(sub, FONT, "600") : 0);
  const minW = changed ? 80 + 12 * scale : 60;
  const minH = (sub ? 48 : 32) + (changed ? 4 * scale : 0);
  return { label: sub ? `${title}\n${sub}` : title, w: Math.ceil(Math.max(textW + 24, minW)), h: Math.ceil(minH) };
}

// ---------- layout ----------

interface Item {
  id: string;
  label: string;
  kind: string;
  status: Status;
  box: boolean; // an expanded container drawn as a box around its children
  collapsed: boolean; // a container drawn as a single node
  depth: number;
  w: number;
  h: number;
  x: number;
  y: number;
  hidden?: number; // for "+N more" placeholders
  owner?: string; // for "+N more": the container it belongs to
}

const boxOptions = (minW: number) => ({
  "elk.algorithm": "rectpacking",
  "elk.padding": "[top=38,left=12,bottom=14,right=12]",
  "elk.spacing.nodeNode": "10",
  "elk.aspectRatio": "1.6",
  "elk.nodeSize.constraints": "MINIMUM_SIZE",
  "elk.nodeSize.minimum": `(${Math.ceil(minW)},60)`,
});

function moreNode(owner: string, hidden: number): ElkNode {
  const label = `+${fmt(hidden)} more`;
  return { id: `more:${owner}`, width: Math.ceil(textWidth(label) + 28), height: 32, labels: [{ text: label }] };
}

function elkFor(n: GraphNode): ElkNode {
  if (isContainer(n) && state.expanded.has(n.id)) {
    const { shown, hidden } = visibleChildren(n.id);
    const children = shown.map(elkFor);
    if (hidden > 0) children.push(moreNode(n.id, hidden));
    const header = `${n.label}   ${churnText(n.id)}`;
    return { id: n.id, layoutOptions: boxOptions(textWidth(header, FONT, "600") + 30), children };
  }
  const leaf = leafFor(n);
  return { id: n.id, width: leaf.w, height: leaf.h };
}

function buildElkRoot(): ElkNode {
  const { shown, hidden } = visibleChildren(ROOT);
  const children = shown.map(elkFor);
  if (hidden > 0) children.push(moreNode(ROOT, hidden));
  const el = document.getElementById("cy")!;
  return {
    id: ROOT,
    layoutOptions: {
      "elk.algorithm": "rectpacking",
      "elk.padding": "[top=20,left=20,bottom=20,right=20]",
      "elk.spacing.nodeNode": "24",
      "elk.aspectRatio": String(Math.max(0.6, el.clientWidth / Math.max(1, el.clientHeight))),
    },
    children,
  };
}

function flatten(root: ElkNode): Item[] {
  const out: Item[] = [];
  const walk = (e: ElkNode, ox: number, oy: number, depth: number) => {
    for (const c of e.children ?? []) {
      const x = ox + (c.x ?? 0);
      const y = oy + (c.y ?? 0);
      const w = c.width ?? 0;
      const h = c.height ?? 0;
      if (c.id.startsWith("more:")) {
        const owner = c.id.slice(5);
        out.push({ id: c.id, label: c.labels?.[0]?.text ?? "", kind: "more", status: "unchanged", box: false, collapsed: false, depth, w, h, x: x + w / 2, y: y + h / 2, owner });
        continue;
      }
      const n = byId.get(c.id)!;
      const box = !!c.children;
      const label = box ? `${n.label}   ${churnText(n.id)}`.trim() : leafFor(n).label;
      out.push({ id: n.id, label, kind: n.kind, status: vs(n.id)!.status, box, collapsed: isContainer(n) && !box, depth, w, h, x: x + w / 2, y: y + h / 2 });
      if (box) walk(c, x, y, depth + 1);
    }
  };
  walk(root, 0, 0, 0);
  return out;
}

// ---------- drawing ----------

// The tokens are light-dark() pairs, which canvas can't read, so resolve them through an element.
const probe = document.createElement("i");
probe.hidden = true;
document.body.append(probe);
function css(name: string) {
  probe.style.color = `var(${name})`;
  return getComputedStyle(probe).color;
}

// Fill and line tokens per status (renamed files draw like modified ones, with a dotted border).
const COLORS: Record<Status, [fill: string, line: string]> = {
  added: ["--add-bg", "--add"],
  modified: ["--mod-bg", "--mod"],
  renamed: ["--mod-bg", "--mod"],
  deleted: ["--del-bg", "--del"],
  unchanged: ["--card", "--un"],
};

function mixImage(id: string): string | null {
  const s = vs(id);
  if (!s || s.changedFiles === 0) return null;
  const { added, modified, deleted } = s.mix;
  const total = added + modified + deleted || 1;
  let x = 0;
  const rects = [
    [added, css("--add")],
    [modified, css("--mod")],
    [deleted, css("--del")],
  ]
    .filter(([v]) => (v as number) > 0)
    .map(([v, color]) => {
      const w = ((v as number) / total) * 100;
      const r = `<rect x="${x}" y="0" width="${w}" height="4" fill="${color}"/>`;
      x += w;
      return r;
    })
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="4" viewBox="0 0 100 4" preserveAspectRatio="none">${rects}</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function buildStyle(): cytoscape.StylesheetJson {
  const statusRules = STATUSES.map((s) => ({
    selector: `node.st-${s}`,
    style: { "background-color": css(COLORS[s][0]), "border-color": css(COLORS[s][1]) },
  }));
  return [
    {
      selector: "node",
      style: {
        shape: "round-rectangle",
        width: "data(w)",
        height: "data(h)",
        label: "data(label)",
        "font-family": getComputedStyle(document.body).fontFamily,
        "font-size": FONT,
        "font-weight": 700,
        color: css("--ink"),
        "text-wrap": "wrap",
        "text-valign": "center",
        "text-halign": "center",
        "line-height": 1.35,
        "border-width": 1.5,
        "z-index": "data(z)" as unknown as number,
        "min-zoomed-font-size": 7,
        "transition-property": "opacity",
        "transition-duration": 200,
      },
    },
    ...statusRules,
    { selector: "node.st-unchanged", style: { color: css("--muted"), "font-weight": 600, "border-width": 1.3, "border-style": "dashed" } },
    { selector: "node.k-file", style: { "corner-radius": "6" } },
    { selector: "node.collapsed", style: { "border-width": 2.2 } },
    { selector: "node.collapsed.st-unchanged", style: { "border-width": 1.5 } },
    { selector: "node.st-renamed", style: { "border-style": "dotted" } },
    {
      selector: "node.box",
      style: { "text-valign": "top", "text-margin-y": 26, "border-width": 1.5, "corner-radius": "10", "background-opacity": 0.38 },
    },
    {
      selector: "node.hasmix",
      style: {
        "background-image": "data(mix)",
        "background-width": "100%",
        "background-height": 4,
        "background-position-x": 0,
        "background-position-y": "100%",
        "background-fit": "none",
        "background-clip": "node",
        "background-image-containment": "inside",
        "background-image-opacity": 1,
      },
    },
    {
      selector: "node.more",
      style: { "background-color": css("--bg"), "border-style": "dashed", "border-color": css("--un"), color: css("--muted"), "font-weight": 600 },
    },
    { selector: "node.more.hover", style: { "border-color": css("--ink") } },
    { selector: "node:selected", style: { "border-width": 2.8, "border-color": css("--acc"), "border-style": "solid" } },
    { selector: "node.flash", style: { "border-width": 4, "border-color": css("--acc") } },
  ];
}

const cy = cytoscape({
  container: document.getElementById("cy"),
  autoungrabify: true,
  boxSelectionEnabled: false,
  selectionType: "single",
  minZoom: 0.05,
  maxZoom: 4,
  style: [],
});

function classesFor(it: Item, mix: string | null) {
  return [
    `st-${it.status}`,
    `k-${it.kind}`,
    it.box ? "box" : "",
    it.collapsed ? "collapsed" : "",
    it.kind === "more" ? "more" : "",
    mix ? "hasmix" : "",
  ].join(" ");
}

let renderToken = 0;

async function render(fit: "all" | string | null = null) {
  const token = ++renderToken;
  const laidOut = await elk.layout(buildElkRoot());
  if (token !== renderToken) return;
  const items = flatten(laidOut);
  const keep = new Set(items.map((i) => i.id));

  cy.batch(() => {
    cy.nodes().forEach((n) => {
      if (!keep.has(n.id())) n.remove();
    });
    for (const it of items) {
      const mix = it.kind === "more" || it.status === "unchanged" ? null : mixImage(it.id);
      const data = { id: it.id, label: it.label, w: it.w, h: it.h, z: it.depth * 2 + (it.box ? 0 : 1), mix: mix ?? "", owner: it.owner ?? "" };
      const existing = cy.getElementById(it.id);
      if (existing.nonempty()) {
        existing.data(data);
        existing.classes(classesFor(it, mix));
        existing.animate({ position: { x: it.x, y: it.y } }, { duration: 250, easing: "ease-in-out-cubic" });
      } else {
        cy.add({ group: "nodes", data, position: { x: it.x, y: it.y }, classes: classesFor(it, mix) });
      }
    }
  });

  tip.hidden = true;
  if (state.selected && cy.getElementById(state.selected).nonempty()) cy.getElementById(state.selected).select();
  lastItems = items;
  if (fit) fitTo(fit === "all" ? items : items.filter((i) => i.id === fit));
  renderPanel();
}

let lastItems: Item[] = [];

// Fit to the laid-out geometry, not to the nodes, which may still be animating to it.
// Below this zoom labels get hard to read, so automatic fits stop here and show the top-left of
// the map instead; the Fit button still zooms all the way out for the overview.
const READABLE_ZOOM = 1;
// Room kept clear of the breadcrumb (top) and the hint and zoom buttons (bottom).
const PAD = { x: 30, top: 56, bottom: 56 };

function fitTo(items: Item[], minZoom = READABLE_ZOOM) {
  if (!items.length) return;
  const x1 = Math.min(...items.map((i) => i.x - i.w / 2));
  const x2 = Math.max(...items.map((i) => i.x + i.w / 2));
  const y1 = Math.min(...items.map((i) => i.y - i.h / 2));
  const y2 = Math.max(...items.map((i) => i.y + i.h / 2));
  const fit = Math.min(1.25, (cy.width() - 2 * PAD.x) / (x2 - x1), (cy.height() - PAD.top - PAD.bottom) / (y2 - y1));
  const zoom = Math.max(fit, Math.min(minZoom, 1.25));
  // Center each axis that fits; pin the top/left edge of an axis that overflows.
  const axis = (lo: number, hi: number, size: number, padLo: number, padHi: number) =>
    zoom * (hi - lo) <= size - padLo - padHi ? padLo + (size - padLo - padHi) / 2 - (zoom * (lo + hi)) / 2 : padLo - zoom * lo;
  const pan = { x: axis(x1, x2, cy.width(), PAD.x, PAD.x), y: axis(y1, y2, cy.height(), PAD.top, PAD.bottom) };
  cy.stop();
  cy.animate({ zoom, pan }, { duration: 300, easing: "ease-in-out-cubic" });
}

// ---------- expand / collapse ----------

function expand(id: string) {
  state.expanded.add(id);
  // Compact single-path chains: keep expanding while the only changed child is a container.
  for (let cur = id; ; ) {
    const changed = visibleChildren(cur).shown.filter((n) => isChanged(n.id));
    if (changed.length !== 1 || !isContainer(changed[0]!)) break;
    cur = changed[0]!.id;
    state.expanded.add(cur);
  }
}

const isDescendantPath = (n: GraphNode, ancestor: GraphNode) => {
  for (let p = n.parent; p; p = byId.get(p)!.parent) if (p === ancestor.id) return true;
  return false;
};

function collapseBelow(id: string | null, includeSelf: boolean) {
  if (!id) {
    state.expanded.clear();
    return;
  }
  const anc = byId.get(id)!;
  for (const e of [...state.expanded]) if (isDescendantPath(byId.get(e)!, anc)) state.expanded.delete(e);
  if (includeSelf) state.expanded.delete(id);
}

function reveal(id: string) {
  for (let p = byId.get(id)!.parent; p; p = byId.get(p)!.parent) state.expanded.add(p);
}

type Level = "system" | "module" | "file";

// The level buttons show which level the map is at, until the user opens or closes boxes by hand.
function markLevel(level: Level | null) {
  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-level]")) {
    b.setAttribute("aria-pressed", String(b.dataset.level === level));
  }
}

function setLevel(level: Level) {
  markLevel(level);
  state.expanded.clear();
  for (const n of graph.nodes) {
    if (!isContainer(n) || !isChanged(n.id)) continue;
    if (level === "file" || (level === "module" && n.kind === "system")) state.expanded.add(n.id);
  }
  state.selected = null;
  cy.elements().unselect();
  render("all");
}

let lastExpandAt = 0;

cy.on("tap", "node", (evt) => {
  const id: string = evt.target.id();
  if (id.startsWith("more:")) {
    const owner = evt.target.data("owner") as string;
    state.revealed.set(owner, (state.revealed.get(owner) ?? (state.fullCodebase ? PAGE : 0)) + PAGE);
    render();
    return;
  }
  const n = byId.get(id)!;
  state.selected = id;
  if (isContainer(n) && !state.expanded.has(id)) {
    expand(id);
    markLevel(null);
    lastExpandAt = Date.now();
    render(id);
  } else {
    renderPanel();
  }
});

cy.on("dbltap", "node.box", (evt) => {
  if (Date.now() - lastExpandAt < 500) return;
  const id: string = evt.target.id();
  collapseBelow(id, true);
  markLevel(null);
  state.selected = id;
  render();
});

cy.on("tap", (evt) => {
  if (evt.target === cy) {
    state.selected = null;
    renderPanel();
  }
});

// ---------- tooltip ----------

const tip = document.getElementById("tip")!;
const KIND: Record<string, string> = { system: "System", module: "Module", file: "File" };
const STATUS_LABEL: Record<Status, string> = { added: "Added", modified: "Modified", renamed: "Renamed", deleted: "Deleted", unchanged: "Unchanged" };
const PILL: Record<Status, string> = { added: "A", modified: "M", renamed: "R", deleted: "D", unchanged: "U" };

cy.on("mouseover", "node", (evt) => {
  const id: string = evt.target.id();
  if (id.startsWith("more:")) {
    evt.target.addClass("hover");
    tip.innerHTML = `<b>${esc(evt.target.data("label"))}</b><span class="tm">Unchanged. Click to show ${PAGE} more.</span>`;
  } else {
    const n = byId.get(id)!;
    const s = vs(id)!;
    const lines = s.changedFiles ? ` · <span class="plus">+${fmt(s.added)}</span> <span class="minus">−${fmt(s.deleted)}</span>` : "";
    const count = isContainer(n) ? `<br>${s.changedFiles} of ${fmt(s.files)} files changed` : "";
    const ren = n.renamedFrom ? `<br><span class="tm">from ${esc(n.renamedFrom)}</span>` : "";
    const ai = n.ai?.summary ? `<div class="ai">${esc(n.ai.summary)}</div>` : "";
    tip.innerHTML = `<b>${esc(n.path || n.label)}</b><span class="tm">${KIND[n.kind]} · ${STATUS_LABEL[s.status]}</span>${lines}${count}${ren}${ai}`;
  }
  tip.hidden = false;
});
cy.on("mousemove", (evt) => {
  const p = evt.renderedPosition ?? { x: 0, y: 0 };
  const r = document.getElementById("cy")!.getBoundingClientRect();
  tip.style.left = `${Math.min(r.left + p.x + 14, window.innerWidth - tip.offsetWidth - 8)}px`;
  tip.style.top = `${Math.min(r.top + p.y + 16, window.innerHeight - tip.offsetHeight - 8)}px`;
});
cy.on("mouseout", "node", (evt) => {
  evt.target.removeClass("hover");
  tip.hidden = true;
});

// ---------- panel, breadcrumb, header, controls ----------

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

const meta = graph.meta;
const ghBase = `https://github.com/${meta.repo}`;

function diffLink(n: GraphNode) {
  if (!n.diffAnchor) return null;
  return meta.source.kind === "pr" ? `${meta.source.url}/files#${n.diffAnchor}` : `${meta.source.url}#${n.diffAnchor}`;
}

function fileLink(n: GraphNode) {
  const sha = n.status === "deleted" ? meta.parent : meta.commit;
  return `${ghBase}/${n.kind === "file" ? "blob" : "tree"}/${sha}/${n.path}`;
}

function renderBreadcrumb() {
  const el = document.getElementById("crumbs")!;
  const chain: GraphNode[] = [];
  for (let id = state.selected; id; id = byId.get(id)!.parent) chain.unshift(byId.get(id)!);
  el.innerHTML = [`<button data-crumb="">${esc(meta.repo)}</button>`, ...chain.map((n) => `<button data-crumb="${esc(n.id)}">${esc(n.label)}</button>`)].join(
    "<em>/</em>",
  );
}

document.getElementById("crumbs")!.addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("button");
  if (!b) return;
  const id = b.dataset.crumb || null;
  collapseBelow(id, false);
  markLevel(id ? null : "system");
  state.selected = id;
  cy.elements().unselect();
  render(id ?? "all");
});

// Rows with a churn bar, for the "most changed inside" and changed-files lists.
function churnRows(nodes: GraphNode[], name: (n: GraphNode) => string, cls = "") {
  const max = Math.max(1, ...nodes.map((n) => churnOf(n.id)));
  const rows = nodes
    .map((n) => {
      const s = vs(n.id)!;
      const width = Math.max(4, (churnOf(n.id) / max) * 100);
      const value = n.binary ? "binary" : `<span class="plus">+${fmt(s.added)}</span> <span class="minus">−${fmt(s.deleted)}</span>`;
      return (
        `<button class="row${n.id === state.selected ? " on" : ""}" data-sel="${esc(n.id)}" title="${esc(n.path || n.label)}">` +
        `<span class="rn ${cls}">${esc(name(n))}</span><span class="rb"><i class="b${PILL[s.status]}" style="width:${width}%"></i></span>` +
        `<span class="rv">${value}</span></button>`
      );
    })
    .join("");
  return `<div class="rows${cls ? ` ${cls}s` : ""}">${rows}</div>`;
}

function renderPanel() {
  renderBreadcrumb();
  const sel = state.selected ? byId.get(state.selected)! : null;
  const id = sel?.id ?? ROOT;
  const s = sel ? vs(sel.id)! : rootStats();
  const status: Status = sel ? s.status : s.changedFiles ? "modified" : "unchanged";

  let h = `<h2>${sel ? `Selected ${sel.kind}` : "Repository"}</h2>`;
  h += `<div class="pth">${esc(sel ? sel.path || "repository root" : meta.repo)}</div>`;
  h += `<span class="pill p${PILL[status]}">${STATUS_LABEL[status]}</span>`;
  if (s.changedFiles) {
    const inFiles = !sel || isContainer(sel) ? ` in ${fmt(s.changedFiles)} of ${fmt(s.files)} files` : "";
    h += `<span class="sm">${sel?.binary ? "binary file" : `+${fmt(s.added)} −${fmt(s.deleted)} lines${inFiles}`}</span>`;
  }
  if (sel?.renamedFrom) h += `<p class="sm">Renamed from <code>${esc(sel.renamedFrom)}</code></p>`;
  if (sel?.tags.length) h += `<div class="chips">${sel.tags.map((t) => `<span class="chip">${t}</span>`).join("")}</div>`;
  if (sel?.ai?.summary) h += `<div class="ai"><small>AI summary</small>${esc(sel.ai.summary)}</div>`;

  if (!sel || isContainer(sel)) {
    const inside = visibleChildren(id).shown.filter((n) => isChanged(n.id)).slice(0, 7);
    if (inside.length) h += `<p class="sm">Most changed inside</p>` + churnRows(inside, (n) => n.label);
  }

  const acts: string[] = [];
  if (sel && isContainer(sel)) acts.push(`<button id="toggle">${state.expanded.has(sel.id) ? "Collapse" : "Expand"}</button>`);
  if (sel && diffLink(sel)) acts.push(`<a href="${diffLink(sel)}" target="_blank" rel="noopener">View diff on GitHub</a>`);
  if (sel?.path) acts.push(`<a href="${fileLink(sel)}" target="_blank" rel="noopener">Browse ${sel.kind === "file" ? "file" : "folder"}</a>`);
  if (!sel) h += `<p class="sm">Click a box to expand it. Double-click an open box to collapse it.</p>`;
  if (acts.length) h += `<div class="acts">${acts.join("")}</div>`;
  document.getElementById("sel")!.innerHTML = h;

  const changed = files.filter((f) => f.status !== "unchanged");
  const shown = changed.filter(fileVisible);
  const hiddenCount = changed.length - shown.length;
  document.getElementById("changed-title")!.textContent = `Changed files (${shown.length}${hiddenCount ? `, ${hiddenCount} hidden by filters` : ""})`;
  document.getElementById("changed")!.innerHTML = churnRows(shown, (f) => f.path, "path");
}

// Totals over the systems shown under the current filters.
function rootStats(): VStats {
  const t: VStats = { added: 0, deleted: 0, files: 0, changedFiles: 0, addedFiles: 0, deletedFiles: 0, mix: { added: 0, modified: 0, deleted: 0 }, status: "unchanged" };
  for (const n of kids.get(ROOT) ?? []) {
    const s = vs(n.id);
    if (!s) continue;
    t.added += s.added;
    t.deleted += s.deleted;
    t.files += s.files;
    t.changedFiles += s.changedFiles;
  }
  return t;
}

function select(id: string) {
  reveal(id);
  state.selected = id;
  cy.elements().unselect();
  return render(id).then(() => {
    const n = cy.getElementById(id);
    n.addClass("flash");
    setTimeout(() => n.removeClass("flash"), 900);
  });
}

document.querySelector("aside")!.addEventListener("click", (e) => {
  const t = e.target as HTMLElement;
  if (t.closest("#toggle") && state.selected) {
    const id = state.selected;
    if (state.expanded.has(id)) collapseBelow(id, true);
    else expand(id);
    markLevel(null);
    render(id);
    return;
  }
  const row = t.closest<HTMLElement>("[data-sel]");
  if (row) select(row.dataset.sel!);
});

function renderHeader() {
  const src = meta.source;
  const ref = src.kind === "pr" ? `PR #${src.number}` : `commit ${meta.commit.slice(0, 7)}`;
  const title = meta.message.split("\n")[0]!;
  const a = meta.author;
  const author = !a
    ? ""
    : a.login
      ? `<span>by <a href="https://github.com/${esc(a.login)}" target="_blank" rel="noopener">${esc(a.name)}${a.name !== a.login ? ` (@${esc(a.login)})` : ""}</a></span>`
      : `<span>by ${esc(a.name)}</span>`;
  document.getElementById("ref")!.innerHTML =
    `<a href="${ghBase}" target="_blank" rel="noopener">${esc(meta.repo)}</a> · <a href="${esc(src.url)}" target="_blank" rel="noopener">${esc(ref)}</a>`;
  const h1 = document.getElementById("title")!;
  h1.textContent = title;
  h1.title = meta.message;
  const base = src.kind === "pr" ? "merge base" : "parent";
  document.getElementById("meta")!.innerHTML =
    `<span>head <code>${meta.commit.slice(0, 7)}</code> vs ${base} <code>${meta.parent.slice(0, 7)}</code></span>${author}`;

  const st = meta.stats;
  const counts = (["added", "modified", "renamed", "deleted"] as const).filter((k) => k !== "renamed" || st.byStatus.renamed > 0);
  const figs = [
    ["fa", `+${fmt(st.added)}`, "lines added"],
    ["fd", `−${fmt(st.deleted)}`, "lines deleted"],
    ["fm", fmt(st.changedFiles), `of ${fmt(st.files)} files changed`],
    ["fm", counts.map((k) => fmt(st.byStatus[k])).join(" / "), `files ${counts.join(" / ")}`],
  ];
  document.getElementById("figs")!.innerHTML = figs.map(([c, v, l]) => `<div class="fig ${c}"><b>${v}</b><span>${l}</span></div>`).join("");
  document.title = `wadid · ${meta.repo} ${src.kind === "pr" ? ref : meta.commit.slice(0, 10)}`;
}

for (const b of document.querySelectorAll<HTMLButtonElement>("[data-level]")) {
  b.addEventListener("click", () => setLevel(b.dataset.level as Level));
}

function zoomBy(factor: number) {
  cy.stop();
  cy.zoom({ level: cy.zoom() * factor, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } });
}
document.getElementById("fit")!.addEventListener("click", () => fitTo(lastItems, 0));
document.getElementById("zi")!.addEventListener("click", () => zoomBy(1.25));
document.getElementById("zo")!.addEventListener("click", () => zoomBy(0.8));

window.addEventListener("keydown", (e) => {
  if ((e.target as HTMLElement).closest("input, textarea") || e.ctrlKey || e.metaKey || e.altKey) return;
  const level = ({ "1": "system", "2": "module", "3": "file" } as Record<string, Level>)[e.key];
  if (level) setLevel(level);
  else if (e.key === "f") fitTo(lastItems, 0);
});

const fullBox = document.getElementById("full") as HTMLInputElement;
fullBox.addEventListener("change", () => {
  state.fullCodebase = fullBox.checked;
  state.revealed.clear();
  render("all");
});

// Checked = shown, as in the example report.
for (const box of document.querySelectorAll<HTMLInputElement>("[data-show]")) {
  const tags = box.dataset.show!.split(",") as Tag[];
  box.checked = !tags.some((t) => state.hiddenTags.has(t));
  box.addEventListener("change", () => {
    for (const t of tags) box.checked ? state.hiddenTags.delete(t) : state.hiddenTags.add(t);
    recomputeStats();
    if (state.selected && !vs(state.selected)) state.selected = null;
    render();
  });
}

// Theme: follow the OS ("auto") or force light/dark. The choice is remembered per browser.
type Theme = "auto" | "light" | "dark";
const THEME_KEY = "wadid-theme";

function applyTheme(theme: Theme, rerender = true) {
  if (theme === "auto") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-theme-choice]")) {
    b.setAttribute("aria-pressed", String(b.dataset.themeChoice === theme));
  }
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // storage unavailable (private mode, file:// restrictions)
  }
  cy.style(buildStyle());
  if (rerender) render(); // mix bars bake in the theme colors
}

function savedTheme(): Theme {
  try {
    const t = localStorage.getItem(THEME_KEY);
    if (t === "light" || t === "dark") return t;
  } catch {
    // ignore
  }
  return "auto";
}

for (const b of document.querySelectorAll<HTMLButtonElement>("[data-theme-choice]")) {
  b.addEventListener("click", () => applyTheme(b.dataset.themeChoice as Theme));
}
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  if (savedTheme() === "auto") applyTheme("auto");
});
window.addEventListener("resize", () => cy.resize());

// ---------- boot ----------

recomputeStats();
renderHeader();
markLevel("system");
applyTheme(savedTheme(), false);
// Box sizes are measured with the label font, so wait for the web font (briefly; offline it never comes).
Promise.race([
  Promise.all(["600", "700"].map((w) => document.fonts.load(`${w} ${FONT}px "Red Hat Text"`))).catch(() => {}),
  new Promise((r) => setTimeout(r, 1500)),
]).then(() => {
  cy.style(buildStyle());
  render("all");
});

// Debug/test handle.
(window as unknown as { wadid: object }).wadid = { cy, state, render };
