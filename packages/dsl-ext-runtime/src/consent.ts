/**
 * Single source of truth for the unified DSL extension informed-consent copy
 * (Decision 6B: one strong warning + single checkbox confirmation across all
 * extensions and platforms; no confirmation phrase typing, no tiering).
 */
import { sha256Hex } from './crypto';

export interface ExtensionConsentCopy {
  readonly title: string;
  readonly paragraphs: readonly string[];
  readonly checkboxLabel: string;
  readonly versionChangeNotice: (fromVersion: string, toVersion: string) => string;
}

export function buildExtensionConsentCopy(
  extName: string,
  version: string,
  locale: 'zh' | 'en' = 'zh',
  riskSummary?: string,
): ExtensionConsentCopy {
  if (locale === 'en') {
    return {
      title: `Risk Notice & Informed Consent: Enable DSL Extension "${extName} v${version}"`,
      paragraphs: [
        '1. Non-clinical purpose: Optional DSL extensions are intended strictly for teaching, demonstration, simulation, or personal testing. Any generated or transformed values are NOT real clinical measurements of a patient.',
        '2. Data authenticity risk: Enabling this extension on real patient records may mix synthetic or derived values into actual charts, distorting statistics, reference stratifications, trend comparisons, and printed records.',
        '3. Audit & responsibility: Extension usage metadata is recorded in the audit log for traceability. Checking the consent box below only acknowledges risk notice and audit logging — it does NOT constitute medical device certification or exempt users or site operators from legal obligations regarding medical record authenticity.',
        ...(riskSummary ? [`4. Extension-specific risk summary: ${riskSummary}`] : []),
      ],
      checkboxLabel: 'I have read and understood the risks above and agree to enable/use this extension solely for non-clinical purposes at my own responsibility.',
      versionChangeNotice: (from, to) =>
        `Version updated: v${from} → v${to}. Please review the current version before use.`,
    };
  }

  return {
    title: `风险告知与知情同意：开启 DSL 扩展「${extName} v${version}」`,
    paragraphs: [
      '1. 非临床用途：可选 DSL 扩展仅供教学、演示、模拟或个人测试使用。扩展生成或变换的数值不是对患者的真实临床测量记录。',
      '2. 数据真实性风险：若在真实患者记录中启用本扩展，模拟或派生数据可能混入真实病历，导致当次统计、参考分层、历次趋势对比及打印记录失真。',
      '3. 审计留痕与责任归属：扩展使用记录将随审计元数据留痕以供追溯。勾选本知情同意仅用于风险告知与操作留痕，不构成医疗器械合规认证，亦不免除使用者与部署方遵守医疗文书真实性规范及相关法律法规的义务；一切使用后果由操作者（及站点管理方）自行承担。',
      ...(riskSummary ? [`4. 本扩展风险说明：${riskSummary}`] : []),
    ],
    checkboxLabel: '我已阅读并理解上述风险告知（非临床用途、数据真实性风险与责任归属），同意开启/使用本扩展。',
    versionChangeNotice: (from, to) =>
      `扩展版本已变更：v${from} → v${to}，使用前请留意当前版本与风险说明。`,
  };
}

export function computeConsentTextSha256(copy: ExtensionConsentCopy): string {
  const canonical = [copy.title, ...copy.paragraphs, copy.checkboxLabel].join('\n');
  return sha256Hex(canonical);
}
