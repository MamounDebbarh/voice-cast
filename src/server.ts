import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import type { JobManager } from "./jobs.ts";
import { ScriptError } from "./script.ts";

const MAX_BODY_BYTES = 100_000;
const LOCAL_HOST = /^(localhost|127\.0\.0\.1)(:\d+)?$/i;
const UI = new URL("../public/index.html", import.meta.url);

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

async function readScript(request: IncomingMessage): Promise<string> {
  // Requiring JSON makes browsers preflight cross-site requests, so other pages cannot spend credits.
  if (!request.headers["content-type"]?.startsWith("application/json")) {
    throw new HttpError(415, "Content-Type must be application/json");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    // Keep draining an oversized body so the client can still read the answer.
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  if (size > MAX_BODY_BYTES) throw new HttpError(413, "Request body too large");

  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "Request body is not valid JSON");
  }
  const script = (body as { script?: unknown } | null)?.script;
  if (typeof script !== "string") throw new HttpError(400, 'Body must be {"script": "..."}');
  return script;
}

async function handle(jobs: JobManager, request: IncomingMessage, response: ServerResponse) {
  // Reject other host names, which blocks DNS rebinding against this unauthenticated server.
  if (!LOCAL_HOST.test(request.headers.host ?? "")) throw new HttpError(403, "Unexpected Host header");
  const path = (request.url ?? "/").split("?")[0];

  if (request.method === "POST" && path === "/render") {
    const job = jobs.create(await readScript(request));
    response.setHeader("location", `/jobs/${job.id}`);
    return sendJson(response, 202, job);
  }

  if (request.method === "GET" && path === "/") {
    const html = await readFile(UI);
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return void response.end(html);
  }

  const match = /^\/jobs\/([^/]+)(\/audio)?$/.exec(path);
  if (request.method === "GET" && match) {
    const job = jobs.get(match[1]);
    if (!job) throw new HttpError(404, "Job not found");
    if (!match[2]) return sendJson(response, 200, job);
    if (job.status !== "done") throw new HttpError(409, `Audio not available: job is ${job.status}`);
    const file = jobs.audioPath(job.id);
    const { size } = await stat(file);
    response.writeHead(200, { "content-type": "audio/mpeg", "content-length": size });
    return pipeline(createReadStream(file), response);
  }

  throw new HttpError(404, "Not found");
}

export function createApp(jobs: JobManager): Server {
  return createServer((request, response) => {
    handle(jobs, request, response).catch((error: unknown) => {
      // The client went away mid-download: nothing left to answer.
      if (response.headersSent) return void response.destroy();
      if (error instanceof HttpError) return sendJson(response, error.status, { error: error.message });
      if (error instanceof ScriptError) return sendJson(response, 400, { error: error.message });
      console.error(error);
      sendJson(response, 500, { error: "Internal server error" });
    });
  });
}
