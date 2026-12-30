import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { matches } from "../src/check.mjs";

const cli = fileURLToPath(new URL("../gbz-pathindex.mjs", import.meta.url));
const source = new URL("../examples/micb-kir3dl1.gbz.db", import.meta.url);
const hash = data => createHash("sha256").update(data).digest();
const etag = '"example"';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "gbz-pathindex-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, "original.gbz.db");
  const output = join(dir, "example.pathindex.db");
  copyFileSync(source, input);
  return { dir, input, output };
}

function run(status, ...args) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8", timeout: 180_000,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, status, result.stderr || result.stdout);
  return result.stdout + result.stderr;
}

// Reference values from the native EG3 indexer at 370baf58c. Compare logical rows
// because SQLite builds may use different page layouts for the same index.
for (const [format, count, expected] of [
  [2, 1376, "144c376e741fc0fd2b1592e3d526256d152928ced48d4a9b7443448f51f37237"],
  [1, 3588, "0fc6218b89644a4aa7104cfead50a2fd87bde0c8b70e9ecb67aa4c69846c01f4"],
]) {
  test(`format ${format} matches EG3, binds the source and refuses overwrite`, async t => {
    const { dir, input, output } = setup(t);
    const bytes = readFileSync(input);
    const options = format === 2 ? ["--etag=" + etag] : ["--format=1"];
    const log = run(0, "build", input, output, ...options);
    assert.ok(log.includes(count + " anchors over 307248 visits on 169 paths"));
    assert.deepEqual(readFileSync(input), bytes);
    assert.deepEqual(readdirSync(dir).sort(), ["example.pathindex.db", "original.gbz.db"]);
    assert.match(run(0, "check", output, input), /SHA-256 and size match/);
    assert.match(run(2, "build", input, output), /already exists/);
    const db = new DatabaseSync(output, { readOnly: true });
    try {
      const block = 65536;
      assert.equal(db.prepare("PRAGMA quick_check").get().quick_check, "ok");
      assert.deepEqual({ ...db.prepare("SELECT * FROM eg3_manifest").get() }, {
        format, byte_size: bytes.length, block_size: block,
        sha256: hash(bytes).toString("hex"), etag: format === 2 ? etag : null,
      });
      const digests = [];
      for (let at = 0; at < bytes.length; at += block) digests.push(hash(bytes.subarray(at, at + block)));
      assert.deepEqual(Buffer.from(db.prepare("SELECT digests FROM eg3_checksums WHERE part=0").get().digests),
        Buffer.concat(digests));
      const anchors = createHash("sha256");
      for (const row of db.prepare("SELECT handle, path_handles FROM eg3_anchors ORDER BY handle").iterate()) {
        anchors.update(row.handle + ":").update(row.path_handles);
      }
      assert.equal(anchors.digest("hex"), expected);
      const lengths = db.prepare("SELECT path_handle, length_bp FROM eg3_path_lengths ORDER BY path_handle").all();
      assert.equal(hash(JSON.stringify(lengths)).toString("hex"),
        "b34dfce8ee20e61e575f48b276c408f478f41c722f0d3f10f8b5888abec58c88");
      db.prepare("ATTACH DATABASE ? AS original").run(input);
      const fields = "handle, sample, contig, haplotype, fragment, is_indexed, fw_node, fw_offset";
      assert.deepEqual(db.prepare(`SELECT ${fields} FROM main.Paths ORDER BY handle`).all(),
        db.prepare(`SELECT ${fields} FROM original.Paths ORDER BY handle`).all());
    } finally {
      db.close();
    }

    const graph = "https://example.org/region.gbz.db";
    if (format === 2) {
      const check = (status, tag = etag, length = String(bytes.length)) =>
        matches(output, graph, async (address, options) => {
          assert.equal(address.href, graph);
          assert.equal(options.method, "HEAD");
          assert.equal(options.headers["If-Match"], etag);
          return new Response(null, { status, headers: { ETag: tag, "Content-Length": length } });
        });
      assert.equal(await check(200), true);
      assert.equal(await check(412), false);
      assert.equal(await check(200, '"another"'), false);
      assert.equal(await check(200, etag, "110"), false);
      await assert.rejects(check(503), /503/);
      await assert.rejects(matches(output, graph + "?access=private"), /HTTPS/);
    } else {
      assert.match(run(2, "check", output, graph), /no strong ETag/);
    }
    const changed = new DatabaseSync(input);
    changed.exec("PRAGMA user_version=10");
    changed.close();
    assert.equal(readFileSync(input).length, bytes.length);
    assert.match(run(1, "check", output, input), /do not match/);
  });
}

test("a failed walk preserves the input and cleans up after the native tools", t => {
  const { dir, input, output } = setup(t);
  const db = new DatabaseSync(input);
  db.exec("UPDATE ReferenceIndex SET node_offset=999 WHERE path_handle=0");
  db.close();
  const before = readFileSync(input);
  assert.match(run(2, "build", input, output), /Reference index mismatch/);
  assert.deepEqual(readFileSync(input), before);
  assert.deepEqual(readdirSync(dir), ["original.gbz.db"]);
});

test("invalid arguments, unsupported versions and WAL mode fail before traversal", t => {
  const { dir, input, output } = setup(t);
  for (const flags of [["--etag=abc"], ['--etag=W/"abc"'], ["--format=3"], ["--format=2", "--format=1"]]) {
    run(2, "build", input, output, ...flags);
  }
  assert.match(run(2, "build", input, input), /already exists/);
  const db = new DatabaseSync(input);
  db.exec("UPDATE Tags SET value='GBZ-base version 3' WHERE key='version'");
  assert.match(run(2, "build", input, output), /version 4/);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA user_version=1");
  try {
    assert.match(run(2, "build", input, output), /checkpoint/);
  } finally {
    db.close();
  }
  assert.match(run(2, "build", input, output), /WAL/);
  assert.deepEqual(readdirSync(dir), ["original.gbz.db"]);
});
