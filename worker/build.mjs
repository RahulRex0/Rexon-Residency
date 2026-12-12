import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { extname } from "node:path";
import ts from "typescript";

const exported = new URL("../out/", import.meta.url);
const dist = new URL("../dist/", import.meta.url);
const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

async function exportedAssets(directory, prefix = "") {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;

    const path = prefix + entry.name;
    if (entry.isDirectory()) {
      files.push(...await exportedAssets(new URL(entry.name + "/", directory), path + "/"));
    } else if (entry.isFile()) {
      files.push(path);
    }
  }

  return files;
}

function inlineScriptHashes(document) {
  const hashes = new Set();

  for (const [, attributes, contents] of document.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (!contents || /\bsrc\s*=/i.test(attributes)) continue;
    const hash = createHash("sha256").update(contents).digest("base64");
    hashes.add(`'sha256-${hash}'`);
  }

  return [...hashes];
}

const paths = (await exportedAssets(exported)).sort();
for (const page of ["index.html", "book.html", "booking-confirmed.html", "admin.html", "404.html"]) {
  if (!paths.includes(page)) throw new Error("Next.js export is missing " + page);
}

const entries = await Promise.all(paths.map(async (path) => {
  const data = await readFile(new URL(path, exported));
  const extension = extname(path);
  const contentType = contentTypes[extension];
  if (!contentType) throw new Error("Unknown exported asset type " + path);
  const signature = createHash("sha256").update(data).digest("hex");
  const hashes = extension === ".html" ? inlineScriptHashes(data.toString("utf8")) : [];
  return ["/" + path, [contentType, data.toString("base64"), signature, hashes]];
}));

const source = await readFile(new URL("index.ts", import.meta.url), "utf8");
const worker = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText;

await mkdir(new URL("server/", dist), { recursive: true });
await writeFile(
  new URL("server/index.js", dist),
  "const embeddedAssets = Object.assign(Object.create(null), " +
    JSON.stringify(Object.fromEntries(entries)) + ");\n" + worker,
);
console.log(`Packaged ${paths.length} Next.js files in the Cloudflare Worker.`);
