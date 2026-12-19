// Dependencies and symbols end to end, against a real local repo (no network): edge diffs,
// renames, symbol statuses from hunks, call edges, the unified diff parser and packing.

import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeDeps } from "../src/deps.ts";
import { capHunks, MAX_LINE, parseUnifiedDiff } from "../src/diff.ts";
import { diffFiles, git, listBlobs, listFiles } from "../src/git.ts";
import { buildGraph } from "../src/graph.ts";
import { packGraph, unpackGraph } from "../src/pack.ts";

const dir = mkdtempSync(join(tmpdir(), "wadid-deps-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const write = (p: string, s: string) => {
  mkdirSync(join(dir, p, ".."), { recursive: true });
  writeFileSync(join(dir, p), s);
};
const commit = (msg: string) => {
  git(dir, ["add", "-A"]);
  git(dir, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", msg]);
  return git(dir, ["rev-parse", "HEAD"]).trim();
};

git(dir, ["init", "-q"]);
write("pkg/__init__.py", "");
write("pkg/util.py", "def check(x):\n    return x\n\n\ndef old_helper():\n    pass\n");
write("pkg/core.py", "from pkg.util import check, old_helper\n\n\ndef run(a):\n    old_helper()\n    return check(a)\n\n\ndef stable():\n    return 1\n");
write("pkg/moved_from.py", "from pkg import util\n" + "# filler line\n".repeat(30));
write("app.py", "import pkg.core\n\npkg.core.run(1)\n");
const base = commit("base");

// run() stops calling old_helper and calls the new shared() instead; core now also imports pkg.extra.
write("pkg/core.py", "from pkg.util import check\nfrom pkg.extra import shared\n\n\ndef run(a):\n    shared(a)\n    return check(a)\n\n\ndef stable():\n    return 1\n");
write("pkg/extra.py", "def shared(a):\n    return a\n");
rmSync(join(dir, "pkg/moved_from.py"));
write("pkg/moved_to.py", "from pkg import util\n" + "# filler line\n".repeat(30));
const head = commit("head");

const changes = diffFiles(dir, base, head);
const deps = await analyzeDeps({ dir, base, head, baseBlobs: listBlobs(dir, base), headBlobs: listBlobs(dir, head), changes });
const edge = (from: string, to: string, kind = "import") => deps.edges.find((e) => e.from === from && e.to === to && e.kind === kind);
const sym = (id: string) => deps.symbols.find((s) => s.id === id);

test("import edges are diffed, and renames don't count as remove + add", () => {
  expect(edge("file:pkg/core.py", "file:pkg/extra.py")?.status).toBe("added");
  expect(edge("file:pkg/core.py", "file:pkg/util.py")?.status).toBe("unchanged");
  expect(edge("file:app.py", "file:pkg/core.py")?.status).toBe("unchanged");
  // pkg/moved_from.py -> pkg/moved_to.py: its import of util is reported under the new path, unchanged.
  expect(edge("file:pkg/moved_to.py", "file:pkg/util.py")?.status).toBe("unchanged");
  expect(deps.edges.some((e) => e.from === "file:pkg/moved_from.py")).toBe(false);
  expect(deps.stats.edges).toEqual({ added: 1, removed: 0, total: 4 });
});

test("symbols get their status and churn from the hunks", () => {
  expect(sym("sym:pkg/core.py#run")).toMatchObject({ status: "modified", added: 1, deleted: 1, symbolKind: "function", label: "run()", parent: "file:pkg/core.py" });
  expect(sym("sym:pkg/core.py#stable")).toMatchObject({ status: "unchanged", added: 0, deleted: 0 });
  expect(sym("sym:pkg/extra.py#shared")).toMatchObject({ status: "added", added: 2, lines: [1, 2] });
});

test("call edges: added and removed, resolved through explicit imports", () => {
  expect(edge("sym:pkg/core.py#run", "sym:pkg/extra.py#shared", "call")).toMatchObject({ status: "added", confidence: "resolved" });
  expect(edge("sym:pkg/core.py#run", "sym:pkg/util.py#old_helper", "call")).toMatchObject({ status: "removed", confidence: "resolved" });
  expect(edge("sym:pkg/core.py#run", "sym:pkg/util.py#check", "call")).toMatchObject({ status: "unchanged" });
  // Symbols of unchanged neighbor files are kept only when a call edge uses them.
  expect(sym("sym:pkg/util.py#old_helper")?.status).toBe("unchanged");
});

test("graph + pack round trip keeps every node and edge", () => {
  const g = buildGraph({
    meta: { repo: "o/r", commit: head, parent: base, message: "m", source: { kind: "commit", url: "u" }, generatedAt: "", wadidVersion: "t" },
    headFiles: listFiles(dir, head),
    changes,
    deps,
  });
  expect(g.nodes.find((n) => n.id === "sym:pkg/core.py#run")?.parent).toBe("file:pkg/core.py");
  expect(g.meta.stats.calls).toEqual(deps.stats.calls);
  const back = unpackGraph(packGraph(g));
  const key = (e: (typeof g.edges)[number]) => JSON.stringify([e.from, e.to, e.kind, e.status, e.weight, e.confidence ?? null]);
  expect(back.edges.map(key).sort()).toEqual(g.edges.map(key).sort());
  expect(back.nodes.map((n) => n.id).sort()).toEqual(g.nodes.map((n) => n.id).sort());
  expect(Object.keys(back.hunks ?? {}).sort()).toEqual(["pkg/core.py", "pkg/extra.py"]); // a pure rename has no hunks
});

test("parseUnifiedDiff tracks line numbers on both sides; capHunks bounds the size", () => {
  const text = `diff --git a/f.py b/f.py
--- a/f.py
+++ b/f.py
@@ -2,3 +2,4 @@ def f():
 keep
-old
+new1
+new2
 keep
diff --git a/gone.py b/gone.py
--- a/gone.py
+++ /dev/null
@@ -1,2 +0,0 @@
-a
-b
`;
  const [f, gone] = parseUnifiedDiff(text);
  expect(f).toMatchObject({ path: "f.py", oldPath: "f.py" });
  expect([...f!.addedLines]).toEqual([3, 4]);
  expect([...f!.deletedLines]).toEqual([3]);
  expect(f!.hunks[0]).toMatchObject({ oldStart: 2, oldLines: 3, newStart: 2, newLines: 4, header: "def f():" });
  expect(gone).toMatchObject({ path: "gone.py" });
  expect([...gone!.deletedLines]).toEqual([1, 2]);
  const capped = capHunks([f!, gone!], 3, 4);
  expect(capped["f.py"]).toMatchObject({ truncated: true });
  expect(capped["f.py"]!.hunks[0]!.lines).toHaveLength(3);
  expect(capped["gone.py"]!.hunks[0]!.lines).toEqual(["-a"]);
});

test("capHunks cuts very long lines and says how much", () => {
  const long = "+" + "x".repeat(MAX_LINE + 1234);
  const [h] = capHunks([{ path: "a.html", oldPath: "a.html", addedLines: new Set([1, 2]), deletedLines: new Set(), hunks: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 2, header: "", lines: [long, "+short"] }] }])["a.html"]!.hunks;
  expect(h!.lines[0]).toBe(`+${"x".repeat(MAX_LINE)} … [1,234 more characters]`);
  expect(h!.lines[1]).toBe("+short");
});
