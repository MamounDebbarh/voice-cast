import { createHash } from "node:crypto";

export interface Provider {
  name: string;
  synthesize(text: string, voiceId: string, modelId: string): Promise<Buffer>;
}

export class ProviderError extends Error {
  status: number;
  retryAfterMs: number | undefined;

  constructor(message: string, status: number, retryAfterMs?: number) {
    super(message);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

// MPEG-1 Layer III, 128 kbps, 44.1 kHz: 417-byte frames of about 26 ms.
const FRAME_BYTES = 417;

/** Offline stand-in: a silent MP3 whose length follows the text, with a fingerprint in the unused bytes. */
export function mockProvider(): Provider {
  return {
    name: "mock",
    async synthesize(text, voiceId, modelId) {
      const digest = createHash("sha256").update(JSON.stringify([text, voiceId, modelId])).digest();
      const frame = Buffer.alloc(FRAME_BYTES);
      frame.set([0xff, 0xfb, 0x90, 0x64]);
      digest.copy(frame, FRAME_BYTES - digest.length);
      const frames = Math.min(400, 10 + text.length);
      return Buffer.concat(Array<Buffer>(frames).fill(frame));
    },
  };
}

export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
  if (!value?.trim()) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

export function elevenLabsProvider(apiKey: string, fetchImpl: typeof fetch = fetch): Provider {
  return {
    name: "elevenlabs",
    async synthesize(text, voiceId, modelId) {
      const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`;
      const response = await fetchImpl(url, {
        method: "POST",
        headers: { "xi-api-key": apiKey, "content-type": "application/json", accept: "audio/mpeg" },
        body: JSON.stringify({ text, model_id: modelId }),
        signal: AbortSignal.timeout(60_000),
      });
      if (!response.ok) {
        const detail = (await response.text().catch(() => "")).slice(0, 300);
        throw new ProviderError(
          `ElevenLabs returned ${response.status} for voice "${voiceId}": ${detail}`,
          response.status,
          parseRetryAfter(response.headers.get("retry-after")),
        );
      }
      const audio = Buffer.from(await response.arrayBuffer());
      if (audio.length === 0) throw new Error("ElevenLabs returned an empty audio body");
      return audio;
    },
  };
}
