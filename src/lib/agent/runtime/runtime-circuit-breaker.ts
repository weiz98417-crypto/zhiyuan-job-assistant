export interface RuntimeCircuitBreakerOptions {
  failureThreshold?: number;
  cooldownMs?: number;
  now?: () => number;
}

interface CircuitState {
  failures: number;
  openedAt: number | null;
  probeInFlight: boolean;
}

export class CircuitOpenError extends Error {
  constructor(key: string, halfOpen = false) {
    super(halfOpen
      ? `runtime circuit half-open probe already in flight: ${key}`
      : `runtime circuit open: ${key}`);
    this.name = "CircuitOpenError";
  }
}

export class RuntimeCircuitBreaker {
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly now: () => number;
  private readonly states = new Map<string, CircuitState>();

  constructor(options: RuntimeCircuitBreakerOptions = {}) {
    this.failureThreshold = Math.max(1, options.failureThreshold || 3);
    this.cooldownMs = Math.max(1, options.cooldownMs || 30_000);
    this.now = options.now || Date.now;
  }

  async execute<T>(key: string, operation: () => Promise<T>, countsAsFailure?: (error: unknown) => boolean): Promise<T> {
    const state = this.states.get(key) || { failures: 0, openedAt: null, probeInFlight: false };
    this.states.set(key, state);
    const now = this.now();
    const halfOpen = state.openedAt !== null && now - state.openedAt >= this.cooldownMs;
    if (state.openedAt !== null && !halfOpen) throw new CircuitOpenError(key);
    if (halfOpen && state.probeInFlight) throw new CircuitOpenError(key, true);
    if (halfOpen) state.probeInFlight = true;

    try {
      const result = await operation();
      this.states.delete(key);
      return result;
    } catch (error) {
      state.probeInFlight = false;
      if (!countsAsFailure || countsAsFailure(error)) {
        state.failures += 1;
        if (halfOpen || state.failures >= this.failureThreshold) state.openedAt = now;
      }
      throw error;
    }
  }
}

export const sharedRuntimeCircuitBreaker = new RuntimeCircuitBreaker();

/** Provider/transport transient failures count toward the circuit; application,
 *  policy, contract, and context-overflow errors do not (they are per-run, not outage). */
export function isProviderFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message.toLowerCase() : "";
  if (/context length|context window|maximum context|too many tokens|token limit/.test(message)) return false;
  return /timeout|network|connection|socket|econnreset|429|5\d\d/.test(message);
}
