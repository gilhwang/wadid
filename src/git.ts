// Stages 1–2: fetch the two commits into a cached partial clone, then list files and diff them.

import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { githubApi, githubToken } from "./github.ts";
import type { Target } from "./resolve.ts";
import type { Author, FileChange, Source } from "./types.ts";

export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

export interface Resolved {
  owner: string;
  repo: string;
  head: string;
  base: string; // EMPTY_TREE for a root commit
  message: string;
  author: Author;
  source: Source;
}

export function cacheDir(owner: string, repo: string): string {
  const root = process.env.WADID_CACHE || join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "wadid");
  return join(root, "github.com", owner, `${repo}.git`);
}

// Pass the token through GIT_CONFIG_* env vars so it never shows up in the process list,
// and scope it to github.com only.
function gitEnv(): Record<string, string> {
  const env: Record<string, string> = { ...(process.env as Record<string, string>), GIT_TERMINAL_PROMPT: "0" };
  const token = githubToken();
  if (token) {
    const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
    env.GIT_CONFIG_COUNT = "1";
    env.GIT_CONFIG_KEY_0 = "http.https://github.com/.extraheader";
    env.GIT_CONFIG_VALUE_0 = `AUTHORIZATION: basic ${basic}`;
  }
  return env;
}

export function git(dir: string, args: string[], opts: { allowFail?: boolean } = {}): string {
  const r = Bun.spawnSync(["git", "-C", dir, ...args], { stdout: "pipe", stderr: "pipe", env: gitEnv() });
  if (r.exitCode !== 0 && !opts.allowFail) {
    throw new Error(`git ${args.join(" ")} failed (${r.exitCode}):\n${r.stderr.toString().trim()}`);
  }
  return r.stdout.toString();
}

// A bare, blobless repo per GitHub repo. Commits are fetched shallowly by SHA, and blobs are
// fetched lazily by git only when a diff needs them, so even huge repos stay small.
export function ensureCache(owner: string, repo: string): string {
  const dir = cacheDir(owner, repo);
  if (!existsSync(join(dir, "HEAD"))) {
    mkdirSync(dir, { recursive: true });
    git(dir, ["init", "--quiet", "--bare"]);
    git(dir, ["remote", "add", "origin", `https://github.com/${owner}/${repo}.git`]);
    git(dir, ["config", "remote.origin.promisor", "true"]);
    git(dir, ["config", "remote.origin.partialclonefilter", "blob:none"]);
    git(dir, ["config", "extensions.partialclone", "origin"]);
    git(dir, ["config", "gc.auto", "0"]);
  }
  return dir;
}

export function fetchCommits(dir: string, shas: string[]): void {
  // Check our refs, not the objects: looking up a missing object in a partial clone makes git
  // lazily fetch it with its entire history.
  const have = new Set(git(dir, ["for-each-ref", "--format=%(refname:lstrip=2)", "refs/wadid/"]).split("\n"));
  const missing = shas.filter((s) => s !== EMPTY_TREE && !have.has(s));
  if (missing.length === 0) return;
  // Keep a ref per commit so the objects survive any gc.
  git(dir, [
    "fetch",
    "--quiet",
    "--no-tags",
    "--depth=1",
    "--filter=blob:none",
    "origin",
    ...missing.map((s) => `+${s}:refs/wadid/${s}`),
  ]);
}

interface ApiCommit {
  sha: string;
  html_url: string;
  parents: { sha: string }[];
  commit: { message: string; author: { name: string } | null };
  author: { login: string } | null; // null when the commit email isn't linked to an account
}

interface ApiPull {
  html_url: string;
  title: string;
  user: { login: string };
  head: { sha: string };
  base: { ref: string; repo: { full_name: string } };
}

// Resolve metadata through the API (also expands short SHAs, which git can't fetch by).
export async function resolveTarget(t: Target): Promise<Resolved> {
  const repoPath = `/repos/${t.owner}/${t.repo}`;
  if (t.kind === "commit") {
    const c = await githubApi<ApiCommit>(`${repoPath}/commits/${t.sha}`);
    return {
      owner: t.owner,
      repo: t.repo,
      head: c.sha,
      base: c.parents[0]?.sha ?? EMPTY_TREE, // merge commits diff against the first parent
      message: c.commit.message,
      author: { name: c.commit.author?.name || c.author?.login || "unknown", login: c.author?.login },
      source: { kind: "commit", url: c.html_url },
    };
  }
  const pr = await githubApi<ApiPull>(`${repoPath}/pulls/${t.number}`);
  // Like GitHub's "Files changed" tab: diff the head against its merge base with the base branch.
  const cmp = await githubApi<{ merge_base_commit: { sha: string } }>(
    `${repoPath}/compare/${encodeURIComponent(pr.base.ref)}...${pr.head.sha}?per_page=1`,
  );
  return {
    owner: t.owner,
    repo: t.repo,
    head: pr.head.sha,
    base: cmp.merge_base_commit.sha,
    message: pr.title,
    author: { name: pr.user.login, login: pr.user.login },
    source: { kind: "pr", url: pr.html_url, number: t.number },
  };
}

export function listFiles(dir: string, sha: string): string[] {
  return git(dir, ["ls-tree", "-r", "-z", "--name-only", sha]).split("\0").filter(Boolean);
}

const STATUS: Record<string, FileChange["status"]> = { A: "added", M: "modified", D: "deleted", R: "renamed", T: "modified" };

export function diffFiles(dir: string, base: string, head: string): FileChange[] {
  const common = ["diff", "-z", "--no-ext-diff", "--no-textconv", "--find-renames", base, head];

  // --name-status -z: "M\0path\0" or "R087\0old\0new\0"
  const changes = new Map<string, FileChange>();
  const ns = git(dir, [...common, "--name-status"]).split("\0");
  for (let i = 0; i < ns.length - 1; ) {
    const code = ns[i++]!;
    const letter = code[0]!;
    if (letter === "R" || letter === "C") {
      const from = ns[i++]!;
      const to = ns[i++]!;
      const status = letter === "R" ? "renamed" : "added";
      changes.set(to, { path: to, status, added: 0, deleted: 0, binary: false, renamedFrom: letter === "R" ? from : undefined });
    } else {
      const path = ns[i++]!;
      changes.set(path, { path, status: STATUS[letter] ?? "modified", added: 0, deleted: 0, binary: false });
    }
  }

  // --numstat -z: "a\td\tpath\0" or, for renames, "a\td\t\0old\0new\0". Binary files report "-".
  const nums = git(dir, [...common, "--numstat"]).split("\0");
  for (let i = 0; i < nums.length - 1; ) {
    const [a, d, p] = nums[i++]!.split("\t") as [string, string, string];
    const path = p === "" ? (i++, nums[i++]!) : p;
    const c = changes.get(path);
    if (!c) continue;
    c.binary = a === "-";
    c.added = c.binary ? 0 : Number(a);
    c.deleted = c.binary ? 0 : Number(d);
  }
  return [...changes.values()];
}
