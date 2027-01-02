import type {
  AuditListFilter,
  VoiceAuditInput,
  VoiceAuditRecord,
} from '../audit/voiceAuditStore';

export interface DslAuditMeta {
  dsl_source: 'voice';
  audit_source: 'voice_dsl';
  dsl_text?: string;
  affected_teeth?: number[];
}

export interface VoiceAuditPort {
  append(
    input: VoiceAuditInput,
    options: { saveTranscript: boolean; now?: number },
  ): Promise<VoiceAuditRecord>;
  list(filter?: AuditListFilter): Promise<VoiceAuditRecord[]>;
  prune(now?: number): Promise<number>;
  clear(): Promise<void>;
}
