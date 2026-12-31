# perio-dsl-random (Random Range Simulation Extension v1.1.0)

> **Non-clinical notice**: Strictly for teaching, demos, simulation, and testing. Generated values are **NOT real clinical measurements**.

## 1. Range Sampling (since v1.0.0)

- Numeric ranges: `16 pd.prox=5-8`, `11 gm.b=-3-1`
- Deterministic control suffixes:
  - `~s`: site-stable hash (no drift when editing unrelated teeth)
  - `~t`: uniform per tooth
  - `~adj`: smooth correlation across adjacent teeth
- Relative delta ranges (strict core check, no clamping): `@ovr 11 pd-=1-4~s`, `@ovr 11 pd+=1-2~s`
- Default ranges: `default pd=2-4~adj`

## 2. Signed Delta Sampling (new in v1.1.0)

```dsl
@ext.perio-dsl-random.delta [<teeth>] <field>[.<site>]=<lo>..<hi>[~s|~t|~adj] ... [p=<0..1|0%..100%>] [mean=<num>] [ktw=<on|off>] [ktw_p=<0..1|0%..100%>] [ktw_scale=<num>] [ktw_amp=<lo>..<hi|n>]
```

- **Target `<teeth>`** (optional, default `ALL`, intersected with `@scope`): single FDI (`16`), same-quadrant range (`11-16`), list (`16,26`), or group (`ALL`, `UPPER`, `LOWER`, `MOLARS`, `PREMOLARS`, `ANTERIOR`, `POSTERIOR`, `UR`/`UL`/`LL`/`LR`, `Q1`-`Q4`, etc.).
- **Signed fields** (at least one required; negative & positive integers allowed, `lo <= hi`):
  - `pd[.<site>]=<lo>..<hi>[~s|~t|~adj]`: site selectors `.b`, `.l`, `.prox`, `.m`, `.d`, `.c`/`.mid`, `.mb`, `.bc`, `.db`, `.ml`, `.lc`, `.dl` (default all 6 sites).
  - `gm[.<site>]=<lo>..<hi>[~s|~t|~adj]`: same site selectors.
  - `mob=<lo>..<hi>[~s|~t]`: tooth-level mobility delta.
  - `ktw=<lo>..<hi>[~s|~t]`: direct tooth-level KTW/KMW delta (distinct from `ktw=on|off` linkage toggle).
- **Distribution parameters**:
  - `p`: per-site/tooth trigger probability (default `1.0`, accepts `0..1` or `0%..100%`).
  - `mean`: optional target mean in `[lo, hi]` using a triangular distribution; uniform integer sampling when omitted.
- **GM -> KTW / KMW linkage** (enabled by default whenever `gm` delta is specified; pass `ktw=off` or `ktw_link=off` to disable):
  - Applies only to probable teeth (`natural`, `implant`, `crown`) that already have a non-null `keratinized_tissue_width` (covers natural KTW and implant KMW; `null` is never filled).
  - Uses the tooth's post-clamp actual GM delta (preferring buccal center, then rounded mean of changed buccal sites, then changed lingual sites):
    - GM increase (recession) -> KTW tends to **decrease**;
    - GM decrease (improvement) -> KTW tends to **increase**;
    - zero effective GM delta does not trigger linkage.
  - Controlled by `ktw_p` (default `0.7`), `ktw_scale` (default `1.0`, samples `[1, max(1, round(|ΔGM| * ktw_scale))]`), or explicit `ktw_amp=<lo>..<hi>`.
  - Skipped if an explicit `ktw=<lo>..<hi>` delta is provided in the same statement.
- **Clamping & null semantics**:
  - Results are clamped to valid clinical ranges: `PD 0..19`, `GM -19..19` (`-0` normalized to `0`), `MOB 0..3`, `KTW 0..15`.
  - Unrecorded `null` sites never participate and are never filled; unexamined BOP/SUP/PI are never initialized; `missing`/`bridge`/`removable` teeth are skipped.

## 3. Target-Rate BOP% / PI% Sampling (new in v1.1.0)

```dsl
@ext.perio-dsl-random.bop [<teeth>] <0..100>% [init=all|none]
@ext.perio-dsl-random.pi  [<teeth>] <0..100>% [init=all|none]
```

- **Target `<teeth>`** (optional, default `ALL`, intersected with `@scope`): supports single FDI (`16`), explicit tooth lists (`16,26,36`), same-quadrant ranges (`16-18`), mixed list/range (`16-18,26`), and existing group selectors (`UPPER`, `LOWER`, `ALL`, `Q1`-`Q4`, `UR`/`UL`/`LL`/`LR`, `MOLARS`, `PREMOLARS`, `ANTERIOR`, `POSTERIOR`, etc.). Invalid FDI numbers and cross-quadrant ranges are rejected.
- **Strict scoping & unexamined safety**: `round(N * pct / 100)` is computed and sampled strictly within examined sides/sites of the specified teeth. Out-of-target teeth are completely untouched, unexamined sides/sites are not initialized by default (`init=none`), and `init=all` initializes **only** the probable teeth inside the specified target (skipping `missing`/`bridge`/`removable`).
- Uses deterministic Mulberry32 Fisher-Yates shuffle to mark exact `round(N * pct / 100)` eligible sites positive.
- **BOP%**: default `init=none` operates **only on examined sides** (`bleeding_buccal !== null` / `bleeding_lingual !== null`). Pass `init=all` to initialize both sides on all probable target teeth.
- **PI% (4-site `[M, B, D, L]`)**: default `init=none` operates **only on examined sites** (`plaque[i] !== null`), keeping unexamined sites `_` (`null`). Pass `init=all` to initialize all 4 sites.

Examples:
```dsl
@ext.perio-dsl-random.bop 16,26,36 50%
@ext.perio-dsl-random.bop 16-18 50% init=all
@ext.perio-dsl-random.bop UPPER 25% init=all
@ext.perio-dsl-random.bop LOWER 40%
@ext.perio-dsl-random.bop ALL 30%
@ext.perio-dsl-random.pi 16,26,36 50%
@ext.perio-dsl-random.pi 16-18 50% init=all
@ext.perio-dsl-random.pi UPPER 40%
@ext.perio-dsl-random.pi LOWER 50% init=all
@ext.perio-dsl-random.pi ALL 35.5% init=all
```

## 4. Determinism & Composition

- Reuses the core `seed` option; each statement derives an independent deterministic stream via `stmtSeq`.
- `@ext.perio-dsl-random.*` statements execute after `default` and `preset normal`, composing directly with v1.0.0 generation rules.

## 5. Runtime Isolation

- Package format: `.pdslx` (Ed25519 signed)
- Runtime: zero-capability `wasm-v1` (zero imports, max 1 MiB linear memory, static arenas with zero heap growth)
- Core re-validation: all emitted DSL text is re-parsed and strictly validated by `@kqstone/perio-chart/dsl`
