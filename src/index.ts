export const VERSION = "0.1.0" as const;

const APP_ID = /^app_[A-Za-z0-9_-]{8,64}$/;
const NAME = /^[a-z][a-z0-9_.]{0,63}$/;
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const PARAM_KEY = /^[A-Za-z][A-Za-z0-9_.-]{0,31}$/;
const UNIT = /^[a-z][a-z0-9_]{0,15}$/;
const MAX_EVENTS = 100;
const MAX_BATCH_BYTES = 64 * 1024;
const MAX_BUFFERED_BATCHES = 10;
const MAX_ATTEMPTS = 5;

type ParamValue = string | number | boolean;
type EventOptions = { ts?: number; params?: Record<string, ParamValue> };
type EventType = "view" | "feature" | "event" | "value";
type WireEvent = {
  type: EventType;
  name: string;
  ts: number;
  params?: Record<string, ParamValue>;
  value?: number;
  unit?: string;
};
type Environment = "production" | "testflight" | "debug";
type DeviceClass = "phone" | "tablet" | "desktop" | "tv" | "watch" | "headset" | "other";
export type WaitUntil = (promise: Promise<unknown>) => void;

export type InitOptions = {
  appId: string;
  ingestKey: string;
  appVersion: string;
  endpoint?: string;
  environment?: Environment;
  batchSize?: number;
  locale?: string;
  osMajor?: number;
  deviceClass?: DeviceClass;
  debug?: boolean;
};

type Config = Required<
  Pick<InitOptions, "appId" | "ingestKey" | "appVersion" | "endpoint" | "environment" | "batchSize">
> &
  Required<Pick<InitOptions, "locale" | "osMajor" | "deviceClass" | "debug">>;

type ShutdownProcess = {
  once(event: "beforeExit", listener: () => void): unknown;
  removeListener(event: "beforeExit", listener: () => void): unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value) as object | null;
  return prototype === Object.prototype || prototype === null;
}

function badNumber(value: number): boolean {
  return (
    !Number.isFinite(value) ||
    (Number.isInteger(value) && Math.abs(value) >= 2 ** 24) ||
    Math.abs(value) > 1e12
  );
}

function validateOptions(options: InitOptions): Config {
  const optionKeys = [
    "appId",
    "ingestKey",
    "appVersion",
    "endpoint",
    "environment",
    "batchSize",
    "locale",
    "osMajor",
    "deviceClass",
    "debug",
  ];
  if (!isRecord(options) || Object.keys(options).some((key) => !optionKeys.includes(key))) {
    throw new TypeError("unknown SDK option");
  }
  if (!APP_ID.test(options.appId)) throw new TypeError("invalid appId");
  if (typeof options.ingestKey !== "string" || options.ingestKey.length === 0) {
    throw new TypeError("ingestKey required");
  }
  if (!SEMVER.test(options.appVersion)) throw new TypeError("invalid appVersion");
  const endpoint = options.endpoint ?? "https://ingest.periscopiq.com/v1/ingest";
  const endpointUrl = new URL(endpoint);
  if (endpointUrl.protocol !== "https:" || endpointUrl.username || endpointUrl.password) {
    throw new TypeError("invalid endpoint");
  }
  const environment = options.environment ?? "production";
  if (!["production", "testflight", "debug"].includes(environment)) {
    throw new TypeError("invalid environment");
  }
  const batchSize = options.batchSize ?? 25;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_EVENTS) {
    throw new TypeError("invalid batchSize");
  }
  const osMajor = options.osMajor ?? 0;
  if (!Number.isSafeInteger(osMajor) || osMajor < 0 || osMajor > 999) {
    throw new TypeError("invalid osMajor");
  }
  const locale = options.locale ?? "und";
  if (!/^[a-z]{2,3}(?:-[A-Za-z]{2,4}){0,3}$/.test(locale)) {
    throw new TypeError("invalid locale");
  }
  const deviceClass = options.deviceClass ?? "other";
  if (!["phone", "tablet", "desktop", "tv", "watch", "headset", "other"].includes(deviceClass)) {
    throw new TypeError("invalid deviceClass");
  }
  if (options.debug !== undefined && typeof options.debug !== "boolean") {
    throw new TypeError("invalid debug");
  }
  return {
    appId: options.appId,
    ingestKey: options.ingestKey,
    appVersion: options.appVersion,
    endpoint,
    environment,
    batchSize,
    locale,
    osMajor,
    deviceClass,
    debug: options.debug ?? false,
  };
}

function retryDelay(attempt: number): number {
  return Math.floor(Math.random() * Math.min(500 * 2 ** (attempt - 1), 30_000));
}

function retryAfterMs(response: Response): number | undefined {
  const value = response.headers.get("retry-after");
  if (value === null) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class PeriscopIQClient {
  private readonly config: Config;
  private readonly events: WireEvent[] = [];
  private stopped = false;
  private closing = false;
  private flushing: Promise<void> | undefined;
  private readonly processHooks: ShutdownProcess | undefined;
  private readonly beforeExit: (() => void) | undefined;

  constructor(options: InitOptions) {
    this.config = validateOptions(options);
    const processLike = (globalThis as typeof globalThis & { process?: ShutdownProcess }).process;
    if (
      processLike !== undefined &&
      typeof processLike.once === "function" &&
      typeof processLike.removeListener === "function"
    ) {
      this.processHooks = processLike;
      this.beforeExit = () => {
        void this.flush();
      };
      processLike.once("beforeExit", this.beforeExit);
    }
  }

  view(name: string, options?: EventOptions): void {
    this.enqueue("view", name, options);
  }

  feature(name: string, options?: EventOptions): void {
    this.enqueue("feature", name, options);
  }

  event(name: string, options?: EventOptions): void {
    this.enqueue("event", name, options);
  }

  value(name: string, value: number, options?: EventOptions & { unit?: string }): void {
    if (badNumber(value)) return this.diagnostic("bad value");
    if (options?.unit !== undefined && !UNIT.test(options.unit)) {
      return this.diagnostic("bad unit");
    }
    this.enqueue("value", name, options, value, options?.unit);
  }

  optOut(): void {
    this.stopped = true;
    this.events.length = 0;
  }

  optIn(): void {
    if (!this.closing) this.stopped = false;
  }

  flush(waitUntil?: WaitUntil): Promise<void> {
    const pending = this.drain();
    waitUntil?.(pending);
    return pending;
  }

  async shutdown(): Promise<void> {
    if (this.closing) return this.flushing;
    this.closing = true;
    if (this.processHooks !== undefined && this.beforeExit !== undefined) {
      this.processHooks.removeListener("beforeExit", this.beforeExit);
    }
    await this.flush();
  }

  private enqueue(
    type: EventType,
    name: string,
    options: EventOptions & { unit?: string } = {},
    value?: number,
    unit?: string,
  ): void {
    if (this.stopped || this.closing) return;
    if (!NAME.test(name) || name.startsWith("app.")) return this.diagnostic("bad name");
    const optionKeys = type === "value" ? ["ts", "params", "unit"] : ["ts", "params"];
    if (!isRecord(options) || Object.keys(options).some((key) => !optionKeys.includes(key))) {
      return this.diagnostic("bad event option");
    }
    const ts = options.ts ?? Math.floor(Date.now() / 60_000) * 60;
    if (!Number.isSafeInteger(ts) || ts < 0 || ts > 253_402_300_799 || ts % 60 !== 0) {
      return this.diagnostic("bad ts");
    }
    const params = options.params;
    if (
      params !== undefined &&
      (!isRecord(params) ||
        Object.keys(params).length > 10 ||
        Object.entries(params).some(
          ([key, item]) =>
            !PARAM_KEY.test(key) ||
            key.trim() !== key ||
            (typeof item === "string" && item.length > 100) ||
            (typeof item === "number" && badNumber(item)) ||
            (typeof item !== "string" && typeof item !== "number" && typeof item !== "boolean"),
        ))
    ) {
      return this.diagnostic("bad params");
    }
    if (type === "value" && value === undefined) return this.diagnostic("bad value");
    const entry: WireEvent = { type, name, ts };
    if (params !== undefined) entry.params = params;
    if (value !== undefined) entry.value = value;
    if (unit !== undefined) entry.unit = unit;
    this.events.push(entry);
    const queueLimit = this.config.batchSize * MAX_BUFFERED_BATCHES;
    if (this.events.length > queueLimit) {
      this.events.splice(0, this.events.length - queueLimit);
      this.diagnostic("oldest events dropped");
    }
    if (this.events.length >= this.config.batchSize) void this.flush();
  }

  private async drain(): Promise<void> {
    if (this.flushing !== undefined) return this.flushing;
    const task = this.sendQueuedBatches();
    this.flushing = task;
    try {
      await task;
    } finally {
      this.flushing = undefined;
    }
  }

  private async sendQueuedBatches(): Promise<void> {
    while (this.events.length > 0 && !this.stopped && !this.config.debug) {
      let batchEvents = this.events.slice(0, Math.min(this.events.length, this.config.batchSize));
      let payload = this.makePayload(batchEvents);
      while (
        batchEvents.length > 1 &&
        new TextEncoder().encode(payload).byteLength > MAX_BATCH_BYTES
      ) {
        batchEvents = batchEvents.slice(0, -1);
        payload = this.makePayload(batchEvents);
      }
      if (new TextEncoder().encode(payload).byteLength > MAX_BATCH_BYTES) {
        this.events.shift();
        this.diagnostic("event exceeds batch limit");
        continue;
      }
      this.events.splice(0, batchEvents.length);
      const idempotencyKey = crypto.randomUUID();
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
        if (this.stopped) break;
        try {
          const response = await fetch(this.config.endpoint, {
            method: "POST",
            headers: {
              authorization: `Bearer ${this.config.ingestKey}`,
              "content-type": "application/json",
              "idempotency-key": idempotencyKey,
            },
            body: payload,
          });
          if (response.status === 202) break;
          if (response.status === 401) {
            this.stopped = true;
            this.events.length = 0;
            this.diagnostic("bad key");
            break;
          }
          if (attempt < MAX_ATTEMPTS && (response.status === 429 || response.status >= 500)) {
            await wait(
              response.status === 429
                ? (retryAfterMs(response) ?? retryDelay(attempt))
                : retryDelay(attempt),
            );
            continue;
          }
          this.diagnostic("batch dropped");
          break;
        } catch {
          if (attempt < MAX_ATTEMPTS) {
            await wait(retryDelay(attempt));
            continue;
          }
          this.diagnostic("batch dropped");
        }
      }
    }
  }

  private makePayload(events: WireEvent[]): string {
    return JSON.stringify({
      v: 1,
      appId: this.config.appId,
      env: this.config.environment,
      sdk: { name: "@periscopiq/node", version: VERSION },
      privacyMode: "zero_id",
      context: {
        platform: "server",
        osMajor: this.config.osMajor,
        deviceClass: this.config.deviceClass,
        appVersion: this.config.appVersion,
        locale: this.config.locale,
      },
      events,
    });
  }

  private diagnostic(message: string): void {
    if (this.config.debug) console.warn(`[PeriscopIQ] ${message}`);
  }
}

export function createClient(options: InitOptions): PeriscopIQClient {
  return new PeriscopIQClient(options);
}

export const configure = createClient;
export const init = createClient;

export default { VERSION, PeriscopIQClient, createClient, configure, init };
