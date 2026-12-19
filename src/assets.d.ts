// `import x from "./file.wasm" with { type: "file" }` gives a path (embedded by `bun build --compile`).
declare module "*.wasm" {
  const path: string;
  export default path;
}

// `import x from "./file.md" with { type: "text" }` gives the file's text (embedded at build time).
declare module "*.md" {
  const text: string;
  export default text;
}
