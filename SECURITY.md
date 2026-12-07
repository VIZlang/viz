# Security policy

## Reporting

Please report vulnerabilities and soundness bugs **privately**, through a GitHub security advisory:
<https://github.com/VIZlang/viz/security/advisories/new>. Do not open a public issue for them.

## What to report privately

- **Vulnerabilities** in anything this repository publishes.
- **Soundness bugs**: the checker answers `proved` for a component that violates its service. A wrong
  `proved` can let a faulty component through a gate that relies on the checker, so it is treated like
  a vulnerability.

## Supported versions

VIZ has no release yet. Once it does, only the latest release receives fixes during the 0.x preview.
