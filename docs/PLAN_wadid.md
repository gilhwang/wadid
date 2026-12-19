# PLAN: wadid — "What did you do??"

## 1. Problem

AI agents produce very large diffs: thousands of lines across dozens of files. Reviewers can't read all of it, and a long text summary is almost as hard to absorb as the diff. What developers need first is a picture of what the change touched and how it rewired the system, before they read any code.

**wadid** is a CLI wrapped around an AI-agent skill. It turns a GitHub commit into an interactive visual map of the change.

## 2. Scope of this first step: the Change Map ("Where did it touch?")

An interactive graph of the **whole codebase**, with the change drawn on top of it:

| Visual channel | Meaning |
|---|---|
| Node | A unit of code at the current zoom level (system → module → file → function) |
| Node color | Change type: **added** (green), **modified** (amber), **deleted** (red), unchanged (muted gray) |
| Node size | How much changed (lines added + deleted, on a log scale, summed up the hierarchy) |
| Container color mix | Proportion ring showing the added / modified / deleted split inside a module |
| Edge | A dependency (import at file/module level, call at function level) |
| Edge highlight | **Added** dependency (bold green), **removed** dependency (dashed red), unchanged (thin gray) |
| Edge confidence | Imports are exact. Function-level call edges are heuristic and drawn with a lighter, "inferred" style |

**Semantic zoom:** the user zooms (scroll or click) from **System → Module → File → Function**. Each level is its own abstraction, not just a magnified picture of the one above: containers expand into their children, and edges re-aggregate to the visible level.

**Principle:** the structure comes before any code is read. Graph structure, change types, sizes and edges are computed **deterministically** from git and parsers. The AI only adds meaning on top (grouping, names, one-line explanations) and never invents nodes or edges.

## 3. User experience

```bash
# One-shot: analyze, enrich with AI if available, render, open in the browser
wadid https://github.com/owner/repo/commit/<sha>
wadid owner/repo@<sha>

# Inside Claude Code (or another agent), through the skill
> /wadid https://github.com/owner/repo/commit/<sha>
> "what did you do in that last commit?"   → the skill runs wadid
```

Output: a **single self-contained HTML file** (works offline, easy to share or attach to a PR) plus `graph.json` (a machine-readable change graph).

In the viewer:
- It opens at **System** level (top-level directories) showing the **changed nodes plus their direct neighbors**: unchanged nodes that import, or are imported by, a changed node. Neighbors are drawn muted. Everything else is hidden behind collapsed "+N more" placeholders.
- **Expand on demand:** click a node to reveal its own neighbors, open a "+N more" placeholder to show what it hides, or switch on the "Full codebase" toggle.
- Click or zoom into a node to expand it. A breadcrumb (`system / payments / api.ts / createCharge()`) lets the user zoom back out.
- Hovering a node shows stats (+/− lines, change type) and the AI one-liner ("Adds retry with backoff to charge creation").
- Toggles: full codebase on/off, AI component grouping on/off (when enrichment exists), hide tests/generated/vendor files.
- A side panel lists the added and removed dependencies. Clicking one highlights the edge.
- From function level, "Open diff" shows the actual hunk, as the last step of the drill-down.
- **Start Guided Tour** (a green button in the header) opens the change as a walkthrough in a new tab: one step at a time, moved through with the arrow keys. Steps follow the dependencies (definitions before their uses, tests last). Each step gives the main point, then what the change does, then the code. An overview opens the tour and a recap closes it (D14, D15).

## 4. Architecture

```
            ┌─────────────────────── wadid CLI (deterministic core) ───────────────────────┐
 commit ──▶ │ 1.Fetch ─▶ 2.Diff ─▶ 3.Parse (before/after) ─▶ 4.Build graph ─▶ 5.Diff graphs │──▶ graph.json
            └───────────────────────────────────────────────────────────────────────────────┘
                                                                                      │
            ┌──────────── AI layer (skill or built-in API call, optional) ────────────┐ │
            │ 6. Enrich: group into components, name them, one-liners, flag surprises│◀┘
            └──────────────────────────────────────────────────────────────────────────┘
                                                                                      │
            ┌──────────────────────────── Renderer ───────────────────────────────────┐ ▼
            │ 7. Layout + semantic-zoom web viewer ─▶ wadid-<sha>.html (self-contained)│
            └──────────────────────────────────────────────────────────────────────────┘
```

### 4.1 Pipeline stages

1. **Fetch.** Resolve the input (commit URL, `owner/repo@sha`, later also PR, compare range or local repo). Partial-clone with `git clone --filter=blob:none` into a cache (`~/.cache/wadid/<owner>/<repo>`). The whole codebase is needed on both sides, not just the diff, so the source blobs of **parent** and **commit** are batch-fetched and read straight from the object store (no worktrees, D9). Merge commits are diffed against the first parent. Private repos use `gh` auth or `GITHUB_TOKEN`. If the GitHub API can't be reached, git alone resolves the input (D13).
2. **Diff.** `git diff --find-renames` → per-file status (A/M/D/R) and hunks with line ranges.
3. **Parse.** Scan imports in every source file with a cheap lexical scanner (D11), and run tree-sitter on the files that matter to extract:
   - **Symbols:** classes, functions, methods, with qualified names and line ranges.
   - **Imports:** resolved to files (relative paths, tsconfig paths, Python packages, Go modules, …).
   - **Calls** (function level, **heuristic** by decision D4): name-based resolution within a file and across imported files. Ambiguous matches are kept but marked `confidence: "inferred"`. No type-aware indexing for now.
   - Parse only the files that matter: changed files plus their direct import neighbors (both sides, capped at 400 neighbors). Unchanged files get cheap import-only scanning, cached by blob SHA.
4. **Build the hierarchical graph** (one per side):
   - **System:** the repository's **top-level directories** (deterministic default). Workspace manifests (package.json workspaces, Cargo workspace, go.work, …) are only used to add labels and metadata, not to change the hierarchy. AI component grouping (stage 6) is an optional alternative view, never the default.
   - **Module:** directories / packages.
   - **File.**
   - **Function:** symbols.
   - Edges are stored at the finest level they're known at (file imports, symbol calls) and **aggregated upward** with counts.
5. **Diff the graphs.**
   - Node status: added / deleted / modified / unchanged / renamed. Symbols are matched by qualified name. A symbol counts as modified if a hunk overlaps its range.
   - Churn: added and deleted lines per node, rolled up to parents.
   - Edge status: in the after graph only = **added**, in the before graph only = **removed**.
   - Noise classification: tests, generated files (`.gitattributes linguist-generated`, lockfiles, snapshots), vendor, docs. These are tagged and not dropped, so the viewer can hide them.
6. **Enrich (AI, optional).** See §5.
7. **Render.** Layout plus a viewer bundled into one HTML file, with `graph.json` inlined.

### 4.2 graph.json (core contract)

The stable interface between the CLI, the AI and the viewer:

```jsonc
{
  "meta": { "repo": "owner/repo", "commit": "sha", "parent": "sha", "message": "…", "stats": {…} },
  "nodes": [
    { "id": "file:src/pay/api.ts", "kind": "file", "parent": "mod:src/pay",
      "status": "modified", "added": 120, "deleted": 34, "tags": ["source"],
      "label": "api.ts", "ai": { "summary": "…" } }
  ],
  "edges": [
    { "from": "file:src/pay/api.ts", "to": "file:src/http/retry.ts",
      "kind": "import", "status": "added", "weight": 1 }
  ],
  "groups": [ /* AI-proposed system-level components that reference node ids */ ]
}
```

## 5. The AI layer: skill + CLI

The CLI never depends on the AI for correctness. The AI makes the map **readable**.

### 5.1 What the AI does
- **Optional component grouping:** proposes human-meaningful components ("Billing", "Auth", "Web UI") across directories. This is shown only when the user turns on the "AI grouping" toggle. The default System level is always the top-level directories.
- **Labels:** a one-line "what changed and why" for each changed node, at every zoom level (for parents, the summary of their children).
- **Change intent tags:** feature / refactor / fix / test / config / rename-only.
- **Tour text:** the purpose and explanation of each guided-tour step (`tour.steps[].ai`), written over the deterministic order and facts (D14).
- **Surprise flags:** changes outside the apparent intent of the commit ("this commit is about billing, but it also touched `auth/session.ts`"), new dependency cycles, new cross-layer edges.

### 5.2 How the AI stays grounded
- The CLI produces a **token-budgeted summary** (`wadid summary`): the tree of changed nodes with stats, edge deltas, and truncated hunks for the most important nodes.
- The AI writes `enrichment.json`, which may **only reference existing node IDs**. The CLI validates it against a schema and drops anything that doesn't resolve.

### 5.3 Two ways to run
| Mode | How enrichment happens |
|---|---|
| **Skill mode** (inside Claude Code or another agent) | `SKILL.md` drives the agent: `wadid analyze` → `wadid summary` → agent writes `enrichment.json` → `wadid render --enrich enrichment.json` → open. Uses the agent's own model and context, so no API key is needed. |
| **Standalone CLI** | `wadid <commit>` calls the Claude API directly when `ANTHROPIC_API_KEY` is set (model configurable). `--no-ai` renders the pure structural map. |

### 5.4 CLI commands
```
wadid <commit>                    one-shot (analyze → enrich? → render → open)
wadid analyze <commit> -o dir     stages 1–5, writes graph.json
wadid summary <dir> [--budget N]  compact text/JSON summary for an LLM
wadid render <dir> [--enrich f]   writes self-contained HTML
wadid install-skill [--agent claude]  installs SKILL.md (e.g. ~/.claude/skills/wadid/)
```

## 6. Technology choices (proposed)

| Area | Choice | Why |
|---|---|---|
| Language | **TypeScript** on **Bun** | Same language as the viewer, good tree-sitter support, and Bun compiles to a standalone binary |
| Distribution | **Standalone binary** via `bun build --compile`, **Linux only** for now (x64). Install with a release download or `curl \| sh` | No Node/npm needed on the user's machine. Requires only `git` on PATH (plus `gh` or `GITHUB_TOKEN` for private repos) |
| Parsing | **web-tree-sitter** (WASM grammars) | Many languages, no native build step, tolerant of broken code |
| Git | system `git` + `gh`/GitHub REST for metadata | Partial clone and worktrees are fast and handle huge repos |
| Viewer graph | **Nested boxes with arrows**: **Cytoscape.js** (compound nodes + expand/collapse) with **ELK** layered layout | Compound nesting maps directly onto system→module→file→function, and arrows make added/removed dependencies easy to follow. Expand-on-demand keeps the node count small. Use incremental layout so boxes don't jump when one expands |
| Bundling | Vite → single inlined HTML. The viewer bundle and the tree-sitter WASM grammars are embedded in the binary | Offline and shareable, and the binary is one file |
| AI (standalone) | Anthropic SDK | Optional dependency |

First-wave languages: **TypeScript/JavaScript, Python, Go, C/C++** (C/C++ added by D10). Others work at directory/file level without symbols or edges until a grammar adapter is added. That is a graceful fallback.

## 7. Scaling to large repos and huge diffs
- Default view: changed nodes plus their direct (1-hop) dependency neighbors. Everything else is pruned into "+N more" placeholders and expanded on demand, so the viewer's cost scales with the size of the change, not the size of the repo.
- Neighbor computation uses **both** before and after graphs, so nodes that lost a dependency to a changed node still show up (with the removed edge).
- Node cap per zoom level, with automatic aggregation above the cap.
- Cache parse results by blob SHA, and parse unchanged files for imports only.
- Noise filters (generated, lockfiles, vendor) are on by default, so a 10k-line lockfile doesn't dominate node sizes.

## 8. Milestones

| # | Milestone | Deliverable |
|---|---|---|
| M0 | Skeleton | CLI scaffold, input resolution, cached partial clone (parent/commit worktrees moved to M2, D7), **Linux binary build + release pipeline from day one** (so problems embedding assets and WASM surface early) |
| M1 | **File-level change map** (no parsing) | Top-level-directory hierarchy, color by status, size by churn, semantic zoom over system/module/file, "+N more" placeholders and expand on demand, single HTML output. With no edges yet, the default view is changed nodes only (neighbors arrive in M2). *Useful on its own.* |
| M2 | Dependency edges | Parent/commit worktrees, import extraction + resolution (TS/JS, Python, Go), before/after edge diff, highlighted added/removed edges, aggregation up the hierarchy, **default view becomes changed + direct neighbors** |
| M3 | Function level | tree-sitter symbols, hunk→symbol mapping, symbol status, heuristic call edges with confidence marking, diff-hunk drill-down |
| M3.5 | Guided tour | Steps from the changed symbols and files, dependency order (calls, then imports), declaration + definition and moved functions merged, tiny neighbors grouped, deterministic text, a tour page at `#tour` in the same HTML (D14, D15) |
| M4 | AI skill | `SKILL.md`, `wadid summary`, enrichment schema + validation, grouping/labels/surprise flags, standalone API mode, `install-skill` |
| M5 | Hardening | Renames/moves (similarity matching), workspace detection, performance on monorepos, noise rules, tests on real AI-generated commits |

## 9. Future steps (beyond the Change Map)
The Change Map answers **"where"**. Later views can reuse the same `graph.json`:
- **"How does it behave now?"**: before/after flow or sequence diagrams for the changed entry points.
- **Guided tour**: brought into scope as M3.5 (D14). Still to come: AI-written step text (M4), and steps that highlight their nodes on the map.
- **Risk overlay**: test coverage of changed nodes, public API changes, new cycles.
- **More inputs**: commit ranges (PRs are supported since M1, D6), and uncommitted local changes ("what did you *just* do?" right after an agent session).
- **More platforms**: macOS and Windows binaries (Bun cross-compiles; needs path handling, cache location and `git` detection per OS, plus Homebrew/winget/scoop packaging).
- **Precise call graph**: opt-in SCIP/LSP indexers per language for exact function-level edges, replacing heuristic ones where available.

## 10. Decisions
| # | Decision | Date |
|---|---|---|
| D1 | The System level is built from **top-level directories** by default. AI grouping is an optional toggle only. | 2026-12-17 |
| D2 | The default view is **changed parts plus their direct neighbors**, with everything else expanded on demand. | 2026-12-17 |
| D3 | The viewer uses **nested boxes with arrows** (Cytoscape.js + ELK). No circle-packing prototype. | 2026-12-17 |
| D4 | Function-level call edges are **heuristic** (tree-sitter name resolution) and marked as inferred. Precise indexers are future work. | 2026-12-17 |
| D5 | wadid ships as a **standalone binary** (Bun compile), **Linux only** for now. macOS and Windows come later. | 2026-12-17 |
| D6 | **PR input** (`/pull/N`, `owner/repo#N`) is supported from M1. A PR is diffed as merge base..head, like GitHub's "Files changed" tab. | 2026-12-17 |
| D7 | M0/M1 skip worktrees. A shallow blobless fetch plus `git ls-tree` / `git diff --numstat` is enough without parsing. Worktrees arrive in M2, when files must be parsed. | 2026-12-17 |
| D8 | Boxes are drawn as plain Cytoscape nodes with explicit sizes from ELK, not as Cytoscape compound nodes. ELK `rectpacking` is used until edges exist, and M2 moves to a layered layout. | 2026-12-17 |
| D9 | **No worktrees** (replaces the M2 part of D7). Source blobs of both sides are batch-fetched by object id into the blobless cache and read with `git cat-file --batch`. Unchanged files share one blob, so each is scanned or parsed once. On pytorch this is one 18 s, 39 MB fetch on a cold cache. | 2026-12-17 |
| D10 | **C/C++ joins the first-wave languages** (`#include` resolution plus tree-sitter-cpp symbols and calls). The pytorch test PR is mostly C++, and without it most of the change would have no edges or functions. Includes resolve next to the includer, then by path suffix, closest match first. Header prototypes count as symbols, and definitions win over them for calls. | 2026-12-17 |
| D11 | **Import-only parsing is lexical** (per-language scanners), not tree-sitter. On all of pytorch it takes 0.5 s, against 24 s for tree-sitter. Tree-sitter runs only for the full parses (symbols and calls) of changed files and their neighbors. | 2026-12-17 |
| D12 | **Layout per box (refines D8).** A box whose children are linked by an arrow gets ELK `layered` (left to right, components packed). A box without links keeps `rectpacking`. ELK's hierarchical layered mode is not used, because it stacks unlinked boxes into one tall column. Arrows are drawn by Cytoscape, not routed by ELK. | 2026-12-17 |
| D13 | **Git-only fallback** when the GitHub API fails (rate limits, proxies). A commit needs a full SHA. A PR uses `refs/pull/N/head`, and the merge base comes from deepening a commits-only (`tree:0`) side clone against the default branch. The PR title isn't in git, so the head commit's subject stands in for it. | 2026-12-17 |
| D14 | **Guided tour: deterministic order and text, AI on top.** Steps come from the changed symbols and files and are ordered by a depth-first walk that emits a step after its dependencies: calls first, then a file's top-level changes before its symbols, then imports. Cycles are cut where the walk meets them. Classes keep their own step, so a type comes before the code that uses it. The text is built from the graph (calls added or dropped, callers, the leading comment of the added code, the PR description). A true "why" needs the AI, so each step has an `ai` slot that M4 fills, and the viewer shows it when present. | 2026-12-18 |
| D15 | **The tour is a second page of the same HTML file** (`#tour/N`), opened in a new tab. The report stays one self-contained file. One script picks the page by the URL hash, and the tour page never loads the map code. | 2026-12-18 |

## 11. Open questions
None right now.
