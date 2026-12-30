# PerioDSL 扩展包签名与密钥管理指南

> **安全红线**：本仓库永远不存放任何 Ed25519 私钥。生产主根密钥必须由维护者离线冷存（断网、加密备份），发布签名子密钥仅存放于受人工审批保护的发布环境 Secret 或离线签名机。

## 1. 双层 Ed25519 密钥体系

1. **主根密钥（Master Root Key）**：长期有效，离线冷存，仅用于签发子密钥证书（`keyCert`）与紧急吊销旧子密钥。
2. **发布子密钥（Release Subkey）**：带明确有效期（建议 180–365 天），拥有独立 `keyId`，用于签发 `.pdslx` 包内 `manifest.json` 和目录索引 `extensions-registry.json`。
3. **验证端公钥注入点**：
   - 前端与共享运行时：[`packages/dsl-ext-runtime/src/keys.ts`](../packages/dsl-ext-runtime/src/keys.ts)（`TRUSTED_EXTENSION_ROOT_PUBKEYS`、`TRUSTED_EXTENSION_PUBKEYS`、`REVOKED_EXTENSION_KEY_IDS`）
   - Python API 后端：`apps/api/app/dsl_ext_service.py`（同名常量，Phase C 落地）
   - Desktop 主进程：`apps/desktop/dslExtensions.mjs`（同名常量，Phase C 落地）
   - 机构自部署额外公钥：环境变量 `PERIO_EXTRA_EXT_PUBKEYS`（验签通过时显式标记 `trustLevel: 'custom'`，与官方签名区分）

## 2. 离线生成主根密钥与子密钥

> 以下命令请将 `--out-dir` 指向仓库**之外**的受保护离线目录，切勿提交私钥文件。

```bash
# 先构建共享运行时 CLI 产物（dist/）
pnpm --filter @kqstone/dsl-ext-runtime run build

# 生成主根密钥（离线冷存）
node scripts/dsl-ext-keys.mjs keygen \
  --key-id root-2026 \
  --out-dir /path/to/offline-keystore

# 生成发布子密钥
node scripts/dsl-ext-keys.mjs keygen \
  --key-id release-2026-q1 \
  --out-dir /path/to/offline-keystore

# 使用主根私钥签发有效期 365 天的子密钥证书
node scripts/dsl-ext-keys.mjs issue-cert \
  --root-key-id root-2026 \
  --root-priv /path/to/offline-keystore/root-2026.priv.json \
  --sub-key-id release-2026-q1 \
  --sub-pub /path/to/offline-keystore/release-2026-q1.pub.json \
  --days 365 \
  --out /path/to/offline-keystore/release-2026-q1.cert.json
```

> 产物 `packages/dsl-ext-runtime/dist/` 已被 `.gitignore` 忽略，本地与 CI 均通过上述命令构建。

## 3. 注入生产公钥

将 `root-2026.pub.json` 中的 `publicKeyBase64`（或 `publicKeyHex`）填入：

- `packages/dsl-ext-runtime/src/keys.ts` -> `TRUSTED_EXTENSION_ROOT_PUBKEYS`
- `apps/api/app/dsl_ext_service.py` -> `TRUSTED_EXTENSION_ROOT_PUBKEYS`
- `apps/desktop/dslExtensions.mjs` -> `TRUSTED_EXTENSION_ROOT_PUBKEYS`

若采用直连子密钥模式（不附带 `keyCert`），则将子密钥公钥填入对应的 `TRUSTED_EXTENSION_PUBKEYS`。

## 4. 吊销泄露或过期密钥

一旦怀疑某子密钥泄露：

1. 将其 `keyId` 加入上述三处 `REVOKED_EXTENSION_KEY_IDS`；
2. 尽快发布新版客户端/服务端；
3. 使用离线主根密钥签发新 `keyId` 子密钥并重新签名受影响的 `.pdslx` 与 `extensions-registry.json`。

## 5. CI 发布工作流 Secret 占位名

[`.github/workflows/dsl-ext-release.yml`](../.github/workflows/dsl-ext-release.yml) 仅引用以下占位名，不在仓库中填写任何真值：

- `DSL_EXT_SIGNING_KEY_ID`
- `DSL_EXT_SIGNING_PRIVATE_KEY_B64`
- `DSL_EXT_SUBKEY_CERT_JSON`（可选，双层证书链推荐配置）

## 6. 自部署机构自定义公钥

自部署管理员可通过环境变量注入机构自有 Ed25519 公钥（支持 JSON 对象或 `keyId=base64OrHex` 逗号分隔）：

```env
PERIO_EXTRA_EXT_PUBKEYS={"org-key-1":"<32-byte-ed25519-pubkey-base64-or-hex>"}
```

使用机构公钥签名的扩展包在管理台与客户端均会显式标注为「非官方签名（机构自定义密钥）」。
