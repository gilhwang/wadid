// Stage 7: a single self-contained HTML file with the viewer bundle and graph.json inlined.

// Built by `bun run build:viewer`; embedded into the binary by `bun build --compile`.
import viewerJs from "../dist/viewer.js" with { type: "text" };
import viewerCss from "./viewer/style.css" with { type: "text" };
import type { Graph } from "./types.ts";

const BODY = `
<div id="app">
  <header>
    <div id="title"></div>
    <div id="stats"></div>
    <div class="seg" role="group" aria-label="Theme">
      <button data-theme-choice="auto" title="Follow the system theme">Auto</button><button data-theme-choice="light">Light</button><button data-theme-choice="dark">Dark</button>
    </div>
  </header>
  <div id="toolbar">
    <nav id="crumbs" aria-label="Breadcrumb"></nav>
    <div class="group"><span class="lbl">Zoom</span>
      <button data-level="system">System</button><button data-level="module">Module</button><button data-level="file">File</button>
      <button id="fit" title="Fit to screen">Fit</button>
    </div>
    <div class="group">
      <label><input type="checkbox" id="full"> Full codebase</label>
    </div>
    <div class="group"><span class="lbl">Hide</span>
      <label><input type="checkbox" data-hide="generated,vendor"> generated/vendor</label>
      <label><input type="checkbox" data-hide="test"> tests</label>
      <label><input type="checkbox" data-hide="docs"> docs</label>
    </div>
  </div>
  <main id="cy"></main>
  <aside>
    <h2>Selection</h2>
    <div id="detail"></div>
    <h2>Legend</h2>
    <div class="legend">
      <span><i class="dot st-added"></i>added</span><span><i class="dot st-modified"></i>modified</span>
      <span><i class="dot st-renamed"></i>renamed</span><span><i class="dot st-deleted"></i>deleted</span>
      <span><i class="dot st-unchanged"></i>unchanged</span>
    </div>
    <div class="muted note">Size = lines changed (log scale). Bar = added/modified/deleted mix.</div>
    <h2 id="changed-title">Changed files</h2>
    <ul id="changed"></ul>
  </aside>
</div>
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
<style>${viewerCss}</style>
</head>
<body>${BODY}
<script id="wadid-graph" type="application/json">${json}</script>
<script>${js}</script>
</body>
</html>
`;
}
