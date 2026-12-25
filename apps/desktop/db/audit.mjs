// Local audit diff logic, mirroring apps/api/app/audit.py so desktop and
// web timelines read the same. Keep labels in sync with the Python side.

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

function boolChanges(changes, fdi, sideLabel, metric, field, a, b) {
  const av = a[field] ?? [false, false, false];
  const bv = b[field] ?? [false, false, false];
  for (let i = 0; i < 3; i += 1) {
    const oldV = Boolean(av[i]);
    const newV = Boolean(bv[i]);
    if (oldV !== newV) {
      changes.push({
        path: `teeth.${fdi}.${field}.${i}`,
        label: `${fdi}牙 ${sideLabel} ${SITE_LABELS[i]}${metric}`,
        old: oldV ? '有' : '无', new: newV ? '有' : '无',
      });
    }
  }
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
  if ((before.systemic || '') !== (after.systemic || '')) {
    changes.push({ path: 'systemic', label: '全身因素', old: SYSTEMIC_LABELS[before.systemic || ''] ?? before.systemic, new: SYSTEMIC_LABELS[after.systemic || ''] ?? after.systemic });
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
      boolChanges(changes, fdi, sideLabel, 'BOP', `bleeding_${side}`, a, b);
      const supField = `suppuration_${side}`;
      const aHasSup = Array.isArray(a[supField]);
      const bHasSup = Array.isArray(b[supField]);
      if (aHasSup || bHasSup) {
        for (let i = 0; i < 3; i += 1) {
          const oldV = aHasSup ? (a[supField][i] ? '有' : '无') : '未查';
          const newV = bHasSup ? (b[supField][i] ? '有' : '无') : '未查';
          if (oldV !== newV) {
            changes.push({
              path: `teeth.${fdi}.${supField}.${i}`,
              label: `${fdi}牙 ${sideLabel} ${SITE_LABELS[i]}SUP`,
              old: oldV,
              new: newV,
            });
          }
        }
      }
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
    const av = a.plaque || [false, false, false, false];
    const bv = b.plaque || [false, false, false, false];
    for (let i = 0; i < 4; i += 1) {
      const oldV = Boolean(av[i]);
      const newV = Boolean(bv[i]);
      if (oldV !== newV) {
        changes.push({
          path: `teeth.${fdi}.plaque.${i}`,
          label: `${fdi}牙 ${PLAQUE_LABELS[i]}PI`,
          old: oldV ? '有' : '无', new: newV ? '有' : '无',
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
    case 'lock.takeover': return '接管检查表编辑';
    case 'export.qr': return '导出检查表二维码';
    case 'print': return '打印检查表';
    default: return action;
  }
}
