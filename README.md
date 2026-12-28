# voice-cast

Paste a multi-speaker script, get one MP3. A small TypeScript web app and HTTP API that renders each line with a
text-to-speech provider and joins the results in order. It is an independent project, not affiliated with ElevenLabs.

- Each segment is cached on disk by provider, voice, model and text, so re-rendering an unchanged line costs no call.
- HTTP 429 and 5xx are retried with exponential backoff (4 attempts), honoring `Retry-After` up to 60 s.
  Other errors fail the job with a message naming the segment.
- The default `mock` provider needs no key or network. **It produces silent audio** whose length follows the text.

## Run

Needs Node 22.6 or newer.

```sh
npm install
npm test        # offline, no API key
npm run build   # type check only; there is nothing to compile
npm start       # http://localhost:3000
```

Node prints an `ExperimentalWarning` about type stripping on Node 22; it is expected.

### With ElevenLabs

The default voice IDs are made up. Put your own in a JSON file, for example `voices.json`:

```json
{ "defaultSpeaker": "host", "voices": { "host": "YOUR_VOICE_ID", "guest": "YOUR_OTHER_VOICE_ID" } }
```

```sh
VOICE_CAST_PROVIDER=elevenlabs VOICE_CAST_CONFIG=voices.json ELEVENLABS_API_KEY=... npm start
```

In PowerShell, set each variable first (`$env:VOICE_CAST_PROVIDER = "elevenlabs"`), then run `npm start`.
This spends API credits.

| Variable | Default | Meaning |
| --- | --- | --- |
| `VOICE_CAST_PROVIDER` | `mock` | `mock` or `elevenlabs` |
| `ELEVENLABS_API_KEY` | | Required for `elevenlabs` |
| `VOICE_CAST_CONFIG` | built-in demo | JSON with `voices`, `defaultSpeaker`, `modelId` (default `eleven_multilingual_v2`) |
| `VOICE_CAST_DATA_DIR` | `.voice-cast` | Segment cache and rendered files |
| `PORT` | `3000` | The server listens on 127.0.0.1 only |

## Script format

```text
[host] Welcome to the demo show.
[guest] Happy to be here!
This line is still the guest.

[host] Let's get started.
```

Speaker names are case-insensitive and must be configured. A line without a tag uses the previous speaker, or the
default speaker at the start. A tag alone on a line only switches the speaker. Blank lines are ignored.
Limits: 200 spoken lines, 5,000 characters per line, 100 kB per request.

## API

| Request | Response |
| --- | --- |
| `POST /render` with `{"script": "..."}` as `application/json` | `202` with the job; `400` for a bad script |
| `GET /jobs/:id` | `status` (`running`, `done`, `failed`), `progress`, per-segment status, `error` |
| `GET /jobs/:id/audio` | The MP3; `409` until the job is `done` |

```sh
curl -X POST http://localhost:3000/render -H "content-type: application/json" \
  -d '{"script": "[host] Hello there.\n[guest] Hi!"}'
curl http://localhost:3000/jobs/JOB_ID
curl -o show.mp3 http://localhost:3000/jobs/JOB_ID/audio
```

## Why it fits ElevenLabs' stack

It is a small example of building on ElevenAPI in TypeScript: the text-to-speech REST endpoint behind a provider
interface, with the work around it that an application needs (asynchronous jobs, progress, content-addressed
storage, rate-limit handling and tests that run without a key). It calls the REST API directly to keep the request
visible; [elevenlabs-js](https://github.com/elevenlabs/elevenlabs-js) is the official SDK.

## Limitations

- The ElevenLabs path is tested against a stubbed `fetch`, not the live API.
- MP3 segments are joined byte for byte (later ID3v2 tags removed), not re-encoded. With real audio, some players
  may show the wrong duration or seek inaccurately, and there is no added pause between speakers.
- Jobs live in memory and are lost on restart. Cache and output files are never deleted.
- Segments render one at a time. Network errors and timeouts are not retried.
- A line starting with `[...]` is always read as a speaker tag, so an audio tag such as `[laughs]` cannot start a line.
- No authentication: it is meant for local use.

## License

[MIT](LICENSE)
