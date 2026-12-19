export type PerioTemplateChartType =
  | 'florida_software'
  | 'florida_print'
  | 'chinese_grid'
  | 'handwritten_form'
  | 'unknown_grid';

export interface PerioLayoutColumn {
  fdi: number;
  x: number;
  pinned: boolean;
}

export interface PerioLayoutRow {
  id: string;
  label: string;
  arch: 'upper' | 'lower';
  side?: 'buccal' | 'lingual' | null;
  kind: string;
  field?: string | null;
  y: number;
  h: number;
  detect?: 'ocr' | 'graphic';
  pinned: boolean;
}

export type PerioNormBox = [number, number, number, number];

export type PerioRoiSource = 'user' | 'auto';
export type PerioRoiMode = 'auto' | 'grid_lines' | 'florida_structure';

export interface PerioRoi {
  box: PerioNormBox;
  source: PerioRoiSource;
  mode: PerioRoiMode;
  locked: boolean;
  angle: number;
}

export interface PerioChartLayout {
  match_box: PerioNormBox;
  roi: PerioRoi;
  columns: { upper: PerioLayoutColumn[]; lower: PerioLayoutColumn[] };
  rows: PerioLayoutRow[];
}

export interface PerioChartTemplate {
  id: string;
  name: string;
  chart_type: PerioTemplateChartType | string;
  is_default: boolean;
  has_sample: boolean;
  image_width?: number | null;
  image_height?: number | null;
  layout: PerioChartLayout;
  created_at?: string | null;
  updated_at?: string | null;
}

export const CHART_TYPE_OPTIONS = [
  { value: 'florida_software', label: 'Florida Probe（软件打印）' },
  { value: 'florida_print', label: 'Florida 印刷表' },
  { value: 'chinese_grid', label: '国产表格' },
  { value: 'unknown_grid', label: '其他' },
];

export const CHART_TYPE_LABEL: Record<string, string> = {
  florida_print: 'Florida 印刷',
  florida_software: 'Florida 软件',
  chinese_grid: '中文表',
  handwritten_form: '手写',
  unknown_grid: '杂表',
};

export type PerioTryRecognizeResult = {
  is_periodontal_chart: boolean;
  chart_type?: string | null;
  site_scheme?: string | null;
  chart_data: Record<string, unknown>;
  cell_confidence?: Record<string, number>;
  warnings?: string[];
  layout?: PerioChartLayout;
  preview_image?: string;
  usage?: {
    calls?: number;
    input_tokens?: number;
    output_tokens?: number;
    path?: string;
  };
  debug?: {
    roi?: {
      box?: number[];
      angle?: number;
      score?: number;
      method?: string;
      used_fallback?: boolean;
    };
    detect?: {
      is_periodontal_chart?: boolean;
      chart_type?: string | null;
      rotation?: number;
      box?: number[] | null;
    };
  };
};

export interface PerioTemplateApi {
  update: (id: string, payload: Partial<{
    name: string;
    chart_type: string;
    is_default: boolean;
    layout: PerioChartLayout;
  }>) => Promise<PerioChartTemplate>;
  uploadSample: (id: string, file: File) => Promise<PerioChartTemplate>;
  align: (id: string) => Promise<PerioChartTemplate>;
  tryRecognize: (id: string, file: File) => Promise<PerioTryRecognizeResult>;
  fetchSampleBlob: (id: string) => Promise<Blob>;
}
