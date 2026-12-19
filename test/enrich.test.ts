// M4: the input bundle (summary.ts) and the checks on the agent's enrichment.json (enrich.ts).

import { expect, test } from "bun:test";
import { applyEnrichment, EnrichmentError, tourHash, type Enrichment } from "../src/enrich.ts";
import { buildSummary, enrichmentTemplate } from "../src/summary.ts";
import { buildTour } from "../src/tour.ts";
import type { Graph } from "../src/types.ts";
import { call, sample, sym } from "./fixture.ts";

function graph(): Graph {
  const g = sample();
  g.tour = buildTour(g);
  return g;
}

function base(g: Graph, rest: Partial<Enrichment> = {}): Enrichment {
  return { version: 1, for: { commit: g.meta.commit, tour: tourHash(g.tour!) }, by: "test", ...rest };
}

const CALLER = "sym:src/a.py#caller";
const head = (lines: [number, number]) => ({ path: "src/a.py", side: "head" as const, lines });

test("summary: numbered code lines, the outline and the binding ids", () => {
  const g = graph();
  const s = buildSummary(g);
  expect(s.parts).toHaveLength(1);
  const md = s.parts[0]!;
  expect(md).toContain(`"for": { "commit": "${g.meta.commit}", "tour": "${tourHash(g.tour!)}" }`);
  expect(md).toContain("## Tour outline");
  expect(md).toContain("`sym:src/a.py#caller` · Change function `caller()`");
  expect(md).toContain("H3 +     y = helper() + f()");
  expect(md).toContain("B3 -     return x");
  expect(md).toContain("H1   def caller():");
  expect(md).not.toContain("```\n   ⋯"); // no leading gap marker
  expect(md).not.toContain("Tests outside the change"); // test_caller() is a step of its own
  expect(md).toContain("Caller now adds the **helper** answer."); // the full description, as evidence
  expect(md).not.toContain("### Step 1 ·"); // no step for the overview or recap
});

test("summary: unchanged code the change builds on, with node ids for one-liners", () => {
  const g = graph();
  // util() is unchanged and used by two steps; size() is a name match, and test_util() is a test.
  g.nodes.push(sym("src/u.py", "util", "function", "unchanged", [1, 3]), sym("src/u.py", "size", "function", "unchanged", [5, 6]), sym("tests/test_u.py", "test_util", "function", "unchanged", [1, 2]));
  g.edges.push(
    call(CALLER, "sym:src/u.py#util", "unchanged"),
    call("sym:src/b.py#helper", "sym:src/u.py#util", "added"),
    { ...call(CALLER, "sym:src/u.py#size", "unchanged"), confidence: "inferred" },
    call("sym:tests/test_u.py#test_util", "sym:src/b.py#helper", "unchanged"),
  );
  const md = buildSummary(g).parts[0]!;
  const order = g.tour!.steps.map((s) => s.id);
  const [a, b] = [order.indexOf("sym:src/b.py#helper") + 1, order.indexOf(CALLER) + 1].sort((x, y) => x - y);
  expect(md).toContain("## Unchanged code the change builds on");
  expect(md).toContain(`- \`sym:src/u.py#util\` · \`util()\` in \`src/u.py\` · steps ${a}, ${b}`);
  const list = md.slice(md.indexOf("## Unchanged code"), md.indexOf("## Steps"));
  // A name match comes after resolved calls, marked; tests aren't listed.
  expect(list.indexOf("`size()`")).toBeGreaterThan(list.indexOf("`util()`"));
  expect(list).toContain("`size()` in `src/u.py` · step " + (order.indexOf(CALLER) + 1) + " · matched by name");
  expect(list).not.toContain("test_util");
  expect(md).toContain("calls `util()` in `src/u.py` (resolved; node `sym:src/u.py#util`)");
  // The listed ids are valid node ids for enrichment.
  const r = applyEnrichment(g, base(g, { nodes: { "sym:src/u.py#util": { summary: "Parses a config line." } } }));
  expect(r.graph.nodes.find((n) => n.id === "sym:src/u.py#util")!.ai).toEqual({ summary: "Parses a config line." });
});

test("summary: big changes split into parts, each under budget", () => {
  const g = graph();
  const s = buildSummary(g, { partBudget: 300 });
  expect(s.parts.length).toBeGreaterThan(2);
  expect(s.parts[0]).toContain("## Tour outline");
  expect(s.parts[1]).not.toContain("## Tour outline");
  expect(s.parts[0]).toContain("Next: `wadid summary <dir> --part 2`");
  expect(s.parts.at(-1)).toContain("This is the last part.");
  const steps = s.parts.join("").match(/### Step \d+/g)!;
  expect(steps).toHaveLength(g.tour!.steps.length - 2);
});

test("summary: a tiny budget cuts code but keeps changed lines and marks the cut", () => {
  const g = graph();
  const md = buildSummary(g, { budget: 1 }).parts[0]!;
  expect(md).toContain("H3 +     y = helper() + f()");
});

test("enrich: a grounded claim stays, an uncited or misplaced one is dropped", () => {
  const g = graph();
  const r = applyEnrichment(
    g,
    base(g, {
      steps: {
        [CALLER]: {
          title: "caller() now adds helper()'s answer",
          behavior: [
            { text: "Returns x plus helper() plus f().", cites: [head([3, 4])] },
            { text: "No citation.", cites: [] },
            { text: "Cites a line outside the step.", cites: [head([40, 41])] },
            { text: "Cites the removed line.", cites: [{ path: "src/a.py", side: "base", lines: [3, 3] }] },
            { text: "Cites the removed line as head.", cites: [{ path: "src/b.py", side: "head", lines: [5, 5] }] },
          ],
          flags: [{ level: "warn", text: "f() is C++; check the binding.", cites: [head([3, 3])] }],
        },
        "sym:nope": { title: "x" },
      },
    }),
  );
  const s = r.graph.tour!.steps.find((x) => x.id === CALLER)!;
  expect(s.ai?.title).toBe("caller() now adds helper()'s answer");
  expect(s.ai?.behavior?.map((c) => c.text)).toEqual(["Returns x plus helper() plus f().", "Cites the removed line."]);
  expect(s.ai?.flags).toHaveLength(1);
  expect(r.stats.droppedClaims).toBe(3);
  expect(r.report.some((l) => l.includes('steps["sym:nope"]'))).toBe(true);
  expect(r.graph.tour!.steps.find((x) => x.id === "sym:src/b.py#helper")!.ai).toBeUndefined();
  // The input graph is untouched.
  expect(g.tour!.steps.find((x) => x.id === CALLER)!.ai).toBeUndefined();
});

test("enrich: wrong commit or tour is rejected", () => {
  const g = graph();
  expect(() => applyEnrichment(g, { ...base(g), for: { commit: "c".repeat(40), tour: tourHash(g.tour!) } })).toThrow(EnrichmentError);
  expect(() => applyEnrichment(g, { ...base(g), for: { commit: g.meta.commit, tour: "000000000000" } })).toThrow(/tour/);
  expect(() => applyEnrichment(g, { ...base(g), for: { commit: g.meta.commit.slice(0, 10), tour: tourHash(g.tour!) } })).not.toThrow();
});

test("enrich: intent needs a real quote, or it shows as a guess", () => {
  const g = graph();
  const good = applyEnrichment(g, base(g, { intent: { text: "Make caller use helper.", evidence: [{ source: "commit", quote: "Caller now adds the **helper** answer." }] } }));
  expect(good.graph.ai?.intent).toEqual({ text: "Make caller use helper.", evidence: [{ source: "commit", quote: "Caller now adds the **helper** answer." }] });
  const comment = applyEnrichment(g, base(g, { intent: { text: "x", evidence: [{ source: "comment", quote: "Return the answer to everything." }] } }));
  expect(comment.graph.ai?.intent?.guess).toBeUndefined();
  const bad = applyEnrichment(g, base(g, { intent: { text: "Speed things up.", evidence: [{ source: "pr", quote: "for speed" }] } }));
  expect(bad.graph.ai?.intent?.guess).toBe(true);
  expect(bad.graph.ai?.intent?.evidence).toEqual([]);
});

test("enrich: chapters must cover every step once, in tour order", () => {
  const g = graph();
  const body = g.tour!.steps.filter((s) => s.kind !== "overview" && s.kind !== "recap").map((s) => s.id);
  const ok = applyEnrichment(g, base(g, { chapters: [{ title: "Code", steps: body.slice(0, 6) }, { title: "Tests and the rest", steps: body.slice(6) }] }));
  expect(ok.graph.ai?.chapters?.map((c) => c.title)).toEqual(["Code", "Tests and the rest"]);
  const swapped = [...body];
  [swapped[0], swapped[1]] = [swapped[1]!, swapped[0]!];
  const bad = applyEnrichment(g, base(g, { chapters: [{ title: "All", steps: swapped }] }));
  expect(bad.graph.ai?.chapters).toBeUndefined();
  expect(bad.report.join("\n")).toContain("tour order");
  const missing = applyEnrichment(g, base(g, { chapters: [{ title: "Some", steps: body.slice(1) }] }));
  expect(missing.report.join("\n")).toContain("missing");
});

test("enrich: limits, node summaries, collapse, and a fresh start each time", () => {
  const g = graph();
  const long = "x".repeat(900);
  const r = applyEnrichment(
    g,
    base(g, {
      recap: long,
      steps: { [CALLER]: { purpose: long, collapse: true }, overview: { collapse: true } },
      nodes: { "file:src/a.py": { summary: "Caller now uses helper." }, "file:nope": { summary: "x" } },
      flags: [{ level: "warn", text: "Cross-cutting.", nodes: ["file:src/a.py", "file:nope"] }],
    }),
  );
  const s = r.graph.tour!.steps.find((x) => x.id === CALLER)!;
  expect(s.ai?.purpose?.length).toBe(500);
  expect(s.ai?.collapse).toBe(true);
  expect(r.graph.tour!.steps[0]!.ai).toBeUndefined();
  expect(r.graph.ai?.recap).toBe(long);
  expect(r.graph.nodes.find((n) => n.id === "file:src/a.py")!.ai).toEqual({ summary: "Caller now uses helper." });
  expect(r.graph.ai?.flags?.[0]?.nodes).toEqual(["file:src/a.py"]);
  // Applying an empty enrichment to the enriched graph clears it.
  const again = applyEnrichment(r.graph, base(r.graph));
  expect(again.graph.nodes.find((n) => n.id === "file:src/a.py")!.ai).toBeUndefined();
  expect(again.graph.tour!.steps.find((x) => x.id === CALLER)!.ai).toBeUndefined();
});

test("template: every body step, bound to the tour", () => {
  const g = graph();
  const t = enrichmentTemplate(g);
  expect(t.for.tour).toBe(tourHash(g.tour!));
  expect(Object.keys(t.steps!)).toEqual(g.tour!.steps.filter((s) => s.kind !== "overview" && s.kind !== "recap").map((s) => s.id));
  // The untouched template renders: empty fields are ignored.
  const r = applyEnrichment(g, t);
  expect(r.stats.enrichedSteps).toBe(0);
});
