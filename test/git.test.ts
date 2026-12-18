// diffFiles / listFiles against a real local repo (no network).

import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { diffFiles, EMPTY_TREE, git, listFiles } from "../src/git.ts";

const dir = mkdtempSync(join(tmpdir(), "wadid-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const write = (p: string, s: string | Uint8Array) => {
  mkdirSync(join(dir, p, ".."), { recursive: true });
  writeFileSync(join(dir, p), s);
};
const commit = (msg: string) => {
  git(dir, ["add", "-A"]);
  git(dir, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", msg]);
  return git(dir, ["rev-parse", "HEAD"]).trim();
};

git(dir, ["init", "-q"]);
const longText = Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n") + "\n";
write("src/keep.ts", "a\nb\nc\n");
write("src/move me.ts", longText);
write("src/gone.ts", "x\ny\n");
write("img.bin", new Uint8Array([0, 1, 2, 3]));
const base = commit("base");

write("src/keep.ts", "a\nB\nc\nd\n");
rmSync(join(dir, "src/move me.ts"));
write("lib/moved.ts", longText + "extra\n");
unlinkSync(join(dir, "src/gone.ts"));
write("src/new.ts", "1\n2\n3\n");
write("img.bin", new Uint8Array([9, 9, 9, 9, 0]));
const head = commit("head");

test("diffFiles reports status, line counts, renames and binaries", () => {
  const byPath = Object.fromEntries(diffFiles(dir, base, head).map((c) => [c.path, c]));
  expect(Object.keys(byPath).sort()).toEqual(["img.bin", "lib/moved.ts", "src/gone.ts", "src/keep.ts", "src/new.ts"]);
  expect(byPath["src/keep.ts"]).toMatchObject({ status: "modified", added: 2, deleted: 1 });
  expect(byPath["src/new.ts"]).toMatchObject({ status: "added", added: 3, deleted: 0 });
  expect(byPath["src/gone.ts"]).toMatchObject({ status: "deleted", added: 0, deleted: 2 });
  expect(byPath["lib/moved.ts"]).toMatchObject({ status: "renamed", renamedFrom: "src/move me.ts", added: 1, deleted: 0 });
  expect(byPath["img.bin"]).toMatchObject({ status: "modified", binary: true, added: 0, deleted: 0 });
});

test("diffing a root commit against the empty tree", () => {
  const changes = diffFiles(dir, EMPTY_TREE, base);
  expect(changes.map((c) => c.status)).toEqual(["added", "added", "added", "added"]);
});

test("listFiles lists the whole tree, including paths with spaces", () => {
  expect(listFiles(dir, base).sort()).toEqual(["img.bin", "src/gone.ts", "src/keep.ts", "src/move me.ts"]);
});
