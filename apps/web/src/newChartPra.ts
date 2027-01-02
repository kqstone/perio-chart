import type { ChartSummary, SmokingStatus, SystemicFactor } from './api';
import {
  formatSmokingDisplay,
  formatSystemicDisplay,
  smokingTierFromCigs,
  type PraInputs,
} from './pra';

export interface ExplicitPraPayload {
  bone_loss_percent: number | null;
  smoking: SmokingStatus;
  smoking_cigs_per_day: number | null;
  systemic: SystemicFactor;
  hba1c: number | null;
}

export const EMPTY_PRA_INPUTS: PraInputs = {
  boneLossPercent: null,
  smoking: '',
  smokingCigsPerDay: null,
  systemic: '',
  hba1c: null,
};

export function extractPraInputsFromChart(
  chart: Pick<
    ChartSummary,
    'bone_loss_percent' | 'smoking' | 'smoking_cigs_per_day' | 'systemic' | 'hba1c'
  >,
): PraInputs {
  return {
    boneLossPercent: chart.bone_loss_percent ?? null,
    smoking: chart.smoking ?? '',
    smokingCigsPerDay: chart.smoking_cigs_per_day ?? null,
    systemic: chart.systemic ?? '',
    hba1c: chart.hba1c ?? null,
  };
}

/**
 * Normalize PraInputs into an explicit 5-key API/IPC payload.
 * Never omits keys and never coerces null/empty into 0 or negative values,
 * preventing FastAPI and SQLite backends from silently inheriting `latest`.
 */
export function praInputsToExplicitPayload(inputs: PraInputs): ExplicitPraPayload {
  const bone =
    inputs.boneLossPercent != null && Number.isFinite(inputs.boneLossPercent)
      ? inputs.boneLossPercent
      : null;

  const cigs =
    inputs.smokingCigsPerDay != null && Number.isFinite(inputs.smokingCigsPerDay)
      ? Math.round(inputs.smokingCigsPerDay)
      : null;
  const smoking: SmokingStatus =
    cigs !== null ? smokingTierFromCigs(cigs) : (inputs.smoking ?? '');

  const hba1c =
    inputs.hba1c != null && Number.isFinite(inputs.hba1c) ? inputs.hba1c : null;
  const systemic: SystemicFactor =
    hba1c !== null ? 'present' : (inputs.systemic ?? '');

  return {
    bone_loss_percent: bone,
    smoking,
    smoking_cigs_per_day: cigs,
    systemic,
    hba1c,
  };
}

export function buildNewChartPraPayload(params: {
  hasExisting: boolean;
  latestChart?: Pick<
    ChartSummary,
    'bone_loss_percent' | 'smoking' | 'smoking_cigs_per_day' | 'systemic' | 'hba1c'
  > | null;
  carryPra: boolean;
  praDraft: PraInputs;
}): ExplicitPraPayload {
  if (params.hasExisting && params.latestChart && params.carryPra) {
    return praInputsToExplicitPayload(extractPraInputsFromChart(params.latestChart));
  }
  return praInputsToExplicitPayload(params.praDraft);
}

export function countCorePraInputs(inputs: PraInputs): number {
  let count = 0;
  if (inputs.boneLossPercent != null && Number.isFinite(inputs.boneLossPercent)) count += 1;
  if (inputs.smoking !== '' || (inputs.smokingCigsPerDay != null && Number.isFinite(inputs.smokingCigsPerDay))) {
    count += 1;
  }
  if (inputs.systemic !== '' || (inputs.hba1c != null && Number.isFinite(inputs.hba1c))) {
    count += 1;
  }
  return count;
}

export function formatPraSummaryRows(inputs: PraInputs): Array<{ label: string; value: string; empty: boolean }> {
  const boneEmpty = inputs.boneLossPercent == null || !Number.isFinite(inputs.boneLossPercent);
  const smokingEmpty =
    inputs.smoking === '' &&
    (inputs.smokingCigsPerDay == null || !Number.isFinite(inputs.smokingCigsPerDay));
  const systemicEmpty =
    inputs.systemic === '' && (inputs.hba1c == null || !Number.isFinite(inputs.hba1c));

  return [
    {
      label: '最大骨吸收',
      value: boneEmpty ? '未记录' : `${inputs.boneLossPercent}%`,
      empty: boneEmpty,
    },
    {
      label: '吸烟',
      value: smokingEmpty ? '未记录' : formatSmokingDisplay(inputs.smoking, inputs.smokingCigsPerDay),
      empty: smokingEmpty,
    },
    {
      label: '全身因素 / HbA1c',
      value: systemicEmpty
        ? '未记录'
        : formatSystemicDisplay(inputs.systemic, inputs.hba1c),
      empty: systemicEmpty,
    },
  ];
}
