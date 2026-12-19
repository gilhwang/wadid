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

export function git(dir: string, args: string[], opts: { allowFail?: boolean; stdin?: string } = {}): string {
  const r = Bun.spawnSync(["git", "-C", dir, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: gitEnv(),
    stdin: opts.stdin === undefined ? "ignore" : Buffer.from(opts.stdin),
  });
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
  body: string | null;
  user: { login: string };
  head: { sha: string };
  base: { ref: string; repo: { full_name: string } };
}

// Resolve metadata through the API (also expands short SHAs, which git can't fetch by).
// When the API can't be reached (rate limits, proxies), fall back to git alone.
export async function resolveTarget(t: Target, log: (msg: string) => void = () => {}): Promise<Resolved> {
  try {
    return await resolveWithApi(t);
  } catch (e) {
    const err = e as Error;
    if (/: 404 /.test(err.message)) throw err;
    log(`GitHub API unavailable, resolving with git only (${err.message.split("\n")[0]})`);
    try {
      return resolveWithGit(t);
    } catch (e2) {
      throw new Error(`${err.message}\n\nThe git-only fallback failed too: ${(e2 as Error).message}`);
    }
  }
}

async function resolveWithApi(t: Target): Promise<Resolved> {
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
    // Like a commit message: subject, blank line, then the description (the tour's overview reads it).
    message: pr.body?.trim() ? `${pr.title}\n\n${pr.body.trim()}` : pr.title,
    author: { name: pr.user.login, login: pr.user.login },
    source: { kind: "pr", url: pr.html_url, number: t.number },
  };
}

// Git-only resolution. Commits need a full SHA. A PR's title isn't in git, so its head commit's
// subject stands in for it, and the merge base is found by deepening a commits-only side clone.
function resolveWithGit(t: Target): Resolved {
  const dir = ensureCache(t.owner, t.repo);
  const info = (sha: string) => {
    const [name, ...msg] = git(dir, ["log", "-1", "--format=%an%x00%B", sha]).split("\0");
    return { name: name || "unknown", message: msg.join("\0").trim() };
  };
  if (t.kind === "commit") {
    if (!/^[0-9a-f]{40}$/.test(t.sha)) throw new Error("a full 40-character commit SHA is needed without the GitHub API");
    git(dir, ["fetch", "--quiet", "--no-tags", "--depth=2", "--filter=blob:none", "origin", `+${t.sha}:refs/wadid/${t.sha}`]);
    const parents = git(dir, ["rev-list", "--parents", "-n1", t.sha]).trim().split(" ").slice(1);
    const { name, message } = info(t.sha);
    return {
      owner: t.owner,
      repo: t.repo,
      head: t.sha,
      base: parents[0] ?? EMPTY_TREE,
      message,
      author: { name },
      source: { kind: "commit", url: `https://github.com/${t.owner}/${t.repo}/commit/${t.sha}` },
    };
  }
  git(dir, ["fetch", "--quiet", "--no-tags", "--depth=1", "--filter=blob:none", "origin", `+refs/pull/${t.number}/head:refs/wadid/pr-${t.number}`]);
  const head = git(dir, ["rev-parse", `refs/wadid/pr-${t.number}`]).trim();
  git(dir, ["update-ref", `refs/wadid/${head}`, head]);
  const sym = git(dir, ["ls-remote", "--symref", "origin", "HEAD"]).match(/^ref: (refs\/heads\/\S+)\s+HEAD/m);
  if (!sym) throw new Error("could not find the default branch");
  const base = findMergeBase(t.owner, t.repo, head, sym[1]!);
  const { name, message } = info(head);
  return {
    owner: t.owner,
    repo: t.repo,
    head,
    base,
    message: message.split("\n")[0]!,
    author: { name },
    source: { kind: "pr", url: `https://github.com/${t.owner}/${t.repo}/pull/${t.number}`, number: t.number },
  };
}

// Deepen a commits-only (tree:0) side clone until the PR head and the base branch meet.
function findMergeBase(owner: string, repo: string, head: string, baseRef: string): string {
  const dir = cacheDir(owner, repo).replace(/\.git$/, ".history.git");
  if (!existsSync(join(dir, "HEAD"))) {
    mkdirSync(dir, { recursive: true });
    git(dir, ["init", "--quiet", "--bare"]);
    git(dir, ["remote", "add", "origin", `https://github.com/${owner}/${repo}.git`]);
    git(dir, ["config", "remote.origin.promisor", "true"]);
    git(dir, ["config", "remote.origin.partialclonefilter", "tree:0"]);
    git(dir, ["config", "extensions.partialclone", "origin"]);
  }
  const fetch = (extra: string[]) =>
    git(dir, ["fetch", "--quiet", "--no-tags", "--filter=tree:0", ...extra, "origin", `+${head}:refs/h`, `+${baseRef}:refs/b`]);
  fetch(["--depth=100"]);
  for (let depth = 100; depth <= 200_000; depth *= 4) {
    const mb = git(dir, ["merge-base", "refs/h", "refs/b"], { allowFail: true }).trim();
    if (mb) return mb;
    fetch([`--deepen=${depth * 3}`]);
  }
  throw new Error(`no merge base between ${head.slice(0, 10)} and ${baseRef}`);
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

// Every blob in a tree, with its object id.
export function listBlobs(dir: string, sha: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of git(dir, ["ls-tree", "-r", "-z", sha]).split("\0")) {
    if (!line) continue;
    const tab = line.indexOf("\t");
    const [, type, oid] = line.slice(0, tab).split(" ");
    if (type === "blob") out.set(line.slice(tab + 1), oid!);
  }
  return out;
}

// Fetch the blobs that aren't in the partial clone yet, in one batch. Looking objects up one by one
// would make git lazily fetch each of them in its own round trip.
export function fetchBlobs(dir: string, shas: string[], oids: Iterable<string>): number {
  const want = new Set(oids);
  if (want.size === 0) return 0;
  const commits = shas.filter((s) => s !== EMPTY_TREE);
  const missing = git(dir, ["rev-list", "--objects", "--missing=print", ...commits])
    .split("\n")
    .filter((l) => l.startsWith("?") && want.has(l.slice(1)))
    .map((l) => l.slice(1));
  if (missing.length === 0) return 0;
  git(dir, ["-c", "fetch.negotiationAlgorithm=noop", "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no", "--filter=blob:none", "--stdin", "origin"], {
    stdin: missing.join("\n") + "\n",
  });
  return missing.length;
}

// Read blobs (already fetched) as text. Blobs bigger than maxBytes come back as null.
export async function readBlobs(dir: string, oids: string[], maxBytes = 1_000_000): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const unique = [...new Set(oids)];
  if (unique.length === 0) return out;
  const proc = Bun.spawn(["git", "-C", dir, "cat-file", "--batch"], { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: gitEnv() });
  proc.stdin.write(unique.join("\n") + "\n");
  proc.stdin.end();
  const buf = new Uint8Array(await new Response(proc.stdout).arrayBuffer());
  await proc.exited;
  const dec = new TextDecoder();
  let off = 0;
  for (const oid of unique) {
    const nl = buf.indexOf(10, off);
    if (nl < 0) break;
    const header = dec.decode(buf.subarray(off, nl)).split(" ");
    if (header[1] === "missing") {
      out.set(oid, null);
      off = nl + 1;
      continue;
    }
    const size = Number(header[2]);
    out.set(oid, size > maxBytes ? null : dec.decode(buf.subarray(nl + 1, nl + 1 + size)));
    off = nl + 1 + size + 1;
  }
  return out;
}

// The unified diff between two commits (3 lines of context), for hunks and line-level mapping.
export function diffText(dir: string, base: string, head: string): string {
  return git(dir, ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--find-renames", "-U3", base, head]);
}
