# PROGRESS REPORT: wadid

Plan: [PLAN_wadid.md](PLAN_wadid.md)

## Current status

**Phase:** Planning is complete. Implementation (M0) has not started.

| Milestone | Status |
|---|---|
| Planning | ✅ Done |
| M0: Skeleton + Linux binary pipeline | ⬜ Not started |
| M1: File-level change map | ⬜ Not started |
| M2: Dependency edges | ⬜ Not started |
| M3: Function level | ⬜ Not started |
| M4: AI skill | ⬜ Not started |
| M5: Hardening | ⬜ Not started |

**Next up:** M0. Scaffold the TypeScript/Bun CLI, resolve commit input, set up the cached partial clone with parent/commit worktrees, and build the Linux binary.

## Progress log

Newest first. Times are local (EST).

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
