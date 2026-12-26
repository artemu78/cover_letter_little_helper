import { build } from "esbuild";
import { copyFile } from "node:fs/promises";
import { buildExtension } from "./extension.ts";

await build({
  entryPoints: ["packages/backend/handler.ts", "packages/backend/cloud.ts"],
  outdir: "dist/backend",
  outExtension: { ".js": ".cjs" },
  define: { "import.meta.dirname": "__dirname" },
  bundle: true,
  platform: "node",
  target: "node22",
});

for (const prompt of ["cv.md", "interview.md", "letter.md", "learning.md"]) {
  await copyFile("packages/backend/" + prompt, "dist/backend/" + prompt);
}

await build({
  entryPoints: ["packages/backend/owner.ts"],
  outfile: "dist/owner/owner.mjs",
  format: "esm",
  // The bundled AWS SDK still loads Node built-ins through CommonJS.
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  bundle: true,
  platform: "node",
  target: "node22",
});

if (process.argv.includes("--test")) {
  await buildExtension("dist/test-extension");
} else {
  await buildExtension("dist/extension", process.env.SENTRY_DSN);
}
