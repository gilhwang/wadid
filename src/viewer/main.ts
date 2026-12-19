// The Change Map viewer: nested boxes (system → module → file → function) with semantic zoom,
// and dependency arrows re-aggregated to whatever level is visible.
// ELK computes the nested-box geometry; Cytoscape draws it. Boxes are plain nodes with explicit
// sizes (not Cytoscape compounds), so ELK's padding and header space are honored exactly (D8).
// A box whose children are linked by arrows gets a layered (left-to-right) layout; one without
// gets the compact rectangle packing.

import cytoscape from "cytoscape";
import ELK from "elkjs/lib/elk.bundled.js";
import type { ElkExtendedEdge, ElkNode } from "elkjs/lib/elk-api";
import { unpackGraph, type PackedGraph } from "../pack.ts";
import type { EdgeStatus, GraphEdge, GraphNode, Hunk, Status, Tag } from "../types.ts";
import { openPage, tabName } from "./link.ts";

const graph = unpackGraph(JSON.parse(document.getElementById("wadid-graph")!.textContent!) as PackedGraph);
const elk = new ELK();

const ROOT = "__root__";
const PAGE = 40; // unchanged nodes revealed per "+N more" click
const NEIGHBOR_CAP = 12; // neighbors shown per box before the rest go behind "+N more"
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
const symbols = graph.nodes.filter((n) => n.kind === "symbol");
const isDir = (n: GraphNode) => n.kind === "system" || n.kind === "module";
const expandable = (n: GraphNode) => (kids.get(n.id)?.length ?? 0) > 0;
const edges = graph.edges;
const edgesOf = new Map<string, GraphEdge[]>();
for (const e of edges) {
  for (const id of [e.from, e.to]) {
    const list = edgesOf.get(id);
    if (list) list.push(e);
    else edgesOf.set(id, [e]);
  }
}
const parentOf = (id: string) => byId.get(id)?.parent ?? null;
function isSelfOrDesc(id: string, anc: string) {
  for (let p: string | null = id; p; p = parentOf(p)) if (p === anc) return true;
  return false;
}

// AI notes (M4, enrich.ts; "flags" in enrichment.json): things worth knowing about a node, from
// its tour step or from the notes across the change. They explain behavior, they don't judge it
// (D17). A node shows ⚠ when it, or anything inside it, has a surprising ("warn") one.
interface FlagNote {
  level: "info" | "warn";
  text: string;
  step?: number;
}
const flagNotes = new Map<string, FlagNote[]>();
const warnUnder = new Set<string>();
{
  const note = (id: string, f: FlagNote) => {
    if (!byId.has(id)) return;
    const list = flagNotes.get(id) ?? [];
    if (!list.some((x) => x.text === f.text)) list.push(f);
    flagNotes.set(id, list);
    if (f.level === "warn") for (let p: string | null = id; p; p = parentOf(p)) warnUnder.add(p);
  };
  graph.tour?.steps.forEach((s, i) => {
    for (const f of s.ai?.flags ?? []) for (const id of s.nodes) note(id, { level: f.level, text: f.text, step: i + 1 });
  });
  for (const f of graph.ai?.flags ?? []) for (const id of f.nodes ?? []) note(id, { level: f.level, text: f.text });
}
const warnMark = (n: GraphNode) => (warnUnder.has(n.id) ? "⚠ " : "");
// AI text: plain, with `code` spans.
const inline = (s: string) => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>");

// ---------- view state ----------

const state = {
  expanded: new Set<string>(),
  revealed: new Map<string, number>(), // container (or ROOT) -> unchanged children revealed
  fullCodebase: false,
  showDeps: true,
  hiddenTags: new Set<Tag>(["generated", "vendor"]),
  focus: new Set<string>(), // nodes whose own neighbors were revealed by clicking them
  tourStep: null as number | null, // the tour step shown with "Show on map" (#map/N)
  stepNodes: new Set<string>(), // its nodes, marked on the map
  pinned: new Set<string>(), // nodes revealed from the side panel, shown even if unchanged
  selected: null as string | null,
  selEdge: null as string | null, // a drawn (aggregated) edge
  diffOpen: false,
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

const visibleTags = (n: GraphNode) => !n.tags.some((t) => state.hiddenTags.has(t));
const fresh = (): VStats => ({ added: 0, deleted: 0, files: 0, changedFiles: 0, addedFiles: 0, deletedFiles: 0, mix: { added: 0, modified: 0, deleted: 0 }, status: "unchanged" });

function recomputeStats() {
  vstats = new Map();
  const get = (id: string) => {
    let s = vstats.get(id);
    if (!s) vstats.set(id, (s = fresh()));
    return s;
  };
  for (const f of files) {
    if (!visibleTags(f)) continue;
    const changed = f.status !== "unchanged";
    Object.assign(get(f.id), { added: f.added, deleted: f.deleted, files: 1, changedFiles: changed ? 1 : 0, status: f.status });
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
  // Symbols carry their own churn (lines changed inside their range); they don't roll up into files.
  for (const n of symbols) {
    if (!visibleTags(n)) continue;
    const changed = n.status !== "unchanged";
    const s = get(n.id);
    Object.assign(s, { added: n.added, deleted: n.deleted, files: 1, changedFiles: changed ? 1 : 0, status: n.status });
    const key = n.status === "added" ? "added" : n.status === "deleted" ? "deleted" : "modified";
    if (changed) s.mix[key] = n.added + n.deleted || 1;
  }
  recomputeNeighbors();
}

const vs = (id: string) => vstats.get(id);
const churnOf = (id: string) => (vs(id)?.added ?? 0) + (vs(id)?.deleted ?? 0);
const isChanged = (id: string) => (vs(id)?.changedFiles ?? 0) > 0;
// An edge endpoint is visible when it passes the filters (Go edges can point at directories).
const endpointVisible = (id: string) => vs(id) !== undefined && (vs(id)!.files > 0);

// ---------- neighbors and relevant edges ----------

let nbUnder = new Map<string, number>(); // node -> weight of edges to changed/focused nodes at or below it
let relevant: GraphEdge[] = []; // edges worth drawing: changed, or touching a changed/focused node

function recomputeNeighbors() {
  nbUnder = new Map();
  relevant = [];
  const mark = (id: string, w: number) => {
    for (let p: string | null = id; p; p = parentOf(p)) nbUnder.set(p, (nbUnder.get(p) ?? 0) + w);
  };
  for (const e of edges) {
    if (!endpointVisible(e.from) || !endpointVisible(e.to)) continue;
    const fromHot = isChanged(e.from) || state.focus.has(e.from) || e.status !== "unchanged";
    const toHot = isChanged(e.to) || state.focus.has(e.to) || e.status !== "unchanged";
    if (!fromHot && !toHot) continue;
    relevant.push(e);
    if (fromHot) mark(e.to, e.weight);
    if (toHot) mark(e.from, e.weight);
  }
}

// Children shown inside a container: every changed child, then direct neighbors of the change
// (muted, capped), then the unchanged ones revealed so far. The rest sit behind "+N more".
function visibleChildren(key: string): { shown: GraphNode[]; hidden: number } {
  const all = (kids.get(key) ?? []).filter((n) => (vs(n.id)?.files ?? 0) > 0);
  const pins = pinnedSet();
  const changed: GraphNode[] = [];
  const nb: GraphNode[] = [];
  const rest: GraphNode[] = [];
  for (const n of all) {
    if (isChanged(n.id)) changed.push(n);
    else if (nbUnder.has(n.id) || pins.has(n.id)) nb.push(n);
    else rest.push(n);
  }
  changed.sort((a, b) => churnOf(b.id) - churnOf(a.id) || a.label.localeCompare(b.label));
  nb.sort((a, b) => Number(pins.has(b.id)) - Number(pins.has(a.id)) || (nbUnder.get(b.id) ?? 0) - (nbUnder.get(a.id) ?? 0) || a.label.localeCompare(b.label));
  const nbShown = nb.slice(0, Math.max(NEIGHBOR_CAP, nb.filter((n) => pins.has(n.id)).length));
  rest.push(...nb.slice(nbShown.length));
  rest.sort((a, b) => Number(expandable(b)) - Number(expandable(a)) || a.label.localeCompare(b.label));
  const limit = Math.max(state.revealed.get(key) ?? 0, state.fullCodebase ? PAGE : 0);
  return { shown: [...changed, ...nbShown, ...rest.slice(0, limit)], hidden: Math.max(0, rest.length - limit) };
}

let pinCache: { key: string; set: Set<string> } | null = null;
function pinnedSet(): Set<string> {
  const key = [...state.pinned].join("|");
  if (pinCache?.key === key) return pinCache.set;
  const set = new Set<string>();
  for (const id of state.pinned) for (let p: string | null = id; p; p = parentOf(p)) set.add(p);
  pinCache = { key, set };
  return set;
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

function leafFor(n: GraphNode): { label: string; w: number; h: number } {
  const s = vs(n.id)!;
  const changed = s.changedFiles > 0;
  const scale = Math.log2(1 + s.added + s.deleted); // size by churn, log scale
  let title = `${warnMark(n)}${n.label}`;
  let sub = "";
  if (isDir(n)) {
    title = `▸ ${warnMark(n)}${n.label}`;
    sub = changed ? `${s.changedFiles}/${fmt(s.files)} files · ${churnText(n.id)}` : `${fmt(s.files)} files`;
  } else {
    if (expandable(n)) title = `▸ ${warnMark(n)}${n.label}`;
    if (changed) sub = n.binary ? "binary" : churnText(n.id);
  }
  const textW = Math.max(textWidth(title, FONT, "600"), sub ? textWidth(sub, FONT, "600") : 0);
  const minW = changed ? 80 + 12 * scale : 60;
  const minH = (sub ? 48 : 32) + (changed ? 4 * scale : 0);
  return { label: sub ? `${title}\n${sub}` : title, w: Math.ceil(Math.max(textW + 24, minW)), h: Math.ceil(minH) };
}

const boxHeader = (n: GraphNode) => `${warnMark(n)}${n.label}   ${churnText(n.id)}`.trim();

// ---------- display tree ----------

interface DNode {
  id: string;
  n: GraphNode | null; // null for "+N more" placeholders and the root
  box: boolean; // an open container drawn around its children
  children: DNode[];
  parent: DNode | null;
  depth: number;
  hidden?: number; // "+N more": how many
  owner?: string; // "+N more": the container it belongs to
}

function buildTree(): { root: DNode; shown: Map<string, DNode> } {
  const shown = new Map<string, DNode>();
  const root: DNode = { id: ROOT, n: null, box: true, children: [], parent: null, depth: -1 };
  const fill = (d: DNode, key: string) => {
    const { shown: list, hidden } = visibleChildren(key);
    for (const c of list) {
      const box = expandable(c) && state.expanded.has(c.id);
      const cd: DNode = { id: c.id, n: c, box, children: [], parent: d, depth: d.depth + 1 };
      d.children.push(cd);
      shown.set(c.id, cd);
      if (box) fill(cd, c.id);
    }
    if (hidden > 0) {
      const m: DNode = { id: `more:${key}`, n: null, box: false, children: [], parent: d, depth: d.depth + 1, hidden, owner: key };
      d.children.push(m);
      shown.set(m.id, m);
    }
  };
  fill(root, ROOT);
  return { root, shown };
}

// ---------- edges, aggregated to the visible level ----------

interface Agg {
  id: string;
  from: DNode;
  to: DNode;
  kind: GraphEdge["kind"];
  status: EdgeStatus;
  weight: number;
  members: GraphEdge[];
  inferred: boolean;
}

// The deepest shown node standing for an endpoint: itself, a collapsed ancestor, or the "+N more"
// placeholder of the open box it hides in.
function repOf(id: string, shown: Map<string, DNode>): DNode | null {
  for (let cur: string | null = id; cur; cur = parentOf(cur)) {
    const d = shown.get(cur);
    if (!d) continue;
    if (cur === id || !d.box) return d;
    return shown.get(`more:${cur}`) ?? null;
  }
  return shown.get(`more:${ROOT}`) ?? null;
}

const dAncestor = (a: DNode, b: DNode) => {
  for (let p = b.parent; p; p = p.parent) if (p === a) return true;
  return false;
};

function aggregate(shown: Map<string, DNode>): Agg[] {
  if (!state.showDeps) return [];
  const out = new Map<string, Agg>();
  for (const e of relevant) {
    const f = repOf(e.from, shown);
    const t = repOf(e.to, shown);
    if (!f || !t || f === t || dAncestor(f, t) || dAncestor(t, f)) continue;
    // Calls only show once a side is open down to its functions; above that, imports tell the story.
    if (e.kind === "call" && f.n?.kind !== "symbol" && t.n?.kind !== "symbol") continue;
    if (f.id.startsWith("more:") && t.id.startsWith("more:")) continue;
    const id = `e|${f.id}|${t.id}|${e.kind}|${e.status}`;
    let a = out.get(id);
    if (!a) out.set(id, (a = { id, from: f, to: t, kind: e.kind, status: e.status, weight: 0, members: [], inferred: true }));
    a.weight += e.weight;
    a.members.push(e);
    if (e.confidence !== "inferred") a.inferred = false;
  }
  return [...out.values()];
}

// For layout: each edge links two children of the lowest box containing both ends.
function layoutEdges(aggs: Agg[]): Map<string, Set<string>> {
  const byBox = new Map<string, Set<string>>();
  const chain = (d: DNode) => {
    const c: DNode[] = [];
    for (let p: DNode | null = d; p; p = p.parent) c.unshift(p);
    return c;
  };
  for (const a of aggs) {
    const cf = chain(a.from);
    const ct = chain(a.to);
    let i = 0;
    while (i < cf.length && i < ct.length && cf[i] === ct[i]) i++;
    const lca = cf[i - 1];
    const x = cf[i];
    const y = ct[i];
    if (!lca || !x || !y) continue;
    const set = byBox.get(lca.id) ?? new Set<string>();
    set.add(`${x.id}\0${y.id}`);
    byBox.set(lca.id, set);
  }
  return byBox;
}

// ---------- layout ----------

interface Item {
  d: DNode;
  label: string;
  kind: string;
  status: Status;
  w: number;
  h: number;
  x: number;
  y: number;
}

const PADDING = "[top=38,left=12,bottom=14,right=12]";

function containerOptions(minW: number, layered: boolean, aspect = 1.6): Record<string, string> {
  const common = {
    "elk.padding": PADDING,
    "elk.nodeSize.constraints": "MINIMUM_SIZE",
    "elk.nodeSize.minimum": `(${Math.ceil(minW)},60)`,
    "elk.aspectRatio": String(aspect),
  };
  if (!layered) return { ...common, "elk.algorithm": "rectpacking", "elk.spacing.nodeNode": "10" };
  return {
    ...common,
    "elk.algorithm": "layered",
    "elk.direction": "RIGHT",
    "elk.spacing.nodeNode": "14",
    "elk.layered.spacing.nodeNodeBetweenLayers": "56",
    "elk.spacing.componentComponent": "22",
    "elk.separateConnectedComponents": "true",
    "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
  };
}

function toElk(d: DNode, lay: Map<string, Set<string>>): ElkNode {
  if (d.hidden !== undefined) {
    const label = `+${fmt(d.hidden)} more`;
    return { id: d.id, width: Math.ceil(textWidth(label) + 28), height: 32 };
  }
  if (!d.box) {
    const leaf = leafFor(d.n!);
    return { id: d.id, width: leaf.w, height: leaf.h };
  }
  const children = d.children.map((c) => toElk(c, lay));
  const pairs = [...(lay.get(d.id) ?? [])];
  const elkEdges: ElkExtendedEdge[] = pairs.map((p, i) => {
    const [s, t] = p.split("\0") as [string, string];
    return { id: `${d.id}#${i}`, sources: [s], targets: [t] };
  });
  if (d.id === ROOT) {
    const el = document.getElementById("cy")!;
    const aspect = Math.max(0.6, el.clientWidth / Math.max(1, el.clientHeight));
    const opts = containerOptions(0, pairs.length > 0, aspect);
    opts["elk.padding"] = "[top=20,left=20,bottom=20,right=20]";
    if (!pairs.length) opts["elk.spacing.nodeNode"] = "24";
    return { id: ROOT, layoutOptions: opts, children, edges: elkEdges };
  }
  return { id: d.id, layoutOptions: containerOptions(textWidth(boxHeader(d.n!), FONT, "600") + 30, pairs.length > 0), children, edges: elkEdges };
}

function flatten(root: ElkNode, shown: Map<string, DNode>): Item[] {
  const out: Item[] = [];
  const walk = (e: ElkNode, ox: number, oy: number) => {
    for (const c of e.children ?? []) {
      const x = ox + (c.x ?? 0);
      const y = oy + (c.y ?? 0);
      const w = c.width ?? 0;
      const h = c.height ?? 0;
      const d = shown.get(c.id)!;
      if (d.hidden !== undefined) {
        out.push({ d, label: `+${fmt(d.hidden)} more`, kind: "more", status: "unchanged", w, h, x: x + w / 2, y: y + h / 2 });
        continue;
      }
      const n = d.n!;
      out.push({ d, label: d.box ? boxHeader(n) : leafFor(n).label, kind: n.kind, status: vs(n.id)!.status, w, h, x: x + w / 2, y: y + h / 2 });
      if (d.box) walk(c, x, y);
    }
  };
  walk(root, 0, 0);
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
        "z-index-compare": "manual",
        "z-index": "data(z)" as unknown as number,
        "min-zoomed-font-size": 7,
        "transition-property": "opacity",
        "transition-duration": 200,
      },
    },
    ...statusRules,
    { selector: "node.st-unchanged", style: { color: css("--muted"), "font-weight": 600, "border-width": 1.3, "border-style": "dashed" } },
    { selector: "node.k-file", style: { "corner-radius": "6" } },
    { selector: "node.k-symbol", style: { "corner-radius": "4", "font-family": "ui-monospace, monospace", "font-size": FONT - 1 } },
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
    { selector: "node.onstep", style: { "border-width": 3.2, "border-color": css("--acc"), "border-style": "solid" } },
    { selector: "node.flash", style: { "border-width": 4, "border-color": css("--acc") } },
    {
      selector: "edge",
      style: {
        "curve-style": "bezier",
        "control-point-step-size": 18,
        width: "data(w)",
        "line-color": css("--un"),
        "target-arrow-color": css("--un"),
        "target-arrow-shape": "triangle",
        "arrow-scale": 0.9,
        opacity: 0.8,
        "z-index-compare": "manual",
        "z-index": 9999,
        "transition-property": "opacity",
        "transition-duration": 150,
      },
    },
    { selector: "edge.es-added", style: { "line-color": css("--add"), "target-arrow-color": css("--add"), opacity: 1 } },
    { selector: "edge.es-removed", style: { "line-color": css("--del"), "target-arrow-color": css("--del"), "line-style": "dashed", "line-dash-pattern": [6, 4], opacity: 1 } },
    { selector: "edge.ek-call", style: { "line-style": "dashed", "line-dash-pattern": [1.5, 3.5], "line-cap": "round", "arrow-scale": 0.75 } },
    { selector: "edge.ek-call.es-removed", style: { "line-dash-pattern": [1.5, 3.5] } },
    { selector: "edge.inferred", style: { opacity: 0.5 } },
    { selector: "edge.dim", style: { opacity: 0.12 } },
    { selector: "edge.hi", style: { opacity: 1, "z-index": 10000 } },
    { selector: "edge:selected", style: { "line-color": css("--acc"), "target-arrow-color": css("--acc"), opacity: 1, "z-index": 10001 } },
    { selector: "edge.flash", style: { "line-color": css("--acc"), "target-arrow-color": css("--acc"), width: 5 } },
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
    it.d.box ? "box" : "",
    it.d.n && expandable(it.d.n) && !it.d.box ? "collapsed" : "",
    it.kind === "more" ? "more" : "",
    mix ? "hasmix" : "",
    state.stepNodes.has(it.d.id) ? "onstep" : "",
  ].join(" ");
}

function edgeWidth(a: Agg) {
  const base = a.kind === "call" ? 1.4 : 1.2;
  const bump = a.status === "unchanged" ? 0 : 1.2;
  return Math.min(6, base + bump + Math.log2(a.weight) * 0.45);
}

let renderToken = 0;
let lastItems: Item[] = [];
let lastAggs = new Map<string, Agg>();

async function render(fit: "all" | string | null = null) {
  const token = ++renderToken;
  const { root, shown } = buildTree();
  const aggs = aggregate(shown);
  let laidOut: ElkNode;
  try {
    laidOut = await elk.layout(toElk(root, layoutEdges(aggs)));
  } catch {
    laidOut = await elk.layout(toElk(root, new Map())); // fall back to packing if layered fails
  }
  if (token !== renderToken) return;
  const items = flatten(laidOut, shown);
  const keep = new Set([...items.map((i) => i.d.id), ...aggs.map((a) => a.id)]);

  cy.batch(() => {
    cy.elements().forEach((el) => {
      if (!keep.has(el.id())) el.remove();
    });
    for (const it of items) {
      const mix = it.kind === "more" || it.status === "unchanged" ? null : mixImage(it.d.id);
      const data = { id: it.d.id, label: it.label, w: it.w, h: it.h, z: it.d.depth * 2 + (it.d.box ? 0 : 1), mix: mix ?? "", owner: it.d.owner ?? "" };
      const existing = cy.getElementById(it.d.id);
      if (existing.nonempty()) {
        existing.data(data);
        existing.classes(classesFor(it, mix));
        existing.animate({ position: { x: it.x, y: it.y } }, { duration: 250, easing: "ease-in-out-cubic" });
      } else {
        cy.add({ group: "nodes", data, position: { x: it.x, y: it.y }, classes: classesFor(it, mix) });
      }
    }
    for (const a of aggs) {
      const cls = `ek-${a.kind} es-${a.status}${a.kind === "call" && a.inferred ? " inferred" : ""}`;
      const data = { id: a.id, source: a.from.id, target: a.to.id, w: edgeWidth(a) };
      const existing = cy.getElementById(a.id);
      if (existing.nonempty()) {
        existing.data("w", data.w);
        existing.classes(cls);
      } else cy.add({ group: "edges", data, classes: cls });
    }
  });

  lastAggs = new Map(aggs.map((a) => [a.id, a]));
  tip.hidden = true;
  if (state.selected && cy.getElementById(state.selected).nonempty()) cy.getElementById(state.selected).select();
  if (state.selEdge && cy.getElementById(state.selEdge).nonempty()) cy.getElementById(state.selEdge).select();
  lastItems = items;
  highlightEdges();
  if (fit) fitTo(fit === "all" ? items : items.filter((i) => i.d.id === fit));
  renderPanel();
}

// With a node selected, its own arrows stand out and the rest fade.
function highlightEdges() {
  cy.edges().removeClass("hi dim");
  const sel = state.selected;
  if (!sel || state.selEdge) return;
  const mine = cy.edges().filter((e) => isSelfOrDesc(e.source().id(), sel) || isSelfOrDesc(e.target().id(), sel));
  if (mine.empty()) return;
  mine.addClass("hi");
  cy.edges().difference(mine).addClass("dim");
}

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
  // Compact single-path chains: keep expanding while the only changed child is a directory.
  for (let cur = id; ; ) {
    const changed = visibleChildren(cur).shown.filter((n) => isChanged(n.id));
    if (changed.length !== 1 || !isDir(changed[0]!)) break;
    cur = changed[0]!.id;
    state.expanded.add(cur);
  }
}

function collapseBelow(id: string | null, includeSelf: boolean) {
  if (!id) {
    state.expanded.clear();
    return;
  }
  for (const e of [...state.expanded]) if (e !== id && isSelfOrDesc(e, id)) state.expanded.delete(e);
  if (includeSelf) state.expanded.delete(id);
}

function reveal(id: string) {
  for (let p = parentOf(id); p; p = parentOf(p)) state.expanded.add(p);
}

type Level = "system" | "module" | "file" | "function";

// The level buttons show which level the map is at, until the user opens or closes boxes by hand.
function markLevel(level: Level | null) {
  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-level]")) {
    b.setAttribute("aria-pressed", String(b.dataset.level === level));
  }
}

function setLevel(level: Level) {
  markLevel(level);
  state.expanded.clear();
  state.focus.clear();
  state.pinned.clear();
  state.tourStep = null;
  state.stepNodes.clear();
  recomputeNeighbors();
  const depth: Record<Level, number> = { system: 0, module: 1, file: 2, function: 3 };
  for (const n of graph.nodes) {
    if (!expandable(n) || !isChanged(n.id)) continue;
    const need = n.kind === "system" ? 1 : n.kind === "module" ? 2 : 3;
    if (depth[level] >= need) state.expanded.add(n.id);
  }
  state.selected = null;
  state.selEdge = null;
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
  state.selEdge = null;
  // Clicking a file or function reveals its own neighbors (PLAN §3).
  let changedView = false;
  if ((n.kind === "file" || n.kind === "symbol") && !state.focus.has(id) && (edgesOf.get(id)?.length ?? 0) > 0) {
    state.focus.add(id);
    recomputeNeighbors();
    changedView = true;
  }
  if (expandable(n) && !state.expanded.has(id)) {
    expand(id);
    markLevel(null);
    lastExpandAt = Date.now();
    render(id);
  } else if (changedView) {
    render();
  } else {
    highlightEdges();
    renderPanel();
  }
});

cy.on("tap", "edge", (evt) => {
  state.selEdge = evt.target.id();
  state.selected = null;
  highlightEdges();
  renderPanel();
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
    state.selEdge = null;
    highlightEdges();
    renderPanel();
  }
});

// ---------- tooltip ----------

const tip = document.getElementById("tip")!;
const KIND: Record<string, string> = { system: "System", module: "Module", file: "File", symbol: "Symbol" };
const STATUS_LABEL: Record<Status, string> = { added: "Added", modified: "Modified", renamed: "Renamed", deleted: "Deleted", unchanged: "Unchanged" };
const PILL: Record<Status, string> = { added: "A", modified: "M", renamed: "R", deleted: "D", unchanged: "U" };
const EDGE_PILL: Record<EdgeStatus, string> = { added: "A", removed: "D", unchanged: "U" };

const kindName = (n: GraphNode) => (n.kind === "symbol" ? (n.symbolKind === "class" ? "Class" : n.symbolKind === "method" ? "Method" : "Function") : KIND[n.kind]!);
const nodeName = (id: string) => {
  const n = byId.get(id);
  if (!n) return id.startsWith("more:") ? "(more)" : id;
  return n.kind === "symbol" ? `${n.path.slice(n.path.lastIndexOf("/") + 1)} · ${n.label}` : n.path || n.label;
};
const aggEnd = (d: DNode) => (d.hidden !== undefined ? `${fmt(d.hidden)} more in ${d.owner === ROOT ? meta.repo : byId.get(d.owner!)!.label}` : nodeName(d.id));

cy.on("mouseover", "node", (evt) => {
  const id: string = evt.target.id();
  if (id.startsWith("more:")) {
    evt.target.addClass("hover");
    tip.innerHTML = `<b>${esc(evt.target.data("label"))}</b><span class="tm">Unchanged, not linked to the change. Click to show ${PAGE} more.</span>`;
  } else {
    const n = byId.get(id)!;
    const s = vs(id)!;
    const lines = s.changedFiles ? ` · <span class="plus">+${fmt(s.added)}</span> <span class="minus">−${fmt(s.deleted)}</span>` : "";
    const count = isDir(n) ? `<br>${s.changedFiles} of ${fmt(s.files)} files changed` : "";
    const where = n.kind === "symbol" && n.lines ? `<br><span class="tm">${esc(n.path)}:${n.lines[0]}–${n.lines[1]}</span>` : "";
    const ren = n.renamedFrom ? `<br><span class="tm">from ${esc(n.renamedFrom)}</span>` : "";
    const nb = !s.changedFiles && nbUnder.has(id) ? `<br><span class="tm">Linked to the change by a dependency</span>` : "";
    const warns = warnUnder.has(id) ? `<br><span class="tm">⚠ ${flagNotes.get(id)?.some((f) => f.level === "warn") ? "Worth knowing: see the side panel" : "Something inside is worth knowing"}</span>` : "";
    const ai = (n.ai?.summary ? `<div class="ai">${inline(n.ai.summary)}</div>` : "") + warns;
    const title = n.kind === "symbol" ? n.label : n.path || n.label;
    tip.innerHTML = `<b>${esc(title)}</b><span class="tm">${kindName(n)} · ${STATUS_LABEL[s.status]}</span>${lines}${count}${where}${ren}${nb}${ai}`;
  }
  tip.hidden = false;
});
cy.on("mouseover", "edge", (evt) => {
  const a = lastAggs.get(evt.target.id());
  if (!a) return;
  const what = a.kind === "call" ? (a.members.length > 1 ? "calls" : "call") : a.members.length > 1 ? "imports" : "import";
  const st = a.status === "unchanged" ? "" : `${a.status} `;
  const inf = a.kind === "call" && a.inferred ? `<br><span class="tm">Inferred from names: may be wrong</span>` : "";
  tip.innerHTML = `<b>${esc(aggEnd(a.from))} → ${esc(aggEnd(a.to))}</b><span class="tm">${fmt(a.members.length)} ${st}${what}</span>${inf}`;
  tip.hidden = false;
});
cy.on("mousemove", (evt) => {
  const p = evt.renderedPosition ?? { x: 0, y: 0 };
  const r = document.getElementById("cy")!.getBoundingClientRect();
  tip.style.left = `${Math.min(r.left + p.x + 14, window.innerWidth - tip.offsetWidth - 8)}px`;
  tip.style.top = `${Math.min(r.top + p.y + 16, window.innerHeight - tip.offsetHeight - 8)}px`;
});
cy.on("mouseout", "node, edge", (evt) => {
  evt.target.removeClass("hover");
  tip.hidden = true;
});

// ---------- panel, breadcrumb, header, controls ----------

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

const meta = graph.meta;
const ghBase = `https://github.com/${meta.repo}`;
const fileOf = (n: GraphNode) => (n.kind === "symbol" ? byId.get(`file:${n.path}`) ?? null : n);

function diffLink(n: GraphNode) {
  const f = fileOf(n);
  if (!f?.diffAnchor) return null;
  let anchor = f.diffAnchor;
  if (n.kind === "symbol" && n.lines) anchor += `${n.status === "deleted" ? "L" : "R"}${n.lines[0]}`;
  return meta.source.kind === "pr" ? `${meta.source.url}/files#${anchor}` : `${meta.source.url}#${anchor}`;
}

function fileLink(n: GraphNode) {
  const sha = n.status === "deleted" ? meta.parent : meta.commit;
  const lines = n.kind === "symbol" && n.lines ? `#L${n.lines[0]}-L${n.lines[1]}` : "";
  return `${ghBase}/${isDir(n) ? "tree" : "blob"}/${sha}/${n.path}${lines}`;
}

function renderBreadcrumb() {
  const el = document.getElementById("crumbs")!;
  const chain: GraphNode[] = [];
  for (let id = state.selected; id; id = parentOf(id)) chain.unshift(byId.get(id)!);
  el.innerHTML = [`<button data-crumb="">${esc(meta.repo)}</button>`, ...chain.map((n) => `<button data-crumb="${esc(n.id)}">${esc(n.label)}</button>`)].join("<em>/</em>");
}

document.getElementById("crumbs")!.addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("button");
  if (!b) return;
  const id = b.dataset.crumb || null;
  collapseBelow(id, false);
  markLevel(id ? null : "system");
  state.selected = id;
  state.selEdge = null;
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

const edgeKey = (e: GraphEdge) => `${e.kind}|${e.from}|${e.to}`;
const edgeByKey = new Map(edges.map((e) => [edgeKey(e), e]));

// One dependency per row: "a → b", colored by status.
function depRows(list: GraphEdge[], from?: string) {
  return (
    `<div class="deps">` +
    list
      .map((e) => {
        const out = from === undefined || isSelfOrDesc(e.from, from);
        const other = out ? e.to : e.from;
        const text =
          from === undefined
            ? `<span class="dn"><bdi>${esc(shortName(e.from))}</bdi></span><span class="dn"><bdi>→ ${esc(shortName(e.to))}</bdi></span>`
            : `<span class="dn"><bdi>${esc(`${out ? "→" : "←"} ${shortName(other)}`)}</bdi></span>`;
        const kind = e.kind === "call" ? (e.confidence === "inferred" ? "call?" : "call") : "import";
        return (
          `<button class="dep d${EDGE_PILL[e.status]}" data-edge="${esc(edgeKey(e))}" title="${esc(`${nodeName(e.from)} → ${nodeName(e.to)}`)}">` +
          `<span class="dk">${kind}</span><span class="dl">${text}</span></button>`
        );
      })
      .join("") +
    `</div>`
  );
}

function shortName(id: string) {
  const n = byId.get(id);
  if (!n) return id;
  if (n.kind === "symbol") return `${n.path.slice(n.path.lastIndexOf("/") + 1)}:${n.label}`;
  return n.path || n.label;
}

const ORDER: Record<EdgeStatus, number> = { added: 0, removed: 1, unchanged: 2 };

function renderPanel() {
  renderBreadcrumb();
  const sel = state.selected ? byId.get(state.selected)! : null;
  const agg = state.selEdge ? lastAggs.get(state.selEdge) : undefined;
  let h = "";

  if (agg) {
    const what = agg.kind === "call" ? "Calls" : "Imports";
    h += `<h2>Selected dependency</h2><div class="pth">${esc(aggEnd(agg.from))} → ${esc(aggEnd(agg.to))}</div>`;
    h += `<span class="pill p${EDGE_PILL[agg.status]}">${agg.status === "unchanged" ? "Unchanged" : agg.status === "added" ? "Added" : "Removed"}</span>`;
    h += `<span class="sm">${what}: ${fmt(agg.members.length)}</span>`;
    if (agg.kind === "call" && agg.inferred) h += `<p class="sm">Inferred by name (D4): the callee may be a different function with the same name.</p>`;
    h += depRows(agg.members.slice(0, 30));
    if (agg.members.length > 30) h += `<p class="sm">…and ${fmt(agg.members.length - 30)} more</p>`;
  } else {
    const ts = state.tourStep ? graph.tour?.steps[state.tourStep - 1] : undefined;
    if (ts) {
      h += `<div class="onstep-note"><span>Tour step ${state.tourStep} <a href="#tour/${state.tourStep}" data-tour="${state.tourStep}">back to the tour</a></span><b>${inline(ts.ai?.title ?? ts.title)}</b>`;
      if (state.stepNodes.size > 1) h += `<span class="sm">${state.stepNodes.size} parts, marked on the map</span>`;
      h += `<button class="x" id="clearstep" aria-label="Stop marking this step" title="Stop marking this step">×</button></div>`;
    }
    const s = sel ? vs(sel.id)! : rootStats();
    const status: Status = sel ? s.status : s.changedFiles ? "modified" : "unchanged";
    h += `<h2>${sel ? `Selected ${kindName(sel).toLowerCase()}` : "Repository"}</h2>`;
    h += `<div class="pth">${esc(sel ? (sel.kind === "symbol" ? `${sel.path} · ${sel.label}` : sel.path || "repository root") : meta.repo)}</div>`;
    h += `<span class="pill p${PILL[status]}">${STATUS_LABEL[status]}</span>`;
    if (s.changedFiles) {
      const inFiles = !sel || isDir(sel) ? ` in ${fmt(s.changedFiles)} of ${fmt(s.files)} files` : "";
      h += `<span class="sm">${sel?.binary ? "binary file" : `+${fmt(s.added)} −${fmt(s.deleted)} lines${inFiles}`}</span>`;
    }
    if (sel?.kind === "symbol" && sel.lines) h += `<p class="sm">Lines ${sel.lines[0]}–${sel.lines[1]}${sel.status === "deleted" ? " (before the change)" : ""}</p>`;
    if (sel?.renamedFrom) h += `<p class="sm">Renamed from <code>${esc(sel.renamedFrom)}</code></p>`;
    if (sel?.tags.length) h += `<div class="chips">${sel.tags.map((t) => `<span class="chip">${t}</span>`).join("")}</div>`;
    if (sel?.ai?.summary) h += `<div class="ai"><small>${sel.status === "unchanged" ? "What it is" : "What changed"}</small>${inline(sel.ai.summary)}</div>`;
    const notes = sel ? [...flagNotes.entries()].filter(([nid]) => isSelfOrDesc(nid, sel.id)).flatMap(([, fs]) => fs) : (graph.ai?.flags ?? []).map((f) => ({ ...f, step: undefined }));
    const uniq = [...new Map(notes.map((f) => [f.text, f])).values()].sort((a, b) => (a.level === b.level ? 0 : a.level === "warn" ? -1 : 1));
    if (uniq.length) {
      h += `<div class="ai"><small>Worth knowing</small><ul class="aiflags">${uniq
        .slice(0, 6)
        .map((f) => `<li>${f.level === "warn" ? "⚠" : "ℹ"} ${inline(f.text)}${f.step ? ` <a href="#tour/${f.step}" data-tour="${f.step}">step ${f.step}</a>` : ""}</li>`)
        .join("")}</ul></div>`;
    }

    const id = sel?.id ?? ROOT;
    if (!sel || expandable(sel)) {
      const inside = visibleChildren(id).shown.filter((n) => isChanged(n.id)).slice(0, 7);
      if (inside.length) h += `<p class="sm">Most changed inside</p>` + churnRows(inside, (n) => n.label);
    }

    // The selected node's own dependencies, changed ones first.
    if (sel && !isDir(sel)) {
      const own = (edgesOf.get(sel.id) ?? []).filter((e) => endpointVisible(e.from) && endpointVisible(e.to));
      if (own.length) {
        const outN = own.filter((e) => e.from === sel.id).length;
        const sorted = [...own].sort((a, b) => ORDER[a.status] - ORDER[b.status] || Number(isChanged(b.to) || isChanged(b.from)) - Number(isChanged(a.to) || isChanged(a.from)));
        const verb = sel.kind === "symbol" ? ["calls", "called by"] : ["imports", "imported by"];
        h += `<p class="sm">${verb[0]} ${fmt(outN)} · ${verb[1]} ${fmt(own.length - outN)}</p>` + depRows(sorted.slice(0, 10), sel.id);
        if (own.length > 10) h += `<p class="sm">…and ${fmt(own.length - 10)} more</p>`;
      }
    }

    const acts: string[] = [];
    if (sel && expandable(sel)) acts.push(`<button id="toggle">${state.expanded.has(sel.id) ? "Collapse" : "Expand"}</button>`);
    if (sel && hunksFor(sel)) acts.push(`<button id="opendiff">${state.diffOpen ? "Hide diff" : "Open diff"}</button>`);
    if (sel && diffLink(sel)) acts.push(`<a href="${diffLink(sel)}" target="_blank" rel="noopener">View diff on GitHub</a>`);
    if (sel?.path) acts.push(`<a href="${fileLink(sel)}" target="_blank" rel="noopener">Browse ${isDir(sel) ? "folder" : sel.kind === "symbol" ? "code" : "file"}</a>`);
    if (!sel) h += `<p class="sm">Click a box to expand it. Double-click an open box to collapse it. Click an arrow to see the dependencies it stands for.</p>`;
    if (acts.length) h += `<div class="acts">${acts.join("")}</div>`;
  }
  document.getElementById("sel")!.innerHTML = h;
  renderDiff(sel);
  renderDepChanges();

  const changed = files.filter((f) => f.status !== "unchanged");
  const shown = changed.filter(visibleTags);
  const hiddenCount = changed.length - shown.length;
  document.getElementById("changed-title")!.textContent = `Changed files (${shown.length}${hiddenCount ? `, ${hiddenCount} hidden by filters` : ""})`;
  document.getElementById("changed")!.innerHTML = churnRows(shown, (f) => f.path, "path");
}

// Totals over the systems shown under the current filters.
function rootStats(): VStats {
  const t = fresh();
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

// ---------- diff drawer (the last step of the drill-down) ----------

function hunksFor(n: GraphNode): { hunks: Hunk[]; truncated?: boolean } | null {
  if (n.kind !== "file" && n.kind !== "symbol") return null;
  const d = graph.hunks?.[n.path];
  if (!d) return null;
  if (n.kind === "file") return d;
  if (n.status === "unchanged" || !n.lines) return null;
  const [newR, oldR] = n.status === "deleted" ? [null, n.lines] : n.status === "added" ? [n.lines, null] : [n.lines, n.baseLines ?? null];
  const hit = (start: number, count: number, r: [number, number] | null) => r !== null && start <= r[1] && start + Math.max(count, 1) - 1 >= r[0];
  const hunks = d.hunks.filter((h) => hit(h.newStart, h.newLines, newR) || hit(h.oldStart, h.oldLines, oldR));
  return hunks.length ? { hunks, truncated: d.truncated } : null;
}

function renderDiff(sel: GraphNode | null) {
  const el = document.getElementById("diff")!;
  const d = sel && state.diffOpen && !state.selEdge ? hunksFor(sel) : null;
  el.hidden = !d;
  if (!d || !sel) return;
  let html = `<h2>Diff</h2><div class="pth">${esc(sel.kind === "symbol" ? `${sel.path} · ${sel.label}` : sel.path)}</div><div class="diff">`;
  for (const h of d.hunks) {
    html += `<div class="hh">@@ −${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@ ${esc(h.header)}</div>`;
    let o = h.oldStart;
    let nn = h.newStart;
    for (const line of h.lines) {
      const c = line[0];
      const cls = c === "+" ? "la" : c === "-" ? "ld" : "lc";
      const num = c === "+" ? `<i></i><i>${nn++}</i>` : c === "-" ? `<i>${o++}</i><i></i>` : c === "\\" ? "<i></i><i></i>" : `<i>${o++}</i><i>${nn++}</i>`;
      html += `<div class="${cls}">${num}<code>${esc(line)}</code></div>`;
    }
  }
  html += `</div>`;
  if (d.truncated) html += `<p class="sm">The embedded diff was cut short. See the full diff on GitHub.</p>`;
  el.innerHTML = html;
}

// ---------- dependency changes (PLAN §3: the side panel lists added and removed dependencies) ----------

function renderDepChanges() {
  const el = document.getElementById("depchanges")!;
  const changedDeps = edges.filter((e) => e.status !== "unchanged" && endpointVisible(e.from) && endpointVisible(e.to));
  el.hidden = changedDeps.length === 0 && !meta.stats.edges;
  if (el.hidden) return;
  changedDeps.sort((a, b) => Number(a.kind === "call") - Number(b.kind === "call") || ORDER[a.status] - ORDER[b.status] || a.from.localeCompare(b.from));
  const imports = changedDeps.filter((e) => e.kind === "import").length;
  let h = `<h2>Dependency changes (${changedDeps.length})</h2>`;
  h += `<p class="sm">${fmt(imports)} import${imports === 1 ? "" : "s"} and ${fmt(changedDeps.length - imports)} call${changedDeps.length - imports === 1 ? "" : "s"} added or removed. Calls are matched by name (dotted arrows), so treat them as hints.</p>`;
  if (!changedDeps.length) h += `<p class="sm">No dependencies were added or removed.</p>`;
  else h += depRows(changedDeps.slice(0, 200));
  el.innerHTML = h;
}

function select(id: string) {
  markLevel(null);
  state.pinned.add(id);
  reveal(id);
  state.selected = id;
  state.selEdge = null;
  cy.elements().unselect();
  return render(id).then(() => {
    const n = cy.getElementById(id);
    n.addClass("flash");
    setTimeout(() => n.removeClass("flash"), 900);
  });
}

// Reveal both ends of a dependency and select the arrow that stands for it.
async function selectEdge(key: string) {
  const e = edgeByKey.get(key);
  if (!e) return;
  markLevel(null);
  for (const id of [e.from, e.to]) {
    state.pinned.add(id);
    reveal(id);
    // Calls need their files open down to the function.
    if (byId.get(id)?.kind === "symbol") for (let p = parentOf(id); p; p = parentOf(p)) state.expanded.add(p);
  }
  if (!state.showDeps) {
    state.showDeps = true;
    (document.getElementById("deps") as HTMLInputElement).checked = true;
  }
  state.focus.add(e.from);
  recomputeNeighbors();
  state.selected = null;
  await render();
  const agg = [...lastAggs.values()].find((a) => a.members.includes(e));
  if (!agg) return;
  state.selEdge = agg.id;
  cy.elements().unselect();
  const el = cy.getElementById(agg.id);
  el.select();
  highlightEdges();
  renderPanel();
  const items = lastItems.filter((i) => i.d === agg.from || i.d === agg.to);
  if (items.length) fitTo(items);
  else cy.animate({ center: { eles: el } }, { duration: 300 });
  el.addClass("flash");
  setTimeout(() => el.removeClass("flash"), 1100);
}

document.querySelector("aside")!.addEventListener("click", (e) => {
  const t = e.target as HTMLElement;
  if (t.closest("#clearstep")) {
    state.tourStep = null;
    state.stepNodes.clear();
    cy.nodes().removeClass("onstep");
    renderPanel();
    return;
  }
  if (t.closest("#toggle") && state.selected) {
    const id = state.selected;
    if (state.expanded.has(id)) collapseBelow(id, true);
    else expand(id);
    markLevel(null);
    render(id);
    return;
  }
  if (t.closest("#opendiff")) {
    state.diffOpen = !state.diffOpen;
    renderPanel();
    if (state.diffOpen) document.getElementById("diff")!.scrollIntoView({ behavior: "smooth", block: "nearest" });
    return;
  }
  const dep = t.closest<HTMLElement>("[data-edge]");
  if (dep) {
    void selectEdge(dep.dataset.edge!);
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
  const intent = graph.ai?.intent;
  if (intent) {
    const el = document.getElementById("intent")!;
    el.innerHTML = `${intent.guess ? "<b>Appears to:</b> " : ""}${inline(intent.text)}`;
    el.hidden = false;
  }

  const st = meta.stats;
  const counts = (["added", "modified", "renamed", "deleted"] as const).filter((k) => k !== "renamed" || st.byStatus.renamed > 0);
  const figs = [
    ["fa", `+${fmt(st.added)}`, "lines added"],
    ["fd", `−${fmt(st.deleted)}`, "lines deleted"],
    ["fm", fmt(st.changedFiles), `of ${fmt(st.files)} files changed`],
    ["fm", counts.map((k) => fmt(st.byStatus[k])).join(" / "), `files ${counts.join(" / ")}`],
  ];
  if (st.edges) figs.push(["fm", `+${fmt(st.edges.added)} / −${fmt(st.edges.removed)}`, `imports, of ${fmt(st.edges.total)}`]);
  if (st.calls) figs.push(["fm", `+${fmt(st.calls.added)} / −${fmt(st.calls.removed)}`, "calls (inferred)"]);
  document.getElementById("figs")!.innerHTML = figs.map(([c, v, l]) => `<div class="fig ${c}"><b>${v}</b><span>${l}</span></div>`).join("");
  document.title = `wadid · ${meta.repo} ${src.kind === "pr" ? ref : meta.commit.slice(0, 10)}`;
}

for (const b of document.querySelectorAll<HTMLButtonElement>("[data-level]")) {
  b.addEventListener("click", () => setLevel(b.dataset.level as Level));
}
// No symbols (e.g. an M1 graph.json): no Function level.
if (!symbols.length) document.querySelector<HTMLButtonElement>('[data-level="function"]')!.hidden = true;

function zoomBy(factor: number) {
  cy.stop();
  cy.zoom({ level: cy.zoom() * factor, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } });
}
document.getElementById("fit")!.addEventListener("click", () => fitTo(lastItems, 0));
document.getElementById("zi")!.addEventListener("click", () => zoomBy(1.25));
document.getElementById("zo")!.addEventListener("click", () => zoomBy(0.8));

window.addEventListener("keydown", (e) => {
  if ((e.target as HTMLElement).closest("input, textarea") || e.ctrlKey || e.metaKey || e.altKey) return;
  const level = ({ "1": "system", "2": "module", "3": "file", "4": "function" } as Record<string, Level>)[e.key];
  if (level && (level !== "function" || symbols.length)) setLevel(level);
  else if (e.key === "f") fitTo(lastItems, 0);
});

const fullBox = document.getElementById("full") as HTMLInputElement;
fullBox.addEventListener("change", () => {
  state.fullCodebase = fullBox.checked;
  state.revealed.clear();
  render("all");
});

const depsBox = document.getElementById("deps") as HTMLInputElement;
if (!edges.length) depsBox.closest("label")!.hidden = true;
depsBox.addEventListener("change", () => {
  state.showDeps = depsBox.checked;
  if (!state.showDeps) state.selEdge = null;
  render();
});

// Checked = shown, as in the example report.
for (const box of document.querySelectorAll<HTMLInputElement>("[data-show]")) {
  const tags = box.dataset.show!.split(",") as Tag[];
  box.checked = !tags.some((t) => state.hiddenTags.has(t));
  box.addEventListener("change", () => {
    for (const t of tags) box.checked ? state.hiddenTags.delete(t) : state.hiddenTags.add(t);
    recomputeStats();
    if (state.selected && !vs(state.selected)) state.selected = null;
    state.selEdge = null;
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

// ---------- tour ↔ map ----------

// "Show on map" on a tour step opens #map/N here: the step's code is revealed (opened down to
// the function), marked and selected, with its own neighbors, and a note links back to the step.
async function showStep(n: number) {
  const s = graph.tour?.steps[n - 1];
  const ids = (s?.nodes ?? []).filter((id) => byId.has(id));
  if (!s || !ids.length) return;
  // A step's code may sit under a filter (tests, generated files): show it.
  const hidden = new Set(ids.flatMap((id) => byId.get(id)!.tags).filter((t) => state.hiddenTags.has(t)));
  if (hidden.size) {
    for (const box of document.querySelectorAll<HTMLInputElement>("[data-show]")) {
      const tags = box.dataset.show!.split(",") as Tag[];
      if (tags.some((t) => hidden.has(t))) {
        for (const t of tags) state.hiddenTags.delete(t);
        box.checked = true;
      }
    }
    recomputeStats();
  }
  markLevel(null);
  for (const id of ids) {
    state.pinned.add(id);
    reveal(id);
    if (edgesOf.get(id)?.length) state.focus.add(id);
  }
  recomputeNeighbors();
  state.tourStep = n;
  state.stepNodes = new Set(ids);
  state.selected = ids[0]!;
  state.selEdge = null;
  cy.elements().unselect();
  await render();
  const items = lastItems.filter((i) => state.stepNodes.has(i.d.id));
  if (items.length) fitTo(items);
}

// The hash is cleared once handled, so the same step can be shown again after moving around.
function routeHash() {
  const m = location.hash.match(/^#map(?:\/(\d+))?/);
  if (!m) return;
  history.replaceState(null, "", location.href.split("#")[0]!);
  if (m[1]) void showStep(Number(m[1]));
}
window.addEventListener("hashchange", routeHash);

window.name = tabName("map", meta.commit);
document.body.addEventListener("click", (e) => {
  const t = e.target as HTMLElement;
  const btn = t.closest<HTMLAnchorElement>("#tourbtn");
  const step = t.closest<HTMLElement>("[data-tour]");
  if ((!btn && !step) || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault();
  openPage("tour", meta.commit, step ? `#tour/${step.dataset.tour}` : "#tour");
});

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
  return render("all");
}).then(routeHash);

// Debug/test handle.
(window as unknown as { wadid: object }).wadid = { cy, state, render, setLevel, select, selectEdge, showStep, lastAggs: () => lastAggs };
