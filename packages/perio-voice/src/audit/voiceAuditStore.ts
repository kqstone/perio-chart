/**
 * Local persistent audit store for standalone Android voice app (P8A).
 *
 * - Primary backend: IndexedDB (`perio_voice_audit_v1`, store `events`).
 * - Fallback backend: in-memory array (used in Node/unit tests or when IndexedDB is unavailable).
 * - Never persists raw audio, API keys, Bearer tokens, or patient identifiers.
 * - Dual rolling retention: MAX_AUDIT_RECORDS = 2000, MAX_AUDIT_AGE_MS = 30 days.
 */
import type { VoiceRiskLevel } from '../engine/voiceRisk';
import type { DslDiagnostic } from '@kqstone/perio-chart/dsl';
import { redactOutboundPii } from '../llm/llmDslCore';

export const VOICE_AUDIT_DB_NAME = 'perio_voice_audit_v1';
export const VOICE_AUDIT_STORE_NAME = 'events';
export const MAX_AUDIT_RECORDS = 2_000;
export const MAX_AUDIT_AGE_MS = 30 * 24 * 60 * 60 * 1_000;
export const AUDIT_PRUNE_INTERVAL = 100;

export type VoiceAuditEventType =
  | 'rule_apply'
  | 'llm_apply'
  | 'undo'
  | 'redo'
  | 'rejected'
  | 'low_conf_suspend'
  | 'confirm_prompt'
  | 'confirm_accept'
  | 'confirm_reject'
  | 'confirm_timeout'
  | 'medium_risk_warn'
  | 'llm_fallback_failed'
  | 'readonly_blocked';

export interface VoiceAuditLlmMeta {
  model: string;
  latencyMs: number;
  repairAttempted: boolean;
  errorCode?: string;
}

export interface VoiceAuditRecord {
  id: string;
  schemaVersion: 1;
  timestamp: number;
  sessionId: string;
  utteranceId: number;
  /** Anonymous local random key rotated on New Chart (zero patient PII). */
  chartSessionKey: string;
  eventType: VoiceAuditEventType;
  asrMode: 'cloud' | 'local';
  rawText?: string;
  calibratedText?: string;
  source: 'voice_rule' | 'voice_llm' | 'voice_system';
  dslVersion: 2;
  dslText: string;
  patchCount: number;
  affectedTeeth: number[];
  extensionsUsed: string[];
  riskLevel: VoiceRiskLevel;
  riskReasons: string[];
  confirmOutcome?: 'accepted' | 'rejected' | 'timeout' | 'superseded';
  llmMeta?: VoiceAuditLlmMeta;
  diagnostics?: Array<Pick<DslDiagnostic, 'code' | 'severity' | 'message'>>;
}

export type VoiceAuditInput = Omit<VoiceAuditRecord, 'id' | 'schemaVersion'> & { id?: string };

const SECRET_TOKEN_RE = /sk-[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._-]+/gi;

function scrubSecrets(text: string): string {
  return redactOutboundPii(text).replace(SECRET_TOKEN_RE, '[REDACTED]');
}

let auditSeq = 0;

function makeAuditId(ts: number): string {
  auditSeq += 1;
  const rand = Math.random().toString(36).slice(2, 8);
  return `va-${ts}-${auditSeq}-${rand}`;
}

/** Sanitize an audit record before persisting or exporting (P8A). */
export function sanitizeAuditRecord(
  input: VoiceAuditInput,
  options: { saveTranscript: boolean },
): VoiceAuditRecord {
  const ts = Number.isFinite(input.timestamp) ? input.timestamp : Date.now();
  const base: VoiceAuditRecord = {
    id: input.id ?? makeAuditId(ts),
    schemaVersion: 1,
    timestamp: ts,
    sessionId: input.sessionId,
    utteranceId: input.utteranceId,
    chartSessionKey: input.chartSessionKey,
    eventType: input.eventType,
    asrMode: input.asrMode,
    source: input.source,
    dslVersion: 2,
    dslText: scrubSecrets(input.dslText || ''),
    patchCount: input.patchCount,
    affectedTeeth: [...input.affectedTeeth],
    extensionsUsed: [...input.extensionsUsed],
    riskLevel: input.riskLevel,
    riskReasons: input.riskReasons.map(scrubSecrets),
  };
  if (options.saveTranscript) {
    if (input.rawText !== undefined) base.rawText = scrubSecrets(input.rawText);
    if (input.calibratedText !== undefined) base.calibratedText = scrubSecrets(input.calibratedText);
  }
  if (input.confirmOutcome !== undefined) base.confirmOutcome = input.confirmOutcome;
  if (input.llmMeta) {
    base.llmMeta = {
      model: scrubSecrets(input.llmMeta.model),
      latencyMs: input.llmMeta.latencyMs,
      repairAttempted: Boolean(input.llmMeta.repairAttempted),
      ...(input.llmMeta.errorCode ? { errorCode: scrubSecrets(input.llmMeta.errorCode) } : {}),
    };
  }
  if (input.diagnostics && input.diagnostics.length > 0) {
    base.diagnostics = input.diagnostics.map((d) => ({
      code: d.code,
      severity: d.severity,
      message: scrubSecrets((d.message || '').slice(0, 160)),
    }));
  }
  return base;
}

/** Export audit records as safe JSONL (final secret-scrubbing assertion). */
export function exportAuditJsonl(records: readonly VoiceAuditRecord[]): string {
  return records
    .map((r) => scrubSecrets(JSON.stringify(r)))
    .join('\n');
}

/** Export chronological replayable PerioDSL 2.0 trajectory from applied audit entries. */
export function exportSessionDslTrail(records: readonly VoiceAuditRecord[]): string {
  const ordered = [...records].sort((a, b) => a.timestamp - b.timestamp || a.utteranceId - b.utteranceId);
  const lines: string[] = ['@perio 2'];
  for (const rec of ordered) {
    if ((rec.eventType === 'rule_apply' || rec.eventType === 'llm_apply') && rec.dslText.trim()) {
      lines.push(scrubSecrets(rec.dslText.trim()));
    }
  }
  return lines.join('\n');
}

export interface AuditListFilter {
  category?: 'all' | 'llm' | 'safety' | 'error';
  limit?: number;
  sessionId?: string;
}

function matchesFilter(rec: VoiceAuditRecord, filter?: AuditListFilter): boolean {
  if (filter?.sessionId && rec.sessionId !== filter.sessionId) return false;
  switch (filter?.category) {
    case 'llm':
      return rec.eventType === 'llm_apply' || rec.eventType === 'llm_fallback_failed' || rec.source === 'voice_llm';
    case 'safety':
      return (
        rec.eventType === 'low_conf_suspend' ||
        rec.eventType === 'confirm_prompt' ||
        rec.eventType === 'confirm_accept' ||
        rec.eventType === 'confirm_reject' ||
        rec.eventType === 'confirm_timeout' ||
        rec.eventType === 'medium_risk_warn' ||
        rec.eventType === 'readonly_blocked'
      );
    case 'error':
      return (
        rec.eventType === 'rejected' ||
        rec.eventType === 'llm_fallback_failed' ||
        rec.eventType === 'readonly_blocked'
      );
    default:
      return true;
  }
}

export interface AuditStoreBackend {
  put(record: VoiceAuditRecord): Promise<void>;
  getAll(): Promise<VoiceAuditRecord[]>;
  deleteMany(ids: readonly string[]): Promise<void>;
  clear(): Promise<void>;
}

class MemoryAuditBackend implements AuditStoreBackend {
  private rows = new Map<string, VoiceAuditRecord>();
  async put(record: VoiceAuditRecord): Promise<void> {
    this.rows.set(record.id, record);
  }
  async getAll(): Promise<VoiceAuditRecord[]> {
    return Array.from(this.rows.values());
  }
  async deleteMany(ids: readonly string[]): Promise<void> {
    for (const id of ids) this.rows.delete(id);
  }
  async clear(): Promise<void> {
    this.rows.clear();
  }
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

class IndexedDbAuditBackend implements AuditStoreBackend {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private readonly dbName: string;

  constructor(dbName: string = VOICE_AUDIT_DB_NAME) {
    this.dbName = dbName;
  }

  private open(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise((resolve, reject) => {
      try {
        const req = indexedDB.open(this.dbName, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(VOICE_AUDIT_STORE_NAME)) {
            const store = db.createObjectStore(VOICE_AUDIT_STORE_NAME, { keyPath: 'id' });
            store.createIndex('by_timestamp', 'timestamp', { unique: false });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
      } catch (err) {
        reject(err);
      }
    });
    return this.dbPromise;
  }

  async put(record: VoiceAuditRecord): Promise<void> {
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(VOICE_AUDIT_STORE_NAME, 'readwrite');
      tx.objectStore(VOICE_AUDIT_STORE_NAME).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB put failed'));
    });
  }

  async getAll(): Promise<VoiceAuditRecord[]> {
    const db = await this.open();
    return new Promise<VoiceAuditRecord[]>((resolve, reject) => {
      const tx = db.transaction(VOICE_AUDIT_STORE_NAME, 'readonly');
      const req = tx.objectStore(VOICE_AUDIT_STORE_NAME).getAll();
      req.onsuccess = () => resolve((req.result as VoiceAuditRecord[]) ?? []);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB getAll failed'));
    });
  }

  async deleteMany(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(VOICE_AUDIT_STORE_NAME, 'readwrite');
      const store = tx.objectStore(VOICE_AUDIT_STORE_NAME);
      for (const id of ids) store.delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB delete failed'));
    });
  }

  async clear(): Promise<void> {
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(VOICE_AUDIT_STORE_NAME, 'readwrite');
      tx.objectStore(VOICE_AUDIT_STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB clear failed'));
    });
  }
}

export class VoiceAuditStore {
  private backend: AuditStoreBackend;
  private fallback: MemoryAuditBackend | null = null;
  private writesSincePrune = 0;
  private readonly maxRecords: number;
  private readonly maxAgeMs: number;

  constructor(options?: {
    backend?: AuditStoreBackend;
    dbName?: string;
    maxRecords?: number;
    maxAgeMs?: number;
  }) {
    this.backend =
      options?.backend ??
      (hasIndexedDb() ? new IndexedDbAuditBackend(options?.dbName) : new MemoryAuditBackend());
    this.maxRecords = options?.maxRecords ?? MAX_AUDIT_RECORDS;
    this.maxAgeMs = options?.maxAgeMs ?? MAX_AUDIT_AGE_MS;
  }

  private async runWithFallback<T>(fn: (b: AuditStoreBackend) => Promise<T>): Promise<T> {
    try {
      return await fn(this.fallback ?? this.backend);
    } catch {
      if (!this.fallback) this.fallback = new MemoryAuditBackend();
      return fn(this.fallback);
    }
  }

  async append(
    input: VoiceAuditInput,
    options: { saveTranscript: boolean; now?: number },
  ): Promise<VoiceAuditRecord> {
    const record = sanitizeAuditRecord(input, { saveTranscript: options.saveTranscript });
    await this.runWithFallback((b) => b.put(record));
    this.writesSincePrune += 1;
    if (this.writesSincePrune >= AUDIT_PRUNE_INTERVAL) {
      this.writesSincePrune = 0;
      void this.prune(options.now);
    }
    return record;
  }

  async list(filter?: AuditListFilter): Promise<VoiceAuditRecord[]> {
    const all = await this.runWithFallback((b) => b.getAll());
    const filtered = all
      .filter((r) => matchesFilter(r, filter))
      .sort((a, b) => b.timestamp - a.timestamp || b.utteranceId - a.utteranceId);
    if (filter?.limit && filter.limit > 0) {
      return filtered.slice(0, filter.limit);
    }
    return filtered;
  }

  async prune(now: number = Date.now()): Promise<number> {
    const all = await this.runWithFallback((b) => b.getAll());
    const cutoff = now - this.maxAgeMs;
    const toDelete = new Set<string>();

    const kept: VoiceAuditRecord[] = [];
    for (const r of all) {
      if (r.timestamp < cutoff) {
        toDelete.add(r.id);
      } else {
        kept.push(r);
      }
    }

    if (kept.length > this.maxRecords) {
      kept.sort((a, b) => a.timestamp - b.timestamp || a.utteranceId - b.utteranceId);
      const excess = kept.length - this.maxRecords;
      for (let i = 0; i < excess; i += 1) {
        toDelete.add(kept[i].id);
      }
    }

    if (toDelete.size > 0) {
      await this.runWithFallback((b) => b.deleteMany(Array.from(toDelete)));
    }
    return toDelete.size;
  }

  async clear(): Promise<void> {
    this.writesSincePrune = 0;
    await this.runWithFallback((b) => b.clear());
  }
}

export function generateChartSessionKey(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `cs-${Date.now().toString(36)}-${rand}`;
}
