import type { PoolClient } from "pg";
import { getPostgresClient } from "@/lib/postgres";

export type RunEventListener = (runId: string) => void;

export interface RunEventBroadcastOptions {
  connect?: () => Promise<PoolClient>;
}

// One shared LISTEN client per process fans notifications out to all open SSE
// streams; per-connection LISTEN clients would exhaust the pool (ticket 10 Q1).
// The SSE backstop poll covers notification loss, so subscribe never throws.
export class RunEventBroadcast {
  private readonly connect: () => Promise<PoolClient>;
  private readonly listeners = new Set<RunEventListener>();
  private client: PoolClient | null = null;
  private connecting: Promise<void> | null = null;
  private readonly released = new WeakSet<PoolClient>();

  constructor(options: RunEventBroadcastOptions = {}) {
    this.connect = options.connect || getPostgresClient;
  }

  subscribe(listener: RunEventListener): () => void {
    this.listeners.add(listener);
    void this.ensureListening().catch(() => undefined);
    return () => { this.listeners.delete(listener); };
  }

  get subscriberCount(): number {
    return this.listeners.size;
  }

  private async ensureListening(): Promise<void> {
    if (this.client) return;
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      const client = await this.connect();
      const onNotification = (message: { channel: string; payload?: string }) => {
        if (message.channel !== "agent_run_event") return;
        const runId = String(message.payload || "");
        if (!runId) return;
        for (const listener of Array.from(this.listeners)) listener(runId);
      };
      const onError = () => {
        if (this.client === client) this.client = null;
        this.releaseClient(client, onNotification, onError);
      };
      client.on("notification", onNotification);
      client.on("error", onError);
      try {
        await client.query("LISTEN agent_run_event");
        this.client = client;
      } catch (error) {
        this.releaseClient(client, onNotification, onError);
        throw error;
      }
    })().finally(() => { this.connecting = null; });
    return this.connecting;
  }

  private releaseClient(
    client: PoolClient,
    onNotification: (message: { channel: string; payload?: string }) => void,
    onError: () => void,
  ): void {
    if (this.released.has(client)) return;
    this.released.add(client);
    client.removeListener("notification", onNotification);
    client.removeListener("error", onError);
    client.release();
  }
}

export const runEventBroadcast = new RunEventBroadcast();