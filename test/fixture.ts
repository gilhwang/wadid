// A small synthetic change shared by the tour, summary and enrichment tests.

import { unchangedFileNode } from "../src/paths.ts";
import type { Graph, GraphEdge, GraphNode, Hunk, Status } from "../src/types.ts";

export function hunk(oldStart: number, newStart: number, lines: string[]): Hunk {
  const oldLines = lines.filter((l) => l[0] !== "+").length;
  const newLines = lines.filter((l) => l[0] !== "-").length;
  return { oldStart, oldLines, newStart, newLines, header: "", lines };
}

export function file(path: string, status: Status, added: number, deleted: number): GraphNode {
  return { ...unchangedFileNode(path), status, added, deleted, diffAnchor: `diff-${path}` };
}

export function sym(path: string, qual: string, kind: "function" | "class" | "method", status: Status, lines: [number, number], baseLines?: [number, number], parent?: string): GraphNode {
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

export const call = (from: string, to: string, status: GraphEdge["status"] = "added"): GraphEdge => ({ from, to, kind: "call", status, weight: 1, confidence: "resolved" });

// A small change that exercises every kind of step:
//   src/a.py      caller() changes to call helper() (new, in src/b.py) and f() (new, C++)
//   src/b.py      new file: an import line plus helper()
//   src/m.h/.cpp  f() declared in the header and defined in the source
//   src/k.py      class K gains a field; its method run() uses it
//   tests, docs and a lockfile
export function sample(): Graph {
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
