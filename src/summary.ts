// M4 (PLAN §5.4): the input bundle the host agent reads before it writes enrichment.json.
// Markdown, in tour order, with line-numbered code excerpts that claims cite:
//   H<n> = head-side line n (added "+" and unchanged lines), B<n> = base-side line n (removed "-").
// Big changes come in parts so each fits the agent's context; every step has a token budget.

import { tourHash, type Enrichment } from "./enrich.ts";
import { excerpt, type ExLine } from "./excerpt.ts";
import { description } from "./tour.ts";
import type { Graph, GraphNode, TourStep } from "./types.ts";

export interface SummaryOptions {
  budget?: number; // tokens per step (about 4 characters each)
  partBudget?: number; // tokens per part
  // First line(s) of a definition outside the change, for context: "head:path:line" -> text.
  signature?: (n: GraphNode) => string | undefined;
}

export const DEFAULT_BUDGET = 1500;
export const DEFAULT_PART_BUDGET = 30_000;
const CHARS_PER_TOKEN = 4;

const tick = (s: string) => `\`${s.replace(/`/g, "'")}\``;
const isEnd = (s: TourStep) => s.kind === "overview" || s.kind === "recap";

// Context about a step that the deterministic text doesn't spell out: definitions it calls or
// that call it outside the change, and the tests that call it.
function context(g: Graph, s: TourStep, stepOfNode: Map<string, number>, opts: SummaryOptions) {
  const mine = new Set(s.nodes);
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const outside: { text: string; sure: boolean }[] = [];
  const tests: string[] = [];
  const seen = new Set<string>();
  for (const e of g.edges) {
    if (e.kind !== "call") continue;
    const into = mine.has(e.to) && !mine.has(e.from);
    const out = mine.has(e.from) && !mine.has(e.to);
    if (!into && !out) continue;
    const other = byId.get(into ? e.from : e.to);
    if (!other || other.kind !== "symbol" || seen.has(`${into}${other.id}`)) continue;
    seen.add(`${into}${other.id}`);
    const step = stepOfNode.get(other.id);
    const how = `${e.status === "unchanged" ? "" : `${e.status}, `}${e.confidence === "inferred" ? "matched by name" : "resolved"}`;
    if (step) continue; // the step text already names calls between steps
    if (into && other.tags.includes("test")) {
      tests.push(`${tick(other.label)} in ${tick(other.path)}`);
      continue;
    }
    const sig = opts.signature?.(other);
    outside.push({ text: `${into ? "called by" : "calls"} ${tick(other.label)} in ${tick(other.path)} (${how}; node ${tick(other.id)})${sig ? `: ${tick(sig)}` : ""}`, sure: e.confidence !== "inferred" });
  }
  // Resolved calls first: a name match to a common name like `size()` is often wrong.
  const ranked = [...outside.filter((o) => o.sure), ...outside.filter((o) => !o.sure)].map((o) => o.text);
  return { outside: ranked.slice(0, 6), more: Math.max(0, ranked.length - 6), tests: tests.slice(0, 6) };
}

// Unchanged code the change builds on: definitions outside the change that its steps call or are
// called by, most-used first (tests left out). Resolved calls rank first; a name match (common
// in C++, where calls on objects can't be resolved) is marked, since it may be the wrong
// definition. A reader meets these while reading, so the agent may give them a one-liner too
// (PLAN §5.2).
const CONTEXT_LIST = 12;
function buildsOn(g: Graph, stepOfNode: Map<string, number>): string[] {
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const uses = new Map<string, { steps: Set<number>; sure: boolean }>();
  for (const e of g.edges) {
    if (e.kind !== "call") continue;
    for (const [a, b] of [[e.from, e.to], [e.to, e.from]] as const) {
      const step = stepOfNode.get(a);
      const n = byId.get(b);
      if (!step || stepOfNode.has(b) || n?.kind !== "symbol" || n.tags.includes("test")) continue;
      const u = uses.get(b) ?? { steps: new Set<number>(), sure: false };
      u.steps.add(step);
      u.sure ||= e.confidence !== "inferred";
      uses.set(b, u);
    }
  }
  return [...uses]
    .sort((a, b) => Number(b[1].sure) - Number(a[1].sure) || b[1].steps.size - a[1].steps.size || a[0].localeCompare(b[0]))
    .slice(0, CONTEXT_LIST)
    .map(([id, u]) => {
      const n = byId.get(id)!;
      const list = [...u.steps].sort((x, y) => x - y);
      return `- ${tick(id)} · ${tick(n.label)} in ${tick(n.path)} · step${list.length > 1 ? "s" : ""} ${list.join(", ")}${u.sure ? "" : " · matched by name: check it is the right definition"}`;
    });
}

function codeLines(ex: ExLine[]): { text: string; changed: boolean }[] {
  // A gap marks skipped lines; the numbers on either side say where. A leading one says nothing.
  return ex.slice(ex[0]?.t === "gap" ? 1 : 0).map((l) => {
    if (l.t === "gap") return { text: "   ⋯", changed: false };
    if (l.t === "+") return { text: `H${l.new} + ${l.text}`, changed: true };
    if (l.t === "-") return { text: `B${l.old} - ${l.text}`, changed: true };
    if (l.t === "\\") return { text: `  ${l.text}`, changed: false };
    return { text: `H${l.new}   ${l.text}`, changed: false };
  });
}

// Fit the code to the budget: the first lines (the signature) first, then changed lines in order,
// then context. Cuts are marked so a missing line isn't read as absent code.
function fitCode(lines: { text: string; changed: boolean }[], maxChars: number): string[] {
  const total = lines.reduce((n, l) => n + l.text.length + 1, 0);
  if (total <= maxChars) return lines.map((l) => l.text);
  const keep = new Set<number>();
  let used = 0;
  const take = (i: number) => {
    const len = lines[i]!.text.length + 1;
    if (keep.has(i) || used + len > maxChars) return false;
    keep.add(i);
    used += len;
    return true;
  };
  for (let i = 0; i < Math.min(8, lines.length); i++) take(i);
  lines.forEach((l, i) => l.changed && take(i));
  lines.forEach((_, i) => take(i));
  const out: string[] = [];
  let skipped = 0;
  lines.forEach((l, i) => {
    if (keep.has(i)) {
      if (skipped) out.push(`   [… ${skipped} line(s) cut to fit the budget …]`);
      skipped = 0;
      out.push(l.text);
    } else skipped++;
  });
  if (skipped) out.push(`   [… ${skipped} line(s) cut to fit the budget …]`);
  return out;
}

function stepMarkdown(g: Graph, s: TourStep, n: number, stepOfNode: Map<string, number>, opts: SummaryOptions): string {
  const maxChars = (opts.budget ?? DEFAULT_BUDGET) * CHARS_PER_TOKEN;
  const out: string[] = [];
  out.push(`### Step ${n} · ${s.title}`);
  out.push(`id: \`${s.id}\` · ${s.status}${s.path ? ` · ${tick(s.path)}` : ""} · +${s.added} −${s.deleted}`);
  out.push(`Facts: ${s.purpose}`);
  for (const d of s.details) out.push(`- ${d}`);
  const ctx = context(g, s, stepOfNode, opts);
  if (ctx.outside.length) {
    out.push("Outside the change:");
    for (const o of ctx.outside) out.push(`- ${o}`);
    if (ctx.more) out.push(`- and ${ctx.more} more`);
  }
  if (ctx.tests.length) out.push(`Tests outside the change that call it: ${ctx.tests.join(", ")}`);
  const blocks = s.code.map((c) => ({ c, lines: codeLines(excerpt(g.hunks?.[c.path]?.hunks ?? [], c)) })).filter((b) => b.lines.length);
  if (blocks.length) {
    const per = Math.max(600, Math.floor(maxChars / blocks.length));
    for (const { c, lines } of blocks) {
      out.push(`Code${c.label ? ` (${c.label})` : ""}: ${tick(c.path)}`);
      out.push("```");
      out.push(...fitCode(lines, per));
      out.push("```");
    }
    if (s.code.some((c) => g.hunks?.[c.path]?.truncated)) out.push("(The stored diff of this file was cut short; some changed lines aren't shown.)");
  } else if (s.code.length) {
    out.push("Code: none stored (binary, or the diff was cut short).");
  }
  return out.join("\n");
}

export interface Summary {
  parts: string[];
  for: Enrichment["for"];
}

export function buildSummary(g: Graph, opts: SummaryOptions = {}): Summary {
  const tour = g.tour!;
  const steps = tour.steps;
  const stepOfNode = new Map<string, number>();
  steps.forEach((s, i) => s.nodes.forEach((id) => stepOfNode.has(id) || stepOfNode.set(id, i + 1)));
  const forIds = { commit: g.meta.commit, tour: tourHash(tour) };
  const m = g.meta;
  const ref = m.source.kind === "pr" ? `PR #${m.source.number}` : `commit ${m.commit.slice(0, 10)}`;
  const [subject, ...body] = m.message.split("\n");
  const desc = body.join("\n").trim();
  const systems = new Map<string, number>();
  for (const n of g.nodes) if (n.kind === "file" && n.status !== "unchanged") {
    const top = n.path.includes("/") ? n.path.slice(0, n.path.indexOf("/")) : "(root)";
    systems.set(top, (systems.get(top) ?? 0) + 1);
  }

  const head = [
    `# wadid summary · ${m.repo} · ${ref}`,
    "",
    `Copy into enrichment.json: "for": { "commit": "${forIds.commit}", "tour": "${forIds.tour}" }`,
    "Code lines: H<n> is head-side line n (added \"+\" or unchanged), B<n> is base-side line n (removed \"-\"). Cite them as",
    '{ "path": "<file>", "side": "head" | "base", "lines": [first, last] }.',
  ];
  const change = [
    "## The change",
    `Title: ${subject?.trim()}`,
    m.author ? `Author: ${m.author.name}${m.author.login && m.author.login !== m.author.name ? ` (@${m.author.login})` : ""}` : "",
    `Stats: ${m.stats.changedFiles} of ${m.stats.files} files changed, +${m.stats.added} −${m.stats.deleted} lines; areas: ${[...systems].map(([k, v]) => `${k} (${v})`).join(", ")}` +
      (m.stats.calls ? `; calls +${m.stats.calls.added} −${m.stats.calls.removed}` : "") +
      (m.stats.edges ? `; imports +${m.stats.edges.added} −${m.stats.edges.removed}` : ""),
    desc
      ? `Description (${m.source.kind === "pr" ? "PR description" : "commit message body"}; quote it as evidence with source "${m.source.kind === "pr" ? "pr" : "commit"}"):\n${desc.length > 4000 ? `${desc.slice(0, 4000)}\n[… cut …]` : desc}`
      : `Description: none. (Cleaned opening: ${description(desc) || "—"})`,
  ].filter(Boolean);
  const outline = [
    "## Tour outline",
    "Deterministic order: a step comes after the steps it depends on (calls, then imports); tests and docs last. Chapters must keep this order.",
    ...steps.map((s, i) => `${i + 1}. \`${s.id}\` · ${s.title}${isEnd(s) ? "" : ` · ${s.status} · +${s.added} −${s.deleted}`}`),
  ];
  const context = buildsOn(g, stepOfNode);
  if (context.length) {
    outline.push(
      "",
      "## Unchanged code the change builds on",
      "Not part of the change, but the reader meets it on the way: the steps listed call it or are called by it. Give the ones a reader needs to know a `nodes` one-liner saying what it is and does.",
      ...context,
    );
  }

  // Parts: the first carries the change and the outline; every part carries the header.
  const partChars = (opts.partBudget ?? DEFAULT_PART_BUDGET) * CHARS_PER_TOKEN;
  const chunks = steps.map((s, i) => (isEnd(s) ? null : { n: i + 1, md: stepMarkdown(g, s, i + 1, stepOfNode, opts) })).filter((x): x is { n: number; md: string } => !!x);
  const groups: { n: number; md: string }[][] = [[]];
  let size = [...change, ...outline].join("\n").length;
  for (const c of chunks) {
    const cur = groups.at(-1)!;
    if (cur.length && size + c.md.length > partChars) {
      groups.push([c]);
      size = c.md.length;
    } else {
      cur.push(c);
      size += c.md.length;
    }
  }
  const parts = groups.map((g2, i) => {
    const range = g2.length ? `steps ${g2[0]!.n}–${g2.at(-1)!.n}` : "no steps";
    const nav = groups.length > 1 ? `Part ${i + 1} of ${groups.length} (${range}).${i + 1 < groups.length ? ` Next: \`wadid summary <dir> --part ${i + 2}\`.` : " This is the last part."}` : `One part (${range}).`;
    return [...head, nav, "", ...(i === 0 ? [...change, "", ...outline, ""] : []), "## Steps", "", g2.map((c) => c.md).join("\n\n"), ""].join("\n");
  });
  return { parts, for: forIds };
}

// A skeleton for the agent to fill in: every step id, empty fields.
export function enrichmentTemplate(g: Graph): Enrichment {
  const tour = g.tour!;
  return {
    version: 1,
    for: { commit: g.meta.commit, tour: tourHash(tour) },
    by: "",
    intent: { text: "", evidence: [] },
    glossary: [],
    chapters: [],
    steps: Object.fromEntries(tour.steps.filter((s) => !isEnd(s)).map((s) => [s.id, { title: "", purpose: "", behavior: [], flags: [], tests: "" }])),
    nodes: {},
    flags: [],
    recap: "",
  };
}

// The definitions a summary may show as context (callees and callers outside the change), as
// [node, side] pairs, so the CLI can read their first lines from git.
export function contextNodes(g: Graph): GraphNode[] {
  const inSteps = new Set(g.tour?.steps.flatMap((s) => s.nodes) ?? []);
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const out = new Map<string, GraphNode>();
  for (const e of g.edges) {
    if (e.kind !== "call") continue;
    for (const [a, b] of [[e.from, e.to], [e.to, e.from]] as const) {
      if (!inSteps.has(a) || inSteps.has(b)) continue;
      const n = byId.get(b);
      if (n?.kind === "symbol" && n.lines) out.set(n.id, n);
    }
  }
  return [...out.values()];
}
