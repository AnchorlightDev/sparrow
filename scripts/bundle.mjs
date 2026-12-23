// Compile server entry points for the Docker images: node scripts/bundle.mjs <out> <entry...>
// Sparrow's own packages are compiled in. Everything from npm stays in
// node_modules, where security scanners can still see it.
import { createRequire } from "node:module";
// esbuild comes with tsx, so borrow that copy.
const tsx = createRequire(new URL("../packages/db/package.json", import.meta.url)).resolve("tsx/package.json");
const { build } = createRequire(tsx)("esbuild");
const [outdir, ...entries] = process.argv.slice(2);
await build({
  entryPoints: Object.fromEntries(entries.map((e) => [e.split("/").pop().replace(/\.ts$/, ""), e])),
  outdir, outExtension: { ".js": ".mjs" }, bundle: true, platform: "node", format: "esm", target: "node22", sourcemap: true,
  plugins: [{ name: "npm-stays-outside", setup: (b) => { b.onResolve({ filter: /^[^./]/ }, (a) => (a.kind === "entry-point" || a.path.startsWith("@sparrow/") ? null : { path: a.path, external: true })); } }]
});
