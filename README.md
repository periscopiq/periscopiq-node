# `@periscopiq/node`

Server SDK for [PeriscopIQ](https://docs.periscopiq.com), privacy-first app analytics. It has no
runtime dependencies, uses native `fetch`, and runs on Node.js, Workers, Deno and Bun. It supports
**Zero-ID** mode only (the PeriscopIQ default: no identifiers are read, stored or derived);
Anonymous Cohort mode is not available in this SDK. Batches are tagged `platform: "server"`,
buffered in memory only, and never persisted.

This package does not provide automatic framework instrumentation. Send only reviewed, aggregate
server outcomes; never send user identifiers, IP addresses, raw URLs or free text.
Nothing is stored on an end-user device, and no end-user identifier is sent by default.

## Install

Not yet published to npm. Build from source:

```sh
git clone https://github.com/periscopiq/periscopiq-node
cd periscopiq-node
npm ci && npm run build
npm install ../periscopiq-node   # from your app
```

## Usage

```ts
import { createClient } from "@periscopiq/node";

const analytics = createClient({
  appId: "app_YOUR_APP_ID",
  ingestKey: process.env.PERISCOPIQ_INGEST_KEY!, // server-side secret
  appVersion: "1.0.0",
});

analytics.event("job_completed", { params: { queue: "email" } });
analytics.value("job_duration", 2.5, { unit: "s" });
await analytics.shutdown(); // flushes buffered events
```

Event names must match `^[a-z][a-z0-9_.]{0,63}$`; see [AGENTS.md](AGENTS.md) for naming rules and
limits.

## Development

```sh
npm ci
npm run test:ci   # build + typecheck + tests
```

`test/vendor/schemas.ts` is a vendored copy of the PeriscopIQ wire schemas, used only by tests.

Documentation: https://docs.periscopiq.com

## License

MIT, Copyright (c) 2026 PeriscopIQ. See [LICENSE](LICENSE).
