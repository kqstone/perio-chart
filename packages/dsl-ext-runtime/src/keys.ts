/**
 * Trusted Ed25519 public keys and revocation list for `.pdslx` extension verification.
 *
 * SECURITY:
 * - NO private keys are ever stored in this repository.
 * - Production follows a two-tier hierarchy:
 *     1) Offline cold-stored master root key signs time-bounded subkey certificates (`keyCert`).
 *     2) Release subkey signs `manifest.json` inside each `.pdslx` and `extensions-registry.json`.
 * - Self-hosted deployments may inject organization-owned public keys via
 *   `extraTrustedPubkeys` (server env: `PERIO_EXTRA_EXT_PUBKEYS`), which are marked
 *   `trustLevel: 'custom'` so admins/users always distinguish them from official signatures.
 */

/**
 * Official master root Ed25519 public keys (keyId -> 64-char hex or base64 raw 32-byte key).
 * TODO: inject production Ed25519 master root public key before releasing official extensions.
 */
export const TRUSTED_EXTENSION_ROOT_PUBKEYS: Readonly<Record<string, string>> = {};

/**
 * Official release signing subkey Ed25519 public keys (keyId -> 64-char hex or base64 raw 32-byte key).
 * Used when verifying packages directly without a chained `keyCert`.
 * TODO: inject production Ed25519 public keys before release.
 */
export const TRUSTED_EXTENSION_PUBKEYS: Readonly<Record<string, string>> = {};

/**
 * Revoked signing key IDs (both root and subkey IDs).
 * Any package or registry signed with a key listed here is immediately rejected.
 */
export const REVOKED_EXTENSION_KEY_IDS: ReadonlySet<string> = new Set<string>([]);

export interface SubkeyCertificate {
  readonly schemaVersion: 1;
  readonly keyId: string;
  readonly rootKeyId: string;
  readonly algorithm: 'Ed25519';
  /** Raw 32-byte Ed25519 subkey public key encoded as base64 or hex. */
  readonly publicKey: string;
  /** ISO-8601 UTC start timestamp. */
  readonly notBefore: string;
  /** ISO-8601 UTC expiry timestamp. */
  readonly notAfter: string;
  /** Signature over canonical cert payload string made by `rootKeyId`. */
  readonly rootSignatureBase64: string;
}

export interface TrustOptions {
  /** Additional official-like keys injected only by tests or custom builds. */
  readonly trustedPubkeys?: Readonly<Record<string, string>>;
  readonly trustedRootPubkeys?: Readonly<Record<string, string>>;
  /** Organization-supplied custom Ed25519 public keys (labeled `trustLevel: 'custom'`). */
  readonly extraTrustedPubkeys?: Readonly<Record<string, string>>;
  readonly revokedKeyIds?: ReadonlySet<string>;
  /** Override clock for deterministic expiry tests. */
  readonly now?: Date;
}

export function canonicalSubkeyCertMessage(cert: Omit<SubkeyCertificate, 'rootSignatureBase64'>): string {
  return [
    'PERIO-DSL-EXT-CERT-V1',
    `keyId=${cert.keyId}`,
    `rootKeyId=${cert.rootKeyId}`,
    `algorithm=${cert.algorithm}`,
    `publicKey=${cert.publicKey}`,
    `notBefore=${cert.notBefore}`,
    `notAfter=${cert.notAfter}`,
  ].join('\n');
}
