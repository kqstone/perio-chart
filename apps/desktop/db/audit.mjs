// Local audit diff logic, mirroring apps/api/app/audit.py so desktop and
// web timelines read the same. Keep labels in sync with the Python side.
import { createHash } from 'node:crypto';

const SITE_LABELS = ['近中', '中央', '远中'];
const PLAQUE_LABELS = ['近中', '颊侧', '远中', '舌侧'];
const TOOTH_TYPE_LABELS = {
  natural: '天然牙', implant: '种植体', crown: '冠修复',
  bridge: '桥体', removable: '活动义齿', missing: '缺失',
};
const SMOKING_LABELS = { '': '未记录', none: '不吸烟', light: '吸烟<20支/天', heavy: '吸烟≥20支/天' };
const SYSTEMIC_LABELS = { '': '未记录', none: '无', present: '有' };
const PATIENT_FIELD_LABELS = { name: '姓名', record_no: '病历号', gender: '性别', birth_date: '出生日期', phone: '联系电话', id_card: '身份证号' };
const GENDER_LABELS = { male: '男', female: '女', '': '未填写' };

export const MAX_CHANGES = 200;
export const AUDIT_CAP = 5000;

function siteChanges(changes, fdi, sideLabel, metric, field, a, b) {
  const av = a[field] ?? [null, null, null];
  const bv = b[field] ?? [null, null, null];
  for (let i = 0; i < 3; i += 1) {
    const oldV = av[i] ?? null;
    const newV = bv[i] ?? null;
    if (oldV !== newV) {
      changes.push({
        path: `teeth.${fdi}.${field}.${i}`,
        label: `${fdi}牙 ${sideLabel} ${SITE_LABELS[i]}${metric}`,
        old: oldV, new: newV,
      });
    }
  }
}

function triBoolChanges(changes, fdi, sideLabel, metric, field, a, b) {
  const aHas = Array.isArray(a[field]);
  const bHas = Array.isArray(b[field]);
  if (!aHas && !bHas) return;
  for (let i = 0; i < 3; i += 1) {
    const oldV = aHas ? (a[field][i] ? '有' : '无') : '未查';
    const newV = bHas ? (b[field][i] ? '有' : '无') : '未查';
    if (oldV !== newV) {
      changes.push({
        path: `teeth.${fdi}.${field}.${i}`,
        label: `${fdi}牙 ${sideLabel} ${SITE_LABELS[i]}${metric}`,
        old: oldV,
        new: newV,
      });
    }
  }
}

function plaqueSiteLabel(value) {
  if (value === null || value === undefined) return '未查';
  return value ? '有' : '无';
}

export function diffChartStates(before, after) {
  const changes = [];
  if (before.chart_date !== after.chart_date) {
    changes.push({ path: 'chart_date', label: '检查日期', old: before.chart_date ?? null, new: after.chart_date ?? null });
  }
  if ((before.bone_loss_percent ?? null) !== (after.bone_loss_percent ?? null)) {
    changes.push({ path: 'bone_loss_percent', label: '最大骨吸收%', old: before.bone_loss_percent ?? null, new: after.bone_loss_percent ?? null });
  }
  if ((before.smoking || '') !== (after.smoking || '')) {
    changes.push({ path: 'smoking', label: '吸烟', old: SMOKING_LABELS[before.smoking || ''] ?? before.smoking, new: SMOKING_LABELS[after.smoking || ''] ?? after.smoking });
  }
  if ((before.smoking_cigs_per_day ?? null) !== (after.smoking_cigs_per_day ?? null)) {
    changes.push({ path: 'smoking_cigs_per_day', label: '日吸烟支数', old: before.smoking_cigs_per_day ?? null, new: after.smoking_cigs_per_day ?? null });
  }
  if ((before.systemic || '') !== (after.systemic || '')) {
    changes.push({ path: 'systemic', label: '全身因素', old: SYSTEMIC_LABELS[before.systemic || ''] ?? before.systemic, new: SYSTEMIC_LABELS[after.systemic || ''] ?? after.systemic });
  }
  if ((before.hba1c ?? null) !== (after.hba1c ?? null)) {
    changes.push({ path: 'hba1c', label: 'HbA1c(%)', old: before.hba1c ?? null, new: after.hba1c ?? null });
  }
  if (JSON.stringify(before.visible_items ?? null) !== JSON.stringify(after.visible_items ?? null)) {
    const fmt = (v) => (!v ? '全部' : v.map((x) => String(x).toUpperCase()).join('/'));
    changes.push({ path: 'visible_items', label: '录入指标', old: fmt(before.visible_items), new: fmt(after.visible_items) });
  }
  const aData = before.data || {};
  const bData = after.data || {};
  const fdis = [...new Set([...Object.keys(aData), ...Object.keys(bData)])]
    .sort((x, y) => (Number(x) || 999) - (Number(y) || 999));
  for (const fdi of fdis) {
    const a = aData[fdi] || {};
    const b = bData[fdi] || {};
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    if ((a.tooth_type || 'natural') !== (b.tooth_type || 'natural')) {
      changes.push({
        path: `teeth.${fdi}.tooth_type`, label: `${fdi}牙 牙位类型`,
        old: TOOTH_TYPE_LABELS[a.tooth_type || 'natural'] ?? a.tooth_type,
        new: TOOTH_TYPE_LABELS[b.tooth_type || 'natural'] ?? b.tooth_type,
      });
    }
    if ((a.mobility ?? null) !== (b.mobility ?? null)) {
      changes.push({ path: `teeth.${fdi}.mobility`, label: `${fdi}牙 MOB`, old: a.mobility ?? null, new: b.mobility ?? null });
    }
    if ((a.keratinized_tissue_width ?? null) !== (b.keratinized_tissue_width ?? null)) {
      changes.push({
        path: `teeth.${fdi}.keratinized_tissue_width`,
        label: `${fdi}牙 KTW`,
        old: a.keratinized_tissue_width ?? null,
        new: b.keratinized_tissue_width ?? null,
      });
    }
    for (const [side, sideLabel] of [['buccal', '颊侧'], ['lingual', '舌侧']]) {
      siteChanges(changes, fdi, sideLabel, 'PD', `probing_depth_${side}`, a, b);
      siteChanges(changes, fdi, sideLabel, 'GM', `recession_${side}`, a, b);
      triBoolChanges(changes, fdi, sideLabel, 'BOP', `bleeding_${side}`, a, b);
      triBoolChanges(changes, fdi, sideLabel, 'SUP', `suppuration_${side}`, a, b);
      const av = a[`furcation_${side}`] || [];
      const bv = b[`furcation_${side}`] || [];
      for (let i = 0; i < Math.max(av.length, bv.length); i += 1) {
        const oldV = av[i] ?? null;
        const newV = bv[i] ?? null;
        if (oldV !== newV) {
          changes.push({
            path: `teeth.${fdi}.furcation_${side}.${i}`,
            label: `${fdi}牙 ${sideLabel} FURC`, old: oldV, new: newV,
          });
        }
      }
    }
    const av = Array.isArray(a.plaque) ? a.plaque : [null, null, null, null];
    const bv = Array.isArray(b.plaque) ? b.plaque : [null, null, null, null];
    for (let i = 0; i < 4; i += 1) {
      const oldV = plaqueSiteLabel(av[i]);
      const newV = plaqueSiteLabel(bv[i]);
      if (oldV !== newV) {
        changes.push({
          path: `teeth.${fdi}.plaque.${i}`,
          label: `${fdi}牙 ${PLAQUE_LABELS[i]}PI`,
          old: oldV, new: newV,
        });
      }
    }
  }
  return changes;
}

export function diffPatient(before, after) {
  const changes = [];
  for (const [field, label] of Object.entries(PATIENT_FIELD_LABELS)) {
    if (before[field] !== after[field]) {
      let oldV = before[field];
      let newV = after[field];
      if (field === 'gender') {
        oldV = GENDER_LABELS[oldV || ''] ?? oldV;
        newV = GENDER_LABELS[newV || ''] ?? newV;
      }
      if (field === 'id_card') {
        // Never put a full ID number in the audit trail.
        oldV = oldV ? `****${String(oldV).slice(-4)}` : '未填写';
        newV = newV ? `****${String(newV).slice(-4)}` : '未填写';
      }
      changes.push({ path: field, label, old: oldV, new: newV });
    }
  }
  return changes;
}

export function summarize(action, changes, recordNo = '') {
  const prefix = recordNo ? `患者 ${recordNo} ` : '';
  switch (action) {
    case 'patient.create': return `${prefix}新建患者档案`;
    case 'patient.update': return `${prefix}修改基本信息（${changes.length} 项）`;
    case 'patient.delete': return `${prefix}删除患者档案`;
    case 'chart.create': return `${prefix}新建牙周检查表`;
    case 'chart.update': {
      if (!changes.length) return '编辑检查表';
      const first = changes[0];
      return `编辑检查表：${first.label} ${first.old} → ${first.new}`
        + (changes.length > 1 ? ` 等 ${changes.length} 处` : '');
    }
    case 'chart.delete': return `${prefix}删除牙周检查表`;
    case 'chart.force_overwrite': return `冲突强制覆盖检查表（${changes.length} 处变化）`;
    case 'chart.dsl_apply': return `DSL 批量录入（${changes.length} 处变化）`;
    case 'lock.takeover': return '接管检查表编辑';
    case 'export.qr': return '导出检查表二维码';
    case 'export.perio': return '导出检查表 .perio 文件';
    case 'print': return '打印检查表';
    default: return action;
  }
}

const FDI_DISPLAY_ORDER = [
  18, 17, 16, 15, 14, 13, 12, 11,
  21, 22, 23, 24, 25, 26, 27, 28,
  48, 47, 46, 45, 44, 43, 42, 41,
  31, 32, 33, 34, 35, 36, 37, 38,
];
const UPPER_MOLARS = new Set([16, 17, 18, 26, 27, 28]);
const MOLARS = new Set([16, 17, 18, 26, 27, 28, 36, 37, 38, 46, 47, 48]);

function cleanDecimal(n) {
  const v = Number(n);
  if (Object.is(v, -0) || v === 0) return '0';
  if (Number.isInteger(v)) return String(v);
  const s = v.toFixed(2).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
}

function arrEq(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function asTriple(val) {
  if (!Array.isArray(val)) return [null, null, null];
  return [0, 1, 2].map((i) => (Number.isInteger(val[i]) ? val[i] : null));
}

function asBoolTriple(val) {
  if (!Array.isArray(val) || val.length !== 3) return null;
  return val.every((x) => typeof x === 'boolean') ? val.map(Boolean) : null;
}

function asPlaque(val) {
  if (!Array.isArray(val)) return [null, null, null, null];
  return [0, 1, 2, 3].map((i) => (typeof val[i] === 'boolean' ? val[i] : null));
}

function fmtDepthTriple(values) {
  const compact = values.every((v) => v === null || (v >= 0 && v <= 9));
  return values.map((v) => (v === null ? '_' : String(v))).join(compact ? '' : ',');
}

function fmtBool3(values) {
  if (values.every(Boolean)) return '+';
  if (values.every((v) => !v)) return '-';
  return values.map((v) => (v ? '+' : '-')).join('');
}

function depthDiff(name, prefix, bt, at) {
  const bb = asTriple(bt[`${prefix}_buccal`]);
  const bl = asTriple(bt[`${prefix}_lingual`]);
  const ab = asTriple(at[`${prefix}_buccal`]);
  const al = asTriple(at[`${prefix}_lingual`]);
  const bc = !arrEq(bb, ab);
  const lc = !arrEq(bl, al);
  if (!bc && !lc) return [];
  if (bc && lc) {
    if (ab.every((v) => v === null) && al.every((v) => v === null)) return [`${name}=_`];
    return [`${name}=${fmtDepthTriple(ab)}/${fmtDepthTriple(al)}`];
  }
  if (bc) return [`${name}.b=${ab.every((v) => v === null) ? '_' : fmtDepthTriple(ab)}`];
  return [`${name}.l=${al.every((v) => v === null) ? '_' : fmtDepthTriple(al)}`];
}

function boolDiff(name, prefix, bt, at) {
  const bb = asBoolTriple(bt[`${prefix}_buccal`]);
  const bl = asBoolTriple(bt[`${prefix}_lingual`]);
  const ab = asBoolTriple(at[`${prefix}_buccal`]);
  const al = asBoolTriple(at[`${prefix}_lingual`]);
  const bc = !arrEq(bb, ab);
  const lc = !arrEq(bl, al);
  if (!bc && !lc) return [];
  if (bc && lc) {
    if (ab === null && al === null) return [`${name}=_`];
    if (ab !== null && al !== null) {
      const bm = fmtBool3(ab);
      const lm = fmtBool3(al);
      if (bm === '-' && lm === '-') return [`${name}=-`];
      if (bm === '+' && lm === '+') return [`${name}=+`];
      return [`${name}=${bm}/${lm}`];
    }
  }
  const out = [];
  if (bc) out.push(`${name}.b=${ab === null ? '_' : fmtBool3(ab)}`);
  if (lc) out.push(`${name}.l=${al === null ? '_' : fmtBool3(al)}`);
  return out;
}

function fmtFurc(fdi, tooth) {
  if (tooth.tooth_type === 'implant' || !MOLARS.has(fdi)) return '';
  const b = Array.isArray(tooth.furcation_buccal) && Number.isInteger(tooth.furcation_buccal[0]) ? tooth.furcation_buccal[0] : null;
  const ml = Array.isArray(tooth.furcation_lingual) && Number.isInteger(tooth.furcation_lingual[0]) ? tooth.furcation_lingual[0] : null;
  if (UPPER_MOLARS.has(fdi)) {
    const dl = Array.isArray(tooth.furcation_lingual) && Number.isInteger(tooth.furcation_lingual[1]) ? tooth.furcation_lingual[1] : null;
    if (b === null && ml === null && dl === null) return 'furc=_';
    if (b !== null && ml === b && dl === b) return `furc=${b}`;
    return `furc=${b ?? '_'}/${ml ?? '_'},${dl ?? '_'}`;
  }
  if (b === null && ml === null) return 'furc=_';
  if (b !== null && ml === b) return `furc=${b}`;
  return `furc=${b ?? '_'}/${ml ?? '_'}`;
}

/** Generate PII-free PerioDSL 2.0 net-diff audit metadata matching apps/api/app/audit_dsl_patch.py. */
export function buildChartDslPatch(before, after, maxBytes = 16384) {
  const lines = ['@perio 2'];
  const metaTokens = [];
  if ((before.chart_date ?? null) !== (after.chart_date ?? null)) {
    metaTokens.push(`date=${after.chart_date || '_'}`);
  }
  if ((before.bone_loss_percent ?? null) !== (after.bone_loss_percent ?? null)) {
    metaTokens.push(`bl=${after.bone_loss_percent == null ? '_' : cleanDecimal(after.bone_loss_percent)}`);
  }
  if ((before.smoking || '') !== (after.smoking || '')) {
    metaTokens.push(`smoking=${after.smoking || '_'}`);
  }
  if ((before.smoking_cigs_per_day ?? null) !== (after.smoking_cigs_per_day ?? null)) {
    metaTokens.push(`cigs=${after.smoking_cigs_per_day == null ? '_' : Math.trunc(after.smoking_cigs_per_day)}`);
  }
  if ((before.systemic || '') !== (after.systemic || '')) {
    metaTokens.push(`systemic=${after.systemic || '_'}`);
  }
  if ((before.hba1c ?? null) !== (after.hba1c ?? null)) {
    metaTokens.push(`hba1c=${after.hba1c == null ? '_' : cleanDecimal(after.hba1c)}`);
  }
  if (JSON.stringify(before.visible_items ?? null) !== JSON.stringify(after.visible_items ?? null)) {
    const items = after.visible_items;
    metaTokens.push(`items=${Array.isArray(items) && items.length ? items.join(',') : '_'}`);
  }
  if (metaTokens.length) lines.push(`@meta ${metaTokens.join(' ')}`);

  const bData = before.data || {};
  const aData = after.data || {};
  for (const fdi of FDI_DISPLAY_ORDER) {
    const key = String(fdi);
    const bt = bData[key] || {};
    const at = aData[key] || {};
    const bType = bt.tooth_type || 'natural';
    const aType = at.tooth_type || 'natural';
    if (aType === 'missing') {
      if (bType !== 'missing') lines.push(`${fdi} missing`);
      continue;
    }
    const tokens = [];
    if (bType !== aType) tokens.push(aType);
    const cmp = bType === 'missing' && aType !== 'missing' ? {} : bt;
    tokens.push(...depthDiff('pd', 'probing_depth', cmp, at));
    tokens.push(...depthDiff('gm', 'recession', cmp, at));
    tokens.push(...boolDiff('bop', 'bleeding', cmp, at));
    tokens.push(...boolDiff('sup', 'suppuration', cmp, at));
    const bp = asPlaque(cmp.plaque);
    const ap = asPlaque(at.plaque);
    if (!arrEq(bp, ap)) {
      if (ap.every((v) => v === null)) tokens.push('pi=_');
      else if (ap.every((v) => v === false)) tokens.push('pi=-');
      else if (ap.every((v) => v === true)) tokens.push('pi=+');
      else tokens.push(`pi=${ap.map((v) => (v === true ? '+' : v === false ? '-' : '_')).join('')}`);
    }
    if ((cmp.mobility ?? null) !== (at.mobility ?? null)) {
      tokens.push(`mob=${at.mobility ?? '_'}`);
    }
    if (
      aType !== 'implant'
      && MOLARS.has(fdi)
      && (!arrEq(cmp.furcation_buccal ?? null, at.furcation_buccal ?? null)
        || !arrEq(cmp.furcation_lingual ?? null, at.furcation_lingual ?? null))
    ) {
      const furc = fmtFurc(fdi, at);
      if (furc) tokens.push(furc);
    }
    if ((cmp.keratinized_tissue_width ?? null) !== (at.keratinized_tissue_width ?? null)) {
      tokens.push(`ktw=${at.keratinized_tissue_width ?? '_'}`);
    }
    if (tokens.length) lines.push(`${fdi} ${tokens.join(' ')}`);
  }

  if (lines.length === 1) return {};
  let full = lines.join('\n');
  let truncated = false;
  if (Buffer.byteLength(full, 'utf8') > maxBytes) {
    truncated = true;
    const kept = [];
    let used = 0;
    for (const line of lines) {
      const add = Buffer.byteLength(kept.length ? `\n${line}` : line, 'utf8');
      if (used + add > maxBytes) break;
      kept.push(line);
      used += add;
    }
    full = kept.join('\n');
  }
  return {
    dsl_patch: full,
    dsl_patch_sha256: createHash('sha256').update(full, 'utf8').digest('hex'),
    dsl_patch_truncated: truncated,
  };
}
