#!/usr/bin/env node
/**
 * Bundles each ui/<name>.tsx entry into one self-contained HTML file in
 * src/widgets/, which the Worker imports as text and serves as a ui://
 * resource. There is no dev server at run time: the deployed HTML is the one
 * Wrangler bundled.
 *
 * React is bundled into each widget so the host needs no network access and
 * the resource's CSP can stay closed.
 */
import { build } from "esbuild";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

const root = import.meta.dirname;
const outDir = path.join(root, "..", "src", "widgets");

/** The entries that are widgets; shared.tsx is a library, not a screen. */
const ENTRIES = [
  "kpi-card",
  "sales-chart",
  "orders-table",
  "records-table",
  "order-form",
  "task-status",
  "plan-card",
];

const CSS = `
  html, body { margin: 0; padding: 0; background: transparent; }
  body { color-scheme: light dark; }
  * { box-sizing: border-box; }
  button:disabled { opacity: 0.55; cursor: default; }
`;

function shell(name, script) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${name}</title>
<style>${CSS}</style>
</head>
<body>
<div id="root"></div>
<script>${script}</script>
</body>
</html>
`;
}

await mkdir(outDir, { recursive: true });

for (const entry of ENTRIES) {
  const result = await build({
    entryPoints: [path.join(root, "..", "ui", `${entry}.tsx`)],
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: "es2022",
    minify: true,
    legalComments: "none",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const file = result.outputFiles[0];
  if (file === undefined) throw new Error(`esbuild produced nothing for ${entry}`);
  // The bundle sits inside a <script> element, so no literal close tag may
  // appear in the JS text.
  const script = file.text.replaceAll("</script>", "<\\/script>");
  const html = shell(entry, script);
  await writeFile(path.join(outDir, `${entry}.html`), html);
  console.log(
    `built  src/widgets/${entry}.html  ${(html.length / 1024).toFixed(1)} KiB`,
  );
}

const built = (await readdir(outDir)).filter((file) => file.endsWith(".html"));
if (built.length !== ENTRIES.length) {
  throw new Error(`expected ${ENTRIES.length} widgets, found ${built.length}`);
}
