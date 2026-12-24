import crypto from "node:crypto";
import { computeSha256Hex } from "../../core/shared/production_kernel";
import {
  TTFA_SLA_MS,
  VadConfigSchema,
  type AudioCodec,
  type SupportedLocale,
  type TtsChunkDescriptor,
  type TtsSynthesisPlan,
  type VadConfigInput,
  type VadEndpointingPlan,
  type VoiceCommandIntent,
  type VoiceCommandParseResult,
} from "./r02_multilingual_tts_r10_voice_command_mode_schema";

interface LocaleVoiceProfile {
  voiceId: string;
  charsPerSecond: number;
  baseTtfaMs: number;
}

const LOCALE_VOICE_PROFILES: Record<SupportedLocale, LocaleVoiceProfile> = {
  en: { voiceId: "vt-en-aria-neural-v2", charsPerSecond: 14.5, baseTtfaMs: 118 },
  es: { voiceId: "vt-es-sofia-neural-v2", charsPerSecond: 15.0, baseTtfaMs: 126 },
  fr: { voiceId: "vt-fr-camille-neural-v2", charsPerSecond: 14.2, baseTtfaMs: 129 },
  de: { voiceId: "vt-de-lukas-neural-v2", charsPerSecond: 13.4, baseTtfaMs: 132 },
  hi: { voiceId: "vt-hi-ananya-neural-v2", charsPerSecond: 13.8, baseTtfaMs: 141 },
  ja: { voiceId: "vt-ja-haruto-neural-v2", charsPerSecond: 8.6, baseTtfaMs: 148 },
  zh: { voiceId: "vt-zh-meiling-neural-v2", charsPerSecond: 6.4, baseTtfaMs: 145 },
};

interface CommandRule {
  intent: Exclude<VoiceCommandIntent, "NONE">;
  confidence: number;
  patterns: RegExp[];
}

const VOICE_COMMAND_RULES: readonly CommandRule[] = [
  {
    intent: "END_SESSION",
    confidence: 0.96,
    patterns: [
      /\b(end|stop|finish|quit|exit|terminate)\s+(the\s+)?(session|interview|call)\b/i,
      /\b(goodbye|bye\s+for\s+now)\b/i,
      /(terminar\s+sesi[oó]n|arr[eê]ter\s+la\s+session|sitzung\s+beenden|सत्र\s+समाप्त|セッション終了|结束面试)/i,
    ],
  },
  {
    intent: "PAUSE",
    confidence: 0.94,
    patterns: [
      /\b(pause|hold\s+on|wait\s+a\s+(second|moment|sec)|give\s+me\s+a\s+(second|moment))\b/i,
      /(pausa|en\s+pause|bitte\s+warten|रुकिए|一時停止|暂停)/i,
    ],
  },
  {
    intent: "REPEAT_QUESTION",
    confidence: 0.93,
    patterns: [
      /\b(repeat|say\s+that\s+again|come\s+again|one\s+more\s+time|pardon)\b/i,
      /(repite|r[eé]p[eè]tez|wiederholen|दोहराएं|もう一度|再说一遍)/i,
    ],
  },
  {
    intent: "NEXT_QUESTION",
    confidence: 0.92,
    patterns: [
      /\b(next\s+question|move\s+on|skip\s+(this\s+)?question|continue|proceed)\b/i,
      /(siguiente\s+pregunta|question\s+suivante|n[aä]chste\s+frage|अगला\s+प्रश्न|次の質問|下一题)/i,
    ],
  },
  {
    intent: "CLARIFY",
    confidence: 0.9,
    patterns: [
      /\b(clarify|rephrase|explain\s+(that|what\s+you\s+mean)|can\s+you\s+elaborate|what\s+do\s+you\s+mean)\b/i,
      /(aclarar|clarifier|erkl[aä]ren|स्पष्ट\s+करें|説明して|解释一下)/i,
    ],
  },
];

export function createSessionUuid(): string {
  return crypto.randomUUID();
}

export function computePayloadChecksum(payload: unknown): string {
  return computeSha256Hex(payload);
}

export function parseVoiceCommandIntent(
  transcript?: string | null,
): VoiceCommandParseResult {
  const normalizedTranscript = (transcript ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();

  if (!normalizedTranscript) {
    return {
      intent: "NONE",
      confidence: 1,
      matchedPhrase: null,
      normalizedTranscript: "",
      actionRequired: false,
    };
  }

  for (const rule of VOICE_COMMAND_RULES) {
    for (const pattern of rule.patterns) {
      const match = pattern.exec(normalizedTranscript);
      if (match) {
        return {
          intent: rule.intent,
          confidence: rule.confidence,
          matchedPhrase: match[0],
          normalizedTranscript,
          actionRequired: true,
        };
      }
    }
  }

  return {
    intent: "NONE",
    confidence: 0.85,
    matchedPhrase: null,
    normalizedTranscript,
    actionRequired: false,
  };
}

export function buildVadEndpointingPlan(
  rawVad: VadConfigInput | undefined,
  sampleRateHz: number,
): VadEndpointingPlan {
  const vad = VadConfigSchema.parse(rawVad ?? {});
  const frameSizeSamples = Math.max(256, Math.round((sampleRateHz * 32) / 1000));
  return {
    engine: "silero-vad-v5",
    threshold: vad.threshold,
    silenceTimeoutMs: vad.silenceTimeoutMs,
    minSpeechMs: vad.minSpeechMs,
    prefixPaddingMs: vad.prefixPaddingMs,
    endpointingWindowMs: vad.silenceTimeoutMs + vad.prefixPaddingMs,
    frameSizeSamples,
  };
}

function splitUtteranceIntoSegments(text: string): string[] {
  const normalized = text.trim().replace(/\s+/g, " ");
  if (!normalized) return [];

  const sentences = normalized
    .split(/(?<=[.!?。！？।])\s+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (sentences.length > 0) {
    return sentences;
  }

  return [normalized];
}

function estimateChunkBytes(
  durationMs: number,
  codec: AudioCodec,
  sampleRateHz: number,
): number {
  const durationSeconds = durationMs / 1000;
  if (codec === "opus") {
    // 24 kbps nominal voice Opus stream
    return Math.max(128, Math.round(durationSeconds * 3000));
  }
  // 16-bit mono PCM (2 bytes per sample)
  return Math.max(512, Math.round(durationSeconds * sampleRateHz * 2));
}

export function estimateTtfaLatency(input: {
  locale: SupportedLocale;
  codec: AudioCodec;
  speakingRate: number;
  degraded: boolean;
}): { ttfaMs: number; withinTtfaSla: boolean } {
  if (input.degraded) {
    return {
      ttfaMs: 18,
      withinTtfaSla: true,
    };
  }
  const profile = LOCALE_VOICE_PROFILES[input.locale];
  const codecOverheadMs = input.codec === "opus" ? 22 : 14;
  const rateAdjustmentMs = input.speakingRate < 1 ? 10 : 0;
  const ttfaMs = profile.baseTtfaMs + codecOverheadMs + rateAdjustmentMs;
  return {
    ttfaMs,
    withinTtfaSla: ttfaMs < TTFA_SLA_MS,
  };
}

export function buildMultilingualTtsPlan(input: {
  locale: SupportedLocale;
  utteranceText: string;
  codec: AudioCodec;
  speakingRate: number;
  pitchSemitones: number;
  sampleRateHz: number;
  degraded: boolean;
}): TtsSynthesisPlan {
  const profile = LOCALE_VOICE_PROFILES[input.locale];

  if (input.degraded) {
    const digest = computeSha256Hex({
      mode: "text_only_fallback",
      locale: input.locale,
      utteranceText: input.utteranceText,
    });
    return {
      provider: "vitatalent-multilingual-tts-v2",
      voiceId: profile.voiceId,
      locale: input.locale,
      codec: input.codec,
      sampleRateHz: input.sampleRateHz,
      speakingRate: input.speakingRate,
      pitchSemitones: input.pitchSemitones,
      chunkCount: 0,
      estimatedTotalDurationMs: 0,
      chunks: [],
      synthesisPlanDigest: digest,
    };
  }

  const segments = splitUtteranceIntoSegments(input.utteranceText);
  const effectiveCharsPerSecond = profile.charsPerSecond * input.speakingRate;

  let cursorMs = 0;
  const chunks: TtsChunkDescriptor[] = segments.map((segment, index) => {
    const durationMs = Math.max(
      240,
      Math.round((segment.length / effectiveCharsPerSecond) * 1000),
    );
    const startOffsetMs = cursorMs;
    cursorMs += durationMs;

    const byteEstimate = estimateChunkBytes(
      durationMs,
      input.codec,
      input.sampleRateHz,
    );

    const sha256Hex = computeSha256Hex({
      voiceId: profile.voiceId,
      locale: input.locale,
      codec: input.codec,
      sampleRateHz: input.sampleRateHz,
      speakingRate: input.speakingRate,
      pitchSemitones: input.pitchSemitones,
      index,
      textSegment: segment,
    });

    return {
      index,
      startOffsetMs,
      durationMs,
      byteEstimate,
      textSegment: segment,
      sha256Hex,
    };
  });

  const synthesisPlanDigest = computeSha256Hex({
    voiceId: profile.voiceId,
    locale: input.locale,
    codec: input.codec,
    sampleRateHz: input.sampleRateHz,
    speakingRate: input.speakingRate,
    pitchSemitones: input.pitchSemitones,
    chunkDigests: chunks.map((chunk) => chunk.sha256Hex),
  });

  return {
    provider: "vitatalent-multilingual-tts-v2",
    voiceId: profile.voiceId,
    locale: input.locale,
    codec: input.codec,
    sampleRateHz: input.sampleRateHz,
    speakingRate: input.speakingRate,
    pitchSemitones: input.pitchSemitones,
    chunkCount: chunks.length,
    estimatedTotalDurationMs: cursorMs,
    chunks,
    synthesisPlanDigest,
  };
}
