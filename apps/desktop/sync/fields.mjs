// Field whitelists and dirty_fields helpers shared by the SQLite store
// and future sync engine. Kept Electron-free for direct node:test coverage.

// Sync field names mirror the server contract (docs/desktop-sync-contract.md §6.1).
// Note: SQLite columns `data_json` / `visible_items_json` map to sync fields
// `data` / `visible_items`.
export const PATIENT_SYNC_FIELDS = Object.freeze([
  'record_no',
  'name',
  'gender',
  'birth_date',
  'phone',
  'id_card',
]);

export const CHART_SYNC_FIELDS = Object.freeze([
  'patient_id',
  'chart_date',
  'data',
  'bone_loss_percent',
  'smoking',
  'smoking_cigs_per_day',
  'systemic',
  'hba1c',
  'visible_items',
]);

export const SETTING_SYNC_FIELDS = Object.freeze([
  'key',
  'value',
]);

// Merged-view sync fields (entity_type 'merged_view'). SQLite columns
// `source_ids_json` / `resolutions_json` map to sync fields `source_ids`
// / `resolutions`. `collapsed` is local UI state and never syncs.
export const MERGED_VIEW_SYNC_FIELDS = Object.freeze([
  'patient_id',
  'source_ids',
  'display_date',
  'strategy',
  'resolutions',
]);

export const ALL_PATIENT_DIRTY_FIELDS_JSON = JSON.stringify(PATIENT_SYNC_FIELDS);
export const ALL_CHART_DIRTY_FIELDS_JSON = JSON.stringify(CHART_SYNC_FIELDS);
export const ALL_SETTING_DIRTY_FIELDS_JSON = JSON.stringify(SETTING_SYNC_FIELDS);
export const ALL_MERGED_VIEW_DIRTY_FIELDS_JSON = JSON.stringify(MERGED_VIEW_SYNC_FIELDS);

function uniqueFields(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (typeof item !== 'string' || !item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

/**
 * Parse a `dirty_fields` column value.
 * Returns `null` when the value is NULL/undefined/corrupt (meaning unknown
 * / all fields must be synced), or a deduplicated string array otherwise.
 */
export function parseDirtyFields(json) {
  if (json === null || json === undefined) return null;
  if (Array.isArray(json)) return uniqueFields(json);
  if (typeof json !== 'string') return null;
  try {
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) return null;
    return uniqueFields(parsed);
  } catch {
    return null;
  }
}

/**
 * Merge newly changed sync field names into an existing `dirty_fields` JSON string.
 *
 * When `existingJson` is `null` (or unparseable), it represents "unknown / all
 * fields" (e.g. a row migrated from schema v7), so `null` is preserved to avoid
 * dropping prior unrecorded changes. Callers editing a previously clean row
 * (`dirty === 0`) should pass `'[]'` as `existingJson`.
 */
export function mergeDirtyFields(existingJson, changedArray) {
  const existing = parseDirtyFields(existingJson);
  if (existing === null) return null;
  const changed = Array.isArray(changedArray) ? changedArray : [];
  return JSON.stringify(uniqueFields([...existing, ...changed]));
}
