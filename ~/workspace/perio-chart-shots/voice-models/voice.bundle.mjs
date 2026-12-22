// packages/perio-chart/src/types.ts
var UPPER_TEETH_LEFT_TO_RIGHT = [18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28];
var LOWER_TEETH_LEFT_TO_RIGHT = [48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38];
var UPPER_MOLARS = /* @__PURE__ */ new Set([16, 17, 18, 26, 27, 28]);
var LOWER_MOLARS = /* @__PURE__ */ new Set([36, 37, 38, 46, 47, 48]);
var isMolar = (fdi) => UPPER_MOLARS.has(fdi) || LOWER_MOLARS.has(fdi);
var createDefaultToothData = () => ({
  tooth_type: "natural",
  mobility: null,
  probing_depth_buccal: [null, null, null],
  bleeding_buccal: [false, false, false],
  recession_buccal: [null, null, null],
  probing_depth_lingual: [null, null, null],
  bleeding_lingual: [false, false, false],
  recession_lingual: [null, null, null],
  furcation_buccal: null,
  furcation_lingual: null,
  plaque: [false, false, false, false]
});
var plaqueBit = (value) => {
  if (typeof value === "number") {
    return value > 0;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") {
      return false;
    }
    const numeric = Number(trimmed);
    if (!Number.isNaN(numeric)) {
      return numeric > 0;
    }
    return ["true", "+", "x", "y"].includes(trimmed.toLowerCase());
  }
  return Boolean(value);
};
var normalizePlaque = (raw) => {
  if (!Array.isArray(raw) || raw.length === 0) {
    return [false, false, false, false];
  }
  const bits = raw.map(plaqueBit);
  if (bits.length >= 6) {
    return [Boolean(bits[0]), Boolean(bits[1]), Boolean(bits[2]), Boolean(bits[4])];
  }
  if (bits.length >= 4) {
    return [Boolean(bits[0]), Boolean(bits[1]), Boolean(bits[2]), Boolean(bits[3])];
  }
  const padded = [...bits, false, false, false, false];
  return [Boolean(padded[0]), Boolean(padded[1]), Boolean(padded[2]), Boolean(padded[3])];
};
var createDefaultChartData = () => {
  const data = {};
  [...UPPER_TEETH_LEFT_TO_RIGHT, ...LOWER_TEETH_LEFT_TO_RIGHT].forEach((fdi) => {
    data[String(fdi)] = createDefaultToothData();
  });
  return data;
};
var SITE_FIELDS = [
  "probing_depth_buccal",
  "probing_depth_lingual",
  "recession_buccal",
  "recession_lingual"
];
var normalizeSiteTriple = (raw, legacyZeroBlank) => {
  const arr = Array.isArray(raw) ? raw : [];
  return [0, 1, 2].map((i) => {
    const v = arr[i];
    if (typeof v !== "number" || !Number.isFinite(v)) return null;
    if (legacyZeroBlank && v === 0) return null;
    return v;
  });
};
var buildChartData = (chartData, options) => {
  const data = createDefaultChartData();
  const entries = Object.entries(chartData || {});
  const hasNullSite = () => entries.some(([, tooth]) => tooth && SITE_FIELDS.some((f) => Array.isArray(tooth[f]) && tooth[f].some((v) => v == null)));
  const legacyZeroBlank = options?.legacyZeroBlank ?? (entries.length > 0 && !hasNullSite());
  entries.forEach(([fdi, tooth]) => {
    if (!tooth) {
      return;
    }
    data[fdi] = {
      ...createDefaultToothData(),
      ...tooth,
      probing_depth_buccal: normalizeSiteTriple(tooth.probing_depth_buccal, legacyZeroBlank),
      probing_depth_lingual: normalizeSiteTriple(tooth.probing_depth_lingual, legacyZeroBlank),
      recession_buccal: normalizeSiteTriple(tooth.recession_buccal, legacyZeroBlank),
      recession_lingual: normalizeSiteTriple(tooth.recession_lingual, legacyZeroBlank),
      plaque: normalizePlaque(tooth.plaque),
      // Implants have no root furcation: drop any stale FURC values on load/import.
      ...tooth.tooth_type === "implant" ? { furcation_buccal: null, furcation_lingual: null } : {}
    };
  });
  return data;
};

// packages/perio-chart/src/voice.ts
var VOICE_HOTWORDS = [
  "\u5C0F\u5468\u5C0F\u5468",
  "\u63A2\u8BCA\u6DF1\u5EA6",
  "\u7259\u9F88\u9000\u7F29",
  "\u63A2\u8BCA\u51FA\u8840",
  "\u83CC\u6591",
  "\u677E\u52A8\u5EA6",
  "\u6839\u5206\u53C9",
  "\u988A\u4FA7",
  "\u820C\u4FA7",
  "\u816D\u4FA7",
  "\u8FD1\u4E2D",
  "\u8FDC\u4E2D",
  "\u53F3\u4E0A",
  "\u5DE6\u4E0A",
  "\u53F3\u4E0B",
  "\u5DE6\u4E0B",
  "\u64A4\u9500",
  "\u6682\u505C",
  "\u7EE7\u7EED",
  "\u7ED3\u675F\u5F55\u5165",
  "\u9633\u6027",
  "\u9634\u6027",
  "\u79CD\u690D\u4F53",
  "\u7F3A\u7259"
].map((text) => ({ text, weight: text === "\u5C0F\u5468\u5C0F\u5468" ? 3 : 2 }));
var VOICE_HOMOPHONES = {
  "\u5939\u4FA7": "\u988A\u4FA7",
  "\u52A0\u4FA7": "\u988A\u4FA7",
  "\u989D\u4FA7": "\u816D\u4FA7",
  "\u86C7\u4FA7": "\u820C\u4FA7",
  "\u624B\u518C": "\u820C\u4FA7",
  "\u8FDB\u4E2D": "\u8FD1\u4E2D",
  "\u8FDC\u7EC8": "\u8FDC\u4E2D",
  "\u519B\u73ED": "\u83CC\u6591",
  "\u5747\u73ED": "\u83CC\u6591",
  "\u83CC\u73ED": "\u83CC\u6591",
  "\u9001\u52A8\u5EA6": "\u677E\u52A8\u5EA6",
  "\u751F\u52A8\u5EA6": "\u677E\u52A8\u5EA6",
  "\u677E\u52A8\u6BD2": "\u677E\u52A8\u5EA6",
  "\u6839\u672C\u5DEE": "\u6839\u5206\u53C9",
  "\u6839\u5206\u5DEE": "\u6839\u5206\u53C9",
  "\u8DDF\u5206\u53C9": "\u6839\u5206\u53C9",
  "\u592A\u51B7\u521D\u5199": "\u63A2\u8BCA\u51FA\u8840",
  "\u63A2\u9488\u51FA\u8840": "\u63A2\u8BCA\u51FA\u8840",
  "\u63A2\u8BCA\u51FA\u96EA": "\u63A2\u8BCA\u51FA\u8840",
  "\u7259\u94F6\u9000\u7F29": "\u7259\u9F88\u9000\u7F29",
  "\u7259\u9F88\u9000\u5BBF": "\u7259\u9F88\u9000\u7F29",
  "\u5C0F\u6D32\u5C0F\u6D32": "\u5C0F\u5468\u5C0F\u5468",
  "\u8F66\u9500": "\u64A4\u9500",
  "\u64A4\u6D88": "\u64A4\u9500",
  "\u4E8C\u5835": "\u4E8C\u5EA6",
  "\u4E00\u5835": "\u4E00\u5EA6",
  // SenseVoice segment-pass errors observed 2026-12-22 sample recordings.
  "\u820C\u6D4B": "\u820C\u4FA7",
  "\u988A\u6D4B": "\u988A\u4FA7",
  "\u6839\u672C\u64E6": "\u6839\u5206\u53C9",
  "\u6839\u5206\u64E6": "\u6839\u5206\u53C9",
  "\u7259\u690E\u5E26": "\u7259\u5468\u888B",
  "\u7259\u5468\u5E26": "\u7259\u5468\u888B",
  "\u4E0B\u9AA8": "\u4E0B\u4E94",
  "\u4E0A\u9AA8": "\u4E0A\u4E94",
  "\u4E0A\u671F": "\u4E0A\u4E03",
  "\u4E0B\u671F": "\u4E0B\u4E03",
  "\u7F3A\u5341": "\u7F3A\u5931",
  "\u7F3A\u662F": "\u7F3A\u5931",
  "\u5047\u4FA7": "\u988A\u4FA7",
  "\u5939\u8F66": "\u988A\u4FA7",
  "\u989D\u8F66": "\u816D\u4FA7",
  "\u79CD\u5B50\u4F53": "\u79CD\u690D\u4F53",
  "\u53C8\u4E0A": "\u53F3\u4E0A",
  "\u592A\u80FD\u51FA\u8840": "\u63A2\u8BCA\u51FA\u8840",
  "\u7259\u9F88\u56ED": "\u7259\u9F88\u7F18",
  "\u5747\u6591": "\u83CC\u6591",
  "\u9E1F\u690E": "\u7259\u5468",
  "\u7259\u690E": "\u7259\u5468"
};
var DIGITS = { \u96F6: 0, "\u3007": 0, \u4E00: 1, \u4E8C: 2, \u4E24: 2, \u4E09: 3, \u56DB: 4, \u4E94: 5, \u516D: 6, \u4E03: 7, \u516B: 8, \u4E5D: 9 };
function normalizeVoiceText(raw) {
  let t = (raw || "").replace(/[-−](\d)/g, "\u8D1F$1");
  t = t.replace(/[\s，。,.、；;：:！!？?·…—\-~～]/g, "");
  for (const [wrong, right] of Object.entries(VOICE_HOMOPHONES)) t = t.split(wrong).join(right);
  t = t.replace(/负号/g, "\u8D1F").replace(/减/g, "\u8D1F");
  return t;
}
function extractVoiceNumbers(text) {
  let t = normalizeVoiceText(text);
  t = t.replace(/([一二三四五六七八九\d])个(负?[零一二三四五六七八九\d])/g, (_m, n, v) => {
    const count = DIGITS[n] ?? Number(n);
    return count > 0 && count <= 9 ? v.repeat(count) : _m;
  });
  const out = [];
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (ch === "\u8D1F" && (DIGITS[t[i + 1]] !== void 0 || /\d/.test(t[i + 1] || ""))) {
      const n = extractVoiceNumbers(t.slice(i + 1, i + 4));
      if (n.length) {
        out.push(-n[0]);
        i += String(Math.abs(n[0])).length;
        continue;
      }
    }
    if (ch === "\u5341") {
      const prev = out.length && t[i - 1] in DIGITS ? out.pop() : 1;
      const next = DIGITS[t[i + 1]];
      out.push(prev * 10 + (next ?? 0));
      if (next !== void 0) i++;
      continue;
    }
    if (ch in DIGITS) {
      out.push(DIGITS[ch]);
      continue;
    }
    if (/\d/.test(ch)) {
      let j = i;
      while (j < t.length && /\d/.test(t[j])) j++;
      const s = t.slice(i, j);
      if (s.length >= 3) for (const d of s) out.push(Number(d));
      else out.push(Number(s));
      i = j - 1;
    }
  }
  return out;
}
var QUADRANT = { \u53F3\u4E0A: 1, \u5DE6\u4E0A: 2, \u5DE6\u4E0B: 3, \u53F3\u4E0B: 4 };
function parseToothRef(text) {
  const t = normalizeVoiceText(text);
  const q = t.match(/(右上|左上|左下|右下)([一二三四五六七八1-8])/);
  if (q) return QUADRANT[q[1]] * 10 + (DIGITS[q[2]] ?? Number(q[2]));
  const fdi = t.match(/(?:^|[^\d])([1-4])([1-8])(?:[^\d]|$)/);
  if (fdi) return Number(fdi[1]) * 10 + Number(fdi[2]);
  return void 0;
}
function parseMetric(t) {
  if (/探诊深度|袋深|牙周袋|深度/.test(t)) return "PD";
  if (/牙龈退缩|龈缘|退缩|牙龈/.test(t)) return "GM";
  if (/探诊出血|出血/.test(t)) return "BOP";
  if (/菌斑/.test(t)) return "PI";
  if (/松动/.test(t)) return "MOB";
  if (/根分叉/.test(t)) return "FURC";
  return void 0;
}
function parseSide(t) {
  if (/舌侧|腭侧/.test(t)) return "lingual";
  if (/颊侧|唇侧/.test(t)) return "buccal";
  return void 0;
}
var CHITCHAT = /张大嘴|嘴巴张开|含口水|吐口水|别动|疼不疼|咬住|漱口/;
function parseAllToothRefs(t) {
  const out = [];
  for (const m of t.matchAll(/(右上|左上|左下|右下)((?:[一二三四五六七八]|[1-8](?![0-9]*[一二三四五六七八]))+)/g)) {
    const quad = QUADRANT[m[1]];
    for (const ch of m[2]) out.push(quad * 10 + (DIGITS[ch] ?? Number(ch)));
  }
  return out;
}
var stripToothRefs = (t) => t.replace(/(右上|左上|左下|右下)[一二三四五六七八1-8]+/g, "");
function parseVoiceUtterance(raw) {
  const t = normalizeVoiceText(raw);
  if (!t) return [];
  const intents = [];
  if (t.includes("\u5C0F\u5468")) intents.push({ type: "WAKE" });
  if (/结束录入|结束$|休息吧/.test(t) && !/没结束/.test(t)) {
    intents.push({ type: "END_SESSION" });
    return intents;
  }
  if (/暂停|稍等/.test(t)) {
    intents.push({ type: "PAUSE" });
    return intents;
  }
  if (/继续/.test(t)) intents.push({ type: "RESUME" });
  if (/撤销|撤回|不对重来/.test(t)) {
    intents.push({ type: "UNDO" });
    return intents;
  }
  if (/重做|恢复刚才/.test(t)) {
    intents.push({ type: "REDO" });
    return intents;
  }
  if (CHITCHAT.test(t) && extractVoiceNumbers(t).length === 0) return [{ type: "IGNORE", reason: "chitchat" }];
  const metric = parseMetric(t);
  const side = parseSide(t);
  const fdi = parseToothRef(t);
  const direction = /远中往近中|远中到近中|从远中|远中往/.test(t) ? "distalToMesial" : /近中往远中|近中到远中|从近中|近中往/.test(t) ? "mesialToDistal" : void 0;
  if (/多少|几度|读一下/.test(t) && fdi && metric) {
    const metrics = [];
    if (/深度|袋深|牙周袋/.test(t)) metrics.push("PD");
    if (/退缩|龈缘/.test(t)) metrics.push("GM");
    if (/出血/.test(t)) metrics.push("BOP");
    if (/菌斑/.test(t)) metrics.push("PI");
    if (/松动/.test(t)) metrics.push("MOB");
    if (/根分叉/.test(t)) metrics.push("FURC");
    for (const m of metrics.length ? metrics : [metric]) intents.push({ type: "QUERY", fdi, side, metric: m });
    return intents;
  }
  const markType = /缺牙|缺失|没牙|没有了|拔了/.test(t) ? "missing" : /种植体|种植牙/.test(t) ? "implant" : void 0;
  if (markType) {
    const refs = parseAllToothRefs(t);
    if (refs.length) {
      for (const r of refs) intents.push({ type: "MARK_TOOTH_TYPE", fdi: r, toothType: markType });
      return intents;
    }
  }
  const corrSplit = t.split(/不对不对|不对是|不对/);
  if (corrSplit.length > 1 && !fdi) {
    const after = extractVoiceNumbers(stripToothRefs(corrSplit[corrSplit.length - 1]));
    const before = extractVoiceNumbers(stripToothRefs(corrSplit[0]));
    if (after.length && before.length) {
      intents.push({ type: "FILL_SEQUENCE", values: after });
      return intents;
    }
    if (after.length === 1) {
      intents.push({ type: "CORRECT_LAST", value: after[0] });
      return intents;
    }
  }
  const numbers = extractVoiceNumbers(stripToothRefs(t).replace(/(?:其他|其余|余下|剩下)(?:的)?(?:牙齿|牙)?(?:都)?(?:是|为)?(阳性|阴性|负?[零一二三四五六七八九\d])度?/, ""));
  if (fdi && /(改|不对|错了|错误)/.test(t) && numbers.length) {
    intents.push({ type: "CORRECT_TARGET", fdi, side, metric, values: numbers });
    return intents;
  }
  if (/(改成|改为|最后一个改|不对是)/.test(t) && numbers.length && !fdi) {
    if (numbers.length >= 3) intents.push({ type: "CORRECT_LAST_GROUP", side, metric, values: numbers });
    else intents.push({ type: "CORRECT_LAST", value: numbers[numbers.length - 1] });
    return intents;
  }
  const def = t.match(/(?:其他|其余|余下|剩下)(?:的)?(?:牙齿|牙)?(?:都)?(?:是|为)?(阳性|阴性|负?[零一二三四五六七八九\d])/);
  if (def) {
    const v = def[1] === "\u9633\u6027" ? 1 : def[1] === "\u9634\u6027" ? 0 : extractVoiceNumbers(def[1])[0] ?? 0;
    if (metric || side || direction) {
      const quad = t.match(/(右上|左上|左下|右下)/);
      intents.push({ type: "SET_CONTEXT", metric, side, quadrant: quad ? QUADRANT[quad[1]] : void 0, direction });
    }
    const except = [];
    if (fdi && numbers.length) {
      intents.push({ type: "CORRECT_TARGET", fdi, side, metric, values: numbers });
      except.push(fdi);
    }
    intents.push({ type: "FILL_DEFAULT", value: v, exceptTeeth: except.length ? except : void 0 });
    return intents;
  }
  const range = t.match(/(右上|左上|左下|右下)([一二三四五六七八1-8])到([一二三四五六七八1-8])/);
  let contextFdi = fdi;
  if (range) {
    const a = DIGITS[range[2]] ?? Number(range[2]);
    const b = DIGITS[range[3]] ?? Number(range[3]);
    const startDigit = direction === "mesialToDistal" ? Math.min(a, b) : Math.max(a, b);
    contextFdi = QUADRANT[range[1]] * 10 + startDigit;
  }
  const metricWord = t.match(/探诊深度|牙周袋|深度|牙龈退缩|龈缘|牙龈|探诊出血|出血|菌斑|松动度|松动|根分叉/);
  const valueText = stripToothRefs(t).replace(/小周小周|小周|开始录|开始|现在到|现在|准备报|报|从|往|近中|远中|颊侧|唇侧|舌侧|腭侧/g, "").replace(/探诊深度|牙龈退缩|探诊出血|菌斑|松动度|根分叉|出血|退缩|深度|牙龈|龈缘|牙周袋/g, "").replace(/(右上|左上|左下|右下)/g, "").replace(/阳性/g, "\u4E00").replace(/阴性/g, "\u96F6").replace(/度/g, "");
  const values = extractVoiceNumbers(valueText);
  const numbersBeforeMetric = metricWord && metricWord.index !== void 0 ? extractVoiceNumbers(stripToothRefs(t.slice(0, metricWord.index))) : [];
  if (metric && numbersBeforeMetric.length && values.length === numbersBeforeMetric.length) {
    intents.push({ type: "FILL_SEQUENCE", values: numbersBeforeMetric });
    const quad = t.match(/(右上|左上|左下|右下)/);
    intents.push({ type: "SET_CONTEXT", metric, side, quadrant: quad ? QUADRANT[quad[1]] : void 0, direction });
    return intents;
  }
  if (metric || side || contextFdi || direction) {
    const quad = t.match(/(右上|左上|左下|右下)/);
    intents.push({
      type: "SET_CONTEXT",
      metric,
      side,
      fdi: contextFdi,
      quadrant: quad ? QUADRANT[quad[1]] : void 0,
      direction
    });
  }
  if (values.length) intents.push({ type: "FILL_SEQUENCE", values });
  return intents.length ? intents : [{ type: "IGNORE", reason: "unparsed" }];
}
var VOICE_ROUTE = [
  { teeth: [18, 17, 16, 15, 14, 13, 12, 11], side: "buccal", direction: "distalToMesial" },
  { teeth: [21, 22, 23, 24, 25, 26, 27, 28], side: "buccal", direction: "mesialToDistal" },
  { teeth: [28, 27, 26, 25, 24, 23, 22, 21], side: "lingual", direction: "distalToMesial" },
  { teeth: [11, 12, 13, 14, 15, 16, 17, 18], side: "lingual", direction: "mesialToDistal" },
  { teeth: [38, 37, 36, 35, 34, 33, 32, 31], side: "buccal", direction: "distalToMesial" },
  { teeth: [41, 42, 43, 44, 45, 46, 47, 48], side: "buccal", direction: "mesialToDistal" },
  { teeth: [48, 47, 46, 45, 44, 43, 42, 41], side: "lingual", direction: "distalToMesial" },
  { teeth: [31, 32, 33, 34, 35, 36, 37, 38], side: "lingual", direction: "mesialToDistal" }
];
var siteOrder = (d) => d === "distalToMesial" ? [2, 1, 0] : [0, 1, 2];
var clone = (v) => JSON.parse(JSON.stringify(v));
var VoiceSessionEngine = class _VoiceSessionEngine {
  chart;
  cursor = { fdi: 18, side: "buccal", siteIndex: 2, metric: "PD", direction: "distalToMesial" };
  state = "WAKE_LISTENING";
  sessionId;
  utteranceSeq = 0;
  undoStack = [];
  redoStack = [];
  lastWrites = [];
  constructor(chart, sessionId = "voice-session") {
    this.chart = chart ? buildChartData(clone(chart), { legacyZeroBlank: false }) : createDefaultChartData();
    this.sessionId = sessionId;
  }
  tooth(fdi) {
    return this.chart[String(fdi)];
  }
  skippable(fdi, metric) {
    const t = this.tooth(fdi);
    if (!t || t.tooth_type === "missing") return true;
    if (metric === "FURC" && (t.tooth_type === "implant" || !isMolar(fdi))) return true;
    return false;
  }
  stageIndex() {
    const i = VOICE_ROUTE.findIndex((s) => s.side === this.cursor.side && s.teeth.includes(this.cursor.fdi) && s.direction === this.cursor.direction);
    return i >= 0 ? i : 0;
  }
  /** Move cursor to next writable site, skipping missing teeth. */
  advance() {
    const order = siteOrder(this.cursor.direction);
    const pos = order.indexOf(this.cursor.siteIndex);
    if (this.cursor.metric !== "MOB" && this.cursor.metric !== "FURC" && pos < 2) {
      this.cursor.siteIndex = order[pos + 1];
      return;
    }
    let stage = this.stageIndex();
    for (let guard = 0; guard < 64; guard++) {
      const route = VOICE_ROUTE[stage];
      const ti = route.teeth.indexOf(this.cursor.fdi);
      const next = route.teeth.slice(ti + 1).find((f) => !this.skippable(f, this.cursor.metric));
      if (next !== void 0) {
        this.cursor = { ...this.cursor, fdi: next, side: route.side, direction: route.direction, siteIndex: siteOrder(route.direction)[0] };
        return;
      }
      stage = (stage + 1) % VOICE_ROUTE.length;
      const first = VOICE_ROUTE[stage].teeth.find((f) => !this.skippable(f, this.cursor.metric));
      if (first !== void 0) {
        const r = VOICE_ROUTE[stage];
        this.cursor = { ...this.cursor, fdi: first, side: r.side, direction: r.direction, siteIndex: siteOrder(r.direction)[0] };
        return;
      }
    }
  }
  writeValue(fdi, side, siteIndex, metric, value) {
    const t = this.tooth(fdi);
    if (!t) return;
    if (metric === "PD") t[side === "buccal" ? "probing_depth_buccal" : "probing_depth_lingual"][siteIndex] = value;
    else if (metric === "GM") t[side === "buccal" ? "recession_buccal" : "recession_lingual"][siteIndex] = value;
    else if (metric === "BOP") t[side === "buccal" ? "bleeding_buccal" : "bleeding_lingual"][siteIndex] = value !== 0;
    else if (metric === "PI") {
      const plaque = [...t.plaque ?? [false, false, false, false]];
      plaque[side === "buccal" ? siteIndex : 3] = value !== 0;
      t.plaque = plaque;
    } else if (metric === "MOB") t.mobility = value;
    else if (metric === "FURC") {
      if (side === "buccal") t.furcation_buccal = [value];
      else t.furcation_lingual = fdi >= 11 && fdi <= 28 ? [value, t.furcation_lingual?.[1] ?? null] : [value];
    }
    this.lastWrites.push({ fdi, side, siteIndex, metric });
  }
  query(fdi, side, metric) {
    const t = this.tooth(fdi);
    const quad = ["", "\u53F3\u4E0A", "\u5DE6\u4E0A", "\u5DE6\u4E0B", "\u53F3\u4E0B"][Math.floor(fdi / 10)];
    const name = `${quad}${"\u96F6\u4E00\u4E8C\u4E09\u56DB\u4E94\u516D\u4E03\u516B"[fdi % 10]}`;
    if (!t) return `${name}\u65E0\u8BB0\u5F55`;
    if (metric === "MOB") return `${name}\u677E\u52A8\u5EA6${t.mobility ?? "\u672A\u5F55\u5165"}\u5EA6`;
    if (metric === "FURC") {
      const v = [...t.furcation_buccal ?? [], ...t.furcation_lingual ?? []].filter((x) => x != null);
      return `${name}\u6839\u5206\u53C9${v.length ? v.join("\u3001") + "\u5EA6" : "\u672A\u5F55\u5165"}`;
    }
    const s = side ?? "buccal";
    const arr = metric === "PD" ? t[s === "buccal" ? "probing_depth_buccal" : "probing_depth_lingual"] : metric === "GM" ? t[s === "buccal" ? "recession_buccal" : "recession_lingual"] : metric === "BOP" ? t[s === "buccal" ? "bleeding_buccal" : "bleeding_lingual"].map((b) => b ? 1 : 0) : [t.plaque?.[0], t.plaque?.[1], t.plaque?.[2]].map((b) => b ? 1 : 0);
    const label = { PD: "\u63A2\u8BCA\u6DF1\u5EA6", GM: "\u7259\u9F88\u9000\u7F29", BOP: "\u63A2\u8BCA\u51FA\u8840", PI: "\u83CC\u6591" }[metric] ?? metric;
    return `${name}${s === "buccal" ? "\u988A\u4FA7" : "\u820C\u816D\u4FA7"}${label}${arr.map((v) => v ?? "\u7A7A").join("\u3001")}`;
  }
  apply(intent) {
    switch (intent.type) {
      case "WAKE":
        if (this.state !== "ENDED") this.state = "ACTIVE";
        break;
      case "PAUSE":
        this.state = "PAUSED";
        break;
      case "RESUME":
        this.state = "ACTIVE";
        break;
      case "END_SESSION":
        this.state = "ENDED";
        break;
      case "SET_CONTEXT": {
        const metricChanged = intent.metric !== void 0 && intent.metric !== this.cursor.metric;
        if (intent.metric) this.cursor.metric = intent.metric;
        if (intent.side) this.cursor.side = intent.side;
        if (intent.direction) this.cursor.direction = intent.direction;
        if (intent.fdi) this.cursor.fdi = intent.fdi;
        else if (intent.side || intent.metric || intent.quadrant) {
          const stage = VOICE_ROUTE.find((s) => s.side === this.cursor.side && Math.floor(s.teeth[0] / 10) === (intent.quadrant ?? Math.floor(this.cursor.fdi / 10))) ?? VOICE_ROUTE[0];
          const first = stage.teeth.find((f) => !this.skippable(f, this.cursor.metric));
          if (metricChanged && !intent.side && !intent.quadrant) {
            const start = VOICE_ROUTE[0].teeth.find((f) => !this.skippable(f, this.cursor.metric)) ?? 18;
            this.cursor = { ...this.cursor, fdi: start, side: "buccal", direction: "distalToMesial", siteIndex: 2 };
          } else if (first !== void 0 && (intent.side || intent.quadrant || metricChanged)) {
            this.cursor = { ...this.cursor, fdi: first, direction: stage.direction, siteIndex: siteOrder(stage.direction)[0] };
          }
        }
        if (intent.direction) this.cursor.direction = intent.direction;
        if (intent.fdi || intent.direction) this.cursor.siteIndex = siteOrder(this.cursor.direction)[0];
        while (this.skippable(this.cursor.fdi, this.cursor.metric)) this.advance();
        break;
      }
      case "MARK_TOOTH_TYPE": {
        const t = this.tooth(intent.fdi);
        if (t) {
          t.tooth_type = intent.toothType;
          if (intent.toothType === "implant") {
            t.furcation_buccal = null;
            t.furcation_lingual = null;
          }
        }
        break;
      }
      case "FILL_SEQUENCE":
        for (const v of intent.values) {
          while (this.skippable(this.cursor.fdi, this.cursor.metric)) this.advance();
          this.writeValue(this.cursor.fdi, this.cursor.side, this.cursor.siteIndex, this.cursor.metric, v);
          this.advance();
        }
        break;
      case "FILL_DEFAULT": {
        const except = new Set(intent.exceptTeeth ?? []);
        const route = VOICE_ROUTE[this.stageIndex()];
        const start = route.teeth.indexOf(this.cursor.fdi);
        const teeth = this.cursor.metric === "MOB" ? Object.keys(this.chart).map(Number) : route.teeth.slice(Math.max(start, 0));
        for (const fdi of teeth) {
          if (except.has(fdi) || this.skippable(fdi, this.cursor.metric)) continue;
          if (this.cursor.metric === "MOB" || this.cursor.metric === "FURC") {
            this.writeValue(fdi, this.cursor.side, 0, this.cursor.metric, intent.value);
          } else {
            for (const si of [0, 1, 2]) this.writeValue(fdi, this.cursor.side, si, this.cursor.metric, intent.value);
          }
        }
        break;
      }
      case "CORRECT_LAST": {
        const last = this.lastWrites[this.lastWrites.length - 1];
        if (last) this.writeValue(last.fdi, last.side, last.siteIndex, last.metric, intent.value);
        break;
      }
      case "CORRECT_TARGET": {
        const metric = intent.metric ?? this.cursor.metric;
        const side = intent.side ?? this.cursor.side;
        const order = siteOrder(this.cursor.direction);
        intent.values.forEach((v, i) => this.writeValue(intent.fdi, side, order[Math.min(i, 2)], metric, v));
        break;
      }
      case "CORRECT_LAST_GROUP": {
        const last = this.lastWrites[this.lastWrites.length - 1];
        if (last) {
          const metric = intent.metric ?? last.metric;
          const side = intent.side ?? last.side;
          const order = siteOrder(this.cursor.direction);
          intent.values.forEach((v, i) => this.writeValue(last.fdi, side, order[Math.min(i, 2)], metric, v));
        }
        break;
      }
      case "QUERY":
        return this.query(intent.fdi, intent.side, intent.metric);
      default:
        break;
    }
    return void 0;
  }
  /** Partial transcript: provisional chart preview (边报边填), committed chart untouched. */
  previewPartial(text) {
    const event = this.feedPartial(text);
    if (this.state !== "ACTIVE") return { chart: clone(this.chart), event };
    const ghost = new _VoiceSessionEngine(this.chart, this.sessionId);
    ghost.cursor = clone(this.cursor);
    ghost.state = this.state;
    ghost.feedFinal(text);
    return { chart: ghost.chart, event: { ...event, cursor: clone(ghost.cursor) } };
  }
  /** Partial transcript: provisional intents only, chart untouched. */
  feedPartial(text) {
    const intents = parseVoiceUtterance(text);
    return {
      schemaVersion: 1,
      sessionId: this.sessionId,
      utteranceId: this.utteranceSeq + 1,
      revision: 1,
      commitState: "PROVISIONAL",
      kind: "PARTIAL_INTENT",
      intents,
      state: this.state,
      cursor: clone(this.cursor)
    };
  }
  /** Final transcript: commit as one undoable transaction. */
  feedFinal(text) {
    const intents = parseVoiceUtterance(text);
    this.utteranceSeq++;
    let answer;
    let kind = "FINAL_INTENT";
    const isUndoRedo = intents.some((i) => i.type === "UNDO" || i.type === "REDO");
    if ((this.state === "WAKE_LISTENING" || this.state === "ENDED") && !intents.some((i) => i.type === "WAKE")) {
      return {
        schemaVersion: 1,
        sessionId: this.sessionId,
        utteranceId: this.utteranceSeq,
        revision: 1,
        commitState: "ROLLED_BACK",
        kind: "STATE",
        intents: [{ type: "IGNORE", reason: "chitchat" }],
        state: this.state,
        cursor: clone(this.cursor)
      };
    }
    if (this.state === "PAUSED" && !intents.some((i) => i.type === "RESUME" || i.type === "WAKE" || i.type === "END_SESSION")) {
      return {
        schemaVersion: 1,
        sessionId: this.sessionId,
        utteranceId: this.utteranceSeq,
        revision: 1,
        commitState: "ROLLED_BACK",
        kind: "STATE",
        intents: [{ type: "IGNORE", reason: "chitchat" }],
        state: this.state,
        cursor: clone(this.cursor)
      };
    }
    if (isUndoRedo) {
      const undo = intents.some((i) => i.type === "UNDO");
      const from = undo ? this.undoStack : this.redoStack;
      const to = undo ? this.redoStack : this.undoStack;
      const tx = from.pop();
      if (tx) {
        to.push({ chart: clone(this.chart), cursor: clone(this.cursor), label: text });
        this.chart = tx.chart;
        this.cursor = tx.cursor;
      }
      kind = "ROLLBACK";
    } else {
      const writes = intents.some((i) => ["FILL_SEQUENCE", "FILL_DEFAULT", "CORRECT_LAST", "CORRECT_LAST_GROUP", "CORRECT_TARGET", "MARK_TOOTH_TYPE"].includes(i.type));
      if (writes) {
        this.undoStack.push({ chart: clone(this.chart), cursor: clone(this.cursor), label: text });
        this.redoStack = [];
      }
      for (const intent of intents) answer = this.apply(intent) ?? answer;
      if (answer) kind = "QUERY_ANSWER";
    }
    return {
      schemaVersion: 1,
      sessionId: this.sessionId,
      utteranceId: this.utteranceSeq,
      revision: 1,
      commitState: "COMMITTED",
      kind,
      intents,
      answer,
      state: this.state,
      cursor: clone(this.cursor)
    };
  }
};
export {
  VOICE_HOMOPHONES,
  VOICE_HOTWORDS,
  VOICE_ROUTE,
  VoiceSessionEngine,
  extractVoiceNumbers,
  normalizeVoiceText,
  parseAllToothRefs,
  parseToothRef,
  parseVoiceUtterance
};
