/**
 * Trusted Ed25519 public keys and revocation list for `.pdslx` extension verification.
 *
 * SECURITY:
 * - NO private keys are ever stored in this repository.
 * - Production uses Plan B (single-tier CI Secret Ed25519):
 *     1) A single official signing keypair signs both `manifest.json` inside
 *        each `.pdslx` and `extensions-registry.json`.
 *     2) The private key lives exclusively in CI Secrets
 *        (`DSL_EXT_SIGNING_PRIVATE_KEY_B64` + `DSL_EXT_SIGNING_KEY_ID`).
 *     3) `TRUSTED_EXTENSION_PUBKEYS` maps `keyId -> publicKey` and may hold
 *        multiple active entries concurrently to support key rotation transitions.
 * - Self-hosted deployments may inject organization-owned public keys via
 *   `extraTrustedPubkeys` (server env: `PERIO_EXTRA_EXT_PUBKEYS`), which are marked
 *   `trustLevel: 'custom'` so admins/users always distinguish them from official signatures.
 */

/**
 * Official release signing Ed25519 public keys (keyId -> 64-char hex or base64 raw 32-byte key).
 * Multiple keyIds may coexist during rotation transitions.
 * TODO: inject production Ed25519 public keys before release.
 */
export const TRUSTED_EXTENSION_PUBKEYS: Readonly<Record<string, string>> = {
  'release-2026': 'I43ljuZuDkVIOKkISzYVYp1oOKVnYEaX7v5Z78BQDUM=',
};

/**
 * Revoked signing key IDs.
 * Any package or registry signed with a key listed here is immediately rejected.
 */
export const REVOKED_EXTENSION_KEY_IDS: ReadonlySet<string> = new Set<string>([]);

export interface TrustOptions {
  /** Additional official-like keys injected only by tests or custom builds. */
  readonly trustedPubkeys?: Readonly<Record<string, string>>;
  /** Organization-supplied custom Ed25519 public keys (labeled `trustLevel: 'custom'`). */
  readonly extraTrustedPubkeys?: Readonly<Record<string, string>>;
  readonly revokedKeyIds?: ReadonlySet<string>;
}
