import { loadConfig } from "./config.ts";
import { JobManager } from "./jobs.ts";
import { elevenLabsProvider, mockProvider, type Provider } from "./providers.ts";
import { createApp } from "./server.ts";

function chooseProvider(name = "mock"): Provider {
  if (name === "mock") return mockProvider();
  if (name !== "elevenlabs") throw new Error(`Unknown VOICE_CAST_PROVIDER "${name}" (mock or elevenlabs)`);
  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) throw new Error("VOICE_CAST_PROVIDER=elevenlabs needs ELEVENLABS_API_KEY");
  return elevenLabsProvider(apiKey);
}

const provider = chooseProvider(process.env.VOICE_CAST_PROVIDER);
const jobs = new JobManager({
  config: loadConfig(process.env.VOICE_CAST_CONFIG),
  provider,
  dataDir: process.env.VOICE_CAST_DATA_DIR ?? ".voice-cast",
});
const port = Number(process.env.PORT ?? 3000);

// Loopback only: there is no authentication.
createApp(jobs).listen(port, "127.0.0.1", () => {
  console.log(`voice-cast (${provider.name}) on http://localhost:${port}`);
});
