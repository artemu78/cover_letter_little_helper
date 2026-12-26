import { build } from "esbuild";
import { copyFile } from "node:fs/promises";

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

await build({
  entryPoints: ["packages/extension/panel.tsx", "packages/extension/worker.ts"],
  outdir: "dist/extension",
  format: "esm",
  bundle: true,
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
});
await copyFile("node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs", "dist/extension/pdf.worker.mjs");
await copyFile("node_modules/pdfjs-dist/LICENSE", "dist/extension/pdfjs-LICENSE");
for (const file of ["manifest.json", "panel.html", "panel.css"]) {
  await copyFile("packages/extension/" + file, "dist/extension/" + file);
}
