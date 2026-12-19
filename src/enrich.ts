// M4 (PLAN §5.6): check the host agent's enrichment.json against the graph and merge what holds
// up into the `ai` slots. The AI may only annotate what the graph already contains:
//   - the file must be for this commit and this tour;
//   - ids must exist;
//   - behavior statements and step flags must cite lines inside their step's code excerpt;
//   - intent quotes are checked against the PR description, commit message or diff;
//   - chapters must keep the deterministic order (every step once, consecutive runs);
//   - fields have length limits.
// Everything dropped or cut is listed in the report, so the agent can fix it and render again.

import { createHash } from "node:crypto";
import { excerpt, type ExLine } from "./excerpt.ts";
import type { AiClaim, AiFlag, Chapter, Cite, Evidence, Graph, GraphAi, Tour, TourStep, TourStepAi } from "./types.ts";

// ---------- the file the agent writes ----------

export interface Enrichment {
  version: 1;
  for: { commit: string; tour: string };
  by?: string;
  intent?: { text: string; evidence?: Evidence[] };
  glossary?: { term: string; text: string }[];
  chapters?: Chapter[];
  steps?: Record<string, TourStepAi>;
  nodes?: Record<string, { summary?: string }>;
  flags?: AiFlag[];
  recap?: string;
}

export const LIMITS = {
  title: 100,
  purpose: 500,
  claim: 360,
  claims: 6,
  flag: 360,
  flags: 4,
  tests: 300,
  summary: 200,
  intent: 700,
  recap: 1500,
  glossary: 12,
  term: 60,
  definition: 300,
  chapterTitle: 80,
  chapterIntro: 500,
  globalFlags: 8,
  by: 80,
};

// Binds an enrichment to one tour: the step ids in order.
export function tourHash(tour: Tour): string {
  return createHash("sha256")
    .update(tour.steps.map((s) => s.id).join("\n"))
    .digest("hex")
    .slice(0, 12);
}

export interface EnrichResult {
  graph: Graph;
  report: string[]; // one line per problem
  stats: { steps: number; enrichedSteps: number; claims: number; droppedClaims: number; flags: number; nodes: number; chapters: number };
}

export class EnrichmentError extends Error {}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
// [n] reads as [n, n].
const range = (lines: unknown): [unknown, unknown] => {
  const l = lines as unknown[];
  return l.length === 1 ? [l[0], l[0]] : [l[0], l[1]];
};

export function applyEnrichment(graph: Graph, e: Enrichment): EnrichResult {
  const tour = graph.tour;
  if (!tour) throw new EnrichmentError("the graph has no tour; render it once without --enrich first");
  if (!e || e.version !== 1) throw new EnrichmentError(`unsupported enrichment version ${JSON.stringify(e?.version)} (expected 1)`);
  const want = { commit: graph.meta.commit, tour: tourHash(tour) };
  if (!e.for || typeof e.for.commit !== "string" || e.for.commit.length < 7 || !want.commit.startsWith(e.for.commit)) {
    throw new EnrichmentError(`enrichment is for commit ${e.for?.commit ?? "?"}, but the graph is for ${want.commit}`);
  }
  if (e.for.tour !== want.tour) {
    throw new EnrichmentError(`enrichment is for tour ${e.for.tour ?? "?"}, but this graph's tour is ${want.tour}. Run \`wadid summary\` again and redo it.`);
  }

  const report: string[] = [];
  const stats = { steps: tour.steps.length, enrichedSteps: 0, claims: 0, droppedClaims: 0, flags: 0, nodes: 0, chapters: 0 };
  // paragraphs: keep blank-line breaks (recap), otherwise one line.
  const cut = (where: string, s: unknown, max: number, paragraphs = false): string | undefined => {
    if (typeof s !== "string" || !squash(s)) return undefined;
    const t = paragraphs ? s.split(/\n\s*\n/).map(squash).filter(Boolean).join("\n\n") : squash(s);
    if (t.length <= max) return t;
    report.push(`${where}: cut to ${max} characters (was ${t.length})`);
    return `${t.slice(0, max - 1).trimEnd()}…`;
  };

  // Start clean: a new enrichment replaces the old one.
  const nodes = graph.nodes.map((n) => {
    if (!n.ai) return n;
    const { ai: _ai, ...rest } = n;
    return rest;
  });
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const steps: TourStep[] = tour.steps.map((s) => {
    const { ai: _ai, ...rest } = s;
    return rest;
  });
  const stepById = new Map(steps.map((s) => [s.id, s]));

  // ---------- steps ----------

  const excerpts = new Map<string, ExLine[][]>(); // step id -> one excerpt per code block
  const excerptsOf = (s: TourStep) => {
    let ex = excerpts.get(s.id);
    if (!ex) {
      ex = s.code.map((c) => excerpt(graph.hunks?.[c.path]?.hunks ?? [], c));
      excerpts.set(s.id, ex);
    }
    return ex;
  };
  // A citation holds when some line of the step's excerpt, on that side, falls in its range.
  const citeOk = (s: TourStep, c: Cite): boolean => {
    if (!c || typeof c.path !== "string" || (c.side !== "head" && c.side !== "base") || !Array.isArray(c.lines)) return false;
    const [a, b] = range(c.lines);
    if (typeof a !== "number" || typeof b !== "number" || a > b) return false;
    return s.code.some((code, i) => {
      if (code.path !== c.path) return false;
      return excerptsOf(s)[i]!.some((l) => {
        const n = c.side === "head" ? (l.t === "+" || l.t === " " ? l.new : undefined) : l.t === "-" || l.t === " " ? l.old : undefined;
        return n !== undefined && n >= a && n <= b;
      });
    });
  };
  const cites = (where: string, s: TourStep, list: unknown): Cite[] => {
    const all = Array.isArray(list) ? (list as Cite[]) : [];
    const ok = all.filter((c) => citeOk(s, c)).map((c) => ({ path: c.path, side: c.side, lines: range(c.lines) as [number, number] }));
    if (ok.length < all.length) report.push(`${where}: dropped ${all.length - ok.length} citation(s) outside the step's code`);
    return ok;
  };

  for (const [id, raw] of Object.entries(e.steps ?? {})) {
    const s = stepById.get(id);
    if (!s) {
      report.push(`steps["${id}"]: no such step, dropped`);
      continue;
    }
    if (!raw || typeof raw !== "object") continue;
    const ai: TourStepAi = {};
    const title = cut(`${id} title`, raw.title, LIMITS.title);
    if (title) ai.title = title;
    const purpose = cut(`${id} purpose`, raw.purpose, LIMITS.purpose);
    if (purpose) ai.purpose = purpose;

    const behavior: AiClaim[] = [];
    const claims = Array.isArray(raw.behavior) ? raw.behavior : [];
    if (claims.length > LIMITS.claims) report.push(`${id} behavior: kept the first ${LIMITS.claims} of ${claims.length}`);
    for (const [i, c] of claims.slice(0, LIMITS.claims).entries()) {
      const text = cut(`${id} behavior[${i}]`, c?.text, LIMITS.claim);
      const cs = text ? cites(`${id} behavior[${i}]`, s, c?.cites) : [];
      if (!text || !cs.length) {
        stats.droppedClaims++;
        report.push(`${id} behavior[${i}]: dropped (${text ? "no citation inside the step's code" : "empty"})`);
        continue;
      }
      behavior.push({ text, cites: cs });
    }
    if (behavior.length) ai.behavior = behavior;
    stats.claims += behavior.length;

    const flags: AiFlag[] = [];
    for (const [i, f] of (Array.isArray(raw.flags) ? raw.flags : []).slice(0, LIMITS.flags).entries()) {
      const text = cut(`${id} flags[${i}]`, f?.text, LIMITS.flag);
      const cs = text ? cites(`${id} flags[${i}]`, s, f?.cites) : [];
      if (!text || !cs.length) {
        report.push(`${id} flags[${i}]: dropped (${text ? "no citation inside the step's code" : "empty"})`);
        continue;
      }
      flags.push({ level: f.level === "warn" ? "warn" : "info", text, cites: cs });
    }
    if (flags.length) ai.flags = flags;
    stats.flags += flags.length;

    const tests = cut(`${id} tests`, raw.tests, LIMITS.tests);
    if (tests) ai.tests = tests;
    if (raw.collapse === true) {
      if (s.kind === "overview" || s.kind === "recap") report.push(`${id} collapse: the overview and recap can't collapse`);
      else ai.collapse = true;
    }
    if (Object.keys(ai).length) {
      s.ai = ai;
      stats.enrichedSteps++;
    }
  }

  // ---------- nodes ----------

  for (const [id, raw] of Object.entries(e.nodes ?? {})) {
    const n = byId.get(id);
    if (!n) {
      report.push(`nodes["${id}"]: no such node, dropped`);
      continue;
    }
    const summary = cut(`${id} summary`, raw?.summary, LIMITS.summary);
    if (!summary) continue;
    const copy = { ...n, ai: { summary } };
    nodes[nodes.indexOf(n)] = copy;
    byId.set(id, copy);
    stats.nodes++;
  }

  // ---------- the whole change ----------

  const ai: GraphAi = { by: cut("by", e.by, LIMITS.by) ?? "unknown agent" };

  if (e.intent) {
    const text = cut("intent", e.intent.text, LIMITS.intent);
    if (text) {
      const diffText = squash(Object.values(graph.hunks ?? {}).flatMap((h) => h.hunks.flatMap((x) => x.lines.map((l) => l.slice(1)))).join("\n"));
      const message = squash(graph.meta.message);
      const evidence: Evidence[] = [];
      for (const [i, ev] of (Array.isArray(e.intent.evidence) ? e.intent.evidence : []).entries()) {
        const quote = typeof ev?.quote === "string" ? squash(ev.quote) : "";
        // A quote must be found where it claims to come from; what the agent remembers from its own
        // session can't be checked and is kept as stated.
        const holds =
          quote.length > 0 &&
          (ev.source === "session" ||
            ((ev.source === "pr" || ev.source === "commit") && message.includes(quote)) ||
            (ev.source === "comment" && diffText.includes(quote)));
        if (holds) evidence.push({ source: ev.source, quote: quote.length > 400 ? `${quote.slice(0, 399)}…` : quote });
        else report.push(`intent evidence[${i}]: dropped (quote not found in the ${ev?.source === "comment" ? "diff" : "PR description or commit message"}, or unknown source)`);
      }
      ai.intent = evidence.length ? { text, evidence } : { text, evidence: [], guess: true };
      if (!evidence.length) report.push("intent: no evidence held up, so it is shown as a guess");
    }
  }

  const glossary = (Array.isArray(e.glossary) ? e.glossary : [])
    .slice(0, LIMITS.glossary)
    .map((g, i) => ({ term: cut(`glossary[${i}] term`, g?.term, LIMITS.term), text: cut(`glossary[${i}] text`, g?.text, LIMITS.definition) }))
    .filter((g): g is { term: string; text: string } => !!g.term && !!g.text);
  if (glossary.length) ai.glossary = glossary;

  if (e.chapters?.length) {
    const body = steps.filter((s) => s.kind !== "overview" && s.kind !== "recap").map((s) => s.id);
    const listed = e.chapters.flatMap((c) => (Array.isArray(c?.steps) ? c.steps : [])).filter((id) => id !== "overview" && id !== "recap");
    if (listed.length === body.length && listed.every((id, i) => id === body[i]) && e.chapters.every((c) => Array.isArray(c?.steps) && c.steps.length)) {
      ai.chapters = e.chapters.map((c, i) => {
        const ch: Chapter = { title: cut(`chapters[${i}] title`, c.title, LIMITS.chapterTitle) ?? `Part ${i + 1}`, steps: c.steps.filter((id) => id !== "overview" && id !== "recap") };
        const intro = cut(`chapters[${i}] intro`, c.intro, LIMITS.chapterIntro);
        if (intro) ch.intro = intro;
        return ch;
      });
      stats.chapters = ai.chapters.length;
    } else {
      const missing = body.filter((id) => !listed.includes(id));
      const why = missing.length ? `${missing.length} step(s) missing, e.g. ${missing[0]}` : listed.length !== new Set(listed).size ? "a step is listed twice" : "steps are out of tour order or unknown";
      report.push(`chapters: dropped all (${why}). Chapters must list every step once, in tour order.`);
    }
  }

  const flags: AiFlag[] = [];
  for (const [i, f] of (Array.isArray(e.flags) ? e.flags : []).slice(0, LIMITS.globalFlags).entries()) {
    const text = cut(`flags[${i}]`, f?.text, LIMITS.flag);
    const ns = (Array.isArray(f?.nodes) ? f.nodes : []).filter((id) => byId.has(id));
    if (!text) continue;
    if (Array.isArray(f?.nodes) && ns.length < f.nodes.length) report.push(`flags[${i}]: dropped ${f.nodes.length - ns.length} unknown node id(s)`);
    flags.push({ level: f.level === "warn" ? "warn" : "info", text, ...(ns.length ? { nodes: ns } : {}) });
  }
  if (flags.length) ai.flags = flags;
  stats.flags += flags.length;

  const recap = cut("recap", e.recap, LIMITS.recap, true);
  if (recap) ai.recap = recap;

  return { graph: { ...graph, nodes, tour: { ...tour, steps }, ai }, report, stats };
}
