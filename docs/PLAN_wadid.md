# PLAN: wadid — "What did you do??"

## 1. Problem

AI agents produce very large diffs: thousands of lines across dozens of files. The developer who asked for the change, or who works on that code next, needs to understand what it does, and reading the diff top to bottom doesn't teach that. A long text summary is almost as hard to absorb as the diff. What they need first is a picture of what the change touched and how it rewired the system, then a walk through it in an order that builds understanding.

**wadid** is a CLI wrapped around an AI-agent skill. It turns a GitHub commit into an interactive visual map of the change.

**wadid is a learning tool, not a review tool (D17).** Its job is to help the user understand what a change does and how it works. It does not judge whether the change is good, approve it, or hunt for bugs.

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
# One-shot, deterministic (no AI): analyze, render, open in the browser
wadid https://github.com/owner/repo/commit/<sha>
wadid owner/repo@<sha>

# With AI insights: inside Claude Code (or another agent), through the skill (D16)
> /wadid https://github.com/owner/repo/commit/<sha>
> "what did you do in that last commit?"   → the skill runs wadid and writes the insights
```

Output: a **single self-contained HTML file** (works offline, easy to share or attach to a PR) plus `graph.json` (a machine-readable change graph).

In the viewer:
- It opens at **System** level (top-level directories) showing the **changed nodes plus their direct neighbors**: unchanged nodes that import, or are imported by, a changed node. Neighbors are drawn muted. Everything else is hidden behind collapsed "+N more" placeholders.
- **Expand on demand:** click a node to reveal its own neighbors, open a "+N more" placeholder to show what it hides, or switch on the "Full codebase" toggle.
- Click or zoom into a node to expand it. A breadcrumb (`system / payments / api.ts / createCharge()`) lets the user zoom back out.
- Hovering a node shows stats (+/− lines, change type) and the AI one-liner ("Adds retry with backoff to charge creation").
- Toggles: full codebase on/off, AI chapters on/off (when enrichment exists, §5.7), hide tests/generated/vendor files.
- A side panel lists the added and removed dependencies. Clicking one highlights the edge.
- From function level, "Open diff" shows the actual hunk, as the last step of the drill-down.
- **Start Guided Tour** (a green button in the header) opens the change as a walkthrough in its own tab (each step's **Show on map** jumps back to the map with that step's code marked): one step at a time, moved through with the arrow keys. Steps follow the dependencies (definitions before their uses, tests last). Each step gives the main point, then what the change does, then the code. An overview opens the tour and a recap closes it (D14, D15).

## 4. Architecture

```
            ┌─────────────────────── wadid CLI (deterministic core) ───────────────────────┐
 commit ──▶ │ 1.Fetch ─▶ 2.Diff ─▶ 3.Parse (before/after) ─▶ 4.Build graph ─▶ 5.Diff graphs │──▶ graph.json
            └───────────────────────────────────────────────────────────────────────────────┘
                                                                                      │
            ┌──────────── AI layer (the host agent, through the skill; optional) ─────┐ │
            │ 6. Enrich: behavior, intent, chapters, flags, node one-liners (§5)     │◀┘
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

## 5. The AI layer (M4 design): skill mode only

The CLI never depends on the AI for correctness. The AI makes the map and the tour **understandable**.

**Skill mode only (D16).** wadid never calls a model itself: there is no API key, no AI SDK and no network call to an AI provider. The AI work is done by the agent the user is already working in (Claude Code or another agent), driven by `SKILL.md`. Run on its own, `wadid` produces the deterministic map and tour, exactly as today. Why:
- **No credentials or extra cost** to manage in the binary, and no prompt or model plumbing to maintain in two places.
- **Better evidence of intent.** Right after an agent session, the agent knows *why* it made the change ("what did you just do?"). That beats anything wadid could infer from the diff.
- **One path to tune.** The prompts live in `SKILL.md` and the input bundle, not in Go-between code.

### 5.1 Goal: insights, not an inventory
Listing the added, modified and deleted functions is what the deterministic layer already does. The AI adds what the graph can't: **what behavior changed, how the steps fit into one story, and what is worth knowing to understand it.** "This function does X" is the least valuable output, because the reader can see that from the code. The aim is that the reader can explain the change afterwards (D17).

### 5.2 What the AI produces
| Insight | Where it shows | Example (pytorch PR #180455, `_int_mm_dtype_out_cpu`) |
|---|---|---|
| **Behavior change** (before → after) | Tour step "What it does", map hover | "Adds the CPU kernel for `_int_mm.dtype`: checks shapes and dtypes, tries MKLDNN on AArch64, otherwise falls back to a portable loop that adds up in int32 and writes float32 or bf16." |
| **How it connects** | Step purpose | "Wraps the kernel from step 4. Step 6 is the public entry point that allocates the output and calls this." |
| **Intent**, with evidence | Overview, chapter intros | "Lets int8 matmul output float directly, so AArch64 skips a separate dequantize step." (quoting the PR description) |
| **Worth knowing** (non-obvious behavior, not review concerns, D17) | ℹ/⚠ note on the step and the node | "If oneDNN fails, the error is caught and only warned, and the portable loop runs instead: the op still works, just slower." |
| **Chapters** | Tour sections; optional groups on the map | "1. The kernel · 2. Registering the op · 3. Meta and compile support · 4. Tests" |
| **Surprises** | Overview and flags | "This PR is about int8 matmul, but it also changes `HasDecompTest.expect`" (changes outside the apparent intent, new dependency cycles) |
| **Collapsed mechanical steps** | One tour step instead of many | "12 call sites updated for the new `analyze(input, opts)` signature" |
| **Test mapping** | Step footer | "Covered by `test__int_mm_dtype_cpu` (step 12). Not covered: the bf16 output on the fallback path." |
| **Glossary** | Overview | MKLDNN/oneDNN, meta function, Inductor decomposition |
| **Node one-liners** | Map hover and side panel, folder roll-ups (`ai.summary`) | "Adds the int8→float matmul path for AArch64" on `aten/src/ATen/native/mkldnn`. Also for the key **unchanged** code the change builds on, so the reader knows what the muted neighbors are |
| **Recap** | Last tour step | A few sentences on the whole change, not a list of step titles |

### 5.3 Flow
`SKILL.md` drives the agent through these steps:
1. `wadid analyze <input> -o <dir>`: the deterministic graph and tour, as today.
2. `wadid summary <dir>`: the **input bundle** (§5.4), in tour order. For big changes it comes in parts (`--part N`), so each part fits the agent's context.
3. **Pass 1, step by step, in tour order.** The agent explains each step while it can see its short summaries of the earlier steps. This is where the dependency order pays off: helpers are explained before their callers, so the text can say "uses the packing helper from step 3" instead of explaining it again. Small steps go in batches. For large changes, the skill may hand chapters to subagents.
4. **Pass 2, the whole change.** From the step summaries (not the code), the agent writes the intent, chapters, folder one-liners, cross-cutting flags, the glossary and the recap.
5. The agent writes `enrichment.json` (§5.5).
6. `wadid render <dir> --enrich enrichment.json`: validates it (§5.6), prints what it dropped and why, merges the rest into `graph.json` (the `ai` slots) and writes the HTML.
7. The agent opens the report and gives the user the overview in a few lines.

Trivial steps (blank-only edits, pure renames, lockfiles) keep the template text: the skill tells the agent to skip them.

### 5.4 The input bundle (`wadid summary`)
Markdown, because an agent reads it. Each step starts with its id. Code lines are numbered `H<n>` (head side: added and unchanged lines) and `B<n>` (base side: removed lines), the numbers citations use. `--json` gives the binding ids, the tour and the metadata as data, and `--template` gives an `enrichment.json` skeleton with every step id.
- **Global:** the PR description or commit message, the systems touched, stats, and the tour outline (step ids, titles, dependencies).
- **Per step:** the code excerpt before and after, **with line numbers** (claims cite them); the signatures of what it calls and what calls it, including unchanged code; the leading comment; the tests that call it; the deterministic facts already in the step.
- **Budget:** a fixed number of tokens per step (`--budget`). Big steps are cut in order of importance: signature first, then the changed lines, then context. A cut is marked as such, so the agent doesn't take a missing line as absent code.

### 5.5 `enrichment.json`
```jsonc
{
  "version": 1,
  "for": { "commit": "<head sha>", "tour": "<hash of step ids>" }, // binds it to one graph and tour
  "by": "claude-code / <model>",                                   // shown in the report
  "intent": { "text": "…", "evidence": [{ "source": "pr" | "commit" | "comment" | "session", "quote": "…" }] },
  "glossary": [{ "term": "MKLDNN", "text": "…" }],
  "chapters": [{ "title": "The kernel", "intro": "…", "steps": ["sym:…", "sym:…"] }],
  "steps": {
    "<step id>": {
      "title": "…", "purpose": "…",
      "behavior": [{ "text": "…", "cites": [{ "path": "…", "side": "head" | "base", "lines": [3867, 3876] }] }],
      "flags": [{ "level": "info" | "warn", "text": "…", "cites": [ … ] }],
      "tests": "…",
      "collapse": false            // true: a mechanical step the viewer can fold into its neighbors
    }
  },
  "nodes": { "<node id>": { "summary": "…" } },
  "flags": [{ "level": "warn", "text": "…", "nodes": ["…"] }],  // cross-cutting
  "recap": "…"
}
```

### 5.6 Validation (`wadid render --enrich`)
The AI may only annotate what the graph already contains. The rules:
- **It must match the graph.** If `for.commit` or the tour hash doesn't match, the whole file is rejected.
- **Ids must exist.** Entries for unknown step or node ids are dropped.
- **Citations must hold.** Each behavior statement and flag needs at least one citation inside that step's excerpt. Uncited behavior and flags are dropped. Citations let the viewer highlight the cited lines.
- **"Why" needs evidence.** Intent without a quoted source is kept, but shown as a guess ("appears to…").
- **The order stays deterministic.** Chapters must list every step once, in tour order, as consecutive runs. The AI may group steps, but never move code before what it depends on.
- **Length limits** per field, so one step can't turn into an essay.
- A short **report** lists everything dropped, so the skill can fix it and run `render` again.

### 5.7 In the viewer
- **Tour:** AI text replaces the template title, purpose and bullets. Hovering a behavior bullet highlights the lines it cites. Flags appear as ⚠ notes. Chapters get a header, and the progress bar shows chapter boundaries. Steps marked `collapse` fold into one line with a count.
  - The deterministic facts stay available under "Facts from the graph", so the reader can check the AI against them. AI text carries no badge (the user's call: it read as noise). The "Facts from the graph" fold, the citations and the ⚠/ℹ cards are what set it apart.
- **Map:** node and folder one-liners on hover and in the side panel ("What changed", or "What it is" for unchanged code), ⚠ on nodes with a surprising note and every folder above them, the step and cross-cutting notes in a "Worth knowing" list in the side panel (linking to their tour step), and the intent under the title.
  - **Tour → map link** (built). "Show on map" on each tour step opens `#map/N`: the map reveals the step's code (opened down to the function, filters lifted if they hid it), marks and selects it, reveals its neighbors, and shows a note linking back to the step. The map and the tour each keep one tab per report (`src/viewer/link.ts`), so the reader can jump back and forth without piling up tabs.
  - **Chapters view** (not built yet). A toggle that colors boxes by chapter instead of by change type, with its own legend, so the reader sees where each part of the story lives. It is a mode, not an overlay: box color can't mean both. A file or folder holding steps from several chapters gets a striped bar with each chapter's share, like the added/modified/deleted mix strip.
- With no enrichment, nothing changes: the report is today's deterministic one.
- Chapters group the *change*. Grouping the *codebase* into named components (D1) stays a later option, and the System level stays the top-level directories.

### 5.8 Large changes
The tour of a big change (107 steps for wadid's own M2 commit) is fixed more by **structure** than by better prose: chapters, plus collapsing mechanical edits. The skill asks for these first. Within chapters, step text can be shorter.

### 5.9 Evaluation: does the reader learn?
wadid is a learning tool (D17), so the measure that matters is whether a reader understands the change after using it.
- **Test set:** real changes, each with a human-written explanation and a quiz written from that explanation *before* looking at wadid's output: pytorch #180455, wadid's own commits (including the 107-step M2 commit), and (with M5) real AI-agent commits.
- **Measures, most important first:**
  1. **Understanding (primary).** 8–10 questions per change: what it does, how the pieces connect, and "what happens when…" questions that need the mechanism, not recall of names. Three conditions are compared: the raw diff, the deterministic tour, and the enriched tour. The AI layer earns its place only if the enriched tour beats the deterministic one.
  2. **Factual accuracy.** Each cited claim checked against the lines it cites. A false explanation teaches the wrong thing, so the target is zero, and each false claim is logged with its cause.
  3. **Coverage.** Whether the key points of the human explanation appear in the tour.
- **Who answers the quiz:** a fresh agent session that sees only the rendered tour text for its condition. It is cheap and repeatable, so it runs after every change to `SKILL.md`. A few people take the quiz on at least one change, to check that the agent's scores agree with theirs.
- **Who checks accuracy:** by hand on a sample; the rest by an AI judge in a fresh session, never the session that wrote the enrichment.
- Cases live in the repo (`eval/<case>/`: explanation, quiz with answer key, results), with a small script to run them.
- No ratings in the viewer: thumbs up/down was dropped (D17).

### 5.10 Slices
Status: M4a is done. In M4b, the Chapters view and the evaluation set remain.
- **M4a: tour insights.**
  - Build `wadid summary` with parts and a budget, the `enrichment.json` schema, and `render --enrich` with validation and its report.
  - In the tour viewer: AI text, citation highlights, flags, chapters and collapse.
  - Write `SKILL.md` and `wadid install-skill`.
  - Try it on pytorch #180455 and the M2 commit.
- **M4b: the map and evaluation, learning-first (D17).**
  - Done: node and folder one-liners, ⚠ marks, the notes panel and the intent on the map.
  - Done: the AI notes reframed from review concerns to what is worth knowing (`SKILL.md`, the map panel and tooltip, the tour cards).
  - Done: one-liners for the key unchanged code the change builds on. The bundle lists it with node ids (resolved calls first, name matches marked), and `SKILL.md` asks for them.
  - Done: the tour → map link (§5.7).
  - Left: the Chapters view (§5.7).
  - Left: the evaluation set, with understanding as the primary measure (§5.9).

### 5.11 CLI commands
```
wadid <commit>                         one-shot, deterministic: analyze → render → open
wadid analyze <commit> -o dir          stages 1–5, writes graph.json (with the tour)
wadid summary <dir> [--part N] [--budget N] [--json | --template]
                                       the input bundle for the agent (§5.4)
wadid render <dir> [--enrich file]     validates the enrichment, merges it into graph.json,
                                       writes the self-contained HTML
wadid install-skill [--dir path]       installs SKILL.md (default ~/.claude/skills/wadid/)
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
| AI | The host agent (Claude Code or another), driven by `SKILL.md` (D16) | wadid has no AI dependency and makes no model calls |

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
| M4 | AI skill (skill mode only, D16) | §5. **M4a:** `wadid summary`, `enrichment.json` schema, `render --enrich` validation, AI text, citations, flags and chapters in the tour, `SKILL.md`, `install-skill`. **M4b:** one-liners (changed and key unchanged nodes), notes and the Chapters view on the map, the tour → map link, and an evaluation set that measures understanding (D17) |
| M5 | Hardening | Renames/moves (similarity matching), workspace detection, performance on monorepos, noise rules, tests on real AI-generated commits |

## 9. Future steps (beyond the Change Map)
The Change Map answers **"where"**. Later views can reuse the same `graph.json`:
- **"How does it behave now?"**: before/after flow or sequence diagrams for the changed entry points.
- **Guided tour**: brought into scope as M3.5 (D14). AI-written step text and the tour → map link are in M4 (§5).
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
| D16 | **Skill mode only; no standalone AI mode.** wadid never calls a model: no API key, no AI SDK. The AI work (§5) is done by the host agent through `SKILL.md`. It writes `enrichment.json`, which `wadid render --enrich` validates and renders. Run alone, wadid gives the deterministic map and tour. Replaces the "standalone CLI with a Claude API call" mode in the original plan. | 2026-12-18 |
| D17 | **wadid is a learning tool, not a review tool.** It helps the user understand what a change does and how it works. It doesn't judge the change. AI notes explain non-obvious behavior rather than raise review concerns, evaluation measures whether the reader understands the change (§5.9), and thumbs up/down on AI text is dropped. | 2026-12-19 |

## 11. Open questions
None right now.
