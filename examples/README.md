# MICB and KIR3DL1 example

The 172,032-byte `micb-kir3dl1.gbz.db` is the [EG3 fixture](https://github.com/twlab/eg3/tree/370baf58c441ed673e2f6c8b70b0eca41bc29854/eg-browser/src/components/pangenome/example), built from the HPRC release 1 subset distributed with [GBZ-base 0.7.1](https://github.com/jltsiren/gbz-base/tree/2b230632b370ec3fb4a789059abd26960f44cd88/test-data). See the [upstream license](LICENSE.txt).

- SHA-256 `6018b8b98cd5e0c36ddc1e5320513b676ceab9b41ac86749576a5767bf87b8ae`
- Rebuild at the pinned GBZ-base checkout with `gbz-base construct test-data/micb-kir3dl1.gbz -o micb-kir3dl1.gbz.db`.
- Use the [quick start](../README.md#try-the-included-graph) to generate the matching compact index from this copy. A rebuild can have different SQLite bytes and needs a new index.
