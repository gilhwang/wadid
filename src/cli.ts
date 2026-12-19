#!/usr/bin/env bun
// wadid: "What did you do??" Turn a GitHub commit or PR into an interactive change map.

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import pkg from "../package.json";
import { analyzeDeps } from "./deps.ts";
import { applyEnrichment, EnrichmentError, type Enrichment } from "./enrich.ts";
import { cacheDir, diffFiles, ensureCache, fetchCommits, listBlobs, listFiles, readBlobs, resolveTarget } from "./git.ts";
import skillMd from "./skill/SKILL.md" with { type: "text" };
import { buildSummary, contextNodes, DEFAULT_BUDGET, DEFAULT_PART_BUDGET, enrichmentTemplate } from "./summary.ts";
import { buildGraph } from "./graph.ts";
import { renderHtml } from "./render.ts";
import { buildTour } from "./tour.ts";
import { parseTarget } from "./resolve.ts";
import type { Graph, GraphNode } from "./types.ts";

const HELP = `wadid ${pkg.version}: what did you do?? A visual map of a commit or PR.

Usage:
  wadid <input> [-o dir] [--no-open]   analyze, render and open in the browser
  wadid analyze <input> [-o dir]       write graph.json
  wadid render <dir|graph.json> [-o file.html] [--enrich enrichment.json]
                                       write the self-contained HTML viewer; with
                                       --enrich, check the AI insights and add them
  wadid summary <dir|graph.json> [--part N] [--budget N] [--json | --template]
                                       the input bundle an AI agent reads (PLAN §5.4)
  wadid install-skill [--dir path]     install SKILL.md for Claude Code
                                       (default: ~/.claude/skills/wadid/)

AI insights come from the agent you work in, through the skill: wadid never calls a
model itself.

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
  enrich?: string;
  part?: number;
  budget?: number;
  json: boolean;
  template: boolean;
  dir?: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { positional: [], open: true, deps: true, json: false, template: false };
  const value = (i: number, a: string) => {
    const v = argv[i];
    if (!v) fail(`${a} needs a value`);
    return v;
  };
  const number = (i: number, a: string) => {
    const n = Number(value(i, a));
    if (!Number.isInteger(n) || n < 1) fail(`${a} needs a positive whole number`);
    return n;
  };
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
    } else if (a === "--enrich") {
      args.enrich = value(++i, a);
    } else if (a === "--part") {
      args.part = number(++i, a);
    } else if (a === "--budget") {
      args.budget = number(++i, a);
    } else if (a === "--json") {
      args.json = true;
    } else if (a === "--template") {
      args.template = true;
    } else if (a === "--dir") {
      args.dir = value(++i, a);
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

function graphPath(arg: string): string {
  const src = resolve(arg);
  const file = existsSync(src) && statSync(src).isDirectory() ? join(src, "graph.json") : src;
  if (!existsSync(file)) fail(`No graph.json at ${file}`);
  return file;
}

// Older graph.json files lack a tour: build it here, as render does.
function loadGraph(file: string): Graph {
  const g: Graph = JSON.parse(readFileSync(file, "utf8"));
  if (!g.tour) g.tour = buildTour(g);
  return g;
}

// First lines of definitions outside the change, read from the cached clone, for the summary's
// context. Best effort: no cache, no signatures.
async function signatures(g: Graph): Promise<(n: GraphNode) => string | undefined> {
  const [owner, repo] = g.meta.repo.split("/") as [string, string];
  const dir = cacheDir(owner, repo);
  const nodes = contextNodes(g);
  if (!existsSync(join(dir, "HEAD")) || !nodes.length) return () => undefined;
  const sha = (n: GraphNode) => (n.status === "deleted" ? g.meta.parent : g.meta.commit);
  const texts = await readBlobs(dir, [...new Set(nodes.map((n) => `${sha(n)}:${n.path}`))]).catch(() => new Map<string, string | null>());
  return (n) => {
    const text = texts.get(`${sha(n)}:${n.path}`);
    if (!text || !n.lines) return undefined;
    const lines = text.split("\n").slice(n.lines[0] - 1, n.lines[0] + 1).map((l) => l.trim()).filter(Boolean);
    const sig = lines[0]?.endsWith(",") || lines[0]?.endsWith("(") ? lines.join(" ") : lines[0];
    return sig ? (sig.length > 160 ? `${sig.slice(0, 159)}…` : sig) : undefined;
  };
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
    const graphFile = graphPath(args.positional[0]!);
    let g = loadGraph(graphFile);
    if (args.enrich) {
      const file = resolve(args.enrich);
      if (!existsSync(file)) fail(`No enrichment file at ${file}`);
      let e: Enrichment;
      try {
        e = JSON.parse(readFileSync(file, "utf8"));
      } catch (err) {
        fail(`${file} is not valid JSON: ${(err as Error).message}`);
      }
      try {
        const r = applyEnrichment(g, e);
        g = r.graph;
        const st = r.stats;
        log(
          `Enrichment: ${st.enrichedSteps} of ${st.steps - 2} steps, ${st.claims} behavior claims (${st.droppedClaims} dropped), ` +
            `${st.flags} flags, ${st.chapters} chapters, ${st.nodes} node summaries${g.ai?.intent ? `, intent${g.ai.intent.guess ? " (shown as a guess)" : ""}` : ""}`,
        );
        if (r.report.length) {
          console.error(`Dropped or changed (${r.report.length}):`);
          for (const line of r.report) console.error(`  - ${line}`);
        }
      } catch (err) {
        if (err instanceof EnrichmentError) fail(`enrichment rejected: ${err.message}`);
        throw err;
      }
      // Keep the insights with the graph, so a later render without --enrich still has them.
      writeFileSync(graphFile, JSON.stringify(g));
    }
    const file = args.out ? resolve(args.out) : join(resolve(graphFile, ".."), htmlName(g));
    console.log(writeHtml(g, file));
    return;
  }

  if (cmd === "summary") {
    const args = parseArgs(argv.slice(1));
    if (args.positional.length !== 1) fail("summary needs a directory or graph.json\n\n" + HELP);
    const g = loadGraph(graphPath(args.positional[0]!));
    if (args.template) {
      console.log(JSON.stringify(enrichmentTemplate(g), null, 2));
      return;
    }
    const signature = await signatures(g);
    const s = buildSummary(g, { budget: args.budget ?? DEFAULT_BUDGET, partBudget: DEFAULT_PART_BUDGET, signature });
    if (args.json) {
      console.log(JSON.stringify({ for: s.for, parts: s.parts.length, tour: g.tour, meta: g.meta }, null, 2));
      return;
    }
    const part = args.part ?? 1;
    if (part > s.parts.length) fail(`there are only ${s.parts.length} part(s)`);
    process.stdout.write(s.parts[part - 1]!);
    return;
  }

  if (cmd === "install-skill") {
    const args = parseArgs(argv.slice(1));
    const dir = resolve(args.dir ?? join(homedir(), ".claude", "skills", "wadid"));
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "SKILL.md");
    writeFileSync(file, skillMd);
    console.log(file);
    log("Installed. In Claude Code, ask \"what did you do in <commit or PR link>?\" or run /wadid <link>.");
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
