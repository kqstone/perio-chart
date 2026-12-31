# perio-dsl-random（随机区间模拟扩展 v1.1.0）

> **非临床声明**：本扩展仅供教学、演示、模拟与测试使用，所生成的数据**不是真实临床测量记录**，严禁冒充真实患者病历。

## 1. 区间采样语法（v1.0.0 起）

- 范围区间：`16 pd.prox=5-8`、`11 gm.b=-3-1`
- 稳定控制后缀：
  - `~s`：按位点稳定哈希（增删其他牙规则不漂移）
  - `~t`：逐牙一致随机（同牙位点同值）
  - `~adj`：邻牙平滑相关（同颌相邻牙位趋势接近）
- 相对增减区间（核心严格校验、不截断）：`@ovr 11 pd-=1-4~s`、`@ovr 11 pd+=1-2~s`
- 默认值区间：`default pd=2-4~adj`

## 2. 随机变化量指令（v1.1.0 新增）

```dsl
@ext.perio-dsl-random.delta [<teeth>] <field>[.<site>]=<lo>..<hi>[~s|~t|~adj] ... [p=<0..1|0%..100%>] [mean=<num>] [ktw=<on|off>] [ktw_p=<0..1|0%..100%>] [ktw_scale=<num>] [ktw_amp=<lo>..<hi|n>]
```

- **牙位范围 `<teeth>`**（可选，默认 `ALL`，始终与当前 `@scope` 取交集）：单牙（`16`）、同象限区间（`11-16`）、列表（`16,26`）或牙群（`ALL`、`UPPER`、`LOWER`、`MOLARS`、`PREMOLARS`、`ANTERIOR`、`POSTERIOR`、`UR`/`UL`/`LL`/`LR`、`Q1`-`Q4` 等）。
- **变化字段**（至少一项，支持正负数，`lo <= hi`）：
  - `pd[.<site>]=<lo>..<hi>[~s|~t|~adj]`：位点选择器支持 `.b`、`.l`、`.prox`、`.m`、`.d`、`.c`/`.mid`、`.mb`、`.bc`、`.db`、`.ml`、`.lc`、`.dl`（默认全部 6 位点）。
  - `gm[.<site>]=<lo>..<hi>[~s|~t|~adj]`：同上。
  - `mob=<lo>..<hi>[~s|~t]`：牙级松动度变化。
  - `ktw=<lo>..<hi>[~s|~t]`：直接指定牙级 KTW/KMW 变化（与 `ktw=on|off` 联动开关互斥）。
- **分布参数**：
  - `p`：每个位点/牙触发变化的概率（默认 `1.0`，支持小数 `0.5` 或百分比 `50%`）。
  - `mean`：可选目标均值（落在 `[lo, hi]`），启用三角分布偏置；省略时在 `[lo, hi]` 上等概率整数采样。
- **GM → KTW / KMW 联动**（当包含 `gm` 变化时默认开启，可用 `ktw=off` 或 `ktw_link=off` 关闭）：
  - 仅作用于**非缺失/非桥体/非活动义齿**且**已有非空 `KTW/KMW` 值**的牙（包含天然牙 KTW 与种植体 KMW；`null` 绝不被填充）。
  - 以该牙**截断后实际 `gm` 变化量**为准（优先颊侧中央，其次颊侧变更位点均值，最后舌侧变更位点均值）：
    - GM 增大（退缩加剧）→ KTW 倾向**减小**；
    - GM 减小（龈缘改善）→ KTW 倾向**增大**；
    - 若实际 GM 变化为 `0`，不触发联动。
  - 联动概率 `ktw_p`（默认 `0.7`）；幅度由 `ktw_amp=<lo>..<hi>` 或 `max(1, round(|ΔGM| * ktw_scale))`（默认 `ktw_scale=1.0`，在 `[1, maxMag]` 均匀整数采样）决定。
  - 若同一条指令同时显式指定了 `ktw=<lo>..<hi>`，则以显式 KTW 变化为准，不再叠加联动。
- **边界截断与空值语义**（变化量语义下截断合理）：
  - 变化后自动截断到合法范围：`PD 0..19`、`GM -19..19`（`-0` 归一化为 `0`）、`MOB 0..3`、`KTW 0..15`。
  - **空值（`null` 未录）不参与变化、不被填值**；未检查的 BOP/SUP/PI 不被初始化。
  - 缺失牙、桥体、活动义齿自动跳过。

示例：
```dsl
@perio 2
default pd=3-5~s gm=-1-2~s
@ext.perio-dsl-random.delta pd=-2..1~s gm=-1..2~s p=0.8 mean=-0.5 ktw_p=0.7
@ext.perio-dsl-random.delta 16,26 mob=-1..2~t
@ext.perio-dsl-random.delta ANTERIOR gm.b=1..2~s ktw=off
```

## 3. 按目标阳性率随机 BOP% / PI%（v1.1.0 新增）

```dsl
@ext.perio-dsl-random.bop [<teeth>] <0..100>% [init=all|none]
@ext.perio-dsl-random.pi  [<teeth>] <0..100>% [init=all|none]
```

- **牙位范围 `<teeth>`**（可选，默认 `ALL`，始终与当前 `@scope` 取交集）：支持单牙（`16`）、明确牙位列表（`16,26,36`）、同象限范围（`16-18`）、组合写法（`16-18,26`）及既有牙群选择器（`UPPER`、`LOWER`、`ALL`、`Q1`-`Q4`、`UR`/`UL`/`LL`/`LR`、`MOLARS`、`PREMOLARS`、`ANTERIOR`、`POSTERIOR` 等）；非法 FDI 或跨象限范围会被拒绝。
- **作用域与未检查保护**：目标阳性数 `round(N * pct / 100)` **只在指定牙位的已检查侧/位点内计算与采样**；范围外牙位完全不动，未检查侧/位点默认不初始化（`init=none`）；显式传入 `init=all` 时，也**只初始化指定牙位**内的可探诊牙（缺失牙/桥体/活动义齿自动跳过）。
- **BOP%**：在目标牙 ∩ `@scope` 内的可探诊牙位点中，使用确定性种子 Fisher-Yates 洗牌精确挑选 `round(N * pct / 100)` 个阳性位点，使实际阳性率尽可能接近目标百分比。
  - 默认 `init=none`：**仅在已检查侧**（`bleeding_buccal !== null` / `bleeding_lingual !== null`）随机标阳/阴，未检查侧保持 `null`。
  - `init=all`：显式初始化目标范围内所有可探诊牙的颊/舌双侧 BOP。
- **PI%（PCR 4 位点 `[M, B, D, L]`）**：同样精确挑选 `round(N * pct / 100)` 个阳性位点。
  - 默认 `init=none`：**仅在已检查位点**（`plaque[i] !== null`）随机标阳/阴，未检查位点保持 `_`（`null`）。
  - `init=all`：显式初始化目标范围内所有可探诊牙的全部 4 个 PI 位点。

示例：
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

## 4. 确定性与可组合性

- 沿用核心 `seed` 机制：相同 `seed` 与输入下结果逐位一致，多条变化/比例指令通过内部 `stmtSeq` 派生独立随机流。
- `@ext.perio-dsl-random.*` 语句在 `default` 与 `preset normal` 之后按文档顺序执行，因此可直接与生成类指令组合（如先用 `default pd=3-5~s gm=0-2~s` 生成基线，再用 `.delta` 与 `.bop`/`.pi` 演进模拟复查结果）。

## 5. 运行安全

- 封装格式：`.pdslx`（Ed25519 签名验证）
- 运行形态：`wasm-v1` 零能力 WebAssembly（零 host imports，线性内存硬限 1 MiB，静态缓冲区零堆分配）
- 核心二次校验：所有输出 DSL 均由 `@kqstone/perio-chart/dsl` 核心重新解析并强制校验值域与类型
