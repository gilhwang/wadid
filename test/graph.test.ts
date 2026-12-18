import { expect, test } from "bun:test";
import { buildGraph } from "../src/graph.ts";
import { tagsFor } from "../src/tags.ts";
import type { FileChange, Graph } from "../src/types.ts";

const meta = {
  repo: "o/r",
  commit: "h".repeat(40),
  parent: "b".repeat(40),
  message: "msg",
  source: { kind: "commit" as const, url: "https://github.com/o/r/commit/hhh" },
  generatedAt: "",
  wadidVersion: "test",
};

function build(headFiles: string[], changes: FileChange[]): Graph {
  return buildGraph({ meta, headFiles, changes });
}
const node = (g: Graph, id: string) => g.nodes.find((n) => n.id === id)!;
const change = (path: string, status: FileChange["status"], added = 0, deleted = 0): FileChange => ({ path, status, added, deleted, binary: false });

test("builds system → module → file with root files under sys:.", () => {
  const g = build(["README", "src/a.ts", "src/lib/b.ts", "src/lib/deep/c.ts"], []);
  expect(node(g, "sys:.")).toMatchObject({ kind: "system", parent: null, label: "(root files)", path: "", files: 1 });
  expect(node(g, "sys:src")).toMatchObject({ kind: "system", parent: null, files: 3 });
  expect(node(g, "mod:src/lib")).toMatchObject({ kind: "module", parent: "sys:src", files: 2 });
  expect(node(g, "mod:src/lib/deep")).toMatchObject({ parent: "mod:src/lib", label: "deep" });
  expect(node(g, "file:src/lib/deep/c.ts")).toMatchObject({ kind: "file", parent: "mod:src/lib/deep", label: "c.ts", status: "unchanged" });
  expect(node(g, "file:README").parent).toBe("sys:.");
  expect(g.nodes.every((n) => n.status === "unchanged")).toBe(true);
});

test("rolls churn, counts and mix up the hierarchy", () => {
  const g = build(
    ["src/a.ts", "src/lib/b.ts", "src/lib/new.ts", "docs/x.md"],
    [change("src/a.ts", "modified", 10, 2), change("src/lib/new.ts", "added", 30), change("src/lib/gone.ts", "deleted", 0, 7)],
  );
  expect(node(g, "file:src/lib/gone.ts")).toMatchObject({ status: "deleted", deleted: 7 }); // only on the base side
  expect(node(g, "mod:src/lib")).toMatchObject({
    status: "modified",
    added: 30,
    deleted: 7,
    files: 3,
    changedFiles: 2,
    mix: { added: 30, modified: 0, deleted: 7 },
  });
  expect(node(g, "sys:src")).toMatchObject({ added: 40, deleted: 9, files: 4, changedFiles: 3, mix: { added: 30, modified: 12, deleted: 7 } });
  expect(node(g, "sys:docs").status).toBe("unchanged");
  expect(g.meta.stats).toEqual({ files: 4, changedFiles: 3, added: 40, deleted: 9, byStatus: { added: 1, modified: 1, deleted: 1, renamed: 0 } });
});

test("a container is added/deleted only when every file under it is", () => {
  const g = build(
    ["new/a.ts", "new/sub/b.ts", "keep/c.ts"],
    [change("new/a.ts", "added", 1), change("new/sub/b.ts", "added", 1), change("old/x.ts", "deleted", 0, 1), change("keep/gone.ts", "deleted", 0, 1)],
  );
  expect(node(g, "sys:new").status).toBe("added");
  expect(node(g, "mod:new/sub").status).toBe("added");
  expect(node(g, "sys:old").status).toBe("deleted");
  expect(node(g, "sys:keep").status).toBe("modified");
});

test("renames keep their source path and a GitHub diff anchor", () => {
  const g = build(["b/new.ts"], [{ ...change("b/new.ts", "renamed", 1, 1), renamedFrom: "a/old.ts" }]);
  const f = node(g, "file:b/new.ts");
  expect(f).toMatchObject({ status: "renamed", renamedFrom: "a/old.ts" });
  // sha256("b/new.ts")
  expect(f.diffAnchor).toBe(`diff-${new Bun.CryptoHasher("sha256").update("b/new.ts").digest("hex")}`);
  expect(node(g, "sys:b").status).toBe("modified");
});

test("container tags are the intersection of their files' tags", () => {
  const g = build(["test/a_test.go", "test/b.py", "src/x.ts", "src/x.test.ts"], []);
  expect(node(g, "sys:test").tags).toEqual(["test"]);
  expect(node(g, "sys:src").tags).toEqual([]);
});

test("path tags", () => {
  expect(tagsFor("package-lock.json")).toEqual(["generated"]);
  expect(tagsFor("web/yarn.lock")).toEqual(["generated"]);
  expect(tagsFor("third_party/foo/bar.c")).toEqual(["vendor"]);
  expect(tagsFor("pkg/thing_test.go")).toEqual(["test"]);
  expect(tagsFor("src/__tests__/a.ts")).toEqual(["test"]);
  expect(tagsFor("test/test_linalg.py")).toEqual(["test"]);
  expect(tagsFor("docs/guide.md")).toEqual(["docs"]);
  expect(tagsFor("README.md")).toEqual(["docs"]);
  expect(tagsFor("src/latest.ts")).toEqual([]);
  expect(tagsFor("src/contest/x.py")).toEqual([]);
});
