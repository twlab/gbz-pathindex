import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, linkSync, mkdtempSync, openSync, readSync, realpathSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

// An external index describes the bytes of one closed SQLite file. WAL pages
// and hot journals could make the path traversal see different bytes.
function identity(input) {
  const file = realpathSync(input);
  const { dev, ino, size, ctimeNs, mtimeNs } = statSync(file, { bigint: true });
  assert.ok(size > 0n && size <= 32n * 1024n ** 3n, "Sidecar input must be between 1 byte and 32 GiB");
  assert.ok(!existsSync(file + "-wal") && !existsSync(file + "-journal"),
    "Close the graph and checkpoint its journal before indexing.");
  return { dev, ino, size, ctimeNs, mtimeNs };
}

function writeChecksums(db, fd, size, format, etag) {
  const blockSize = 65536;
  const block = Buffer.allocUnsafe(blockSize);
  const digests = Buffer.allocUnsafe(2048 * 32);
  const hash = createHash("sha256");
  const insert = db.prepare("INSERT INTO eg3_checksums VALUES (?, ?)");
  let part = 0, used = 0;
  for (let start = 0; start < size; start += blockSize) {
    const bytes = block.subarray(0, Math.min(blockSize, size - start));
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, start + offset);
      assert.ok(count, "Graph changed while indexing.");
      offset += count;
    }
    hash.update(bytes);
    used += createHash("sha256").update(bytes).digest().copy(digests, used);
    if (used === digests.length || start + bytes.length === size) {
      insert.run(part++, digests.subarray(0, used));
      used = 0;
    }
  }
  // Older readers stop after 100 visits, so they must reject a sparser index.
  db.prepare("INSERT INTO eg3_manifest VALUES (?, ?, ?, ?, ?)").run(format, size, blockSize, hash.digest("hex"), etag);
}

// Build both tools before starting a potentially long traversal. Only the
// closed, unpublished copy is opened for writing by the packer.
function buildNative(dir) {
  const compiler = process.env.CXX || "c++";
  for (const name of ["walk", "pack"]) {
    const source = fileURLToPath(new URL(`./${name}.cpp`, import.meta.url));
    execFileSync(compiler, ["-O3", "-std=c++17", "-pthread", source, "-lsqlite3", "-o", join(dir, name)],
      { stdio: "inherit" });
  }
}

function runNative(dir, copy, paths, input, compact) {
  function run(name, file) {
    const args = name === "walk" && compact ? [file, dir, "--compact"] : [file, dir];
    return JSON.parse(execFileSync(join(dir, name), args,
      { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }));
  }
  const stats = run("walk", input);
  assert.equal(stats.paths, paths, "Native walk path count mismatch");
  assert.ok(Number.isSafeInteger(stats.anchors) && stats.anchors >= 2 * paths &&
    Number.isSafeInteger(stats.visits) && stats.visits >= stats.anchors, "Invalid native walk counts");
  const packed = run("pack", copy);
  assert.equal(packed.paths, paths, "Native path count mismatch");
  assert.equal(packed.anchors, stats.anchors, "Native anchor count mismatch");
  assert.ok(Number.isSafeInteger(packed.nodes) && packed.nodes > 0 && packed.nodes <= stats.anchors,
    "Invalid native node count");
  return { ...stats, nodes: packed.nodes };
}

function prepare(dir, input, output, format, etag) {
  const copy = join(dir, "indexed.db");
  const before = identity(input);
  const fd = openSync(input, "r");
  let source, db, stats;
  try {
    const modes = Buffer.alloc(2);
    assert.ok(readSync(fd, modes, 0, 2, 18) === 2 && !modes.includes(2),
      "Use a standalone graph with SQLite journal_mode=DELETE instead of WAL.");
    source = new DatabaseSync(input, { readOnly: true });
    source.exec("PRAGMA trusted_schema=OFF; BEGIN");
    assert.equal(source.prepare("SELECT value FROM Tags WHERE key='version'").get()?.value,
      "GBZ-base version 4", "Expected a GBZ-base version 4 database");
    assert.ok(!source.prepare("SELECT 1 FROM pragma_table_info('Nodes') WHERE name='path_handles'").get(),
      "Input already has path_handles. Start from the original GBZ-base file.");
    assert.ok(!source.prepare("SELECT 1 FROM sqlite_schema WHERE type IN ('trigger', 'view')").get(),
      "Unexpected triggers or views in input");
    buildNative(dir);
    db = new DatabaseSync(copy);
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA journal_mode=DELETE; PRAGMA cache_size=-16384");
    db.exec(`BEGIN;
      CREATE TABLE eg3_path_lengths (path_handle INTEGER PRIMARY KEY,
        length_bp INTEGER NOT NULL CHECK (length_bp > 0)) STRICT;
        CREATE TABLE Paths (handle INTEGER PRIMARY KEY, sample TEXT NOT NULL, contig TEXT NOT NULL,
          haplotype INTEGER NOT NULL, fragment INTEGER NOT NULL, is_indexed INTEGER NOT NULL,
          fw_node INTEGER NOT NULL, fw_offset INTEGER NOT NULL) STRICT;
        CREATE TABLE eg3_anchors (handle INTEGER PRIMARY KEY, path_handles BLOB NOT NULL) STRICT;
        CREATE TABLE eg3_manifest (format INTEGER PRIMARY KEY, byte_size INTEGER NOT NULL,
          block_size INTEGER NOT NULL, sha256 TEXT NOT NULL, etag TEXT) STRICT;
        CREATE TABLE eg3_checksums (part INTEGER PRIMARY KEY, digests BLOB NOT NULL) STRICT`);
    writeChecksums(db, fd, Number(before.size), format, etag);
    const insert = db.prepare("INSERT INTO Paths VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    for (const path of source.prepare("SELECT * FROM Paths ORDER BY handle").iterate()) {
      insert.run(path.handle, path.sample, path.contig, path.haplotype,
        path.fragment, path.is_indexed, path.fw_node, path.fw_offset);
    }
    const paths = db.prepare("SELECT COUNT(*) AS n FROM Paths").get().n;
    assert.ok(paths > 0, "No paths to index");
    db.exec("COMMIT");
    db.close();
    db = undefined;
    // Keep the source read transaction open until the index is complete.
    stats = runNative(dir, copy, paths, input, format === 2);
    db = new DatabaseSync(copy);
    db.exec("PRAGMA trusted_schema=OFF; BEGIN");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM eg3_path_lengths JOIN Paths ON path_handle=handle").get().n,
      paths, "Missing native path lengths");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM eg3_anchors").get().n,
      stats.nodes, "Missing native anchor rows");
    // Cover the picker and seek straight to the selected reference fragment on pan.
    db.exec("CREATE INDEX eg3_path_lookup ON Paths(sample, haplotype, contig, fragment, is_indexed)");
    db.exec("COMMIT");
  } finally {
    db?.close();
    source?.close();
    closeSync(fd);
  }
  assert.deepEqual(identity(input), before, "Graph changed while indexing. Rebuild the sidecar.");
  // A hard link publishes the closed, self-contained database atomically.
  // Staging beside the target keeps both paths on the same filesystem.
  linkSync(copy, output);
  return stats;
}

export function build(input, output, { format = 2, etag = null } = {}) {
  if (![1, 2].includes(format)) throw new Error("Use --format=1 or --format=2.");
  if (etag !== null && !/^"[!#-~]{1,256}"$/.test(etag)) {
    throw new Error("Provide the strong ETag including its double quotes, or omit --etag.");
  }
  if (existsSync(output)) throw new Error("Output already exists. Choose a new file.");
  const dir = mkdtempSync(join(dirname(output), ".gbz-pathindex-"));
  try {
    return prepare(dir, input, output, format, etag);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
