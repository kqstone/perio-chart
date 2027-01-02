# perio-dsl-rules (Declarative Rules Extension v1.0.0)

> **Non-clinical notice**: This extension derives flags and grades from declarative rules. Outputs are **NOT direct clinical measurements** and are strictly for teaching, demos, simulation, and testing.

## 1. Syntax

```dsl
@ext.perio-dsl-rules.apply [<teeth>] [<site>] <condition> => <action>[ <action>...] [; <rule2> ...]
```

Aliases: `.rule` or bare `@ext.perio-dsl-rules <rule>`.

- **Target `<teeth>`** (optional, default `ALL`, intersected with `@scope`): single FDI (`16`), same-quadrant range (`11-16`), list (`16,26`), or group (`ALL`, `UPPER`, `LOWER`, `MOLARS`, `PREMOLARS`, `ANTERIOR`, `POSTERIOR`, `UR`/`UL`/`LL`/`LR`, `Q1`-`Q4`, etc.).
- **Site filter `<site>`** (optional, standalone or attached to condition metric like `pd.prox>4`): `.b`, `.l`, `.prox`, `.m`, `.d`, `.c`/`.mid`, `.mb`, `.bc`, `.db`, `.ml`, `.lc`, `.dl` (default all 6 sites).
- **Condition**:
  - Numeric: `(pd|gm|cal|mob|ktw|furc)[.<site>] (>|>=|<|<=|=|!=) <int>` (optional whitespace around operator).
  - Boolean: `(pi|bop|sup)[.<site>](+|-|=+|=-|=true|=false)`.
  - `CAL = PD + GM` matching core semantics; if either `PD` or `GM` is `null`, `CAL` is blank and does not trigger.
- **Action(s)** (one or more space-separated actions):
  - Flags: `bop+` / `bop-`, `sup+` / `sup-`, `pi+` / `pi-`
  - Values: `mob=<0..3>`, `furc[.b|.l|.ml|.dl]=<0..4>`, `pd=<0..19>`, `gm=<-19..19>`, `ktw=<0..15>`
- **Sequential override**: rules separated by `;` or across multiple lines run in order on the working chart; later rules override earlier rules on the same field.

## 2. Rule Categories

1. **PD threshold -> BOP**: `pd>4 => bop+`, `16,26 pd.prox>=5 => bop+`, `pd<=2 => bop-`.
2. **PI positive -> BOP** (4-site `[M, B, D, L]` mapping to 6-site BOP, aligned with core `where` semantics):
   - `PI[0]` (`M`) -> `BOP.MB`, `BOP.ML` (`bleeding_buccal[0]`, `bleeding_lingual[0]`)
   - `PI[1]` (`B`) -> `BOP.BC` (`bleeding_buccal[1]`)
   - `PI[2]` (`D`) -> `BOP.DB`, `BOP.DL` (`bleeding_buccal[2]`, `bleeding_lingual[2]`)
   - `PI[3]` (`L`) -> `BOP.LC` (`bleeding_lingual[1]`)
   - Only the triggered side(s) are initialized when currently `null` (e.g., `B` initializes only buccal; `L` initializes only lingual; `M`/`D` initialize both sides because they map to both buccal and lingual proximal sites). Unexamined `PI` (`null`) never triggers.
3. **CAL threshold -> MOB**: `cal>=5 => mob=2`, `cal>=4 => mob=1; cal>=6 => mob=3`. Null `PD` or `GM` never triggers.
4. **CAL threshold -> FURC**: `cal>=5 => furc=2`, `cal.b>=6 => furc.b=3`. Applies **only** to multi-rooted non-implant molars (`16-18, 26-28, 36-38, 46-48`); single-rooted teeth, implants, and non-probable teeth are silently skipped. `furc.ml`/`furc.dl` skip lower molars.

## 3. Unexamined-Side Initialization (Contrast with `perio-dsl-random`)

- **Rules (explicit action)**: when a rule triggers `bop+`/`bop-` or `sup+`/`sup-`, **only the triggered side** is initialized from `null` to `[false, false, false]` before applying matched sites. The opposite side remains `null` if untouched.
- **Random (`perio-dsl-random`)**: `bop %` and `pi %` do **not** initialize unexamined sides/sites by default (unless `init=all` is passed).

## 4. Runtime Isolation

- Package format: `.pdslx` (Ed25519 signed)
- Runtime: zero-capability `wasm-v1` (zero imports, max 1 MiB linear memory, static arenas with zero heap growth)
- Core re-validation: all emitted DSL text is re-parsed and strictly validated by `@kqstone/perio-chart/dsl`
