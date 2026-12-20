import { z } from "zod";
import type {
  CloudEventEnvelope,
  CoreStateRow,
} from "../../core/shared/production_kernel";

export const FEATURE_ID = "R04-F29" as const;

export const EVENT_TYPE =
  "com.vitatalent.r04.r02_multilingual_tts_r10_voice_command_mode.v1" as const;

export const TABLE_NAME = "rj_interview_audio_media_sessions_f29" as const;

export const EVENT_SOURCE =
  "/api/v2/rj_interview/r02-multilingual-tts-r10-voice-command-mode" as const;

export const TTFA_SLA_MS = 220 as const;

export const SupportedLocaleSchema = z.enum([
  "en",
  "es",
  "fr",
  "de",
  "hi",
  "ja",
  "zh",
]);
export type SupportedLocale = z.infer<typeof SupportedLocaleSchema>;

export const AudioCodecSchema = z.enum(["opus", "pcm_s16le"]);
export type AudioCodec = z.infer<typeof AudioCodecSchema>;

export const VoiceCommandIntentSchema = z.enum([
  "PAUSE",
  "REPEAT_QUESTION",
  "NEXT_QUESTION",
  "CLARIFY",
  "END_SESSION",
  "NONE",
]);
export type VoiceCommandIntent = z.infer<typeof VoiceCommandIntentSchema>;

export const DeliveryModeSchema = z.enum([
  "multilingual_voice_streaming",
  "text_only_fallback",
]);
export type DeliveryMode = z.infer<typeof DeliveryModeSchema>;

export const VadConfigSchema = z.object({
  threshold: z.number().min(0.05).max(0.95).default(0.5),
  silenceTimeoutMs: z.number().int().min(150).max(5000).default(650),
  minSpeechMs: z.number().int().min(80).max(2000).default(200),
  prefixPaddingMs: z.number().int().min(0).max(1000).default(300),
});
export type VadConfigInput = z.input<typeof VadConfigSchema>;
export type VadConfig = z.output<typeof VadConfigSchema>;

export const CreateMultilingualVoiceSessionSchema = z.object({
  sessionId: z.string().min(1).max(128).optional(),
  interviewId: z.string().min(1).max(128),
  locale: SupportedLocaleSchema.default("en"),
  utteranceText: z.string().min(1).max(4000),
  voiceCommandTranscript: z.string().max(1000).optional(),
  codec: AudioCodecSchema.default("opus"),
  speakingRate: z.number().min(0.5).max(2.0).default(1.0),
  pitchSemitones: z.number().min(-6).max(6).default(0),
  sampleRateHz: z.number().int().min(8000).max(48000).default(24000),
  vad: VadConfigSchema.optional(),
  simulateDegraded: z.boolean().optional().default(false),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type CreateMultilingualVoiceSessionInput = z.infer<
  typeof CreateMultilingualVoiceSessionSchema
>;

export const UpdateMultilingualVoiceSessionSchema = z.object({
  id: z.string().min(1).max(128),
  expectedVersion: z.number().int().min(1),
  locale: SupportedLocaleSchema.optional(),
  utteranceText: z.string().min(1).max(4000).optional(),
  voiceCommandTranscript: z.string().max(1000).optional(),
  codec: AudioCodecSchema.optional(),
  speakingRate: z.number().min(0.5).max(2.0).optional(),
  pitchSemitones: z.number().min(-6).max(6).optional(),
  sampleRateHz: z.number().int().min(8000).max(48000).optional(),
  vad: VadConfigSchema.optional(),
  simulateDegraded: z.boolean().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type UpdateMultilingualVoiceSessionInput = z.infer<
  typeof UpdateMultilingualVoiceSessionSchema
>;

export interface TtsChunkDescriptor {
  index: number;
  startOffsetMs: number;
  durationMs: number;
  byteEstimate: number;
  textSegment: string;
  sha256Hex: string;
}

export interface TtsSynthesisPlan {
  provider: "vitatalent-multilingual-tts-v2";
  voiceId: string;
  locale: SupportedLocale;
  codec: AudioCodec;
  sampleRateHz: number;
  speakingRate: number;
  pitchSemitones: number;
  chunkCount: number;
  estimatedTotalDurationMs: number;
  chunks: TtsChunkDescriptor[];
  synthesisPlanDigest: string;
}

export interface VadEndpointingPlan {
  engine: "silero-vad-v5";
  threshold: number;
  silenceTimeoutMs: number;
  minSpeechMs: number;
  prefixPaddingMs: number;
  endpointingWindowMs: number;
  frameSizeSamples: number;
}

export interface VoiceCommandParseResult {
  intent: VoiceCommandIntent;
  confidence: number;
  matchedPhrase: string | null;
  normalizedTranscript: string;
  actionRequired: boolean;
}

export interface MultilingualVoiceSessionPayload {
  featureId: typeof FEATURE_ID;
  sessionId: string;
  interviewId: string;
  locale: SupportedLocale;
  utteranceText: string;
  voiceCommandTranscript: string | null;
  deliveryMode: DeliveryMode;
  degradedReason: "circuit_breaker_open" | "caller_requested_degraded" | null;
  ttfaMs: number;
  withinTtfaSla: boolean;
  ttsPlan: TtsSynthesisPlan;
  vadPlan: VadEndpointingPlan;
  commandResult: VoiceCommandParseResult;
  metadata: Record<string, unknown>;
}

export interface MultilingualVoiceExecutionResult {
  data: CoreStateRow<MultilingualVoiceSessionPayload>;
  event: CloudEventEnvelope<MultilingualVoiceSessionPayload>;
  replayed: boolean;
}
