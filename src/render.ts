// Stage 7: a single self-contained HTML file with the viewer bundle and graph.json inlined.

// Built by `bun run build:viewer`; embedded into the binary by `bun build --compile`.
import viewerJs from "../dist/viewer.js" with { type: "text" };
import viewerCss from "./viewer/style.css" with { type: "text" };
import type { Graph } from "./types.ts";

const BODY = `
<header class="band">
  <div class="top">
    <span id="ref"></span>
    <div class="seg" role="group" aria-label="Theme">
      <button data-theme-choice="auto" title="Follow the system theme">Auto</button><button data-theme-choice="light">Light</button><button data-theme-choice="dark">Dark</button>
    </div>
  </div>
  <h1 id="title"></h1>
  <div class="meta" id="meta"></div>
  <div class="figs" id="figs"></div>
</header>
<nav class="bar" aria-label="Map controls">
  <div class="seg" role="group" aria-label="Zoom level">
    <button data-level="system">System</button><button data-level="module">Module</button><button data-level="file">File</button>
  </div>
  <label class="tg"><input type="checkbox" id="full"><span>Full codebase</span></label>
  <label class="tg"><input type="checkbox" data-show="test"><span>Tests</span></label>
  <label class="tg"><input type="checkbox" data-show="docs"><span>Docs</span></label>
  <label class="tg"><input type="checkbox" data-show="generated,vendor"><span>Generated &amp; vendor</span></label>
  <span class="key"><span><i class="kA"></i>Added</span><span><i class="kM"></i>Modified</span><span><i class="kR"></i>Renamed</span><span><i class="kD"></i>Deleted</span><span><i class="kU"></i>Unchanged</span></span>
</nav>
<main>
  <section id="wrap" aria-label="Change map">
    <div id="cy"></div>
    <nav class="crumbs" id="crumbs" aria-label="Breadcrumb"></nav>
    <div class="zm"><button id="zo" aria-label="Zoom out">−</button><button id="fit">Fit</button><button id="zi" aria-label="Zoom in">+</button></div>
    <p class="hint"><span>Box size = lines changed. Click to expand, double-click to collapse. Drag to pan, scroll to zoom.</span></p>
  </section>
  <aside>
    <section class="card" id="sel"></section>
    <section class="card"><h2 id="changed-title">Changed files</h2><div id="changed"></div></section>
  </aside>
</main>
<div id="tip" hidden></div>`;

// Unchanged files make up almost all of a big repo, and each one is fully determined by its path
// (see unchangedFileNode), so the page carries them as bare paths and the viewer rebuilds them.
export interface PackedGraph extends Graph {
  unchangedFiles: string[];
}

export function packGraph(graph: Graph): PackedGraph {
  const plain = (n: Graph["nodes"][number]) => n.kind === "file" && n.status === "unchanged" && !n.ai;
  return {
    ...graph,
    nodes: graph.nodes.filter((n) => !plain(n)),
    unchangedFiles: graph.nodes.filter(plain).map((n) => n.path),
  };
}

export function renderHtml(graph: Graph): string {
  // Keep the inlined JSON and JS from closing the <script> element early.
  const json = JSON.stringify(packGraph(graph)).replace(/</g, "\\u003c");
  const js = viewerJs.replace(/<\/script/gi, "<\\/script");
  const title = `wadid · ${graph.meta.repo} ${graph.meta.commit.slice(0, 10)}`.replace(/[<&]/g, "");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="wadid ${graph.meta.wadidVersion}">
<title>${title}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Red+Hat+Display:wght@700;800&family=Red+Hat+Text:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>${viewerCss}</style>
</head>
<body>${BODY}
<script id="wadid-graph" type="application/json">${json}</script>
<script>${js}</script>
</body>
</html>
`;
}
