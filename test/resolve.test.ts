import { expect, test } from "bun:test";
import { parseTarget } from "../src/resolve.ts";

test("commit URLs and owner/repo@sha", () => {
  const want = { owner: "pytorch", repo: "pytorch", kind: "commit", sha: "feb79813c1" } as const;
  expect(parseTarget("https://github.com/pytorch/pytorch/commit/feb79813c1")).toEqual(want);
  expect(parseTarget("github.com/pytorch/pytorch/commit/FEB79813C1/")).toEqual(want);
  expect(parseTarget("https://github.com/pytorch/pytorch/commit/feb79813c1#diff-abc")).toEqual(want);
  expect(parseTarget("pytorch/pytorch@feb79813c1")).toEqual(want);
});

test("PR URLs and owner/repo#N", () => {
  const want = { owner: "pytorch", repo: "pytorch", kind: "pr", number: 180455 } as const;
  expect(parseTarget("https://github.com/pytorch/pytorch/pull/180455")).toEqual(want);
  expect(parseTarget("https://github.com/pytorch/pytorch/pull/180455/files?w=1")).toEqual(want);
  expect(parseTarget("pytorch/pytorch#180455")).toEqual(want);
});

test("strips .git from the repo name", () => {
  expect(parseTarget("owner/repo.git@abcdef1")).toMatchObject({ repo: "repo" });
});

test("rejects other input", () => {
  expect(() => parseTarget("https://github.com/pytorch/pytorch")).toThrow(/Unrecognized/);
  expect(() => parseTarget("pytorch/pytorch@xyz")).toThrow(/Unrecognized/);
  expect(() => parseTarget("https://gitlab.com/a/b/commit/abcdef1")).toThrow(/Unrecognized/);
});
