import type { VoiceConfig } from "./config.ts";

export interface Segment {
  speaker: string;
  voiceId: string;
  text: string;
}

/** A problem with the caller's input; the HTTP layer answers 400. */
export class ScriptError extends Error {}

export const MAX_SEGMENTS = 200;
export const MAX_SEGMENT_CHARS = 5000;

export function parseScript(script: string, config: VoiceConfig): Segment[] {
  const segments: Segment[] = [];
  let speaker = config.defaultSpeaker;

  for (const [index, rawLine] of script.split(/\r?\n/).entries()) {
    let text = rawLine.trim();
    const tag = /^\[([^\]]*)\]/.exec(text);
    if (tag) {
      speaker = tag[1].trim().toLowerCase();
      if (!Object.hasOwn(config.voices, speaker)) {
        const known = Object.keys(config.voices).join(", ");
        throw new ScriptError(`Line ${index + 1}: unknown speaker "${speaker}" (configured: ${known})`);
      }
      text = text.slice(tag[0].length).trim();
    }
    // A tag on its own line only switches the speaker.
    if (!text) continue;
    if (text.length > MAX_SEGMENT_CHARS) {
      throw new ScriptError(`Line ${index + 1}: longer than ${MAX_SEGMENT_CHARS} characters`);
    }
    segments.push({ speaker, voiceId: config.voices[speaker], text });
  }

  if (segments.length === 0) throw new ScriptError("Script has no spoken lines");
  if (segments.length > MAX_SEGMENTS) {
    throw new ScriptError(`Script has more than ${MAX_SEGMENTS} spoken lines`);
  }
  return segments;
}
