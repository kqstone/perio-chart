/**
 * Unified DSL extension catalog model & state calculation.
 *
 * Shared across Web/Desktop/Mobile and kept extension-agnostic (zero
 * specific extension IDs or implementations).
 *
 * Decisions:
 * - 2B: Default registry sources order NAS mirror first, GitHub Release fallback.
 * - 6B: Regular updates keep enablement; consentVersion bump or risk/impact
 *       escalation triggers pause + re-consent.
 */
import {
  DSL_EXTENSION_API_VERSION,
  type DslClinicalDataImpact,
  type DslExtensionManifest,
  type DslExtensionRiskLevel,
} from '@kqstone/perio-chart/dsl';
import { REVOKED_EXTENSION_KEY_IDS } from './keys';
import type {
  ExtensionRegistry,
  ExtensionRegistryEntry,
  RegistrySource,
  RevokedExtensionRecord,
} from './registry';
import { CORE_HOST_VERSION, compareSemver, satisfiesSemverRange } from './version';

export const DEFAULT_REGISTRY_SOURCES: readonly RegistrySource[] = [
  {
    name: '国内镜像',
    registryUrl: 'https://periochart.gingiva.top:18443/api/downloads/extensions-registry.json',
    signatureUrl: 'https://periochart.gingiva.top:18443/api/downloads/extensions-registry.sig',
  },
  {
    name: 'GitHub',
    registryUrl: 'https://github.com/kqstone/perio-chart/releases/download/dsl-ext-registry/extensions-registry.json',
    signatureUrl: 'https://github.com/kqstone/perio-chart/releases/download/dsl-ext-registry/extensions-registry.sig',
  },
];

const RISK_RANK: Readonly<Record<DslExtensionRiskLevel, number>> = {
  low: 0,
  medium: 1,
  high: 2,
};

const IMPACT_RANK: Readonly<Record<DslClinicalDataImpact, number>> = {
  none: 0,
  derived: 1,
  synthetic: 2,
};

/**
 * Decision 6B escalation check:
 * Returns true only when upgrading requires pausing and re-checking the
 * single-checkbox informed consent modal (consentVersion incremented, or
 * riskLevel / clinicalDataImpact escalated).
 */
export function requiresReconsentOnUpgrade(
  prev: Pick<DslExtensionManifest, 'consentVersion' | 'riskLevel' | 'clinicalDataImpact'> | null | undefined,
  next: Pick<DslExtensionManifest, 'consentVersion' | 'riskLevel' | 'clinicalDataImpact'>,
): boolean {
  if (!prev) return false;
  const prevConsent = Number(prev.consentVersion ?? 1);
  const nextConsent = Number(next.consentVersion ?? 1);
  if (nextConsent > prevConsent) return true;
  if ((RISK_RANK[next.riskLevel] ?? 0) > (RISK_RANK[prev.riskLevel] ?? 0)) return true;
  if ((IMPACT_RANK[next.clinicalDataImpact] ?? 0) > (IMPACT_RANK[prev.clinicalDataImpact] ?? 0)) return true;
  return false;
}

export function findRevocationMatch(
  revokedList: readonly RevokedExtensionRecord[] | undefined,
  target: { readonly id: string; readonly version?: string; readonly sha256?: string },
): RevokedExtensionRecord | null {
  if (!revokedList || !revokedList.length) return null;
  const sha = target.sha256?.toLowerCase();
  for (const rec of revokedList) {
    if (rec.id !== target.id) continue;
    if (rec.sha256) {
      if (sha && rec.sha256.toLowerCase() === sha) return rec;
      continue;
    }
    if (rec.version) {
      if (target.version && rec.version === target.version) return rec;
      continue;
    }
    return rec;
  }
  return null;
}

export function isEntryCompatible(
  entry: Pick<ExtensionRegistryEntry, 'extApiVersion' | 'coreVersionRange'>,
  options: { readonly coreVersion?: string; readonly extApiVersion?: number } = {},
): { compatible: boolean; reason?: string } {
  const hostCore = options.coreVersion ?? CORE_HOST_VERSION;
  const hostApi = options.extApiVersion ?? DSL_EXTENSION_API_VERSION;
  if (entry.extApiVersion !== hostApi) {
    return {
      compatible: false,
      reason: `需要扩展接口 v${entry.extApiVersion}（当前宿主为 v${hostApi}），请升级应用或使用兼容版本的扩展包`,
    };
  }
  if (!satisfiesSemverRange(hostCore, entry.coreVersionRange)) {
    return {
      compatible: false,
      reason: `需要 PerioDSL 核心 ${entry.coreVersionRange}（当前为 v${hostCore}）`,
    };
  }
  return { compatible: true };
}

export interface InstalledExtensionSnapshot {
  readonly id: string;
  readonly version: string;
  readonly manifest: DslExtensionManifest;
  readonly packageSha256: string;
  readonly trustLevel: 'official' | 'custom';
  readonly signingKeyId?: string;
  readonly enabled: boolean;
  readonly consentedVersion?: string | null;
  readonly reconsentRequired?: boolean;
  readonly previousVersion?: string | null;
  readonly canRollback?: boolean;
}

export type ExtensionCatalogStatus =
  | 'revoked'
  | 'installed_enabled'
  | 'installed_disabled'
  | 'incompatible'
  | 'not_installed';

export type ExtensionUpdateStatus =
  | 'none'
  | 'available'
  | 'incompatible'
  | 'revoked';

export interface ExtensionCatalogItem {
  readonly id: string;
  readonly origin: 'registry' | 'local_only';
  readonly status: ExtensionCatalogStatus;
  readonly updateStatus: ExtensionUpdateStatus;
  readonly installed?: InstalledExtensionSnapshot;
  readonly remote?: ExtensionRegistryEntry;
  readonly availableVersion?: string;
  readonly releaseNotes?: { readonly zh: string; readonly en?: string };
  readonly registryHashMismatch: boolean;
  readonly revocationReason?: string;
  readonly incompatibilityReason?: string;
  readonly reconsentOnUpdate: boolean;
}

const STATUS_SORT_ORDER: Readonly<Record<ExtensionCatalogStatus, number>> = {
  revoked: 0,
  installed_enabled: 1,
  installed_disabled: 2,
  not_installed: 3,
  incompatible: 4,
};

/**
 * Merge a verified remote registry with locally installed extension snapshots
 * into a deterministic catalog view model shared by all clients.
 */
export function buildExtensionCatalog(
  registry: ExtensionRegistry | null,
  installed: readonly InstalledExtensionSnapshot[],
  options: {
    readonly coreVersion?: string;
    readonly extApiVersion?: number;
    readonly revokedKeyIds?: ReadonlySet<string>;
  } = {},
): ExtensionCatalogItem[] {
  const revokedKeys = options.revokedKeyIds ?? REVOKED_EXTENSION_KEY_IDS;
  const revokedList = registry?.revokedExtensions ?? [];
  const installedById = new Map(installed.map((item) => [item.id, item]));
  const remoteById = new Map((registry?.extensions ?? []).map((item) => [item.id, item]));
  const allIds = Array.from(new Set([...installedById.keys(), ...remoteById.keys()]));

  const items: ExtensionCatalogItem[] = [];
  for (const id of allIds) {
    const local = installedById.get(id);
    const remote = remoteById.get(id);
    const origin: 'registry' | 'local_only' = remote ? 'registry' : 'local_only';

    let status: ExtensionCatalogStatus;
    let revocationReason: string | undefined;
    let incompatibilityReason: string | undefined;

    if (local) {
      const keyRevoked = Boolean(local.signingKeyId && revokedKeys.has(local.signingKeyId));
      const pkgRevoked = findRevocationMatch(revokedList, {
        id: local.id,
        version: local.version,
        sha256: local.packageSha256,
      });
      if (keyRevoked) {
        status = 'revoked';
        revocationReason = `签名密钥 "${local.signingKeyId}" 已被吊销，请立即卸载该扩展`;
      } else if (pkgRevoked) {
        status = 'revoked';
        revocationReason = pkgRevoked.reason.zh;
      } else {
        status = local.enabled ? 'installed_enabled' : 'installed_disabled';
      }
    } else if (remote) {
      const remoteRevoked = findRevocationMatch(revokedList, {
        id: remote.id,
        version: remote.version,
        sha256: remote.sha256,
      });
      if (remoteRevoked) {
        status = 'revoked';
        revocationReason = remoteRevoked.reason.zh;
      } else {
        const compat = isEntryCompatible(remote, options);
        if (!compat.compatible) {
          status = 'incompatible';
          incompatibilityReason = compat.reason;
        } else {
          status = 'not_installed';
        }
      }
    } else {
      continue;
    }

    let updateStatus: ExtensionUpdateStatus = 'none';
    let availableVersion: string | undefined;
    let releaseNotes: { readonly zh: string; readonly en?: string } | undefined;
    let registryHashMismatch = false;
    let reconsentOnUpdate = false;

    if (local && remote) {
      const cmp = compareSemver(remote.version, local.version);
      if (cmp > 0) {
        const remoteRevoked = findRevocationMatch(revokedList, {
          id: remote.id,
          version: remote.version,
          sha256: remote.sha256,
        });
        if (remoteRevoked) {
          updateStatus = 'revoked';
        } else {
          const compat = isEntryCompatible(remote, options);
          if (!compat.compatible) {
            updateStatus = 'incompatible';
            availableVersion = remote.version;
            if (!incompatibilityReason) incompatibilityReason = compat.reason;
          } else {
            updateStatus = 'available';
            availableVersion = remote.version;
            releaseNotes = remote.releaseNotes;
            reconsentOnUpdate = requiresReconsentOnUpgrade(local.manifest, {
              consentVersion: remote.consentVersion ?? local.manifest.consentVersion,
              riskLevel: remote.riskLevel,
              clinicalDataImpact: remote.clinicalDataImpact,
            });
          }
        }
      } else if (cmp === 0 && remote.sha256.toLowerCase() !== local.packageSha256.toLowerCase()) {
        registryHashMismatch = true;
      }
    }

    items.push({
      id,
      origin,
      status,
      updateStatus,
      ...(local ? { installed: local } : {}),
      ...(remote ? { remote } : {}),
      ...(availableVersion ? { availableVersion } : {}),
      ...(releaseNotes ? { releaseNotes } : {}),
      registryHashMismatch,
      ...(revocationReason ? { revocationReason } : {}),
      ...(incompatibilityReason ? { incompatibilityReason } : {}),
      reconsentOnUpdate,
    });
  }

  items.sort((a, b) => {
    const diff = STATUS_SORT_ORDER[a.status] - STATUS_SORT_ORDER[b.status];
    if (diff !== 0) return diff;
    return a.id.localeCompare(b.id);
  });
  return items;
}
