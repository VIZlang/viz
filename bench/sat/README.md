# The published files and the other programs of the solver's checks

Used by `scripts/sat` in development only (docs/design/0.3-m0-solver.md, 6.2 and 6.4). Nothing here is in the package or in
`npm test`, and nothing that is fetched or built goes into the repository.

## The files

`instances.txt` has each file's address, size and SHA-256. A file that differs is refused.

    npx tsx scripts/sat/instances.ts --download      # to bench/sat/.cache, which git ignores
    npx tsx scripts/sat/instances.ts --from DIR      # the same from a folder that has them already

The formulas are read as they are (`xz` of the system unpacks them). The models are one archive; unpack its AIGER files
into a new folder, and run nothing from it:

    mkdir models && tar -xJf bench/sat/.cache/hwmcc20benchmarks.tar.xz -C models --wildcards '*.aig'

## The programs

Built from the source at these commits, on Linux or in WSL, without elevated rights:

| program | source | commit | license |
|---|---|---|---|
| CaDiCaL 3.0.1 | https://github.com/arminbiere/cadical | `c60730422e758ef1cebe7aeddf2dda31c996bf04` | MIT |
| MiniSat 2.2.0 | https://github.com/niklasso/minisat | `eb01ad68b75bb3b34ff8657c37ad6a31faae0fc3` | MIT |
| AIGER 1.9.20 | https://github.com/arminbiere/aiger | `57594d2f95b286289da02ea37e2c3c934893dff5` | MIT (`bliftoaig.c`, which is not used here: BSD) |

    (cd cadical && ./configure && make -j2)                                   # build/cadical
    (cd minisat/core && MROOT="$PWD/.." CFLAGS="-fpermissive -w" make r)     # minisat_release; needs the headers of zlib
    (cd aiger && ./configure.sh && make aigtoaig aigsim)

A verified LRAT checker is optional (`--verified COMMAND`, with the arguments of cake_lpr) and none is pinned: see 6.2.

## The runs

`COMMAND` is words, or a JSON array if one has a space; on Windows, `"wsl -e /path/to/cadical"`.

    npx tsx scripts/sat/differential.ts --set smoke --cadical COMMAND --minisat COMMAND
    npx tsx scripts/sat/differential.ts --files bench/sat/.cache --cadical COMMAND      # --part K/N splits it
    npx tsx scripts/sat/models.ts --models models --aigtoaig COMMAND --aigsim COMMAND
    npx tsx scripts/sat/models.ts --models models --depth 10 --ands 3000 --conflicts 5000 --propagations 20000000 --cadical COMMAND
    npx tsx scripts/sat/models.ts --models models --certify 60 --states 10000

A finding is a folder in `sat-findings`, with the reduced problem and the command that shows it again.

The speed report, on a machine with nothing else to do:

    npm run build
    npx tsx scripts/sat/baseline.ts --files bench/sat/.cache --models models --depth 10 \
      --minisat COMMAND --cadical COMMAND --out baseline
