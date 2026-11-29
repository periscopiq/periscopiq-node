# `@periscopiq/node`

Server SDK for [PeriscopIQ](https://docs.periscopiq.com), privacy-first app analytics. It has no
runtime dependencies, uses native `fetch`, and runs on Node.js, Workers, Deno and Bun. It supports
**Zero-ID** mode only (the PeriscopIQ default: no identifiers are read, stored or derived);
Anonymous Cohort mode is not available in this SDK. Batches are tagged `platform: "server"`,
buffered in memory only, and never persisted.

This package does not provide automatic framework instrumentation. Send only reviewed, aggregate
server outcomes; never send user identifiers, IP addresses, raw URLs or free text.
Nothing is stored on an end-user device, and no end-user identifier is sent by default.
The server SDK does not infer a device locale or region from requests: `locale` defaults to `und`,
and no separate region is sent, so the ingest edge can determine the country dimension.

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

// Node.js example; use the equivalent server-only secret binding in other runtimes.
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
limits. The reserved `app.*` namespace is rejected by this SDK.

## Store privacy-label guidance

**Draft only — pending legal review.** These examples describe this SDK's intended use and are not
ready-to-submit declarations. App owners must review their complete data flows, including other
SDKs, server logs, and the events they choose to send. Do not select "Data Not Collected" based on
this SDK's behavior alone.

**Apple App Privacy (draft):** Product Interaction (events the app chooses to report); Diagnostics
only when the app sends the opt-in diagnostic events. These data are **Not Linked to You** when
integrations follow the SDK's no-identifier rules. **Not used for tracking.**

**Google Play Data safety (draft):** App interactions; diagnostics only when the app sends
diagnostic events. The SDK does not send user or device identifiers, and this data is **not shared**
by the SDK. Verify the app's complete data handling before making a declaration.

## Development

```sh
npm ci
npm run test:ci   # build + typecheck + tests
```

`test/vendor/schemas.ts` is a vendored copy of the PeriscopIQ wire schemas, used only by tests.

Documentation: https://docs.periscopiq.com

## License

MIT, Copyright (c) 2026 PeriscopIQ. See [LICENSE](LICENSE).
