// One HTML file, two pages: the change map, and the guided tour at #tour (opened in its own tab
// by the "Start Guided Tour" button). Bun bundles both into one script and runs only the one asked for.

if (/^#tour\b/.test(location.hash)) import("./tour.ts");
else import("./main.ts");
