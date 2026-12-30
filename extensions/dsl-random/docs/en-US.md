# perio-dsl-random (Random Range Simulation Extension)

> **Non-clinical notice**: Strictly for teaching, demos, simulation, and testing. Generated values are **NOT real clinical measurements**.

## Syntax

- Numeric ranges: `16 pd.prox=5-8`, `11 gm.b=-3-1`
- Deterministic control suffixes:
  - `~s`: site-stable hash (no drift when editing unrelated teeth)
  - `~t`: uniform per tooth
  - `~adj`: smooth correlation across adjacent teeth
- Relative delta ranges: `@ovr 11 pd-=1-4~s`, `@ovr 11 pd+=1-2~s`
- Default ranges: `default pd=2-4~adj`

## Runtime Isolation

- Package format: `.pdslx` (Ed25519 signed)
- Runtime: zero-capability `wasm-v1` (zero imports, max 1 MiB linear memory)
- Core re-validation: all output values are strictly re-validated by `@kqstone/perio-chart/dsl`
