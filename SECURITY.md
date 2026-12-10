# Security policy

## Reporting

Please report vulnerabilities and soundness bugs **privately**, through a GitHub security advisory:
<https://github.com/VIZlang/viz/security/advisories/new>. Do not open a public issue for them.

## What to report privately

- **Vulnerabilities** in the `vizlang` package or the `viz` command, for example input files that make the
  checker run code, read or write files other than the ones it was given, or hang in a way that the
  search limits do not stop.
- **Soundness bugs**: the checker answers `proved` for a component that violates its service (a property,
  the protocol, a queue limit, a missing handler, a deadlock, an obligation or a goal), within the
  semantics and the known limits described in [docs/spec.md](docs/spec.md) and
  [docs/limitations.md](docs/limitations.md). A wrong `proved` can let a faulty component through a gate
  that relies on the checker, so it is treated like a vulnerability.

A limit that is already listed in [docs/limitations.md](docs/limitations.md) is not a soundness bug; a
proposal to lift it is welcome as a feature request.

## What to include

The service and component files (or the smallest ones that show the problem), the `viz --version`
output, the command you ran, what the checker answered and what you expected, and why.

## Supported versions

During the 0.x preview, only the latest release receives fixes.
