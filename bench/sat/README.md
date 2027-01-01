# The published files and the other programs of the solver's checks

Used by `scripts/sat` in development only (docs/design/0.3-m0-solver.md, 6.2 and 6.4). Nothing here is in the package, and
nothing that is fetched or built goes into the repository. `npm test` fetches and runs none of it; it only reads
`instances.txt` (`test/sat-harness.ts`), with the number of its files and of its satisfiable formulas, so both change there
when the list does.

## The files

`instances.txt` has each file's address, size and SHA-256. A file that differs is refused, here and
when the checks read it: a formula is known by its contents, and one that only has a pinned name stops the run.

    npx tsx scripts/sat/instances.ts --download      # to bench/sat/.cache, which git ignores
    npx tsx scripts/sat/instances.ts --from DIR      # the same from a folder that has them, by hash or published name

The formulas are read as they are (`xz` of the system unpacks them). The models are one archive, and only the archive is
pinned: run `instances.ts` just before, unpack its AIGER files into a new folder, and run nothing from it:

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

A verified LRAT checker is optional: cake_lpr, https://github.com/tanyongkiam/cake_lpr at commit
`2f20b1486c7c22d9e78417c6e956004b3f0bf1f2`, of which two files are built (no `make`), after their SHA-256 is compared:

    d20ceae0d8fe973a03a1ba8db623b2594161721ab9091305ae60cd581dcc78f7  cake_lpr.S
    bd498883fdc0577d734a771fe8197c5ff571f2abdd769b8dc95d46818db5cbbc  basis_ffi.c

    gcc -O2 -DCML_HEAP_SIZE=1024 -DCML_STACK_SIZE=512 basis_ffi.c cake_lpr.S -o cake_lpr
    npx tsx scripts/sat/differential.ts --set smoke --edits 3 --verified COMMAND    # --part K/N splits it

## The runs

`COMMAND` is words, or a JSON array if one has a space; on Windows, `"wsl -e /path/to/cadical"`.

    npx tsx scripts/sat/differential.ts --set smoke --cadical COMMAND --minisat COMMAND
    npx tsx scripts/sat/differential.ts --files bench/sat/.cache --cadical COMMAND      # --part K/N splits it
    npx tsx scripts/sat/models.ts --models models --aigtoaig COMMAND --aigsim COMMAND
    npx tsx scripts/sat/models.ts --models models --depth 10 --ands 3000 --conflicts 5000 --propagations 20000000 --cadical COMMAND
    npx tsx scripts/sat/models.ts --models models --certify 60 --states 10000

A finding is a folder in `sat-findings`, with the problem as it was, the reduced one, and the commands that show it again
(for a POSIX shell, and as a list of words; both run from the root of the repository). A run ends with 1 if there is a
finding, and if it does not show what it was asked to: no file, or one without a query; no answer of ours with evidence
that was accepted or that was compared with another; nothing compared with a solver, or given to the verified checker,
that was named. An option that is empty, given twice, out of its range or of no use to the run is refused: `--seconds`, for
one, needs `--cadical` or `--minisat`, except in the speed report.

The speed report, on a machine with nothing else to do, with Node 20.6 or later (its worker needs `module.register`):

    npm run build
    npx tsx scripts/sat/baseline.ts --files bench/sat/.cache --models models --depth 10 \
      --minisat COMMAND --cadical COMMAND --out baseline
