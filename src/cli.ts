#!/usr/bin/env bun
// wadid: "What did you do??" Turn a GitHub commit or PR into an interactive change map.

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import pkg from "../package.json";
import { analyzeDeps } from "./deps.ts";
import { diffFiles, ensureCache, fetchCommits, listBlobs, listFiles, resolveTarget } from "./git.ts";
import { buildGraph } from "./graph.ts";
import { renderHtml } from "./render.ts";
import { buildTour } from "./tour.ts";
import { parseTarget } from "./resolve.ts";
import type { Graph } from "./types.ts";

const HELP = `wadid ${pkg.version}: what did you do?? A visual map of a commit or PR.

Usage:
  wadid <input> [-o dir] [--no-open]   analyze, render and open in the browser
  wadid analyze <input> [-o dir]       write graph.json
  wadid render <dir|graph.json> [-o file.html]
                                       write the self-contained HTML viewer

Input:
  https://github.com/owner/repo/commit/<sha>    owner/repo@<sha>
  https://github.com/owner/repo/pull/<number>   owner/repo#<number>

Options:
  -o, --out <path>   output directory (default: ./wadid-<repo>-<ref>)
  --no-open          don't open the result in a browser
  --no-deps          skip dependencies and symbols (file-level map only, no blob downloads)
  -h, --help         show this help
  -v, --version      show the version

Private repos use GITHUB_TOKEN, GH_TOKEN or \`gh auth token\`.
Clones are cached under ~/.cache/wadid (override with WADID_CACHE).`;

interface Args {
  positional: string[];
  out?: string;
  open: boolean;
  deps: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { positional: [], open: true, deps: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") {
      console.log(HELP);
      process.exit(0);
    } else if (a === "-v" || a === "--version") {
      console.log(pkg.version);
      process.exit(0);
    } else if (a === "-o" || a === "--out") {
      args.out = argv[++i];
      if (!args.out) fail(`${a} needs a value`);
    } else if (a === "--no-open") {
      args.open = false;
    } else if (a === "--no-deps") {
      args.deps = false;
    } else if (a.startsWith("-")) {
      fail(`Unknown option: ${a}\n\n${HELP}`);
    } else {
      args.positional.push(a);
    }
  }
  return args;
}

function fail(msg: string): never {
  console.error(`wadid: ${msg}`);
  process.exit(1);
}

const log = (msg: string) => console.error(`\x1b[2m${msg}\x1b[0m`);

async function analyze(input: string, opts: { deps: boolean }): Promise<Graph> {
  const target = parseTarget(input);
  const label = target.kind === "pr" ? `PR #${target.number}` : target.sha.slice(0, 10);
  log(`Resolving ${target.owner}/${target.repo} ${label}…`);
  const r = await resolveTarget(target, log);

  const dir = ensureCache(r.owner, r.repo);
  log(`Fetching ${r.base.slice(0, 10)}..${r.head.slice(0, 10)} into ${dir}`);
  fetchCommits(dir, [r.base, r.head]);

  log("Diffing…");
  const changes = diffFiles(dir, r.base, r.head);
  const headFiles = listFiles(dir, r.head);

  let deps;
  if (opts.deps) {
    const t0 = performance.now();
    deps = await analyzeDeps({ dir, base: r.base, head: r.head, baseBlobs: listBlobs(dir, r.base), headBlobs: listBlobs(dir, r.head), changes, log });
    log(`Dependencies and symbols in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  }

  const graph = buildGraph({
    meta: {
      repo: `${r.owner}/${r.repo}`,
      commit: r.head,
      parent: r.base,
      message: r.message,
      author: r.author,
      source: r.source,
      generatedAt: new Date().toISOString(),
      wadidVersion: pkg.version,
    },
    headFiles,
    changes,
    deps,
  });
  graph.tour = buildTour(graph);
  return graph;
}

function defaultOutDir(g: Graph): string {
  const repo = g.meta.repo.split("/")[1];
  const ref = g.meta.source.kind === "pr" ? `pr${g.meta.source.number}` : g.meta.commit.slice(0, 7);
  return resolve(`wadid-${repo}-${ref}`);
}

function writeGraph(g: Graph, out?: string): string {
  const dir = out ? resolve(out) : defaultOutDir(g);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "graph.json"), JSON.stringify(g));
  return dir;
}

function writeHtml(g: Graph, file: string): string {
  writeFileSync(file, renderHtml(g));
  return file;
}

function htmlName(g: Graph) {
  return `wadid-${g.meta.commit.slice(0, 7)}.html`;
}

function openInBrowser(file: string) {
  const isWsl = existsSync("/proc/version") && /microsoft/i.test(readFileSync("/proc/version", "utf8"));
  let cmd: string[];
  if (isWsl && Bun.which("wslview")) cmd = ["wslview", file];
  else if (isWsl && Bun.which("explorer.exe")) {
    const win = Bun.spawnSync(["wslpath", "-w", file]).stdout.toString().trim();
    cmd = ["explorer.exe", win];
  } else if (Bun.which("xdg-open")) cmd = ["xdg-open", file];
  else return log(`Open ${file} in your browser.`);
  Bun.spawn(cmd, { stdout: "ignore", stderr: "ignore" }).unref();
}

function summarize(g: Graph) {
  const s = g.meta.stats;
  log(`${s.changedFiles} of ${s.files} files changed, +${s.added} −${s.deleted}`);
  if (s.edges) log(`${s.edges.total} import edges (+${s.edges.added} −${s.edges.removed}), ${s.calls?.total ?? 0} call edges (+${s.calls?.added ?? 0} −${s.calls?.removed ?? 0})`);
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];

  if (cmd === "analyze") {
    const args = parseArgs(argv.slice(1));
    if (args.positional.length !== 1) fail("analyze needs exactly one input\n\n" + HELP);
    const g = await analyze(args.positional[0]!, args);
    summarize(g);
    console.log(join(writeGraph(g, args.out), "graph.json"));
    return;
  }

  if (cmd === "render") {
    const args = parseArgs(argv.slice(1));
    if (args.positional.length !== 1) fail("render needs a directory or graph.json\n\n" + HELP);
    const src = resolve(args.positional[0]!);
    const graphFile = existsSync(src) && statSync(src).isDirectory() ? join(src, "graph.json") : src;
    if (!existsSync(graphFile)) fail(`No graph.json at ${graphFile}`);
    const g: Graph = JSON.parse(readFileSync(graphFile, "utf8"));
    const file = args.out ? resolve(args.out) : join(resolve(graphFile, ".."), htmlName(g));
    console.log(writeHtml(g, file));
    return;
  }

  const args = parseArgs(argv);
  if (args.positional.length !== 1) fail(args.positional.length ? "expected exactly one input" : HELP);
  const g = await analyze(args.positional[0]!, args);
  summarize(g);
  const dir = writeGraph(g, args.out);
  const file = writeHtml(g, join(dir, htmlName(g)));
  console.log(file);
  if (args.open) openInBrowser(file);
}

main().catch((e: Error) => fail(e.message));
