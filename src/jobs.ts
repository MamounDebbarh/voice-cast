import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SegmentCache } from "./cache.ts";
import type { VoiceConfig } from "./config.ts";
import type { Provider } from "./providers.ts";
import { withRetry, type RetryOptions } from "./retry.ts";
import { parseScript, type Segment } from "./script.ts";

export interface JobSegment {
  speaker: string;
  text: string;
  status: "pending" | "rendering" | "done" | "cached" | "failed";
}

export interface Job {
  id: string;
  status: "running" | "done" | "failed";
  progress: { completed: number; total: number };
  segments: JobSegment[];
  error?: string;
}

export interface JobOptions {
  config: VoiceConfig;
  provider: Provider;
  dataDir: string;
  retry?: RetryOptions;
}

/** ID3v2 tags belong at the start of a file, so drop them from later segments. */
export function stripId3(audio: Buffer): Buffer {
  if (audio.length < 10 || audio.toString("latin1", 0, 3) !== "ID3") return audio;
  const size = (audio[6] << 21) | (audio[7] << 14) | (audio[8] << 7) | audio[9];
  const footer = audio[5] & 0x10 ? 10 : 0;
  return audio.subarray(10 + size + footer);
}

export class JobManager {
  #options: JobOptions;
  #cache: SegmentCache;
  #jobs = new Map<string, Job>();

  constructor(options: JobOptions) {
    this.#options = options;
    this.#cache = new SegmentCache(join(options.dataDir, "cache"));
  }

  /** Validates the script (throws ScriptError), then renders in the background. */
  create(script: string): Job {
    const segments = parseScript(script, this.#options.config);
    const job: Job = {
      id: randomUUID(),
      status: "running",
      progress: { completed: 0, total: segments.length },
      segments: segments.map(({ speaker, text }) => ({ speaker, text, status: "pending" })),
    };
    this.#jobs.set(job.id, job);
    void this.#render(job, segments);
    return job;
  }

  get(id: string): Job | undefined {
    return this.#jobs.get(id);
  }

  audioPath(id: string): string {
    return join(this.#options.dataDir, "jobs", `${id}.mp3`);
  }

  async #render(job: Job, segments: Segment[]): Promise<void> {
    const { config, provider, retry, dataDir } = this.#options;
    let index = 0;
    try {
      const parts: Buffer[] = [];
      for (; index < segments.length; index++) {
        const { voiceId, text } = segments[index];
        job.segments[index].status = "rendering";
        const { audio, cached } = await this.#cache.get(
          [provider.name, voiceId, config.modelId, text],
          () => withRetry(() => provider.synthesize(text, voiceId, config.modelId), retry),
        );
        parts.push(index === 0 ? audio : stripId3(audio));
        job.segments[index].status = cached ? "cached" : "done";
        job.progress.completed++;
      }
      await mkdir(join(dataDir, "jobs"), { recursive: true });
      await writeFile(this.audioPath(job.id), Buffer.concat(parts));
      job.status = "done";
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failed = job.segments[index];
      if (failed) failed.status = "failed";
      job.error = failed ? `Segment ${index + 1}: ${message}` : message;
      job.status = "failed";
    }
  }
}
