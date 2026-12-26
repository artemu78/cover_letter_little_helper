import { build } from "esbuild";
import { copyFile, readFile, writeFile } from "node:fs/promises";

function sentryEndpoint(dsn: string) {
  if (!dsn) return "";
  const match = /^https:\/\/([a-f0-9]{32})@(o\d+\.ingest(?:\.(?:us|de))?\.sentry\.io)\/(\d+)$/.exec(dsn);
  if (!match) throw new Error("Expected a public Sentry DSN for a hosted project");
  const [, publicKey, host, project] = match;
  return `https://${host}/api/${project}/envelope/?sentry_version=7&sentry_key=${publicKey}`;
}

export async function buildExtension(outdir: string, dsn = "") {
  const endpoint = sentryEndpoint(dsn);
  await build({
    entryPoints: ["packages/extension/panel.tsx", "packages/extension/worker.ts"],
    outdir,
    format: "esm",
    bundle: true,
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"', SENTRY_ENDPOINT: JSON.stringify(endpoint) },
  });
  await copyFile("node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs", outdir + "/pdf.worker.mjs");
  await copyFile("node_modules/pdfjs-dist/LICENSE", outdir + "/pdfjs-LICENSE");
  for (const file of ["panel.html", "panel.css"]) {
    await copyFile("packages/extension/" + file, outdir + "/" + file);
  }
  const manifest = JSON.parse(await readFile("packages/extension/manifest.json", "utf8"));
  if (endpoint) {
    const { origin } = new URL(endpoint);
    manifest.host_permissions.push(origin + "/*");
    manifest.content_security_policy.extension_pages += " " + origin;
  }
  await writeFile(outdir + "/manifest.json", JSON.stringify(manifest, null, 2));
}
