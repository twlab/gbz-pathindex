#!/usr/bin/env node
import { parseArgs } from "node:util";

const usage = `gbz-pathindex • build and check a separate path index for a GBZ-base v4 database

  node gbz-pathindex.mjs build GRAPH.gbz.db INDEX.pathindex.db [--format=2|1] [--etag='"strong"']
  node gbz-pathindex.mjs check INDEX.pathindex.db GRAPH.gbz.db
  node gbz-pathindex.mjs check INDEX.pathindex.db https://example.org/GRAPH.gbz.db

Build defaults to compact format 2. Output must be a new file.
Check exits 0 for a match, 1 for a mismatch and 2 for an inconclusive check.`;

async function main([command, ...args]) {
  if (command === "--help" || command === "-h") {
    console.log(usage);
    return;
  }
  const { positionals, values } = parseArgs({
    args, allowPositionals: true,
    options: command === "build" ? {
      format: { type: "string", multiple: true },
      etag: { type: "string", multiple: true },
    } : {},
  });
  if (positionals.length !== 2 || !["check", "build"].includes(command) ||
      Object.values(values).some(v => v.length !== 1)) throw new Error(usage);
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 16)) throw new Error("Use Node.js 22.16 or newer.");
  if (command === "build") {
    const [input, output] = positionals;
    const format = values.format?.[0] ?? "2";
    if (!["1", "2"].includes(format)) throw new Error("Use --format=1 or --format=2.");
    const { build } = await import("./src/build.mjs");
    const { anchors, visits, paths } = build(input, output, { format: Number(format), etag: values.etag?.[0] });
    console.log(`Verified ${anchors} anchors over ${visits} visits on ${paths} paths. Wrote ${output} (format ${format}).`);
    return;
  }
  const [index, graph] = positionals;
  const { matches } = await import("./src/check.mjs");
  if (await matches(index, graph)) {
    console.log(/^https:\/\//i.test(graph) ? "Source ETag and size match." : "Source SHA-256 and size match.");
  } else {
    console.error("Graph and index do not match. Check the release and rebuild the pair.");
    process.exitCode = 1;
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
