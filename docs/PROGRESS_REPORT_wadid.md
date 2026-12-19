# PROGRESS REPORT: wadid

Plan: [PLAN_wadid.md](PLAN_wadid.md)

## Current status

**Phase:** M2 (dependency edges) and M3 (function level) are on `main`. The guided tour (M3.5) works end to end on pytorch PR #180455 and on this repo's M2 commit.

| Milestone | Status |
|---|---|
| Planning | ✅ Done |
| M0: Skeleton + Linux binary pipeline | ✅ Done (worktrees moved to M2, D7. The release workflow is written but hasn't run, because no tag has been pushed) |
| M1: File-level change map | ✅ Done |
| M2: Dependency edges | ✅ Done (no worktrees, D9. C/C++ added, D10) |
| M3: Function level | ✅ Done |
| M3.5: Guided tour | ✅ Done (deterministic text, D14. AI text comes with M4) |
| M4: AI skill | 🟡 M4a done; M4b partly (learning reframe, one-liners incl. unchanged code, and the tour → map link done; Chapters view and evaluation set left) |
| M5: Hardening | ⬜ Not started |

**Next up:** finish M4b, learning-first (D17):
- the map's Chapters view;
- accept short SHAs in `owner/repo@<sha>` (found running on `e7176ea`);
- the evaluation set, with an understanding quiz as the primary measure (then factual accuracy and coverage).

Also run the skill end to end from a fresh Claude Code session, and on a big change (the 107-step M2 commit) to test the parts and collapse at scale.

## Progress log

Newest first. Times are local (EST).

### 2026-12-19 11:38
`test: run the skill on wadid's own M4 commit; fix: cap long diff lines`
- **New example:** `docs/example/wadid-e7176ea.html` (and `wadid-e7176ea.enrichment.json`). It is wadid run on its own M4 commit (`e7176ea`: 18 files, +1,834 −249), with the analysis made by the current binary.
  - The bundle came in 2 parts.
  - I played the agent and wrote the enrichment under the D17 learning framing: 56 of 56 steps, 68 cited claims (0 dropped), 13 notes, 6 chapters, 12 one-liners (4 of them for unchanged helpers such as `excerpt()`), and the intent with a commit quote.
  - 15 small steps are marked `collapse`, giving 5 folded pages: 58 steps on 46 pages.
- **The validator passes loose citations.** All 68 passed, but `citeOk` accepts a range if any excerpt line falls inside it. So I checked every cited range against the file at `e7176ea` and narrowed 3 that were too wide. The report itself carries this as a "Worth knowing" note on `applyEnrichment()`.
- **Things worth knowing that the run surfaced** (now notes in the report):
  - `fitCode()` keeps a new function's lines from the top, so the end of a big new function is cut. `applyEnrichment()` is shown only up to line 181 of 276 in the bundle.
  - Evidence with source `session` is kept without any check.
  - Chapters are all or nothing.
  - Any change to tour building changes the tour hash, which invalidates saved enrichments.
- **Fix: very long diff lines bloated the report to 13.6 MB.** The commit changes the old pytorch example HTML, whose lines are megabytes long, and `capHunks` capped lines per file but not their length.
  - Stored diff lines are now cut at 500 characters, with "… [N more characters]".
  - The report is now 2.3 MB, and the enrichment still applies (same tour).
  - 1 new test. 50 pass, typecheck is clean.
- **Checked in headless Chromium:** the map, overview, step 9 (6 claims, 4 notes, hover highlights 12 lines), the folded page for steps 6–8, and Show on map for step 15, with the map tab reused. No page errors.
- **Found:** `wadid analyze o/r@<short sha>` fails (the GitHub API answered 422 for `e7176ea5`, and the git-only fallback needs a full SHA). A full SHA works.
- **Not a fresh-session test:** I know this code, so this run doesn't show whether `SKILL.md` alone is enough instructions.

### 2026-12-19 11:30
`feat: M4b learning reframe, one-liners for unchanged code, tour → map link`
- **Worth knowing, not review flags (D17):**
  - `SKILL.md` now presents wadid as a learning tool: teach, don't judge. "Flags" become "Worth knowing": behavior that is easy to miss, explained rather than judged. `warn` (⚠) means surprising. The `tests` field now says what the tests show about intended use.
  - The map panel's "AI flags" list is now "Worth knowing", and its tooltip text changed to match. The tour's "⚠ Worth a closer look" cards now read "⚠ Worth knowing".
  - The README is updated to match.
- **One-liners for unchanged code:**
  - `wadid summary` has a new section, "Unchanged code the change builds on": up to 12 outside definitions the steps call or are called by, with node ids, ranked resolved first, then by how many steps use them. Name matches are marked "check it is the right definition", and tests are left out. Each step's "Outside the change" lines also give node ids.
  - On pytorch #180455 every outside call is a C++ name match, so a resolved-only list would have been empty. It now lists 12, for example `torch._check` (steps 7–10).
  - The map's panel labels a one-liner "What changed", or "What it is" for unchanged code.
- **Tour → map link:** "Show on map" in each step's meta line (not on the overview or recap) opens `#map/N` in the map's tab.
  - The map reveals the step's nodes, opened down to the function. It lifts a filter if one hid them, marks them with an accent border, selects the first one, and reveals their neighbors.
  - A note at the top of the panel names the step and links back to it. × clears it, and so does a level button.
  - The hash is cleared once handled, so the same step can be shown again.
  - `src/viewer/link.ts`: the map and the tour each name their tab (`wadid-map-<sha>`, `wadid-tour-<sha>`), and every link between them goes to that tab: Start Guided Tour, step links in the panel, "Open the change map", "Explore the change map". A tab already open on the file gets only a hash change, so it keeps its state.
- **Example:** `docs/example/wadid-b050bbc.html` is re-rendered.
  - Four review-voiced notes in its enrichment are rewritten as explanations, with the same citations.
  - Two one-liners for unchanged code were added: `torch._check` and `Context::userEnabledMkldnn`.
  - Result: 21 claims (0 dropped), 6 notes, 9 node summaries.
- **Tests:** 1 new summary test (the list, its ranking, name matches marked, tests left out, node ids in step context, an unchanged id accepted by enrich). 49 pass, typecheck is clean.
- **Checked in headless Chromium** on the pytorch report:
  - Start Guided Tour, then Show on map on step 5 (a function) and step 11 (a test file), reused the original map tab (2 tabs throughout).
  - The same step again after a level reset worked, as did the link back to the tour, ×, and a fresh tab opened at `#map/6`.
  - The unchanged one-liner shows on `_check`, there is no overflow at 390 px, and there are no page errors.
  - Not checkable headless: whether a real browser brings the reused tab to the front. `focus()` is called, but browsers may ignore it.

### 2026-12-19 11:21
`plan: wadid is a learning tool, not a review tool; revise M4b (D17)`
- **D17:** wadid helps the user understand what a change does and how it works. It doesn't judge the change. §1 and §5.1 are reworded to match.
- **AI notes:** "Review flags" become "Worth knowing": non-obvious behavior explained, not concerns raised.
- **M4b revised:**
  - Reframe the notes in `SKILL.md` and the map panel.
  - One-liners also for the key unchanged code the change builds on.
  - The Chapters view is a color mode with its own legend, and mixed folders get a striped bar.
  - A tour → map link ("Show on map"), moved in from future steps.
- **Evaluation (§5.9):** the understanding quiz is the primary measure, comparing the raw diff, the deterministic tour and the enriched tour. A fresh agent session answers it, checked against a few people. Factual accuracy (target zero false claims) and coverage come second.
- **Dropped:** thumbs up/down on AI text.

### 2026-12-18 23:10
`viewer: drop the red "AI" badge from AI text`
- Removed from the tour (titles, "What it does", overview, chapters, terms, recap, folded steps) and from the intent on the map. "Facts from the graph" still holds the deterministic text.
- Re-rendered `docs/example/wadid-b050bbc.html`.

### 2026-12-18 23:00
`feat: M4 AI insights through the skill (summary, render --enrich, SKILL.md, tour and map)`
- **`wadid summary <dir>`** (`src/summary.ts`): the input bundle, Markdown in tour order.
  - Global context: the PR description or commit message, stats and areas, and the tour outline with step ids.
  - Each step: its deterministic facts, calls outside the change with their signatures (read from the cached clone, resolved calls first), and outside tests that call it.
  - Code lines are numbered `H<n>`/`B<n>`.
  - Each step gets a token budget: signature lines first, then changed lines, then context, with cuts marked.
  - Big changes come in parts of about 30k tokens (`--part N`). The 107-step M2 commit makes 2 parts.
  - `--template` writes a skeleton with every step id.
- **`wadid render --enrich enrichment.json`** (`src/enrich.ts`) checks the file, merges what passes into `graph.json` and prints a report of everything dropped.
  - The file is bound to one commit and the tour hash; otherwise it is rejected.
  - Unknown ids are dropped.
  - Behavior claims and step flags must cite lines inside that step's excerpt, on the right side.
  - Intent quotes must appear in the PR or commit text (or in the diff, for code comments), or the intent is shown as a guess.
  - Chapters must list every step once, in tour order.
  - Fields have length limits.
  - Each run starts clean.
- **Types:** `TourStepAi` (title, purpose, cited behavior, flags, tests, collapse), and `GraphAi` (intent with evidence, glossary, chapters, cross-cutting flags, recap) on the graph.
- **Tour viewer:**
  - AI title, purpose and "What it does" bullets, each with line chips. Hovering highlights the cited lines; clicking expands the code and scrolls to them.
  - ⚠ and ℹ flag cards, and a tests line. The template facts move under "Facts from the graph".
  - Each page shows a chapter header (with the intro on the chapter's first page), and the progress bar marks chapter boundaries.
  - Consecutive `collapse` steps in one chapter share a page of folded steps. Deep links into them still work.
  - The overview shows the intent with quoted evidence (or "Appears to:"), the chapters and a glossary.
  - The recap shows the AI recap and the cross-cutting flags.
  - All AI text carries an **AI** badge naming the agent.
- **Map:**
  - ⚠ on flagged nodes and every folder above them, and a flag line in the tooltip.
  - An "AI flags" list in the side panel, linking to tour steps.
  - The intent under the title. One-liners now render `code` spans.
- **`SKILL.md`** (`src/skill/`, embedded in the binary) and **`wadid install-skill [--dir]`**. The skill covers the run steps, insights rather than an inventory, the schema, the rules wadid enforces, render-and-fix, and working in parts.
- **End to end on pytorch #180455,** playing the agent: 11 of 11 steps, 21 cited claims (0 dropped), 6 flags, 5 chapters and 7 node summaries.
  - The real insights the graph couldn't give: the Inductor decomposition skips the new oneDNN kernel under `torch.compile`; a catch-all hides oneDNN failures as a slowdown; x86 always takes the plain loop.
  - `docs/example/wadid-b050bbc.html` is re-rendered with it, and the enrichment is saved next to it.
- Shared test fixture (`test/fixture.ts`) and 9 new tests (`test/enrich.test.ts`). 48 pass, typecheck clean, the binary builds.
- Checked in headless Chromium: page walk, hover and click highlighting, folded deep link `#tour/9`, recap, map ⚠ and panel; no page errors.
- PLAN §5 is updated to match: no `--tour` flag, `--template`, `install-skill --dir`, and the slice status.

### 2026-12-18 22:48
`plan: M4 design for AI insights, skill mode only (D16)`
- PLAN §5 is rewritten as the M4 design. The goal is insights, not an inventory: what behavior changed, how the steps fit together, and what deserves a closer look.
  - **Outputs:** behavior change, connections, intent with evidence, review flags, surprises, chapters, collapsed mechanical steps, test mapping, glossary, node one-liners and the recap.
- **D16: skill mode only.** wadid never calls a model (no API key, no AI SDK). The host agent does the work through `SKILL.md`. Running `wadid` alone gives the deterministic map and tour. This replaces the standalone CLI and Claude API mode.
- **Flow:**
  1. `analyze`.
  2. `summary --tour` gives the input bundle, in parts with a token budget, with line-numbered excerpts.
  3. Pass 1 explains the steps in tour order, each seeing the summaries of earlier steps.
  4. Pass 2 writes the overall intent, chapters, flags, glossary and recap.
  5. The agent writes `enrichment.json`.
  6. `render --enrich` validates and renders it.
- **Grounding rules:**
  - The file is bound to one commit and tour hash, and unknown ids are dropped.
  - Behavior statements and flags must cite lines inside their step's excerpt.
  - Intent without evidence shows as a guess.
  - Chapters must keep the deterministic order.
  - Fields have length limits, and a report lists everything dropped.
- **Viewer:**
  - The tour gets AI text, citation highlights, flags, chapters and collapsed steps. "Facts from the graph" stays visible, and AI text is labelled.
  - The map gets one-liners, ⚠ badges and a Chapters toggle.
- **Slices:** M4a covers tour insights and the skill. M4b covers the map and an evaluation set (factual accuracy, coverage, and an understanding quiz).
- Other places in the plan were updated to match: §3, the §4 diagram, the §6 technology table, the M4 milestone row and future steps.

### 2026-12-18 22:33
`viewer: tour Previous/Next as fixed round arrow buttons at the side edges`
- Previous and Next are now round ← → buttons, fixed at the left and right edges of the window and centered vertically. Next is green. The sticky footer is gone.
- The buttons never move between steps or while scrolling, so the reader can skip several steps by clicking in one spot. At the first and last step a button is dimmed and disabled, but stays in place.
- The content is padded so the buttons never cover it: beside the 1040 px column on wide screens, 84 px padding up to 1220 px, and 40 px buttons with 52 px padding at 640 px and below. The keyboard hint moved next to the progress bar.
- Checked in headless Chromium at 1440, 1000 and 390 px wide: the Next button's position is the same across 12 clicks, including after scrolling. The content never sits under a button, nothing overflows horizontally, and there are no page errors. `docs/example/wadid-b050bbc.html` was re-rendered.

### 2026-12-18 22:27
`feat: guided tour (step-by-step walkthrough in dependency order)`
- **Tour builder** (`src/tour.ts`, D14), stored in `graph.json` as `tour`. `render` builds it for older graphs that lack one.
  - **Steps:** one per changed function or class. Methods of a new class stay with the class. A file's changes outside any symbol (imports, constants, macros) form a "top-level" step, unless they are only blank lines. Files without symbols, tests and docs get one step per file. Generated and vendored files share one group step.
  - **Merges:** a C/C++ declaration joins its definition (same file stem, same qualified name), and overloads join each other. A function deleted in one file and added under the same name in another becomes one "Move" step, showing before and after. Consecutive tiny changes (up to 4 lines, up to 6 per step) in one file share a step. Classes never do, so a type always gets its own step before its uses.
  - **Order:** a depth-first walk that emits each step after its dependencies. Calls come first, then a file's top-level step before its symbols, then imports between files. Cycles are cut where the walk meets them. Definition and build files (YAML, JSON, proto, CMake…) come first, then code, tests and docs.
  - **Text** (deterministic): the main point (for example "Add function `x()`" or "Move function `x()` to `y.ts`") and a purpose sentence with where the code is and which later steps use it (exact calls only). Then bullets: calls added or dropped, new, existing or lost callers (name-only matches are marked "matched by name", and callers on both sides count as kept), imports, folded members, and the leading comment or docstring of the added code. The overview quotes the PR description or commit body, cleaned of templates and trailers. The recap lists every step.
- **Excerpts** (`src/excerpt.ts`, shared with the viewer): a step's own changed lines (head range for `+`, base range for `-`) minus ranges that other steps cover, with 3 lines of context. Symbol ranges grow upward over leading comments and `template <…>` lines. Line counts fall back to the graph when the embedded diff was cut short.
- **Tour page** (`src/viewer/tour.ts`, D15): a green **Start Guided Tour** button at the right of the header title opens `#tour` of the same HTML file in a new tab. `src/viewer/index.ts` picks the page by hash, so the tour never loads the map code.
  - Each step shows a status pill, path and line counts, then the main point and purpose, then "What it does", then the code: diff blocks with line numbers and a "View on GitHub" link, capped at 80 lines with a "Show all" button.
  - Moving between steps: ← and → (also Home and End), Previous and Next buttons in a sticky footer, and "step N" text as links. The step is kept in the URL (`#tour/N`), and the page has a progress bar and the shared theme switch. AI text from `ai` replaces the deterministic text when present.
- **PR descriptions** are now fetched (`pr.body`) and kept in `meta.message` after the title, like a commit body.
- **Fix** (`src/lang/symbols.ts`): C++ functions that return a reference (`Tensor& foo()`) were not found as symbols, because tree-sitter-cpp gives `reference_declarator` no `declarator` field. On pytorch PR #180455 this recovers `_int_mm_dtype_out_cpu` (85 lines, previously unattributed), and the PR's call edges go from +11 to +24.
- **Results:** pytorch PR #180455 gives 13 steps: overview → `native_functions.yaml` → `_mkldnn_matmul_i8i8_dtype_with_primitive()` → `mkldnn_matmul_i8i8_dtype()` (declaration plus 2 definitions) → `_int_mm_dtype_out_cpu()` → `_int_mm_dtype_cpu()` → `decompose_int_mm_dtype()` → `common_meta_int_mm()` → `meta__int_mm()` → `meta__int_mm_dtype()` → 2 test files → recap. This repo's M2 commit (+2,785 −284 lines, 22 files) gives 107 steps, including the `packGraph()` move.
- **docs/example/wadid-b050bbc.html** was re-rendered with the tour and the PR description (5.5 MB).
- **Tests:** 39 pass (7 new in `test/tour.test.ts`, 1 new C++ symbol test). They cover step order, declaration and definition merging, new classes keeping their methods, step-number links, comment and description extraction, excerpts with skipped ranges, blank-only leftovers, graphs without hunks, moves and tiny-step grouping. Typecheck is clean, and the binary builds and renders the button.
  - Checked in headless Chromium: the button opens a new tab, arrows, step links, deep links, End/disabled Next, dark mode and 390 px width (no overflow) all work, and there are no page errors. An M1-era `graph.json` with no symbols or hunks also renders a tour.
- **Known limits:**
  - The text states facts, not intent (that is M4).
  - Big changes make long tours (107 steps for 2.8k lines).
  - Order between unrelated steps falls back to path order.
  - Steps don't yet highlight their nodes on the map.

### 2026-12-17 22:23
`feat: M2 dependency edges + M3 function level (tested on pytorch/pytorch#180455)`
- **Blobs** (`src/git.ts`, D9): there are no worktrees. The source blobs of both sides (and `go.mod` / `tsconfig.json`) are batch-fetched by object id into the blobless cache (`fetch --stdin`, after `rev-list --missing=print` finds what's missing), then read with `cat-file --batch`.
- **Imports** (`src/lang/scan.ts`, `src/lang/resolve.ts`, D11): lexical scanners for Python, TS/JS, Go and C/C++, cached per blob in the repo cache. Resolution covers Python package roots (including `src/` layouts), relative imports and submodule-vs-name, TS relative paths (`.js`→`.ts`, `index`), tsconfig `paths`/`baseUrl`, Go modules (an edge to the package directory), and C/C++ includes (next to the includer, then by suffix, closest first; bare system names stay external). C/C++ was added to the first wave (D10) because the test PR is mostly C++.
- **Edges** (`src/deps.ts`): file-level import edges for both sides, with base paths mapped through renames, then diffed into added/removed/unchanged.
- **Symbols and calls** (`src/lang/symbols.ts`, M3): web-tree-sitter with embedded WASM grammars (Python, TS, TSX, JS, Go, C++). It extracts classes, functions and methods with line ranges, C++ namespaces, overloads (`foo~2`), out-of-line methods and header prototypes, plus the calls inside each function. Only changed files and up to 400 direct neighbors get full parses.
  - Symbol status and churn come from the exact added/deleted line numbers of the `-U3` diff (`src/diff.ts`).
  - Calls are resolved by name (D4) through self/this, same-file definitions, explicit imports, imported files, Go package siblings and C/C++ header→source pairs. A single match through an explicit route is `resolved`, others are `inferred`, and more than 3 candidates are dropped. Only calls touching a changed file are kept, then diffed like imports.
- **Git-only fallback** (D13): when the API fails, commits resolve by full SHA, and PRs via `refs/pull/N/head` plus a merge base found by deepening a `tree:0` side clone. Here it found the same merge base as the API (`c39d649`).
- **graph.json**: `symbol` nodes (`symbolKind`, `lines`, `baseLines`), edges with `confidence`, `hunks` per changed file (capped at 800 lines per file, 30k total), and edge/call/language stats. The page packs edges as integer quads (`src/pack.ts`), which brings 48k edges from about 7 MB down to 0.8 MB.
- **Viewer**:
  - A Function level. Arrows are re-aggregated to the deepest visible node (or its "+N more"), drawn green when added, red dashed when removed, gray when unchanged. Calls are dotted and only drawn once a side is open to functions; inferred calls are faded.
  - The default view is now changed nodes plus direct neighbors (capped at 12 per box), and clicking a file or function reveals its own neighbors.
  - Layout per box (D12): `layered` left to right where children are linked, `rectpacking` elsewhere.
  - Side panel: a "Dependency changes" list (click to reveal and select the arrow), the selected node's imports/calls, an edge inspector, and an "Open diff" drawer showing the hunks that overlap a file or function. Selecting a node fades unrelated arrows. There is also a Dependencies toggle, key `4`, and imports/calls figures in the header.
- **Results on pytorch PR #180455**: 10,423 source files scanned, 48,584 import edges (the PR adds or removes none), 132 files parsed, and 2,945 call edges touching the change (+11 −1). The 11 changed symbols match the PR, for example `_int_mm_dtype_cpu` and `mkldnn_matmul_i8i8_dtype` (added), `meta__int_mm` (modified), and the refactor `meta__int_mm → _check` (removed) → `common_meta_int_mm` (added).
  - Timing: a cold cache takes 37.6 s with 58 MB of disk (18 s is the one-time blob fetch), and a warm run of the binary takes 15 s.
  - The page grows from 3.9 to 5.4 MB: 2.0 MB viewer, 1.5 MB paths, 0.8 MB edges, 0.7 MB symbols.
- **docs/example/wadid-b050bbc.html** was re-rendered with M2/M3 and replaces the M1 page. The GitHub API is blocked for pytorch in this sandbox, so the git-only fallback resolved it, and the PR title and author were copied into `graph.json` from the previous run's metadata.
- **Tests**: 31 pass (16 new). They cover the scanners, the resolvers for each language, symbol extraction for each language, the diff parser and cap, an end-to-end `analyzeDeps` on a local repo (added import, rename kept unchanged, symbol statuses, resolved added and removed calls), and the pack round trip. Typecheck is clean.
  - The standalone binary (121 MB, WASM embedded) was verified on the PR. A clean `npm ci` works: the grammars' native peer dependencies are optional and they ship linux-x64 prebuilds.
  - The viewer was checked in headless Chromium at all four levels, plus the diff drawer, edge selection, dark mode and 390 px width (no overflow, no page errors). A TS sanity run on this repo's M1 commit resolved 25 imports and 97 calls, all as `resolved`.
- Known limits: calls on objects (`x.foo()`) are name guesses. Without the API, a PR's title is its head commit's subject. Python `import a.b` doesn't add edges to `a/__init__.py`. Generated C++ headers that aren't in the repo stay external.

### 2026-12-17 20:40
`chore: push the viewer restyle and the pytorch example report to GitHub`
- Committed and pushed to `main`. GitHub Pages republishes `docs/`, so the docs index now lists `example/wadid-b050bbc.html`.

### 2026-12-17 20:39
`docs: add the real pytorch PR #180455 report to docs/example/`
- Re-rendered `wadid-b050bbc.html` from `wadid-pytorch-pr180455/graph.json` with the restyled viewer, and moved it to `docs/example/wadid-b050bbc.html` (3.9 MB). It sits next to the mock-up, and GitHub Pages lists it on the docs index.
- `graph.json` stays in the git-ignored `wadid-pytorch-pr180455/`. The page opens in headless Chromium with no errors.

### 2026-12-17 20:34
`viewer: restyle the report to match docs/example/wadid-example.html`
- **Look:** the example's `light-dark()` tokens, Red Hat Display/Text fonts (Google Fonts, falling back to `system-ui` offline) and magenta accent. Cytoscape can't read `light-dark()`, so `css()` resolves tokens through a hidden probe element, and Auto/Light/Dark switching still works.
- **Header:** a navy band. Its top row has the repo and PR/commit links and the theme switch. Below it are the title as a large heading, head vs parent/merge-base SHAs and the author, then figures (lines added and deleted, files changed of total, and added/modified/deleted file counts). The brand stays off, as decided at 20:19.
- **Control bar:** a System/Module/File segmented control that shows the current level until boxes are opened by hand, and pill toggles that now mean "show" (Full codebase, Tests, Docs, Generated & vendor) instead of "hide". The status key sits on the right. Keys 1–3 switch level and `f` fits.
- **Map:** dotted background, with the breadcrumb (rooted at the repo name) and the −/Fit/+ zoom buttons floating over it. Fits keep clear of both.
- **Boxes:** status fill and border, with unchanged boxes dashed, renamed dotted, and open boxes translucent. The selection is outlined in the accent color.
- **Side panel:** example-style cards. "Repository" or "Selected …" shows a path, a status pill, line counts, an AI summary when present, "Most changed inside" churn-bar rows, and Expand/Collapse, diff and browse buttons. "Changed files" uses the same churn-bar rows, aligned with CSS subgrid.
- Checked in headless Chromium on pytorch PR #180455 and commit `feb79813c1`: light, dark, forced dark, File level, panel row clicks, the full-codebase toggle and 390 px width (no horizontal overflow). No page errors, typecheck clean, and the 15 tests pass.

### 2026-12-17 20:26
`docs: restyle docs/index.html to match the example report`
- Uses the same tokens (`light-dark()` palette, magenta accent), Red Hat Display/Text fonts and navy band header as `docs/example/wadid-example.html`. The header has the "wadid / What did you do??" brand, a repo link, and figures for page count, folder count and total size.
- Each folder is a rounded panel card on the dotted background, with accent-dot rows that show a hover rail. Forced `data-theme` light/dark still works.
- Checked in headless Chromium in light, dark and at 390 px width. The list loads from the GitHub API with no layout overflow.

### 2026-12-17 20:26
`docs: link the GitHub Pages site from the README`
- The README now links to https://gilhwang.github.io/wadid/ near the top.

### 2026-12-17 20:24
`docs: publish docs/ with GitHub Pages and add an index of HTML pages`
- GitHub Pages serves `main` → `/docs` at https://gilhwang.github.io/wadid/. `docs/.nojekyll` makes Pages serve the files as they are, with no Jekyll processing.
- `docs/index.html` lists every `.html` file under `docs/`, grouped by subdirectory and with file sizes. It reads the repo tree from the GitHub API when the page loads, so new pages show up after a push without editing the index. If the API is unreachable, it links to `docs/` on GitHub instead. It supports light and dark mode.

### 2026-12-17 20:21
`chore: push M0/M1 implementation and the example mock-up to GitHub`
- Committed and pushed to `main` on `gilhwang/wadid`. `ci.yml` runs on this push. The release workflow waits for a `v*` tag.

### 2026-12-17 20:19
`viewer: larger type, title + author header, light/dark switch, drop brand`
- Larger type everywhere. The page base goes from 13 to 15 px and graph labels from 12 to 14 px, with boxes resized to match.
- Automatic fits no longer zoom out below 1.0, so labels always open at full size. When the map is bigger than the screen, it opens at its top-left corner. The **Fit** button still zooms all the way out for the overview.
- The header leads with the commit or PR title at 20 px, with the contributor beside it in smaller type (a GitHub profile link, plus the git author name for commits). The repo and PR/commit link moved to a small line below. The "wadid what did you do??" brand was removed.
- `graph.json` meta gains an optional `author` (`name`, `login`), taken from the GitHub API (`pr.user`, or the commit's `author`).
- A theme switch (Auto / Light / Dark) is remembered per browser in `localStorage`. Forced themes use `:root[data-theme]` and override the OS setting in both directions. Graph colors and mix bars are re-rendered when the theme changes.
- Checked in headless Chromium: light, forced dark, and dark OS with forced light. The theme persists across a reload, there are no page errors, and the 15 tests pass.

### 2026-12-17 20:10
`feat: M0 skeleton + M1 file-level change map (tested on pytorch/pytorch#180455)`
- **CLI** (`src/cli.ts`): `wadid <input>`, `wadid analyze`, `wadid render`. It accepts commit URLs, `owner/repo@sha`, PR URLs and `owner/repo#N`. PRs are diffed as merge base..head, like GitHub's "Files changed" tab (D6).
- **Fetch** (`src/git.ts`): a bare blobless cache per repo (`~/.cache/wadid/github.com/<owner>/<repo>.git`). The two commits are fetched shallowly by SHA into `refs/wadid/<sha>`, and blobs are fetched lazily by `git diff --numstat`. Metadata and merge bases come from the GitHub REST API, using `GITHUB_TOKEN`, `GH_TOKEN` or `gh auth token`. The git token goes in through `GIT_CONFIG_*` env vars, scoped to github.com.
  - Bug found and fixed: checking for a commit with `cat-file -e` made git lazy-fetch the full pytorch history (398 MB). The cache now checks its own refs instead. A cold run on the pytorch PR is now **0.96 s and 1.1 MB**, and a warm run is 0.25 s.
- **Graph** (`src/graph.ts`, `src/paths.ts`, `src/tags.ts`): system (top-level dirs plus `sys:.` for root files) → module → file over the whole tree. It records status (renames carry `renamedFrom`, deleted files come from the base side), churn and an added/modified/deleted mix rolled up to containers, GitHub diff anchors, and path-based noise tags (test, generated, vendor, docs).
- **Viewer** (`src/viewer/`): Cytoscape.js draws the boxes and ELK `rectpacking` computes the nested geometry. Boxes are plain nodes with explicit sizes, not Cytoscape compounds, so ELK's padding and header space are honored exactly (D8). Features:
  - Click to expand, with single-path chains auto-expanding (for example `aten` opens straight down to `aten/src/ATen/native`).
  - Double-click to collapse, plus a breadcrumb and System/Module/File level buttons.
  - "+N more" placeholders that page in 40 at a time, and a full-codebase toggle.
  - Hide generated/vendor (on by default), tests and docs. Container stats are recomputed under the active filters.
  - Hover tooltips, a side panel with "View diff on GitHub" and browse links, a changed-files list that reveals a file in the map, and light and dark themes.
- **Output**: one self-contained HTML file plus compact `graph.json`. The HTML stores unchanged files as bare paths, which the viewer rebuilds, cutting the pytorch page from 9.5 MB to 3.9 MB. About 2 MB of that is the viewer bundle, mostly ELK.
- **Build/release**: Bun comes in as an npm dev dependency. `npm run build` produces a standalone 113 MB `dist/wadid` (linux-x64), which was verified on the PR. There are also `ci.yml` (typecheck, tests, build) and `release.yml` (on `v*` tags, publishes `wadid-linux-x64` plus a sha256), as well as `install.sh` and a README.
- **Tests**: 15 unit tests pass, covering input parsing, graph roll-ups, statuses and tags, diff parsing against a real local repo (renames, binary files, deletes, the empty-tree root commit), and HTML packing and `</script>` escaping. The viewer was checked in headless Chromium on pytorch PR #180455 (8 files, +297 −3, matching GitHub), pytorch `feb79813c1` (6 added + 10 modified) and this repo's rename and root commits. Levels, expand/collapse, paging, filters, reveal-from-list and dark mode were all exercised, with no page errors.
- Known limits for M1: there are no edges yet, so the default view is changed nodes only. `.gitattributes` generated/vendored rules are left to M5. A renamed directory shows only at its new location.

### 2026-12-17 20:08
`docs: add example HTML report mock-up (docs/example/wadid-example.html)`
- A self-contained mock-up of the final Change Map, with made-up sample data (an `acme/shopfront` commit that adds payment retries and idempotency keys).
- It shows nested boxes for system → module → file → function, colored by added/modified/deleted and sized by churn, with a mix strip on containers. Dependency arrows are green when added and dashed red when removed. Inferred call edges are dotted.
- Includes: click to expand and collapse, a breadcrumb to zoom back out, the default view of changed parts plus direct neighbors with "+N more" placeholders, toggles (full codebase, AI grouping, tests, generated/vendor), pan and zoom, hover tooltips, an AI summary in the side panel, a dependency-change list, "worth a look" flags, and a diff drawer for functions.
- Hand-written SVG layout stands in for Cytoscape.js + ELK in this mock-up.

### 2026-12-17 19:50
`docs: publish CLAUDE.md working rules to the repo`
- `CLAUDE.md` (at the repo root, with links to `docs/`) is now tracked and pushed.

### 2026-12-17 19:48
`chore: move plan and progress report into docs/`
- `PLAN_wadid.md` and `PROGRESS_REPORT_wadid.md` now live in `docs/`. `CLAUDE.md` stays at the repo root, where Claude Code loads it automatically, and its links now point to `docs/`.

### 2026-12-17 19:47
`chore: init git repo and publish plan + progress report to GitHub`
- Created the public repo `gilhwang/wadid` and pushed `PLAN_wadid.md` and `PROGRESS_REPORT_wadid.md` to `main`.

### 2026-12-17 19:46
`docs: add CLAUDE.md with working rules`
- Rules: answer concisely with the conclusion first, stay objective and push back on wrong ideas, and log every piece of progress in this report.

### 2026-12-17 19:45
`docs: add PROGRESS_REPORT_wadid.md to track progress`
- Added a milestone status table and a dated progress log.

### 2026-12-17 19:41
`plan: decide viewer, call-graph accuracy and distribution (D3–D5)`
- D3: the viewer uses nested boxes with arrows (Cytoscape.js + ELK, incremental layout).
- D4: function-level call edges are heuristic, from tree-sitter name resolution. Ambiguous matches are marked "inferred" and drawn lighter.
- D5: ships as a standalone binary via `bun build --compile`, Linux x64 only for now. The binary build moves into M0. macOS/Windows and precise SCIP/LSP indexing are added to future steps.
- No open questions remain.

### 2026-12-17 19:36
`plan: decide system level and default view (D1–D2)`
- D1: the System level is built from top-level directories. AI component grouping is an optional toggle only.
- D2: the default view is changed parts plus their direct (1-hop) neighbors, using both the before and after graphs. Everything else sits behind "+N more" placeholders and expands on demand.
- M1 shows changed nodes only. The neighbors view becomes the default in M2, once edges exist.

### 2026-12-17 19:32
`plan: create PLAN_wadid.md with high-level design for the Change Map`
- Defined the problem and the scope of step 1: a "Where did it touch?" change map with semantic zoom from system to module to file to function.
- Architecture: a deterministic CLI pipeline (fetch → diff → parse → build graph → diff graphs) produces `graph.json`. An optional AI layer adds grouping, labels and surprise flags, and may only reference existing nodes. The output is a self-contained HTML viewer.
- Two run modes: as an agent skill (`SKILL.md`), or as a standalone CLI with an optional Claude API call.
- Milestones M0–M5, a scaling strategy, and future steps.
