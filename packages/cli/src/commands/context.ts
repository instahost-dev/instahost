import type { ApiAuth, ApiClient } from "../api-client.ts";

export interface CommandContext {
  client: ApiClient;
  /** Select once before create and reuse this credential for management throughout the upload. */
  uploadAuth: () => Promise<ApiAuth>;
  onProgress?: (done: number, total: number) => void;
  /** Injected in tests for the presigned PUTs. */
  fetch?: typeof fetch;
}
