export interface Env {
  BUCKET: R2Bucket;
  DB: D1Database;
  GROUP_CONFIG: string;
  KEY_CONFIG: string;
  MOCK_UPSTREAM: DurableObjectNamespace;
  RUN_MODE: "mock" | "live";
  SCHEDULER: DurableObjectNamespace;
  [name: string]: unknown;
}
export interface KeyConfig {
  callIntervalMs: number;
  concurrency: number;
  endpointRef: string;
  groupId: string;
  id: string;
  imageHostsRef: string;
  name: string;
  secretRef: string;
  submitIntervalMs: number;
}
export interface GroupConfig {
  callIntervalMs: number;
  concurrency: number;
  id: string;
  submitIntervalMs: number;
}
export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}
export const json = (value: unknown, status = 200) =>
  Response.json(value, {
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
    status,
  });
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
