import { expect, test } from "bun:test";
import { buildGraph } from "../src/graph.ts";
import { unchangedFileNode } from "../src/paths.ts";
import { packGraph, renderHtml } from "../src/render.ts";

const graph = buildGraph({
  meta: {
    repo: "o/r",
    commit: "c".repeat(40),
    parent: "p".repeat(40),
    message: "evil </script><script>alert(1)</script>",
    source: { kind: "pr", url: "https://github.com/o/r/pull/1", number: 1 },
    generatedAt: "",
    wadidVersion: "test",
  },
  headFiles: ["src/a.ts", "src/b.ts", "test/x_test.go", "README.md"],
  changes: [{ path: "src/a.ts", status: "modified", added: 1, deleted: 1, binary: false }],
});

test("packGraph keeps changed files and containers, and stores unchanged files as paths", () => {
  const packed = packGraph(graph);
  expect(packed.unchangedFiles.sort()).toEqual(["README.md", "src/b.ts", "test/x_test.go"]);
  expect(packed.nodes.filter((n) => n.kind === "file").map((n) => n.id)).toEqual(["file:src/a.ts"]);
  // The viewer rebuilds exactly the nodes that were dropped.
  for (const p of packed.unchangedFiles) expect(unchangedFileNode(p)).toEqual(graph.nodes.find((n) => n.path === p)!);
});

test("renderHtml inlines everything and can't be broken out of", () => {
  const html = renderHtml(graph);
  expect(html.startsWith("<!doctype html>")).toBe(true);
  expect(html).not.toContain("</script><script>alert");
  expect(html.match(/<\/script>/g)!.length).toBe(2); // only the graph and viewer script tags close
  expect(html).not.toMatch(/<script[^>]+src=/); // no external scripts
  const json = html.match(/<script id="wadid-graph" type="application\/json">(.*?)<\/script>/s)![1]!;
  expect(JSON.parse(json).meta.message).toBe(graph.meta.message);
});
