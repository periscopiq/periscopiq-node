import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { validateBatch } from "./vendor/schemas";
import { createClient, type WaitUntil } from "../src/index";

const config = {
  appId: "app_test000000000000000000000000",
  ingestKey: "pq_ing_production_123456789012345678901234",
  appVersion: "1.2.3",
  endpoint: "https://ingest.example.test/v1/ingest",
};

const fetchMock = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) =>
  Promise.resolve(new Response(null, { status: 202 })),
);

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("@periscopiq/node", () => {
  it("flushes buffered events when shutdown is explicitly requested", async () => {
    vi.stubGlobal("fetch", fetchMock);
    const client = createClient(config);
    client.event("job_completed");
    await client.shutdown();

    expect(fetchMock).toHaveBeenCalledOnce();
    const requestBody = fetchMock.mock.calls[0]?.[1]?.body;
    if (typeof requestBody !== "string") throw new TypeError("expected JSON request body");
    const body = JSON.parse(requestBody) as {
      context: { platform: string };
      events: Array<{ name: string }>;
    };
    expect(body.context.platform).toBe("server");
    expect(body.events[0]?.name).toBe("job_completed");
    expect(validateBatch(body).ok).toBe(true);
  });

  it("attaches a beforeExit flush hook when a Node process is available", async () => {
    vi.stubGlobal("process", new EventEmitter());
    vi.stubGlobal("fetch", fetchMock);
    const client = createClient(config);
    client.event("job_completed");

    const processStub = globalThis.process as unknown as EventEmitter;
    const hook = processStub.listeners("beforeExit")[0];
    if (typeof hook !== "function") throw new Error("expected beforeExit handler");
    hook();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());

    await client.shutdown();
  });

  it("hands its flush promise to an edge waitUntil callback", async () => {
    vi.stubGlobal("fetch", fetchMock);
    const client = createClient(config);
    client.event("job_completed");
    const promises: Promise<unknown>[] = [];
    const waitUntil: WaitUntil = (promise) => promises.push(promise);

    await client.flush(waitUntil);

    expect(promises).toHaveLength(1);
    await expect(promises[0]).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledOnce();
    await client.shutdown();
  });

  it("discards queued events after opt-out", async () => {
    vi.stubGlobal("fetch", fetchMock);
    const client = createClient(config);
    client.event("before_opt_out");
    client.optOut();
    await client.flush();

    expect(fetchMock).not.toHaveBeenCalled();
    await client.shutdown();
  });
});
