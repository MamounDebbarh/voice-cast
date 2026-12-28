import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { demoConfig } from "../src/config.ts";
import { parseScript, ScriptError } from "../src/script.ts";
import { SegmentCache } from "../src/cache.ts";
import { JobManager, type Job } from "../src/jobs.ts";
import { withRetry } from "../src/retry.ts";
import { elevenLabsProvider, mockProvider, parseRetryAfter, ProviderError, type Provider } from "../src/providers.ts";
import { createApp } from "../src/server.ts";

const tmp = () => mkdtemp(join(tmpdir(), "vc-"));
const tick = () => new Promise<void>((r) => setTimeout(r, 5));
async function waitDone(job: Job): Promise<Job> {
  for (let i = 0; i < 2000 && job.status === "running"; i++) await tick();
  return job;
}

test("parseScript: tags, speakers, trimming, errors", () => {
  const segs = parseScript("  hello  \n[Guest]  hi there \n[host]\n\n[NARRATOR] bye\nlast line", demoConfig);
  assert.deepEqual(segs, [
    { speaker: "host", voiceId: "demo-voice-host", text: "hello" },
    { speaker: "guest", voiceId: "demo-voice-guest", text: "hi there" },
    { speaker: "narrator", voiceId: "demo-voice-narrator", text: "bye" },
    { speaker: "narrator", voiceId: "demo-voice-narrator", text: "last line" },
  ]);
  assert.throws(() => parseScript("[nobody] hi", demoConfig), (e: unknown) => e instanceof ScriptError && /unknown speaker "nobody"/.test(e.message));
  assert.throws(() => parseScript("  \n[host]\n", demoConfig), (e: unknown) => e instanceof ScriptError && /no spoken lines/.test(e.message));
});

test("SegmentCache dedupes concurrent identical keys", async () => {
  const cache = new SegmentCache(await tmp());
  let calls = 0;
  const create = async () => { calls++; return Buffer.from("audio"); };
  const [a, b] = await Promise.all([cache.get(["p", "v", "m", "t"], create), cache.get(["p", "v", "m", "t"], create)]);
  assert.equal(calls, 1);
  assert.deepEqual(a.audio, Buffer.from("audio"));
  assert.deepEqual(b.audio, Buffer.from("audio"));
  assert.equal((await cache.get(["p", "v", "m", "t"], create)).cached, true);
  assert.equal(calls, 1);
});

test("withRetry: 429 Retry-After, 5xx backoff, bounded, no retry on 401", async () => {
  const waits: number[] = [];
  const sleep = async (ms: number) => { waits.push(ms); };
  let n = 0;
  const ok = await withRetry(async () => { if (++n === 1) throw new ProviderError("rate", 429, 1500); return "ok"; }, { sleep });
  assert.equal(ok, "ok");
  assert.deepEqual(waits, [1500]);
  waits.length = 0; n = 0;
  await withRetry(async () => { n++; if (n < 4) throw new ProviderError("down", 503); return n; }, { sleep, baseDelayMs: 100 });
  assert.equal(n, 4);
  assert.deepEqual(waits, [100, 200, 400]);
  waits.length = 0; n = 0;
  await assert.rejects(withRetry(async () => { n++; throw new ProviderError("down", 500); }, { sleep, maxAttempts: 3, baseDelayMs: 10 }), /Gave up after 3 attempt\(s\): down/);
  assert.equal(n, 3);
  assert.deepEqual(waits, [10, 20]);
  n = 0;
  await assert.rejects(withRetry(async () => { n++; throw new ProviderError("unauthorized", 401); }, { sleep }), (e: unknown) => e instanceof ProviderError && e.status === 401);
  assert.equal(n, 1);
});

test("JobManager: caching, single-line change, concurrent dedupe, progression", async () => {
  const calls: string[] = [];
  const mock = mockProvider();
  const provider: Provider = { name: "mock", async synthesize(text, voiceId, modelId) { calls.push(text); return mock.synthesize(text, voiceId, modelId); } };
  const jobs = new JobManager({ config: demoConfig, provider, dataDir: await tmp() });
  const script = "hello\n[guest] there";
  const first = jobs.create(script);
  assert.equal(first.status, "running");
  assert.deepEqual(first.progress, { completed: 0, total: 2 });
  await waitDone(first);
  assert.equal(first.status, "done");
  assert.deepEqual(first.progress, { completed: 2, total: 2 });
  assert.deepEqual(first.segments.map((s) => s.status), ["done", "done"]);
  assert.equal(calls.length, 2);
  const audio1 = await readFile(jobs.audioPath(first.id));
  const before = calls.length;
  const second = jobs.create(script);
  await waitDone(second);
  assert.equal(calls.length, before);
  assert.deepEqual(second.segments.map((s) => s.status), ["cached", "cached"]);
  assert.deepEqual(await readFile(jobs.audioPath(second.id)), audio1);
  const third = jobs.create("hello\n[guest] changed");
  await waitDone(third);
  assert.deepEqual(calls.slice(before), ["changed"]);
  let sharedCalls = 0;
  const shared = new JobManager({
    config: demoConfig,
    dataDir: await tmp(),
    provider: { name: "mock", async synthesize(text, voiceId, modelId) { sharedCalls++; return mock.synthesize(text, voiceId, modelId); } },
  });
  const [j1, j2] = [shared.create(script), shared.create(script)];
  await Promise.all([waitDone(j1), waitDone(j2)]);
  assert.equal(sharedCalls, 2);
  assert.equal(j1.status, "done");
  assert.equal(j2.status, "done");
});

test("JobManager: failed segment reports error message", async () => {
  const jobs = new JobManager({
    config: demoConfig,
    dataDir: await tmp(),
    provider: { name: "bad", async synthesize(text) { if (text === "bad") throw new ProviderError("boom", 401); return Buffer.from("ok"); } },
  });
  const job = jobs.create("good\nbad");
  await waitDone(job);
  assert.equal(job.status, "failed");
  assert.equal(job.error, "Segment 2: boom");
  assert.deepEqual(job.segments.map((s) => s.status), ["done", "failed"]);
  assert.equal(job.progress.completed, 1);
});

test("HTTP endpoints", async () => {
  const provider = mockProvider();
  const jobs = new JobManager({ config: demoConfig, provider, dataDir: await tmp() });
  const server = createApp(jobs);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (body: string, contentType = "application/json") => fetch(`${base}/render`, { method: "POST", headers: { "content-type": contentType }, body });
  try {
    const home = await fetch(`${base}/`);
    assert.equal(home.status, 200);
    assert.match(home.headers.get("content-type") ?? "", /text\/html/);
    assert.equal((await post('{"script":""}')).status, 400);
    assert.equal((await post("{not json")).status, 400);
    assert.equal((await post('{"script":"hi"}', "text/plain")).status, 415);
    assert.equal((await post(JSON.stringify({ script: "a".repeat(100_001) }))).status, 413);
    assert.equal((await fetch(`${base}/jobs/nope`)).status, 404);
    const foreignHost = await new Promise<number | undefined>((resolve, reject) => {
      request(`${base}/`, { headers: { host: "attacker.example" } }, (r) => { r.resume(); resolve(r.statusCode); }).on("error", reject).end();
    });
    assert.equal(foreignHost, 403);

    const created = await post(JSON.stringify({ script: "one\n[guest] two" }));
    assert.equal(created.status, 202);
    const job = (await created.json()) as Job;
    assert.equal(created.headers.get("location"), `/jobs/${job.id}`);
    let polled = job;
    for (let i = 0; i < 2000 && polled.status === "running"; i++) {
      await tick();
      const r = await fetch(`${base}/jobs/${job.id}`);
      assert.equal(r.status, 200);
      polled = (await r.json()) as Job;
    }
    assert.equal(polled.status, "done");
    const audio = await fetch(`${base}/jobs/${job.id}/audio`);
    assert.equal(audio.status, 200);
    assert.equal(audio.headers.get("content-type"), "audio/mpeg");
    const expected = Buffer.concat([
      await provider.synthesize("one", demoConfig.voices.host, demoConfig.modelId),
      await provider.synthesize("two", demoConfig.voices.guest, demoConfig.modelId),
    ]);
    assert.deepEqual(Buffer.from(await audio.arrayBuffer()), expected);

    const failedJobs = new JobManager({ config: demoConfig, dataDir: await tmp(), provider: { name: "x", async synthesize() { throw new ProviderError("nope", 400); } } });
    const failed = failedJobs.create("x");
    await waitDone(failed);
    const failServer = createApp(failedJobs);
    await new Promise<void>((r) => failServer.listen(0, "127.0.0.1", r));
    try {
      const r = await fetch(`http://127.0.0.1:${(failServer.address() as AddressInfo).port}/jobs/${failed.id}/audio`);
      assert.equal(r.status, 409);
      assert.match(((await r.json()) as { error: string }).error, /failed/);
    } finally {
      failServer.close();
    }
  } finally {
    server.close();
  }
});

test("elevenLabsProvider: request shape, bytes, errors", async () => {
  const requests: { url: string; init?: RequestInit }[] = [];
  const provider = elevenLabsProvider("secret-key", (async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(input), init });
    return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
  }) as typeof fetch);
  assert.deepEqual(await provider.synthesize("hello world", "voice/1", "model_x"), Buffer.from([1, 2, 3]));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://api.elevenlabs.io/v1/text-to-speech/voice%2F1");
  assert.equal(requests[0].init?.method, "POST");
  const headers = requests[0].init?.headers as Record<string, string>;
  assert.equal(headers["xi-api-key"], "secret-key");
  assert.deepEqual(JSON.parse(String(requests[0].init?.body)), { text: "hello world", model_id: "model_x" });

  const failing = elevenLabsProvider("k", (async () =>
    new Response("rate limited detail", { status: 429, headers: { "retry-after": "2" } })) as typeof fetch);
  await assert.rejects(failing.synthesize("t", "v", "m"), (e: unknown) => {
    assert.ok(e instanceof ProviderError);
    assert.equal(e.status, 429);
    assert.equal(e.retryAfterMs, 2000);
    assert.match(e.message, /rate limited detail/);
    return true;
  });
  assert.equal(parseRetryAfter("1.5"), 1500);
  assert.equal(parseRetryAfter("bad"), undefined);
});
