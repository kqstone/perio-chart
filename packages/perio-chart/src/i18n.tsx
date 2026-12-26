/* eslint-disable react-refresh/only-export-components -- npm 包对外同时导出 Provider、hook 与字典/函数，fast refresh 约束不适用于库入口 */
import React, { createContext, useContext, useMemo } from 'react';
import type { ToothType } from './types';

/** Supported UI locales. Default 'zh' keeps existing rendering unchanged. */
export type PerioLocale = 'zh' | 'en';

export interface PerioMessages {
  toothTypeNatural: string;
  toothTypeImplant: string;
  toothTypeCrown: string;
  toothTypeBridge: string;
  toothTypeRemovable: string;
  toothTypeMissing: string;
  toothTypeTitle: string;
  buccal: string;
  lingual: string;
  palatal: string;
  mesial: string;
  middle: string;
  distal: string;
  right: string;
  left: string;
  historyCompare: string;
  positive: string;
  negative: string;
  empty: string;
  clear: string;
  backspace: string;
  nextCell: string;
  prevCell: string;
  closeKeypad: string;
  keypadAria: string;
  entering: string;
  negativeToggle: string;
  negativeButton: string;
  negativeUnavailablePd: string;
  hintPd: string;
  hintGm: string;
  hintToggle: string;
  hintGrade: string;
  recognizeFromImage: string;
  save: string;
  unsaved: string;
  recognitionRecords: string;
  record: string;
  chart: string;
  applied: string;
  reviewRecognition: string;
  cancel: string;
  fillEmptyOnly: string;
  overwriteAll: string;
  fillEditor: string;
  saved: string;
  saveFailedRetry: string;
  recognitionApplied: string;
  notRecognized: string;
  recognitionFailedRetry: string;
  recognitionAssistTitle: string;
  modelCalls: string;
  originalChart: string;
  noOriginal: string;
  originalImage: string;
  recognitionDraft: string;
  pdLabel: string;
  pdTitle: string;
  gmLabel: string;
  gmTitle: string;
  bopLabel: string;
  bopTitle: string;
  piLabel: string;
  piTitle: string;
  mobLabel: string;
  mobTitle: string;
  furcLabel: string;
  furcTitle: string;
  calLabel: string;
  calTitle: string;
  ktwLabel: string;
  ktwTitle: string;
  kmwTitle: string;
  supLabel: string;
  supTitle: string;
  ktwUnrecorded: string;
  ktwZeroWarning: string;
  ktwHighHint: string;
  hintKtw: string;
  hintSup: string;
  hintBop: string;
  hintPi: string;
  unexamined: string;
  supUnrecorded: string;
  supNoAndNext: string;
  clearSide: string;
  markBopSup: string;
  upgradeQrHint: string;
}

const ZH: PerioMessages = {
  toothTypeNatural: '天然牙', toothTypeImplant: '种植体', toothTypeCrown: '冠修复',
  toothTypeBridge: '桥体', toothTypeRemovable: '活动义齿', toothTypeMissing: '缺失',
  toothTypeTitle: '牙齿类型', buccal: '颊侧', lingual: '舌侧', palatal: '腭侧',
  mesial: '近中', middle: '正中', distal: '远中', right: 'Right', left: 'Left',
  historyCompare: '历次对比', positive: '阳性', negative: '阴性', empty: '空',
  clear: '清空', backspace: '⌫ 退格', nextCell: '下一格 ›', prevCell: '‹ 上一格',
  closeKeypad: '关闭键盘', keypadAria: '触摸录入键盘', entering: '正在录入',
  negativeToggle: '负号切换', negativeButton: '− 负', negativeUnavailablePd: '负号（PD 不可用）',
  hintPd: '点数字录入并自动跳下一格；两位数先点 +10 再点个位',
  hintGm: '点数字录入并自动跳下一格；负值先点「− 负」，两位数先点 +10',
  hintToggle: '点阳性 / 阴性录入并自动跳下一格',
  hintGrade: '点分级录入并自动跳下一格',
  recognizeFromImage: '从图片识别', save: '保存', unsaved: '未保存',
  recognitionRecords: '识别记录', record: '记录', chart: '表', applied: ' · 已采用',
  reviewRecognition: '核对识别结果', cancel: '取消', fillEmptyOnly: '只填空白',
  overwriteAll: '覆盖全部', fillEditor: '填入编辑器', saved: '牙周检查表已保存',
  saveFailedRetry: '保存失败，请重试',
  recognitionApplied: '已填入识别结果，请核对黄色格后保存。不会自动保存。',
  notRecognized: '未识别为牙周检查表，请换 Florida / 印刷表照片或 PDF',
  recognitionFailedRetry: '识别失败，请重试',
  recognitionAssistTitle: '辅助录入，不会自动保存。左侧对照原图，黄格为低置信，请核对后再点保存。',
  modelCalls: '次模型调用', originalChart: '牙周检查表原件', noOriginal: '未提供原图',
  originalImage: '原图', recognitionDraft: '识别草稿（可改）',
  pdLabel: 'PD', pdTitle: '探诊深度（Probing Depth）',
  gmLabel: 'GM', gmTitle: '龈缘位置（Gingival Margin）',
  bopLabel: 'BOP', bopTitle: '探诊出血（Bleeding on Probing）',
  piLabel: 'PI', piTitle: '菌斑指数（Plaque Index）',
  mobLabel: 'MOB', mobTitle: '松动度（Mobility）',
  furcLabel: 'FURC', furcTitle: '根分叉病变（Furcation Involvement）',
  calLabel: 'CAL', calTitle: '临床附着水平（Clinical Attachment Level）',
  ktwLabel: 'KTW', ktwTitle: '角化组织宽度（Keratinized Tissue Width）',
  kmwTitle: '角化黏膜宽度（Keratinized Mucosa Width, KMW）',
  supLabel: 'SUP', supTitle: '溢脓（Suppuration）',
  ktwUnrecorded: '未记录', ktwZeroWarning: '0 mm（无角化组织）',
  ktwHighHint: 'KTW > 10 mm，请核对',
  hintKtw: '点数字 0–15 录入并自动跳下一格；0 mm 与清空分开',
  hintSup: '点阳性 / 阴性录入并自动跳下一格；未查与阴性区分，清空整侧置为未查',
  hintBop: '点阳性 / 阴性录入并自动跳下一格；未查与阴性区分，清空整侧置为未查',
  hintPi: '点阳性 / 阴性 / 清空按位点录入并自动跳下一格；未查与阴性区分',
  unexamined: '未查',
  supUnrecorded: '未查', supNoAndNext: '本侧无溢脓并下一侧',
  clearSide: '整侧未查',
  markBopSup: '同时标 BOP+SUP',
  upgradeQrHint: '请升级客户端以解码新指标',
};

const EN: PerioMessages = {
  toothTypeNatural: 'Natural', toothTypeImplant: 'Implant', toothTypeCrown: 'Crown',
  toothTypeBridge: 'Pontic', toothTypeRemovable: 'Removable', toothTypeMissing: 'Missing',
  toothTypeTitle: 'Tooth type', buccal: 'Buccal', lingual: 'Lingual', palatal: 'Palatal',
  mesial: 'Mesial', middle: 'Middle', distal: 'Distal', right: 'Right', left: 'Left',
  historyCompare: 'history compare', positive: 'Positive', negative: 'Negative', empty: 'Empty',
  clear: 'Clear', backspace: '⌫ Delete', nextCell: 'Next ›', prevCell: '‹ Prev',
  closeKeypad: 'Close keypad', keypadAria: 'Touch entry keypad', entering: 'Entering',
  negativeToggle: 'Toggle negative', negativeButton: '−', negativeUnavailablePd: 'Negative (not for PD)',
  hintPd: 'Tap a digit to enter and advance; for two digits tap +10 first',
  hintGm: 'Tap a digit to enter and advance; tap − for negative, +10 for two digits',
  hintToggle: 'Tap Positive / Negative to enter and advance',
  hintGrade: 'Tap a grade to enter and advance',
  recognizeFromImage: 'Recognize from image', save: 'Save', unsaved: 'Unsaved',
  recognitionRecords: 'Recognition records', record: 'Record', chart: 'Chart', applied: ' · Applied',
  reviewRecognition: 'Review recognition', cancel: 'Cancel', fillEmptyOnly: 'Fill blanks only',
  overwriteAll: 'Overwrite all', fillEditor: 'Fill editor', saved: 'Periodontal chart saved',
  saveFailedRetry: 'Save failed, please retry',
  recognitionApplied: 'Recognition filled in. Review yellow cells, then save. Not auto-saved.',
  notRecognized: 'Not recognized as a periodontal chart; try a Florida / printed chart photo or PDF',
  recognitionFailedRetry: 'Recognition failed, please retry',
  recognitionAssistTitle: 'Assisted entry, not auto-saved. Original on the left; yellow cells are low confidence.',
  modelCalls: 'model calls', originalChart: 'Original periodontal chart', noOriginal: 'No original image',
  originalImage: 'Original', recognitionDraft: 'Recognition draft (editable)',
  pdLabel: 'PD', pdTitle: 'Probing Depth',
  gmLabel: 'GM', gmTitle: 'Gingival Margin',
  bopLabel: 'BOP', bopTitle: 'Bleeding on Probing',
  piLabel: 'PI', piTitle: 'Plaque Index',
  mobLabel: 'MOB', mobTitle: 'Mobility',
  furcLabel: 'FURC', furcTitle: 'Furcation Involvement',
  calLabel: 'CAL', calTitle: 'Clinical Attachment Level',
  ktwLabel: 'KTW', ktwTitle: 'Keratinized Tissue Width',
  kmwTitle: 'Keratinized Mucosa Width (KMW)',
  supLabel: 'SUP', supTitle: 'Suppuration',
  ktwUnrecorded: 'Not recorded', ktwZeroWarning: '0 mm (No KT)',
  ktwHighHint: 'KTW > 10 mm, please verify',
  hintKtw: 'Tap 0–15 mm to enter and advance; 0 mm and Clear are separate',
  hintSup: 'Tap Positive / Negative to advance; unexamined differs from negative, Clear resets the side',
  hintBop: 'Tap Positive / Negative to advance; unexamined differs from negative, Clear resets the side',
  hintPi: 'Tap Positive / Negative / Clear per site to advance; unexamined differs from negative',
  unexamined: 'N/R',
  supUnrecorded: 'N/R', supNoAndNext: 'Side negative & next',
  clearSide: 'Clear side',
  markBopSup: 'Mark BOP+SUP',
  upgradeQrHint: 'Please upgrade client to decode new metrics',
};

export const PERIO_MESSAGES: Record<PerioLocale, PerioMessages> = { zh: ZH, en: EN };

const TYPE_KEY: Record<ToothType, keyof PerioMessages> = {
  natural: 'toothTypeNatural', implant: 'toothTypeImplant', crown: 'toothTypeCrown',
  bridge: 'toothTypeBridge', removable: 'toothTypeRemovable', missing: 'toothTypeMissing',
};

export function resolvePerioMessages(
  locale: PerioLocale = 'zh',
  overrides?: Partial<PerioMessages>,
): PerioMessages {
  return { ...ZH, ...PERIO_MESSAGES[locale], ...overrides };
}

export function getToothTypeLabel(
  type: ToothType,
  locale: PerioLocale = 'zh',
  overrides?: Partial<PerioMessages>,
): string {
  return resolvePerioMessages(locale, overrides)[TYPE_KEY[type]];
}

export interface PerioI18nValue {
  locale: PerioLocale;
  messages: PerioMessages;
  toothTypeLabel: (type: ToothType) => string;
}

const DEFAULT_VALUE: PerioI18nValue = {
  locale: 'zh',
  messages: ZH,
  toothTypeLabel: (type) => ZH[TYPE_KEY[type]],
};

const PerioI18nContext = createContext<PerioI18nValue>(DEFAULT_VALUE);

export const PerioI18nProvider: React.FC<{
  locale?: PerioLocale;
  messages?: Partial<PerioMessages>;
  children: React.ReactNode;
}> = ({ locale = 'zh', messages, children }) => {
  const value = useMemo<PerioI18nValue>(() => {
    const resolved = resolvePerioMessages(locale, messages);
    return { locale, messages: resolved, toothTypeLabel: (t) => resolved[TYPE_KEY[t]] };
  }, [locale, messages]);
  return <PerioI18nContext.Provider value={value}>{children}</PerioI18nContext.Provider>;
};

export function usePerioI18n(): PerioI18nValue {
  return useContext(PerioI18nContext);
}
