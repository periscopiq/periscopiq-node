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
  vi.useRealTimers();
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

  it("normalizes explicit locale subtags and emits the closed server payload shape", async () => {
    vi.stubGlobal("fetch", fetchMock);
    const client = createClient({ ...config, locale: "ZH-hant-tw" });
    client.view("dashboard_opened");
    client.feature("export_used", { params: { format: "csv" } });
    client.event("job_completed");
    client.value("job_duration", 2.5, { unit: "s" });
    await client.shutdown();

    const requestBody = fetchMock.mock.calls[0]?.[1]?.body;
    if (typeof requestBody !== "string") throw new TypeError("expected JSON request body");
    const body = JSON.parse(requestBody) as Record<string, unknown> & {
      context: Record<string, unknown>;
      events: Array<Record<string, unknown>>;
    };
    expect(body.context.locale).toBe("zh-Hant-TW");
    expect(body.context.platform).toBe("server");
    expect(body.context).not.toHaveProperty("region");
    expect(Object.keys(body).sort()).toEqual([
      "appId",
      "context",
      "env",
      "events",
      "privacyMode",
      "sdk",
      "v",
    ]);
    expect(body.events.map(({ type }) => type)).toEqual(["view", "feature", "event", "value"]);
    expect(validateBatch(body).ok).toBe(true);
  });

  it("defaults the server locale to und and rejects unsupported locale tags", async () => {
    vi.stubGlobal("fetch", fetchMock);
    const client = createClient(config);
    client.event("valid_event");
    await client.shutdown();
    const requestBody = fetchMock.mock.calls[0]?.[1]?.body;
    if (typeof requestBody !== "string") throw new TypeError("expected JSON request body");
    expect(JSON.parse(requestBody).context.locale).toBe("und");
    expect(() => createClient({ ...config, locale: "en-12" })).toThrow("invalid locale");
  });

  it("rejects insecure or ambiguous ingest endpoints", () => {
    expect(() => createClient({ ...config, endpoint: "http://ingest.example.test" })).toThrow(
      "invalid endpoint",
    );
    expect(() =>
      createClient({ ...config, endpoint: "https://user:pass@ingest.example.test/path" }),
    ).toThrow("invalid endpoint");
    expect(() => createClient({ ...config, endpoint: "https://ingest.example.test/path#token" })).toThrow(
      "invalid endpoint",
    );
  });

  it("snapshots params when an event is enqueued", async () => {
    vi.stubGlobal("fetch", fetchMock);
    const params: Record<string, string> = { queue: "email" };
    const client = createClient(config);
    client.event("job_completed", { params });
    params.queue = "account_123";
    params.session_id = "private";
    await client.shutdown();

    const requestBody = fetchMock.mock.calls[0]?.[1]?.body;
    if (typeof requestBody !== "string") throw new TypeError("expected JSON request body");
    const body = JSON.parse(requestBody) as {
      events: Array<{ params?: Record<string, string> }>;
    };
    expect(body.events[0]?.params).toEqual({ queue: "email" });
  });

  it("drops identifier-like fields and free-text values without logging their contents", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", fetchMock);
    const client = createClient({ ...config, debug: true });
    client.event("purchase_completed", { params: { userId: "fake_user_123", plan: "pro" } });
    client.event("search_completed", { params: { note: "words that are free text" } });
    client.event("job_completed", { params: { plan: "192.0.2.1" } });
    client.event("job_completed", { params: { country: "US" } });
    client.event("job_completed_12345678");
    const hostileParams = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error("sensitive trap detail");
        },
      },
    );
    expect(() =>
      client.event("job_completed", { params: hostileParams as Record<string, string> }),
    ).not.toThrow();
    await client.shutdown();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(6);
    expect(warn.mock.calls.flat().join(" ")).not.toContain("fake_user_123");
    expect(warn.mock.calls.flat().join(" ")).not.toContain("words that are free text");
    expect(warn.mock.calls.flat().join(" ")).not.toContain("sensitive trap detail");
  });

  it("sends only privacy-safe events when identifier-like or location data is supplied", async () => {
    vi.stubGlobal("fetch", fetchMock);
    const client = createClient(config);
    client.event("purchase_completed", { params: { userId: "fake_user_123" } });
    client.event("search_completed", { params: { note: "words that are free text" } });
    client.event("job_completed", { params: { plan: "192.0.2.1" } });
    client.event("job_completed", { params: { country: "US" } });
    client.event("job_completed", { params: { plan: "pro" } });
    await client.shutdown();

    expect(fetchMock).toHaveBeenCalledOnce();
    const requestBody = fetchMock.mock.calls[0]?.[1]?.body;
    if (typeof requestBody !== "string") throw new TypeError("expected JSON request body");
    const body = JSON.parse(requestBody) as {
      events: Array<{ name: string; params?: Record<string, string> }>;
    };
    expect(body.events).toHaveLength(1);
    expect(body.events[0]?.name).toBe("job_completed");
    expect(body.events[0]?.params).toEqual({ plan: "pro" });
  });

  it("splits queued events into batches within both event and byte limits", async () => {
    vi.stubGlobal("fetch", fetchMock);
    const client = createClient({ ...config, batchSize: 100 });
    const params = Object.fromEntries(
      Array.from({ length: 10 }, (_, index) => [`p${index}`, "x".repeat(100)]),
    );
    for (let index = 0; index < 100; index += 1) {
      client.event("job_completed", { params });
    }
    await client.shutdown();

    const batches = fetchMock.mock.calls.map(([, init]) => {
      if (typeof init?.body !== "string") throw new TypeError("expected JSON request body");
      expect(new TextEncoder().encode(init.body).byteLength).toBeLessThanOrEqual(64 * 1024);
      const body = JSON.parse(init.body) as { events: unknown[] };
      expect(body.events.length).toBeLessThanOrEqual(100);
      expect(validateBatch(body).ok).toBe(true);
      return body.events.length;
    });
    expect(batches.length).toBeGreaterThan(1);
    expect(batches.reduce((sum, size) => sum + size, 0)).toBe(100);
  });

  it("retries transient responses with the same idempotency key", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(
        new Response(null, { status: 429, headers: { "retry-after": "0" } }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = createClient(config);
    client.event("job_completed");
    await client.shutdown();

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const keys = fetchMock.mock.calls.map(([, init]) => {
      const headers = init?.headers as Record<string, string>;
      return headers["idempotency-key"];
    });
    expect(new Set(keys).size).toBe(1);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ redirect: "error" });
  });

  it("caps server-provided retry delays", async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(
        new Response(null, { status: 429, headers: { "retry-after": "999999999" } }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = createClient(config);
    client.event("job_completed");
    const pending = client.shutdown();

    await vi.advanceTimersByTimeAsync(29_999);
    expect(fetchMock).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not retry permanent errors and stops after an unauthorized response", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 400 }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = createClient({ ...config, batchSize: 1 });
    client.event("first_event");
    client.event("second_event");
    client.event("third_event");
    await client.shutdown();

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("bounds request duration and exhausts the retry limit", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    const timedFetch = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
            once: true,
          });
        }),
    );
    vi.stubGlobal("fetch", timedFetch);
    const client = createClient(config);
    client.event("request_timed_out");
    const pending = client.shutdown();
    await vi.runAllTimersAsync();
    await pending;

    expect(timedFetch).toHaveBeenCalledTimes(5);
    await client.shutdown();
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

  it("aborts an active request and does not retry its batch after opt-out", async () => {
    const pendingFetch = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
            once: true,
          });
        }),
    );
    vi.stubGlobal("fetch", pendingFetch);
    const client = createClient(config);
    client.event("job_completed");
    const pending = client.flush();
    await Promise.resolve();
    client.optOut();
    await pending;

    expect(pendingFetch).toHaveBeenCalledOnce();
    await client.shutdown();
  });
});
