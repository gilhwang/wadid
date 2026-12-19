// Stage 7: a single self-contained HTML file with the viewer bundle and graph.json inlined.

// Built by `bun run build:viewer`; embedded into the binary by `bun build --compile`.
import viewerJs from "../dist/viewer.js" with { type: "text" };
import viewerCss from "./viewer/style.css" with { type: "text" };
import { packGraph } from "./pack.ts";
import { buildTour } from "./tour.ts";
import type { Graph } from "./types.ts";

const BODY = `
<header class="band">
  <div class="top">
    <span id="ref"></span>
    <div class="seg" role="group" aria-label="Theme">
      <button data-theme-choice="auto" title="Follow the system theme">Auto</button><button data-theme-choice="light">Light</button><button data-theme-choice="dark">Dark</button>
    </div>
  </div>
  <div class="titlerow">
    <h1 id="title"></h1>
    <a class="tourbtn" id="tourbtn" href="#tour" target="_blank" rel="noopener">Start Guided Tour</a>
  </div>
  <div class="meta" id="meta"></div>
  <p class="intent" id="intent" hidden></p>
  <div class="figs" id="figs"></div>
</header>
<nav class="bar" aria-label="Map controls">
  <div class="seg" role="group" aria-label="Zoom level">
    <button data-level="system">System</button><button data-level="module">Module</button><button data-level="file">File</button><button data-level="function">Function</button>
  </div>
  <label class="tg"><input type="checkbox" id="deps" checked><span>Dependencies</span></label>
  <label class="tg"><input type="checkbox" id="full"><span>Full codebase</span></label>
  <label class="tg"><input type="checkbox" data-show="test"><span>Tests</span></label>
  <label class="tg"><input type="checkbox" data-show="docs"><span>Docs</span></label>
  <label class="tg"><input type="checkbox" data-show="generated,vendor"><span>Generated &amp; vendor</span></label>
  <span class="key"><span><i class="kA"></i>Added</span><span><i class="kM"></i>Modified</span><span><i class="kR"></i>Renamed</span><span><i class="kD"></i>Deleted</span><span><i class="kU"></i>Unchanged</span><span class="ke"><svg viewBox="0 0 26 10" aria-hidden="true"><path class="eA" d="M1 5h19"/><path class="hA" d="M19 1l6 4-6 4z"/></svg>Added dep</span><span class="ke"><svg viewBox="0 0 26 10" aria-hidden="true"><path class="eD" d="M1 5h19"/><path class="hD" d="M19 1l6 4-6 4z"/></svg>Removed dep</span><span class="ke"><svg viewBox="0 0 26 10" aria-hidden="true"><path class="eC" d="M1 5h19"/><path class="hU" d="M19 1l6 4-6 4z"/></svg>Call</span></span>
</nav>
<main>
  <section id="wrap" aria-label="Change map">
    <div id="cy"></div>
    <nav class="crumbs" id="crumbs" aria-label="Breadcrumb"></nav>
    <div class="zm"><button id="zo" aria-label="Zoom out">−</button><button id="fit">Fit</button><button id="zi" aria-label="Zoom in">+</button></div>
    <p class="hint"><span>Box size = lines changed. Arrows = dependencies (imports, and calls at function level). Click to expand, double-click to collapse.</span></p>
  </section>
  <aside>
    <section class="card" id="sel"></section>
    <section class="card" id="diff" hidden></section>
    <section class="card" id="depchanges" hidden></section>
    <section class="card"><h2 id="changed-title">Changed files</h2><div id="changed"></div></section>
  </aside>
</main>
<div id="tip" hidden></div>`;

export { packGraph } from "./pack.ts";

export function renderHtml(graph: Graph): string {
  // graph.json files written before the tour existed get one built here.
  if (!graph.tour) graph = { ...graph, tour: buildTour(graph) };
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
