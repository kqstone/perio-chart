/**
 * Pure declarative extension runtime (`declarative-v1`).
 * Executes static JSON mappings, `@ext.<id>.<verb>` DSL macro templates,
 * and read-only advisory rules with ZERO code execution.
 */
import type {
  DslDiagnostic,
  DslExtValueNode,
  DslExtension,
  PerioMetricField,
} from '@kqstone/perio-chart/dsl';
import { utf8Decode } from './crypto';
import type { VerifiedPdslxPackage } from './pdslx';

export interface DeclarativeStatementRule {
  readonly verb: string;
  readonly dslTemplate: string;
  readonly summary?: string;
}

export interface DeclarativePostRule {
  readonly metric: 'PD' | 'GM' | 'KTW' | 'MOB' | 'FURC';
  readonly minAlert?: number;
  readonly maxAlert?: number;
  readonly message: string;
}

export interface DeclarativeRulesFile {
  readonly schemaVersion: 1;
  readonly valueAliases?: Readonly<Record<string, Readonly<Record<string, number | boolean | null>>>>;
  readonly statements?: readonly DeclarativeStatementRule[];
  readonly postAlerts?: readonly DeclarativePostRule[];
}

export function createDeclarativeDslExtension(pkg: VerifiedPdslxPackage): DslExtension {
  if (pkg.manifest.runtime !== 'declarative-v1') {
    throw new Error(`Expected declarative-v1 package, got "${pkg.manifest.runtime}"`);
  }
  const rulesBytes = pkg.files['payload/rules.json'];
  if (!rulesBytes) {
    throw new Error('Missing payload/rules.json in declarative-v1 package');
  }
  const rules = JSON.parse(utf8Decode(rulesBytes)) as DeclarativeRulesFile;
  if (!rules || rules.schemaVersion !== 1) {
    throw new Error('Unsupported declarative rules.json schemaVersion');
  }

  const extId = pkg.manifest.id;
  const aliases = rules.valueAliases ?? {};
  const stmtMap = new Map<string, DeclarativeStatementRule>();
  for (const s of rules.statements ?? []) {
    stmtMap.set(s.verb.toLowerCase(), s);
  }
  const postAlerts = rules.postAlerts ?? [];

  return {
    manifest: pkg.manifest,
    packageSha256: pkg.packageSha256,

    parseValue({ raw, field }) {
      const table = aliases[field];
      if (!table || !Object.prototype.hasOwnProperty.call(table, raw)) {
        return { handled: false };
      }
      const node: DslExtValueNode = {
        kind: 'ext_value',
        extensionId: extId,
        field: field as PerioMetricField,
        payload: table[raw],
      };
      return { handled: true, value: node };
    },

    resolveValue({ value }) {
      return (value.payload as number | boolean | null | undefined) ?? null;
    },

    parseStatement({ verb, rawArgs }) {
      const rule = stmtMap.get(verb.toLowerCase());
      if (!rule) return { handled: false };
      return { handled: true, payload: { args: rawArgs } };
    },

    expandStatement({ stmt }) {
      const rule = stmtMap.get(stmt.verb.toLowerCase());
      if (!rule) return { generatedDsl: '' };
      const arg = stmt.rawArgs.trim();
      const generatedDsl = rule.dslTemplate.replaceAll('{{args}}', arg);
      return {
        generatedDsl,
        summaryLines: rule.summary ? [rule.summary] : undefined,
      };
    },

    postValidate({ chartData }) {
      if (postAlerts.length === 0) return [];
      const diags: DslDiagnostic[] = [];
      for (const [fdiStr, tooth] of Object.entries(chartData)) {
        const fdi = Number(fdiStr);
        for (const rule of postAlerts) {
          const samples: number[] = [];
          if (rule.metric === 'PD') {
            for (const v of [...tooth.probing_depth_buccal, ...tooth.probing_depth_lingual]) {
              if (v != null) samples.push(v);
            }
          } else if (rule.metric === 'GM') {
            for (const v of [...tooth.recession_buccal, ...tooth.recession_lingual]) {
              if (v != null) samples.push(v);
            }
          } else if (rule.metric === 'KTW' && tooth.keratinized_tissue_width != null) {
            samples.push(tooth.keratinized_tissue_width);
          } else if (rule.metric === 'MOB' && tooth.mobility != null) {
            samples.push(tooth.mobility);
          } else if (rule.metric === 'FURC') {
            for (const v of [...(tooth.furcation_buccal ?? []), ...(tooth.furcation_lingual ?? [])]) {
              if (v != null) samples.push(v);
            }
          }
          const hit = samples.some(
            (n) =>
              (rule.minAlert !== undefined && n >= rule.minAlert)
              || (rule.maxAlert !== undefined && n <= rule.maxAlert),
          );
          if (hit) {
            diags.push({
              code: 'OUT_OF_SCOPE',
              severity: 'info',
              line: 1,
              column: 1,
              tooth: fdi,
              field: rule.metric,
              extensionId: extId,
              message: `${fdi} 牙：${rule.message}`,
            });
          }
        }
      }
      return diags;
    },
  };
}

/** Instantiate either a `wasm-v1` or `declarative-v1` verified package. */
export async function loadVerifiedExtension(
  pkg: VerifiedPdslxPackage,
  loadWasm: (p: VerifiedPdslxPackage) => DslExtension,
): Promise<DslExtension> {
  if (pkg.manifest.runtime === 'declarative-v1') {
    return createDeclarativeDslExtension(pkg);
  }
  return loadWasm(pkg);
}
