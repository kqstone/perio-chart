import { createContext, useContext } from 'react';
import type { ToothData, ToothFieldValue, ToothType } from './types';

export interface ActiveTypePicker {
  fdi: number;
  current: ToothType;
  onChange: (t: ToothType) => void;
  anchorEl: Element;
  rect: { left: number; top: number; width: number; height: number };
}

export interface ToothTypePickerContextValue {
  hasHost: boolean;
  toggle: (next: Omit<ActiveTypePicker, 'rect'>) => void;
}

export const ToothTypePickerContext = createContext<ToothTypePickerContextValue>({
  hasHost: false,
  toggle: () => undefined,
});

export function useToothTypePicker(): ToothTypePickerContextValue {
  return useContext(ToothTypePickerContext);
}

export function applyToothTypeChange(
  fdi: number,
  t: ToothType,
  onChange: (fdi: number, field: keyof ToothData, value: ToothFieldValue) => void,
): void {
  onChange(fdi, 'tooth_type', t);
  if (t === 'missing') {
    // Missing tooth clears KTW, BOP, SUP, and PI (alongside UI disabling).
    onChange(fdi, 'keratinized_tissue_width', null);
    onChange(fdi, 'bleeding_buccal', null);
    onChange(fdi, 'bleeding_lingual', null);
    onChange(fdi, 'suppuration_buccal', null);
    onChange(fdi, 'suppuration_lingual', null);
    onChange(fdi, 'plaque', [null, null, null, null]);
  } else if (t === 'implant') {
    // Implants have no furcation: clear FURC only; preserve KTW (KMW), BOP, SUP, and PI.
    onChange(fdi, 'furcation_buccal', null);
    onChange(fdi, 'furcation_lingual', null);
  }
}
