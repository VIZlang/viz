# vizlang

The checker and the `viz` command line for VIZ, a contract and verification language for components
written by coding agents. **Preview, 0.x.**

```
npm install -g vizlang          # once published
viz check service.viz component.viz
```

`viz check` explores every state of the component against its service and prints a JSON proof or
counterexample. Exit codes: 0 proved, 1 violation, 2 error
(syntax, type, unreadable file or usage), 3 state budget exhausted, 4 internal error
(a bug in the checker; `"result": "internal_error"`).

`viz run --trace counterexample.json service.viz component.viz` replays a counterexample one action at a
time; without `--trace` it starts from the initial state, and `--seed S` lets it choose the actions. See
"Running a component" in the language reference.

`viz gen service.viz component.viz --out component.ts` writes the component as a TypeScript module for the
runtime, `vizlang/runtime` (and its HTTP adapter, `vizlang/runtime/http`). See "Generating code and running
it" in the language reference. `viz openapi service.viz component.viz` prints the OpenAPI 3.1 description of the
service as that adapter serves it.

Documentation, examples and the known limits of this preview are in the repository:
<https://github.com/VIZlang/viz>

- [Getting started](https://github.com/VIZlang/viz/blob/main/docs/guide/getting-started.md)
- [Language reference](https://github.com/VIZlang/viz/blob/main/docs/spec.md)
- [Known limitations](https://github.com/VIZlang/viz/blob/main/docs/limitations.md)

License: Apache-2.0.
