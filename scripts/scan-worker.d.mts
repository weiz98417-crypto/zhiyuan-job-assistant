export interface ScanWorkerOptions {
  store: ReturnType<typeof createScanStore>;
  companyFilter?: string | null;
  companyTimeoutMs?: number;
  fallbackTimeoutMs?: number;
  minResultsBeforeFallback?: number;
  saveHtml?: boolean;
}

export function createScanStore(options?: {
  driver?: string;
  connectionString?: string;
  leaseMs?: number;
}): {
  getScanRow(scanId: string): Promise<Record<string, unknown> | null>;
  claimScan(scanId: string, token: string): Promise<boolean>;
  heartbeat(scanId: string, token: string): Promise<boolean>;
  recoverStaleScans(): Promise<number>;
  getNextPendingScan(): Promise<{ id: string } | null>;
  insertScanJob(scanId: string, token: string, userId: string, job: { company: string; title: string; url: string; [key: string]: unknown }, dedupKey: string): Promise<boolean>;
  recordSourceRun(scanId: string, token: string, userId: string, run: { sourceName: string; status: string; [key: string]: unknown }): Promise<boolean>;
  finish(scanId: string, token: string, status: string, progress: { companiesDone: number; jobsFound: number; jobsNew: number; errorLog: unknown[] }): Promise<boolean>;
  close(): Promise<void>;
};
export function executeScan(scanId: string, options: ScanWorkerOptions): Promise<void>;
export function runWorkerOnce(store: ReturnType<typeof createScanStore>, options?: Omit<ScanWorkerOptions, "store">): Promise<boolean>;
