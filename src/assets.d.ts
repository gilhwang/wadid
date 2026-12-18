// `import x from "./file.wasm" with { type: "file" }` gives a path (embedded by `bun build --compile`).
declare module "*.wasm" {
  const path: string;
  export default path;
}
