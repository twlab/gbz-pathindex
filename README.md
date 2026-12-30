# gbz-pathindex

Build a separate SQLite path index for a **GBZ-base v4** pangenome graph. A viewer such as the [WashU Epigenome Browser](https://github.com/twlab/eg3) can use sampled positions to identify which haplotype visits a node and locate that visit on its contig. The graph stays byte-for-byte unchanged and can remain on its original host.

This is an independent companion to [GBZ-base](https://github.com/jltsiren/gbz-base). The index format belongs to the WashU browser. See the [pangenome tutorial](https://github.com/twlab/eg-pangenome-demo) for a worked comparison.

## Try the included graph

Use a little-endian macOS or Linux machine with **Node.js 22.16+**, a **C++17** compiler and **SQLite 3.37+** development headers and library. On macOS these build tools are available with the Xcode Command Line Tools. On Debian or Ubuntu the relevant packages are `g++` and `libsqlite3-dev`. Node supplies `node:sqlite` and may print an experimental warning. No npm packages, EG3 checkout or running server are required.

```sh
git clone https://github.com/twlab/gbz-pathindex.git
cd gbz-pathindex
node gbz-pathindex.mjs build examples/micb-kir3dl1.gbz.db micb-kir3dl1.pathindex.db
node gbz-pathindex.mjs check micb-kir3dl1.pathindex.db examples/micb-kir3dl1.gbz.db
```

Expect **1,376 anchors over 307,248 visits on 169 paths** and a matching source SHA-256 and size. The [168 KiB example](examples/) is an HPRC release 1 subset distributed with GBZ-base. Both commands work offline with local files.

In a Full EG3 build that supports compact indexes, open hg38, choose **Apps → Pangenome → Open file**, and select the graph and index together. Select **GRCh38#0**, link to hg38 and navigate to `chr6:31502001-31505200`. If needed, put copies of both files in the same folder first.

## Build your own index

```sh
node gbz-pathindex.mjs build graph.gbz.db graph.pathindex.db
node gbz-pathindex.mjs check graph.pathindex.db graph.gbz.db
```

- Supply a closed, standalone SQLite database with an indexed reference and no existing `Nodes.path_handles` column. For a raw `.gbz` archive, first use a GBZ-base version producing v4 databases, for example [0.7.1](https://github.com/jltsiren/gbz-base/tree/2b230632b370ec3fb4a789059abd26960f44cd88), and run `gbz-base construct graph.gbz -o graph.gbz.db`.
- Choose a new output path on local storage that supports hard links and permits temporary executables. The build compiles two small C++ programs with `c++` or the executable in `CXX`, writes temporary files beside the output and publishes the completed file with a hard link. An existing output is never replaced.
- Compact **format 2** is the default. Pass `--format=1` for a reader that expects a checkpoint every 100 visits on all paths. Both formats retain both orientations and sample indexed references at the same spacing. See the [file format and limits](FORMAT.md).
- For a public graph, add `--etag` with the exact quoted strong ETag from the original download. The [HPRC example](#rebuild-the-hprc-release-2-index) shows how to preserve it. A graph on another host may have a different ETag even if its bytes match.

## Rebuild the HPRC release 2 index

This optional whole-genome example **downloads 10.05 GB** from the [HPRC Minigraph-Cactus v2.1 GRCh38 release](https://s3-us-west-2.amazonaws.com/human-pangenomics/index.html?prefix=pangenomes/freeze/release2/minigraph-cactus/v2.1/hprc-v2.1-mc-grch38/). Allow at least 20 GB of free disk for this compact example, including input, temporary data and output. Use a fresh directory and curl with `--etag-save`. The subshell exits on failure.

```sh
(
  set -e
  base=hprc-v2.1-mc-grch38
  work="$HOME/graphs/$base"
  mkdir -p "$HOME/graphs"
  mkdir "$work"
  url="https://s3-us-west-2.amazonaws.com/human-pangenomics/pangenomes/freeze/release2/minigraph-cactus/v2.1/$base/$base.gbz.db"
  graph="$work/$base.gbz.db"
  index="$work/$base.pathindex.db"
  curl -fS --etag-save "$work/graph.etag" -o "$graph" "$url"
  test -s "$work/graph.etag"
  node gbz-pathindex.mjs build "$graph" "$index" --etag="$(cat "$work/graph.etag")"
  node gbz-pathindex.mjs check "$index" "$graph"
  node gbz-pathindex.mjs check "$index" "$url"
)
```

The [EG3 measurements](https://github.com/twlab/eg3/blob/370baf58c441ed673e2f6c8b70b0eca41bc29854/docs/phase-19f.md) used graph SHA-256 `a5d9a9ec9f4e56f553741de8b5baf9538ef2d7e4a17493f596b145df97c8e8dd`. The 53,150 paths yielded 196,278,276 sampled positions in a 1,918,005,248-byte compact index, compared with 8,637,112,320 bytes for format 1. A standalone rebuild using the quoted ETag reproduced the published format 2 file exactly on macOS (index SHA-256 `4a39f72e897c3383cbc1af584ffa9a7b6072cc221e5a6ec84805e876cf3b8c0a`). Other graphs and SQLite builds may have different sizes. The CHM13 graph requires its own index.

## Check versions and host the pair

The first argument to `check` is always a local index. With a local graph it streams the entire source and compares SHA-256 and byte count. With a direct public HTTPS graph URL it sends one conditional HEAD request using the stored ETag and compares the size and returned ETag. The remote check requires a pin and rejects credentials, redirects, query strings and fragments. It does not download or hash the remote graph. Neither check audits every index row. Use an index from a trusted provider.

| Check exit status | Meaning |
| --- | --- |
| 0 | Source matches the stored version |
| 1 | Mismatched version, including HTTP 412 |
| 2 | Inconclusive, such as missing metadata, invalid arguments or network failure |

For public viewing, serve the uncompressed graph and index over direct HTTPS URLs with byte ranges (HTTP 206). Both hosts should permit cross-origin GET from the viewer and expose `Content-Range` and `ETag`. Use strong ETags and allow the `If-Match` request header on the graph host when pinned. In EG3 choose **Apps → Pangenome → Open URL** and enter both addresses.

Keep the assembly, release, URLs, ETag and both SHA-256 digests in a release record. Check the original URL periodically. If the version changes, verify the new graph, build in a fresh directory, publish the new index under a distinct path, test a known locus and switch both URLs together. A check at a fixed URL cannot discover a new release elsewhere.

## Test and provenance

Run `node --test` from the repository root. The tests build both formats from the bundled graph, compare stored anchors and lengths to EG3, check version mismatches and verify cleanup after a failed walk. Remote responses are simulated.

This standalone CLI adapts the [EG3 native indexer](https://github.com/twlab/eg3/blob/370baf58c441ed673e2f6c8b70b0eca41bc29854/scripts/index-pangenome.mjs) and [version checker](https://github.com/twlab/eg3/blob/370baf58c441ed673e2f6c8b70b0eca41bc29854/scripts/check-pangenome-version.mjs). Chad's [IntegratePb reader](https://github.com/twlab/eg3/tree/bae567f73e5cb2777aec0ed4fea56b05f27b7409/eg-tracks/src/getRemoteData/gbz) established the sampled path lookup used by the browser. The graph traversal builds on GBZ and GBZ-base by Jouni Sirén and contributors.

Another option is GMOD’s [gbz-haplotype-index](https://github.com/GMOD/gbz-haplotype-index). The projects use different schemas. Match the index to your reader.

## License

The standalone indexer and its documentation are available under the [MIT License](LICENSE.txt). The [example graph](examples/README.md) retains the [upstream MIT notice](examples/LICENSE.txt) from Jouni Sirén and contributors. The [WashU Epigenome Browser](https://github.com/twlab/eg3/blob/main/LICENSE.txt) is licensed separately.
