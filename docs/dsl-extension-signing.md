# PerioDSL 扩展包签名与密钥管理指南（方案 B：单一 CI Secret Ed25519）

> **安全红线**：本仓库永远不存放任何 Ed25519 私钥。生产签名私钥仅存放于受人工审批保护的 GitHub Environment Secret 中，绝不提交进 Git、PR、日志或构建产物。

## 1. 方案 B 单层 Ed25519 签名架构

本仓库采用 **方案 B（单一 CI Secret Ed25519）**：

1. **单一官方签名密钥对**：发布工作流直接使用一对 Ed25519 密钥签发 `.pdslx` 包内 `manifest.json` 以及目录索引 `extensions-registry.json`（生成 `signature.sig` / `extensions-registry.sig`）。
2. **无分层证书结构**：不维护离线根密钥、不签发或校验任何扩展证书字段。验签端对 `signature.sig`（及 `extensions-registry.sig`）执行严格字段白名单校验，仅允许：
   - `keyId`（非空字符串）
   - `algorithm`（固定 `"Ed25519"`）
   - `signatureBase64`（非空 Base64 字符串）
   - `signedAt`（非空时间字符串）
   - 携带任何未知字段的签名信封一律 fail-closed 拒绝（错误码 `INVALID_SIGNATURE`）。
3. **单一官方公钥表 `TRUSTED_EXTENSION_PUBKEYS`**：映射 `keyId -> 32 字节 raw Ed25519 公钥（Base64 或 64 位 Hex）`，允许多个 `keyId` 并存，以便计划内换钥时新旧过渡。当前仓库三处均留空 `TODO`，待维护者注入生产公钥。
4. **保留的两项独立安全机制**：
   - `REVOKED_EXTENSION_KEY_IDS`：吊销名单，命中的 `keyId` 即使存在于官方表或机构自定义表中也立即拒绝（`KEY_REVOKED`）。
   - `PERIO_EXTRA_EXT_PUBKEYS`（及 `extraTrustedPubkeys` 参数）：自部署机构自定义公钥注入通道，验签通过时显式标记 `trustLevel: 'custom'`，与官方签名区分。

## 2. 生成 Ed25519 密钥对

> 以下命令请将 `--out-dir` 指向仓库**之外**的受保护目录（如 `~/.config/perio-ext-keys`），生成后将私钥存入密码管理器并配置进 CI Secret，随后安全删除本地明文私钥或离线加密备份。

```bash
# 先构建共享运行时 CLI 产物（dist/）
pnpm --filter @kqstone/dsl-ext-runtime run build

# 生成发布签名密钥对（切勿将输出目录设为仓库内路径）
node scripts/dsl-ext-keys.mjs keygen \
  --key-id release-2026 \
  --out-dir /path/to/secure-keystore
```

执行后会生成两个文件：

- `release-2026.pub.json`：含 `publicKeyBase64` 与 `publicKeyHex`（公开，用于注入下方三处代码）
- `release-2026.priv.json`：含 `privateKeyBase64`（权限 `0600`，**绝不提交**，仅用于写入 CI Secret）

> 产物 `packages/dsl-ext-runtime/dist/` 已被 `.gitignore` 忽略，本地与 CI 均通过上述命令构建。

## 3. 将私钥配置进 CI Secret

在 GitHub 仓库的 **Settings -> Environments -> `dsl-ext-release`**（建议开启 Required reviewers 人工审批保护）中配置且仅配置以下两个 Secret：

- `DSL_EXT_SIGNING_KEY_ID`：例如 `release-2026`
- `DSL_EXT_SIGNING_PRIVATE_KEY_B64`：`release-2026.priv.json` 中的 `privateKeyBase64` 字段值（32 字节 raw Ed25519 种子）

[`.github/workflows/dsl-ext-release.yml`](../.github/workflows/dsl-ext-release.yml) 仅读取这两个 Secret：

1. 用 `trap` 保证临时私钥文件 `/tmp/dsl-ext-key.b64` 在步骤退出时立即 `shred -u` / 删除；
2. 直接调用 `extensions/dsl-random/scripts/build-pdslx.mjs` 签名并打包 `.pdslx`；
3. 生成 `extensions-registry.json` 并调用 `scripts/dsl-ext-keys.mjs sign-registry` 生成 `extensions-registry.sig`；
4. 上传 `.pdslx`、`extensions-registry.json`、`extensions-registry.sig` 三个构建产物。

## 4. 注入生产公钥（三处必须保持一致）

将 `release-2026.pub.json` 中的 `publicKeyBase64`（或 `publicKeyHex`）**同步填入**以下三处的 `TRUSTED_EXTENSION_PUBKEYS`：

1. 共享运行时（Web / Mobile / CLI）：[`packages/dsl-ext-runtime/src/keys.ts`](../packages/dsl-ext-runtime/src/keys.ts) -> `TRUSTED_EXTENSION_PUBKEYS`
2. Python API 后端：[`apps/api/app/dsl_ext_service.py`](../apps/api/app/dsl_ext_service.py) -> `TRUSTED_EXTENSION_PUBKEYS`
3. Desktop 主进程：[`apps/desktop/dslExtensions.mjs`](../apps/desktop/dslExtensions.mjs) -> `TRUSTED_EXTENSION_PUBKEYS`

示例：

```ts
export const TRUSTED_EXTENSION_PUBKEYS: Readonly<Record<string, string>> = {
  'release-2026': '<publicKeyBase64-or-64char-hex>',
};
```

> 若以上三处保持为空（当前占位状态），所有官方扩展包都会被 fail-closed 拒绝（`UNTRUSTED_KEY`）。

## 5. 换钥与吊销流程

> **方案 B 的明确代价**：由于签名公钥与吊销名单内置在客户端和服务端代码中，**无论计划内换钥还是紧急吊销泄露密钥，都必须发布新版 Web / API / Desktop / Mobile 更新内置的 `TRUSTED_EXTENSION_PUBKEYS` 与 `REVOKED_EXTENSION_KEY_IDS`**；未升级的旧版本端在升级前无法信任新 `keyId`，也无法感知新增的吊销条目。

### 5.1 计划内换钥（新旧双钥过渡）

1. 生成新密钥对（例如 `release-2027`）；
2. 在上述三处 `TRUSTED_EXTENSION_PUBKEYS` 中**保留旧钥并追加新钥**（两把 `keyId` 并存），发布一版客户端/服务端；
3. 待主要用户完成升级后，将 GitHub Environment `dsl-ext-release` 中的 `DSL_EXT_SIGNING_KEY_ID` 和 `DSL_EXT_SIGNING_PRIVATE_KEY_B64` 切换为新钥；
4. 后续新发布的 `.pdslx` 与 `extensions-registry.json` 将由新钥直接签名；
5. 当不再需要验证历史旧包时，可在后续版本中从 `TRUSTED_EXTENSION_PUBKEYS` 移除旧钥。

### 5.2 紧急吊销（疑似私钥泄露）

1. 立即撤销/清空 CI Environment 中的泄露 Secret；
2. 生成新密钥对（例如 `release-2026-r2`）；
3. 同步更新上述三处代码：
   - 将泄露的 `keyId` 加入 `REVOKED_EXTENSION_KEY_IDS`；
   - 将新 `keyId -> pubkey` 加入 `TRUSTED_EXTENSION_PUBKEYS`；
4. 尽快发布新版 Web / API / Desktop / Mobile，并公告用户升级；
5. 更新 CI Secret 为新钥，重新签名受影响的 `.pdslx` 与 `extensions-registry.json`。

## 6. 本地打包、签名与验签命令

```bash
# 0. 构建共享运行时
pnpm --filter @kqstone/dsl-ext-runtime run build

# 1. 本地临时测试打包（内存随机密钥，仅供本地验证，禁止分发）
node extensions/dsl-random/scripts/build-pdslx.mjs --ephemeral

# 2. 使用外部私钥文件打包并签名 perio-dsl-random
node extensions/dsl-random/scripts/build-pdslx.mjs \
  --skip-wasm \
  --key-id release-2026 \
  --priv /path/to/secure-keystore/release-2026.priv.json \
  --out /tmp/perio-dsl-random-1.0.0.pdslx

# 3. 通用扩展包签名命令
node scripts/dsl-ext-keys.mjs sign-pdslx \
  --manifest extensions/dsl-random/manifest.template.json \
  --files-dir extensions/dsl-random \
  --key-id release-2026 \
  --priv /path/to/secure-keystore/release-2026.priv.json \
  --out /tmp/ext.pdslx

# 4. 签名目录索引 extensions-registry.json
node scripts/dsl-ext-keys.mjs sign-registry \
  --registry /tmp/extensions-registry.json \
  --key-id release-2026 \
  --priv /path/to/secure-keystore/release-2026.priv.json \
  --out /tmp/extensions-registry.sig

# 5. 本地验签（可加 --revoke <keyId> 测试吊销拒绝）
node scripts/dsl-ext-keys.mjs verify-pdslx \
  --file /tmp/perio-dsl-random-1.0.0.pdslx \
  --pubkey release-2026=<publicKeyBase64-or-hex>
```

## 7. 自部署机构自定义公钥

自部署管理员可通过环境变量注入机构自有 Ed25519 公钥（支持 JSON 对象或 `keyId=base64OrHex` 逗号分隔）：

```env
PERIO_EXTRA_EXT_PUBKEYS={"org-key-1":"<32-byte-ed25519-pubkey-base64-or-hex>"}
```

使用机构公钥签名的扩展包在管理台与客户端均会显式标注为「非官方签名（机构自定义密钥）」（`trustLevel: 'custom'`），且同样受 `REVOKED_EXTENSION_KEY_IDS` 吊销约束。

## 8. 签名目录发布（`dsl-ext-registry`）、包级吊销与 NAS 镜像同步

1. **双层 Release 托管（拍板 1A）**：
   - 每个扩展包发版进入不可变版本 Release `dsl-ext-<id>-<version>`，资产为 `<id>-<version>.pdslx`。
   - 统一目录位于固定滚动 Release `dsl-ext-registry`，资产为 `extensions-registry.json` 与 `extensions-registry.sig`。
   - 多扩展发布通过 `scripts/dsl-ext-registry.mjs upsert` 先验签旧目录再按 `id` 合并（写入 NAS 镜像优先、GitHub 回退的双源 `urls`，拍板 2B），生成单调递增 `generatedAt` 并自检签名。
2. **包/版本级吊销（无需客户端发版）**：
   - 在仓库 `extensions/registry.meta.json` 的 `revokedExtensions` 中登记 `id`、`version`（可选）、`sha256`（可选）、`reason` 与 `revokedAt`；
   - 通过 `workflow_dispatch` 勾选 `registry_only=true` 重签并更新 `dsl-ext-registry` Release；客户端刷新目录后立即标红禁用并跳过加载。
3. **NAS 国内镜像拉取同步**：
   - 在 NAS 或运维机执行拉取式同步脚本（不在 NAS 本地改写 JSON，保持签名原封不动）：
     ```bash
     DOWNLOAD_PATH=/path/to/downloads ./scripts/sync-dsl-ext-to-nas.sh
     ```
   - 脚本会先校验 `extensions-registry.sig` 与每个 `.pdslx` 的 SHA-256，先原子落盘 `.pdslx`，最后再原子替换 `extensions-registry.json` 与 `extensions-registry.sig`。
