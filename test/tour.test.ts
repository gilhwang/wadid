// The guided tour: steps, dependency order, merging, text, and the diff excerpts each step shows.

import { expect, test } from "bun:test";
import { excerpt } from "../src/excerpt.ts";
import { unchangedFileNode } from "../src/paths.ts";
import { buildTour, description, firstComment } from "../src/tour.ts";
import type { Graph, GraphEdge, GraphNode, Hunk, Status } from "../src/types.ts";

function hunk(oldStart: number, newStart: number, lines: string[]): Hunk {
  const oldLines = lines.filter((l) => l[0] !== "+").length;
  const newLines = lines.filter((l) => l[0] !== "-").length;
  return { oldStart, oldLines, newStart, newLines, header: "", lines };
}

function file(path: string, status: Status, added: number, deleted: number): GraphNode {
  return { ...unchangedFileNode(path), status, added, deleted, diffAnchor: `diff-${path}` };
}

function sym(path: string, qual: string, kind: "function" | "class" | "method", status: Status, lines: [number, number], baseLines?: [number, number], parent?: string): GraphNode {
  const name = qual.split(/::|\./).pop()!;
  return {
    id: `sym:${path}#${qual}`,
    kind: "symbol",
    parent: parent ? `sym:${path}#${parent}` : `file:${path}`,
    label: kind === "class" ? name : `${name}()`,
    path,
    status,
    added: 1,
    deleted: 0,
    tags: unchangedFileNode(path).tags,
    symbolKind: kind,
    lines,
    ...(baseLines ? { baseLines } : {}),
  };
}

const call = (from: string, to: string, status: GraphEdge["status"] = "added"): GraphEdge => ({ from, to, kind: "call", status, weight: 1, confidence: "resolved" });

// A small change that exercises every kind of step:
//   src/a.py      caller() changes to call helper() (new, in src/b.py) and f() (new, C++)
//   src/b.py      new file: an import line plus helper()
//   src/m.h/.cpp  f() declared in the header and defined in the source
//   src/k.py      class K gains a field; its method run() uses it
//   tests, docs and a lockfile
function sample(): Graph {
  const nodes: GraphNode[] = [
    file("src/a.py", "modified", 2, 1),
    file("src/b.py", "added", 5, 0),
    file("src/m.h", "modified", 1, 0),
    file("src/m.cpp", "modified", 3, 0),
    file("src/k.py", "modified", 2, 1),
    file("tests/test_a.py", "modified", 2, 0),
    file("docs/guide.md", "modified", 1, 0),
    file("package-lock.json", "modified", 10, 10),
    sym("src/a.py", "caller", "function", "modified", [1, 4], [1, 3]),
    sym("src/b.py", "helper", "function", "added", [3, 5]),
    sym("src/m.h", "ns::f", "function", "added", [10, 10]),
    sym("src/m.cpp", "ns::f", "function", "added", [20, 22]),
    sym("src/k.py", "K", "class", "modified", [1, 6], [1, 5]),
    sym("src/k.py", "K.run", "method", "modified", [5, 6], [4, 5], "K"),
    sym("tests/test_a.py", "test_caller", "function", "added", [1, 2]),
  ];
  return {
    meta: {
      repo: "o/r",
      commit: "h".repeat(40),
      parent: "b".repeat(40),
      message: "Add helper\n\nCaller now adds the **helper** answer.\n\nSigned-off-by: someone",
      source: { kind: "commit", url: "https://github.com/o/r/commit/h" },
      generatedAt: "",
      wadidVersion: "test",
      stats: { files: 8, changedFiles: 8, added: 26, deleted: 12, byStatus: { added: 1, modified: 7, deleted: 0, renamed: 0 } },
    },
    nodes,
    edges: [
      call("sym:src/a.py#caller", "sym:src/b.py#helper"),
      call("sym:src/a.py#caller", "sym:src/m.cpp#ns::f"),
      call("sym:tests/test_a.py#test_caller", "sym:src/a.py#caller"),
      { from: "file:src/a.py", to: "file:src/b.py", kind: "import", status: "added", weight: 1 },
    ],
    groups: [],
    hunks: {
      "src/a.py": { hunks: [hunk(1, 1, [" def caller():", "     x = 1", "-    return x", "+    y = helper() + f()", "+    return x + y"])] },
      "src/b.py": { hunks: [hunk(0, 1, ["+import os", "+", "+def helper():", '+    """Return the answer to everything."""', "+    return 42"])] },
      "src/m.h": { hunks: [hunk(9, 9, [" // math", "+int f(int x);"])] },
      "src/m.cpp": { hunks: [hunk(19, 19, [" }", "+int f(int x) {", "+  return x;", "+}"])] },
      "src/k.py": { hunks: [hunk(1, 1, [" class K:", "     a = 1", "+    b = 2", " ", "     def run(self):", "-        return self.a", "+        return self.a + self.b"])] },
      "tests/test_a.py": { hunks: [hunk(0, 1, ["+def test_caller():", "+    assert caller() == 43"])] },
      "docs/guide.md": { hunks: [hunk(1, 1, ["+Call helper()."])] },
    },
  };
}

test("tour: steps in dependency order, with overview first and recap last", () => {
  const steps = buildTour(sample()).steps;
  const ids = steps.map((s) => s.id);
  expect(ids).toEqual([
    "overview",
    "sym:src/k.py#K", // the class's own change (the new field) before the method that uses it
    "sym:src/k.py#K.run",
    "rest:src/b.py", // the new file's import line before its function
    "sym:src/b.py#helper", // helper() and f() before caller(), which calls them
    "sym:src/m.h#ns::f",
    "sym:src/a.py#caller",
    "file:tests/test_a.py", // tests, then docs, at the end
    "file:docs/guide.md",
    "group:generated",
    "recap",
  ]);
});

test("tour: a declaration joins its definition; a new class keeps its methods", () => {
  const steps = buildTour(sample()).steps;
  const f = steps.find((s) => s.id === "sym:src/m.h#ns::f")!;
  expect(f.title).toBe("Add function `f()`");
  expect(f.path).toBe("src/m.cpp");
  expect(f.code.map((c) => c.label)).toEqual(["Declaration · m.h", "Definition · m.cpp"]);
  expect(f.nodes).toEqual(["sym:src/m.h#ns::f", "sym:src/m.cpp#ns::f"]);
  expect(f.details).toContain("Declared in `m.h` and defined in `m.cpp`.");

  const g = sample();
  g.nodes.find((n) => n.id === "sym:src/k.py#K")!.status = "added";
  g.nodes.find((n) => n.id === "sym:src/k.py#K.run")!.status = "added";
  const k = buildTour(g).steps.find((s) => s.id === "sym:src/k.py#K")!;
  expect(k.title).toBe("Add class `K`");
  expect(k.nodes).toEqual(["sym:src/k.py#K", "sym:src/k.py#K.run"]);
  expect(k.details).toContain("Adds `K.run()`.");
  expect(buildTour(g).steps.some((s) => s.id === "sym:src/k.py#K.run")).toBe(false);
});

test("tour: text links steps by number and quotes the code's own comment", () => {
  const steps = buildTour(sample()).steps;
  const num = (id: string) => steps.findIndex((s) => s.id === id) + 1;
  const helper = steps[num("sym:src/b.py#helper") - 1]!;
  expect(helper.title).toBe("Add function `helper()`");
  expect(helper.purpose).toBe(`A new function in \`src/b.py\` (+3 −0 lines). It is used by \`caller()\` (step ${num("sym:src/a.py#caller")}).`);
  expect(helper.details[0]).toBe("The code says: “Return the answer to everything.”");
  const caller = steps[num("sym:src/a.py#caller") - 1]!;
  expect(caller.title).toBe("Change function `caller()`");
  expect(caller.details).toContain(`Now calls \`helper()\` (step ${num("sym:src/b.py#helper")}), \`f()\` (step ${num("sym:src/m.h#ns::f")}).`);
  expect(caller.details).toContain(`Newly called by \`test_caller()\` (step ${num("file:tests/test_a.py")}).`);
  expect(steps[0]!.purpose).toBe("In the author's words: “Caller now adds the helper answer.”");
  expect(steps.at(-1)!.details[0]).toBe("Change class `K` (step 2)");
  expect(steps.find((s) => s.id === "group:generated")!.details).toEqual(["`package-lock.json`: +10 −10"]);
});

test("tour: blank-only leftovers make no step; a graph without hunks still gets one", () => {
  const g = sample();
  g.hunks!["src/b.py"] = { hunks: [hunk(0, 1, ["+", "+", "+def helper():", "+    pass", "+"])] };
  expect(buildTour(g).steps.some((s) => s.id === "rest:src/b.py")).toBe(false);

  const bare = sample();
  delete bare.hunks;
  bare.nodes = bare.nodes.filter((n) => n.kind === "file");
  bare.edges = [];
  const steps = buildTour(bare).steps;
  expect(steps.length).toBe(1 + 7 + 1 + 1); // overview, 7 files (lockfile grouped), group, recap
  expect(steps[1]!.id).toBe("file:src/a.py");
});

test("excerpt: a step's own changed lines with context, minus ranges other steps cover", () => {
  const h = [hunk(1, 1, [" class K:", "     a = 1", "+    b = 2", " ", "     def run(self):", "-        return self.a", "+        return self.a + self.b"])];
  // The class's own lines: everything in K except run().
  const own = excerpt(h, { path: "k.py", head: [1, 6], base: [1, 5], skipHead: [[5, 6]], skipBase: [[4, 5]] }, 1);
  expect(own.map((l) => `${l.t}${l.new ?? l.old ?? ""}`)).toEqual(["gap2", " 2", "+3", " 4"]);
  const run = excerpt(h, { path: "k.py", head: [5, 6], base: [4, 5] }, 1);
  expect(run.map((l) => `${l.t}${l.t === "-" ? l.old : l.new}`)).toEqual(["gap5", " 5", "-5", "+6"]);
  expect(excerpt(h, { path: "k.py", whole: true }).filter((l) => l.t === "+" || l.t === "-").length).toBe(3);
});

test("firstComment and description", () => {
  const lines = (src: string[]) => src.map((text, i) => ({ t: "+" as const, new: i + 1, text }));
  expect(firstComment(lines(["// Packs int8 weights", "// for the fast path.", "void pack();"]), "a.cpp")).toBe("Packs int8 weights for the fast path.");
  expect(firstComment(lines(["#include <x>", "int a;"]), "a.cpp")).toBeNull();
  expect(firstComment(lines(["def f():", '    """Squares x."""', "    return x * x"]), "a.py")).toBe("Squares x.");
  expect(firstComment(lines(["x = 1  # noqa", "# type: ignore"]), "a.py")).toBeNull();
  // Comments deep inside a body describe a detail, not the step.
  expect(firstComment(lines([...Array(9).fill("x = 1"), "# detail"]), "a.py")).toBeNull();

  expect(description("<!-- template -->\n## Summary\nFixes the **cache**.\n\n- [x] tests\n\ncc @someone\nFixes #12\n\nSecond para with [a link](http://x).")).toBe(
    "Fixes the cache. Second para with a link.",
  );
  expect(description("")).toBe("");
});

test("tour: a function moved between files is one step; tiny neighbors in a file share one", () => {
  const g = sample();
  g.nodes.push(
    file("src/render.py", "modified", 0, 2),
    file("src/pack.py", "added", 5, 0),
    sym("src/render.py", "pack", "function", "deleted", [1, 2]),
    sym("src/pack.py", "pack", "function", "added", [1, 2]),
    sym("src/pack.py", "one", "function", "added", [3, 3]),
    sym("src/pack.py", "two", "function", "added", [4, 4]),
    sym("src/pack.py", "three", "function", "added", [5, 5]),
  );
  g.hunks!["src/render.py"] = { hunks: [hunk(1, 1, ["-def pack():", "-    return 1"])] };
  g.hunks!["src/pack.py"] = { hunks: [hunk(0, 1, ["+def pack():", "+    return 1", "+def one(): pass", "+def two(): pass", "+def three(): pass"])] };
  const steps = buildTour(g).steps;
  const moved = steps.find((s) => s.id === "sym:src/pack.py#pack")!;
  expect(moved.title).toBe("Move function `pack()` to `pack.py`");
  expect(moved.code.map((c) => c.label)).toEqual(["Before · render.py", "After · pack.py"]);
  expect(steps.some((s) => s.id === "sym:src/render.py#pack")).toBe(false);
  const small = steps.find((s) => s.id === "sym:src/pack.py#one")!;
  expect(small.title).toBe("Add `one()`, `two()` and `three()`");
  expect(small.code.map((c) => c.label)).toEqual(["one()", "two()", "three()"]);
});
