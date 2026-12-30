# WashU path index formats 1 and 2

A `.pathindex.db` is a standalone SQLite file paired with one GBZ-base v4 database. The original database contains nodes, sequences, edges, GBWT traversal records and reference checkpoints. The companion adds sampled mappings from graph visits to path coordinates. Use the format number in the manifest to choose the maximum walk distance.

## SQLite tables

| Table | Key | Contents |
| --- | --- | --- |
| `eg3_manifest` | `format` | One row with format 1 or 2, graph `byte_size`, `block_size` of 65,536, graph `sha256` in lowercase hex and an optional quoted strong `etag` |
| `eg3_checksums` | `part` | Concatenated, binary SHA-256 digests of consecutive graph blocks in `digests` |
| `Paths` | `handle` | Original `sample`, `contig`, `haplotype`, `fragment`, `is_indexed`, `fw_node` and `fw_offset` |
| `eg3_path_lengths` | `path_handle` | Fragment length in bases as `length_bp` |
| `eg3_anchors` | `handle` | One `path_handles` BLOB per oriented node with at least one sampled visit |

`eg3_path_lookup` indexes `Paths(sample, haplotype, contig, fragment, is_indexed)`. The schema is in [build.mjs](src/build.mjs). For zero-based graph block number *b*, read part `floor(b / 2048)` and compare the 32 bytes starting at `32 × (b mod 2048)` to the block digest. Hash the final block using only bytes present. No padding is added to the last group of digests.

## Walk and sampling

[walk.cpp](src/walk.cpp) reads node lengths and GBWT transitions into memory, then follows paths in both directions using up to eight threads. It verifies reference checkpoints, equal lengths in both directions and the total visit count. Both formats keep the first and last visits in each orientation.

- **Format 1** stores a sample every 100 steps on every walk.
- **Format 2** retains the same rule for indexed reference paths. For other paths, after 384 steps or 16,384 bases from the last sample, prefer a common node across walks. The test is `(((handle >> 1) * 2654435761) mod 2^32) >> 27 == 0`. Force a sample after 512 steps or once accumulated length reaches 24,576 bases, checking at node boundaries. A long node may cross the base threshold.

To identify an unsampled visit, follow the same walk until a sampled visit, accumulating traversed node lengths. The stored base offset always measures from the forward fragment start, even on a reverse visit. For a reverse walk the current node's length is subtracted before recording its position. The [EG3 reader](https://github.com/twlab/eg3/tree/370baf58c441ed673e2f6c8b70b0eca41bc29854/eg-browser/src/components/pangenome/gbz) implements both formats.

## Anchor encoding

[pack.cpp](src/pack.cpp) groups sampled visits by oriented handle and sorts each group by increasing GBWT node offset. All fixed-width fields are unsigned little-endian integers.

1. Read the 2-byte entry count and the 1-byte packed widths value `w`.
2. Read an unsigned base-128 integer, low seven bits first, continuing while the high bit is set. This base is zero or the smallest recorded base offset in the group.
3. Each entry contains the node offset in `1 + (w & 3)` bytes, the sequence ID in `1 + ((w >> 2) & 3)` bytes and a base delta in `1 + ((w >> 4) & 7)` bytes. The native writer uses at most four bytes per field.
4. Decode path handle as `floor(sequence ID / 2)`. The low bit is 0 for a forward walk and 1 for a reverse walk. Add the base to the delta to obtain the zero-based position of the node's leftmost base on the forward fragment. Add `Paths.fragment` for the position along the contig.

## Native build limits

The graph may be at most 32 GiB and must include an indexed reference. The native indexer requires positive node handles below 2³⁰, path IDs from 0 to 2³¹ − 1, unsigned 32-bit fragment offsets and lengths, and at most 65,535 bases and visits per oriented node. A sparse set of high node handles can require substantial memory because the node table is sized by maximum handle. Memory also depends on the transitions and reference checkpoints.

Temporary files use 16 bytes per sampled position before filesystem overhead. For the GRCh38 v2.1 compact example that is about 3.14 GB in addition to the original and the output. Format 1 uses more space. Plan for the input, temporary files, final index and SQLite overhead simultaneously.
