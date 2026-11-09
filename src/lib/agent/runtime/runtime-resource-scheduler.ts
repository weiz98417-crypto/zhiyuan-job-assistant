export type RuntimeResource = "ocr" | "write" | "tool" | "browser";

export type RuntimeResourceLimits = Record<RuntimeResource, number>;

// write/ocr get a per-user cap of 1 so one user's slow tool cannot occupy every
// global slot and block other users (ticket 09 Q3). browser stays globally serial
// because all browser tools share one stdio session.
const PER_USER_LIMIT_RESOURCES: readonly RuntimeResource[] = ["ocr", "write"];
const PER_USER_LIMIT = 1;

interface Waiter {
  resolve(release: () => void): void;
  reject(error: Error): void;
  signal?: AbortSignal;
  userId?: string;
  onAbort?: () => void;
}

export class RuntimeResourceScheduler {
  private readonly limits: RuntimeResourceLimits;
  private readonly active: Record<RuntimeResource, number> = {
    ocr: 0,
    write: 0,
    tool: 0,
    browser: 0,
  };
  private readonly queues: Record<RuntimeResource, Waiter[]> = {
    ocr: [],
    write: [],
    tool: [],
    browser: [],
  };
  private readonly activeByUser: Record<RuntimeResource, Map<string, number>> = {
    ocr: new Map(),
    write: new Map(),
    tool: new Map(),
    browser: new Map(),
  };

  constructor(limits: Partial<RuntimeResourceLimits> = {}) {
    this.limits = {
      ocr: positiveLimit(limits.ocr, 2),
      write: positiveLimit(limits.write, 2),
      tool: positiveLimit(limits.tool, 4),
      browser: positiveLimit(limits.browser, 1),
    };
  }

  async run<T>(
    resource: RuntimeResource,
    operation: () => Promise<T>,
    signal?: AbortSignal,
    userId?: string,
  ): Promise<T> {
    const release = await this.acquire(resource, signal, userId);
    try {
      return await operation();
    } finally {
      release();
    }
  }

  private canStart(resource: RuntimeResource, userId?: string): boolean {
    if (this.active[resource] >= this.limits[resource]) return false;
    if (!userId || !PER_USER_LIMIT_RESOURCES.includes(resource)) return true;
    return (this.activeByUser[resource].get(userId) || 0) < PER_USER_LIMIT;
  }

  private acquire(resource: RuntimeResource, signal?: AbortSignal, userId?: string): Promise<() => void> {
    if (signal?.aborted) return Promise.reject(abortError(signal));
    if (this.canStart(resource, userId)) {
      this.active[resource] += 1;
      if (userId) this.activeByUser[resource].set(userId, (this.activeByUser[resource].get(userId) || 0) + 1);
      return Promise.resolve(this.release(resource, userId));
    }

    return new Promise((resolve, reject) => {
      const waiter: Waiter = { resolve, reject, signal, userId };
      waiter.onAbort = () => {
        const index = this.queues[resource].indexOf(waiter);
        if (index >= 0) this.queues[resource].splice(index, 1);
        reject(abortError(signal));
      };
      signal?.addEventListener("abort", waiter.onAbort, { once: true });
      this.queues[resource].push(waiter);
    });
  }

  private release(resource: RuntimeResource, userId?: string): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active[resource] = Math.max(0, this.active[resource] - 1);
      if (userId) {
        const remaining = (this.activeByUser[resource].get(userId) || 0) - 1;
        if (remaining > 0) this.activeByUser[resource].set(userId, remaining);
        else this.activeByUser[resource].delete(userId);
      }
      const queue = this.queues[resource];
      const index = queue.findIndex((waiter) => this.canStart(resource, waiter.userId));
      if (index < 0) return;
      const [waiter] = queue.splice(index, 1);
      waiter.signal?.removeEventListener("abort", waiter.onAbort!);
      this.active[resource] += 1;
      if (waiter.userId) {
        this.activeByUser[resource].set(waiter.userId, (this.activeByUser[resource].get(waiter.userId) || 0) + 1);
      }
      waiter.resolve(this.release(resource, waiter.userId));
    };
  }
}

export const sharedRuntimeResourceScheduler = new RuntimeResourceScheduler();

function positiveLimit(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) && Number(value) > 0 ? Math.floor(Number(value)) : fallback;
}

function abortError(signal?: AbortSignal): Error {
  return signal?.reason instanceof Error ? signal.reason : new Error("Resource wait aborted");
}