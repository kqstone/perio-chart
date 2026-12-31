# perio-dsl-rules（声明式联动规则扩展 v1.0.0）

> **非临床声明**：本扩展按规则自动派生标记或分级，结果**并非直接临床测量记录**，仅供教学、演示、模拟与测试使用，严禁冒充真实患者病历。

## 1. 语法总览

```dsl
@ext.perio-dsl-rules.apply [<teeth>] [<site>] <condition> => <action>[ <action>...] [; <rule2> ...]
```

也支持别名动词 `.rule` 或省略动词 `@ext.perio-dsl-rules <rule>`。

- **牙位范围 `<teeth>`**（可选，默认 `ALL`，始终与当前 `@scope` 取交集）：单牙（`16`）、同象限区间（`11-16`）、列表（`16,26`）或牙群（`ALL`、`UPPER`、`LOWER`、`MOLARS`、`PREMOLARS`、`ANTERIOR`、`POSTERIOR`、`UR`/`UL`/`LL`/`LR`、`Q1`-`Q4` 等）。
- **位点范围 `<site>`**（可选，可独立写在牙位后或附着于条件指标后如 `pd.prox>4`）：`.b`、`.l`、`.prox`、`.m`、`.d`、`.c`/`.mid`、`.mb`、`.bc`、`.db`、`.ml`、`.lc`、`.dl`（默认全部 6 位点）。
- **条件 `<condition>`**：
  - 数值条件：`(pd|gm|cal|mob|ktw|furc)[.<site>] (>|>=|<|<=|=|!=) <整数>`（比较符两侧允许空格）
  - 布尔条件：`(pi|bop|sup)[.<site>](+|-|=+|=-|=true|=false)`
  - `CAL = PD + GM`：与核心口径完全一致；任一为 `null`（未录）则 `CAL` 视为空，不触发规则。
- **动作 `<action>`**（一条规则可附带多个空格分隔的动作）：
  - 布尔动作：`bop+` / `bop-`（或 `bop=+`/`bop=-`）、`sup+` / `sup-`、`pi+` / `pi-`
  - 数值动作：`mob=<0..3>`、`furc[.b|.l|.ml|.dl]=<0..4>`、`pd=<0..19>`、`gm=<-19..19>`、`ktw=<0..15>`
- **多规则组合与覆盖**：
  - 同一行可用 `;` 分隔多条规则，也可写多行 `@ext.perio-dsl-rules.apply`。
  - 所有规则按书写顺序逐条在当前工作检查表上执行，**后条覆盖前条同字段**。

## 2. 四类核心规则与语义

### 2.1 PD 阈值标 BOP
```dsl
@ext.perio-dsl-rules.apply pd>4 => bop+
@ext.perio-dsl-rules.apply 16,26 pd.prox>=5 => bop+
@ext.perio-dsl-rules.apply pd<=2 => bop-
```
按位点独立判断；仅当对应位点 `PD` 非空且满足比较条件时触发。

### 2.2 PI 阳性标 BOP（4 位点 → 6 位点 BOP 映射，与核心 `where` 口径一致）

| PI 4 位点索引 | 含义 | 对应的 BOP 位点 |
| --- | --- | --- |
| `PI[0]` (`M`) | 近中 | 颊/舌侧近中 `BOP.MB`, `BOP.ML` (`bleeding_buccal[0]`, `bleeding_lingual[0]`) |
| `PI[1]` (`B`) | 颊侧 | 颊侧中央 `BOP.BC` (`bleeding_buccal[1]`) |
| `PI[2]` (`D`) | 远中 | 颊/舌侧远中 `BOP.DB`, `BOP.DL` (`bleeding_buccal[2]`, `bleeding_lingual[2]`) |
| `PI[3]` (`L`) | 舌侧 | 舌侧中央 `BOP.LC` (`bleeding_lingual[1]`) |

映射口径与核心 `where` 一致。若对应侧当前为 `null`，仅初始化实际触发的一侧（例如：`B` 仅初始化颊侧、`L` 仅初始化舌侧；`M`/`D` 因同时映射至颊/舌侧邻面位点而会初始化两侧）。未检查的 `PI` 位点（`null`）不会触发规则；阴性（`false`）不会触发 `pi+`，但可触发 `pi-`。

```dsl
@ext.perio-dsl-rules.apply pi+ => bop+
@ext.perio-dsl-rules.apply pi.l+ => bop+
```

### 2.3 CAL 阈值标 MOB
```dsl
@ext.perio-dsl-rules.apply cal>=5 => mob=2
@ext.perio-dsl-rules.apply cal>=4 => mob=1; cal>=6 => mob=3
```
任一目标位点同时拥有非空 `PD` 与 `GM` 且 `PD + GM` 满足条件时，设置该牙 `mobility`。空值不触发。

### 2.4 CAL 阈值标 FURC（多根磨牙保护）
```dsl
@ext.perio-dsl-rules.apply cal>=5 => furc=2
@ext.perio-dsl-rules.apply cal.b>=6 => furc.b=3
@ext.perio-dsl-rules.apply cal.l>=5 => furc.ml=2
```
- **仅作用于多根磨牙**（`16-18, 26-28, 36-38, 46-48`）且牙型非 `implant`/`missing`/`bridge`/`removable`。
- 单根牙与种植体自动跳过（不报错、不写入）。
- 上颌磨牙舌侧为双入口（`ML`, `DL`），下颌磨牙舌侧为单入口（`L`）；`furc.ml`/`furc.dl` 会自动跳过下颌磨牙。

## 3. 未检查态初始化语义（与 `perio-dsl-random` 对比）

- **本扩展（明示规则动作）**：当规则触发 `bop+`/`bop-` 或 `sup+`/`sup-` 时，若对应侧当前为 `null`（未检查），会**仅初始化该触发侧**（先设为 `[false, false, false]`，再写入命中位点）；对侧未触发时保持 `null`。
- **对比 `perio-dsl-random`**：随机比例 `bop %` / `pi %` 默认**不**初始化未检查侧/位点（除非显式传入 `init=all`），两者语义按各自职责刻意区分。

## 4. 运行安全

- 封装格式：`.pdslx`（Ed25519 签名验证）
- 运行形态：`wasm-v1` 零能力 WebAssembly（零 host imports，线性内存硬限 1 MiB，静态缓冲区零堆分配）
- 核心二次校验：所有输出 DSL 均由 `@kqstone/perio-chart/dsl` 核心重新解析并强制校验值域与类型
