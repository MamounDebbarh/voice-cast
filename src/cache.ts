import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Content-addressed audio files, keyed by everything that affects the audio. */
export class SegmentCache {
  #dir: string;
  #inFlight = new Map<string, Promise<Buffer>>();

  constructor(dir: string) {
    this.#dir = dir;
  }

  async get(parts: string[], create: () => Promise<Buffer>): Promise<{ audio: Buffer; cached: boolean }> {
    const key = createHash("sha256").update(JSON.stringify(parts)).digest("hex");
    const pending = this.#inFlight.get(key);
    if (pending) return { audio: await pending, cached: true };

    const path = join(this.#dir, `${key}.mp3`);
    let cached = true;
    const load = readFile(path).catch(async (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      cached = false;
      const audio = await create();
      // Write then rename, so a crash never leaves a truncated entry behind.
      await mkdir(this.#dir, { recursive: true });
      const temp = `${path}.${randomUUID()}.tmp`;
      await writeFile(temp, audio);
      await rename(temp, path);
      return audio;
    });

    // Concurrent jobs asking for the same segment share one provider call.
    this.#inFlight.set(key, load);
    try {
      const audio = await load;
      return { audio, cached };
    } finally {
      this.#inFlight.delete(key);
    }
  }
}
