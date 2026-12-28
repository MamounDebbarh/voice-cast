import { readFileSync } from "node:fs";

export interface VoiceConfig {
  modelId: string;
  /** Speaker used by lines that appear before any `[name]` tag. */
  defaultSpeaker: string;
  /** Speaker name (lowercase) to voice ID. */
  voices: Record<string, string>;
}

// Made-up voice IDs: fine for the mock provider, replace them for real rendering.
export const demoConfig: VoiceConfig = {
  modelId: "eleven_multilingual_v2",
  defaultSpeaker: "host",
  voices: {
    host: "demo-voice-host",
    guest: "demo-voice-guest",
    narrator: "demo-voice-narrator",
  },
};

export function loadConfig(path?: string): VoiceConfig {
  if (!path) return demoConfig;
  const raw = { ...demoConfig, ...JSON.parse(readFileSync(path, "utf8")) } as VoiceConfig;
  const voices = Object.fromEntries(
    Object.entries(raw.voices).map(([name, id]) => [name.trim().toLowerCase(), id]),
  );
  const defaultSpeaker = raw.defaultSpeaker.trim().toLowerCase();
  if (!Object.hasOwn(voices, defaultSpeaker)) {
    throw new Error(`Config: defaultSpeaker "${defaultSpeaker}" has no voice`);
  }
  return { modelId: raw.modelId, defaultSpeaker, voices };
}
