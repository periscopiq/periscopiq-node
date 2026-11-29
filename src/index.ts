export const VERSION = "0.1.0" as const;

const APP_ID = /^app_[A-Za-z0-9_-]{8,64}$/;
const NAME = /^[a-z][a-z0-9_.]{0,63}$/;
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const PARAM_KEY = /^[A-Za-z][A-Za-z0-9_.-]{0,31}$/;
const FORBIDDEN_PARAM_KEY_PARTS = new Set([
  "account",
  "adid",
  "address",
  "advertising",
  "authorization",
  "cookie",
  "country",
  "customer",
  "device",
  "email",
  "gaid",
  "geo",
  "geolocation",
  "given",
  "family",
  "first",
  "fullname",
  "id",
  "idfa",
  "identifier",
  "ip",
  "jwt",
  "key",
  "latitude",
  "location",
  "locale",
  "longitude",
  "last",
  "postal",
  "region",
  "name",
  "password",
  "person",
  "phone",
  "query",
  "search",
  "secret",
  "session",
  "text",
  "token",
  "trace",
  "url",
  "user",
  "username",
  "uuid",
  "surname",
  "birthdate",
  "dob",
  "timezone",
  "zip",
  "error",
  "message",
  "comment",
  "description",
  "input",
  "form",
]);
const UNIT = /^[a-z][a-z0-9_]{0,15}$/;
const MAX_EVENTS = 100;
const MAX_BATCH_BYTES = 64 * 1024;
const MAX_BUFFERED_BATCHES = 10;
const MAX_ATTEMPTS = 5;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RETRY_DELAY_MS = 30_000;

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

function identifierLike(value: string): boolean {
  const digits = value.replace(/\D/g, "");
  return (
    /\d{7,}/.test(value) ||
    (digits.length >= 7 && /^[\d._-]+$/.test(value)) ||
    /^(?:\d{1,3}\.){3}\d{1,3}$/.test(value) ||
    /^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(
      value,
    )
  );
}

function safeParamKey(key: string): boolean {
  const parts = key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[_.-]+/);
  return PARAM_KEY.test(key) && parts.every((part) => !FORBIDDEN_PARAM_KEY_PARTS.has(part));
}

function safeParamValue(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(value) && !identifierLike(value);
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
  if (
    !isRecord(options) ||
    Reflect.ownKeys(options).some((key) => typeof key !== "string" || !optionKeys.includes(key))
  ) {
    throw new TypeError("unknown SDK option");
  }
  if (!APP_ID.test(options.appId)) throw new TypeError("invalid appId");
  if (typeof options.ingestKey !== "string" || options.ingestKey.length === 0) {
    throw new TypeError("ingestKey required");
  }
  if (!SEMVER.test(options.appVersion)) throw new TypeError("invalid appVersion");
  const endpoint = options.endpoint ?? "https://ingest.periscopiq.com/v1/ingest";
  if (typeof endpoint !== "string") throw new TypeError("invalid endpoint");
  const endpointUrl = new URL(endpoint);
  if (
    endpointUrl.protocol !== "https:" ||
    !endpointUrl.hostname ||
    endpointUrl.username ||
    endpointUrl.password ||
    endpointUrl.hash
  ) {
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
  const locale = normalizeLocale(options.locale ?? "und");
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

function normalizeLocale(locale: string): string {
  if (typeof locale !== "string" || !/^[A-Za-z]{2,3}(?:-[A-Za-z]{2,4}){0,3}$/.test(locale)) {
    throw new TypeError("invalid locale");
  }
  const [language, ...subtags] = locale.split("-");
  return [
    language!.toLowerCase(),
    ...subtags.map((subtag, index) => {
      if (index === 0 && /^[A-Za-z]{4}$/.test(subtag)) {
        return `${subtag[0]!.toUpperCase()}${subtag.slice(1).toLowerCase()}`;
      }
      if (/^[A-Za-z]{2}$/.test(subtag)) return subtag.toUpperCase();
      return subtag.toLowerCase();
    }),
  ].join("-");
}

function retryDelay(attempt: number): number {
  return Math.floor(Math.random() * Math.min(500 * 2 ** (attempt - 1), MAX_RETRY_DELAY_MS));
}

function retryAfterMs(response: Response): number | undefined {
  const value = response.headers.get("retry-after");
  if (value === null) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, MAX_RETRY_DELAY_MS);
  }
  const date = Date.parse(value);
  return Number.isNaN(date)
    ? undefined
    : Math.min(MAX_RETRY_DELAY_MS, Math.max(0, date - Date.now()));
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class PeriscopIQClient {
  private readonly config: Config;
  private readonly events: WireEvent[] = [];
  private stopped = false;
  private closing = false;
  private optOutVersion = 0;
  private activeRequest: AbortController | undefined;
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
    if (typeof value !== "number" || badNumber(value)) return this.diagnostic("bad value");
    this.enqueue("value", name, options, value);
  }

  optOut(): void {
    this.stopped = true;
    this.optOutVersion += 1;
    this.events.length = 0;
    this.activeRequest?.abort();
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
    try {
      this.enqueueValidated(type, name, options, value, unit);
    } catch {
      this.diagnostic("invalid event");
    }
  }

  private enqueueValidated(
    type: EventType,
    name: string,
    options: EventOptions & { unit?: string },
    value?: number,
    unit?: string,
  ): void {
    if (this.stopped || this.closing) return;
    if (
      typeof name !== "string" ||
      !NAME.test(name) ||
      name.startsWith("app.") ||
      identifierLike(name)
    ) {
      return this.diagnostic("bad name");
    }
    const optionKeys = type === "value" ? ["ts", "params", "unit"] : ["ts", "params"];
    if (
      !isRecord(options) ||
      Reflect.ownKeys(options).some((key) => typeof key !== "string" || !optionKeys.includes(key))
    ) {
      return this.diagnostic("bad event option");
    }
    const requestedUnit = options.unit;
    if (type === "value" && requestedUnit !== undefined) {
      if (typeof requestedUnit !== "string" || !UNIT.test(requestedUnit)) {
        return this.diagnostic("bad unit");
      }
      unit = requestedUnit;
    }
    const ts = options.ts ?? Math.floor(Date.now() / 60_000) * 60;
    if (!Number.isSafeInteger(ts) || ts < 0 || ts > 253_402_300_799 || ts % 60 !== 0) {
      return this.diagnostic("bad ts");
    }
    const params = options.params;
    let safeParams: Record<string, ParamValue> | undefined;
    if (params !== undefined && !isRecord(params)) return this.diagnostic("bad params");
    if (params !== undefined) {
      const ownKeys = Reflect.ownKeys(params);
      if (ownKeys.length > 10) return this.diagnostic("bad params");
      safeParams = {};
      for (const key of ownKeys) {
        if (typeof key !== "string") return this.diagnostic("bad params");
        const descriptor = Object.getOwnPropertyDescriptor(params, key);
        if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
          return this.diagnostic("bad params");
        }
        const item: unknown = descriptor.value;
        if (
          !safeParamKey(key) ||
          key.trim() !== key ||
          (typeof item === "string" && (item.length > 100 || !safeParamValue(item))) ||
          (typeof item === "number" && badNumber(item)) ||
          (typeof item !== "string" && typeof item !== "number" && typeof item !== "boolean")
        ) {
          return this.diagnostic("bad params");
        }
        safeParams[key] = item;
      }
    }
    if (type === "value" && value === undefined) return this.diagnostic("bad value");
    const entry: WireEvent = { type, name, ts };
    if (safeParams !== undefined) entry.params = safeParams;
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
      const optOutVersion = this.optOutVersion;
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
        if (this.stopped || optOutVersion !== this.optOutVersion) break;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
        this.activeRequest = controller;
        let response: Response;
        try {
          response = await fetch(this.config.endpoint, {
            method: "POST",
            headers: {
              authorization: `Bearer ${this.config.ingestKey}`,
              "content-type": "application/json",
              "idempotency-key": idempotencyKey,
            },
            redirect: "error",
            signal: controller.signal,
            body: payload,
          });
        } catch {
          clearTimeout(timeout);
          if (this.activeRequest === controller) this.activeRequest = undefined;
          if (attempt < MAX_ATTEMPTS && !this.stopped && optOutVersion === this.optOutVersion) {
            await wait(retryDelay(attempt));
            continue;
          }
          if (!this.stopped && optOutVersion === this.optOutVersion) {
            this.diagnostic("batch dropped");
          }
          break;
        }
        clearTimeout(timeout);
        if (this.activeRequest === controller) this.activeRequest = undefined;
        void response.body?.cancel().catch(() => undefined);
        if (response.status === 202) break;
        if (response.status === 401) {
          this.stopped = true;
          this.events.length = 0;
          this.diagnostic("bad key");
          break;
        }
        if (
          attempt < MAX_ATTEMPTS &&
          (response.status === 408 || response.status === 429 || response.status >= 500)
        ) {
          await wait(
            response.status === 429
              ? (retryAfterMs(response) ?? retryDelay(attempt))
              : retryDelay(attempt),
          );
          continue;
        }
        this.diagnostic("batch dropped");
        break;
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
