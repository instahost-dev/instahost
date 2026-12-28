import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { hostname } from "node:os";
import type { ApiAuth, ApiClient } from "../api-client.ts";
import { DEFAULT_API_URL, isLoopbackHost } from "../config.ts";
import { CliError, EXIT, usageError } from "../errors.ts";
import { isGrantId, loadInstallation, saveInstallation } from "../installation.ts";
import type { LinkDocument, WhoamiDocument } from "../output.ts";

type IdentityOptions = { apiKey: string | null; env: NodeJS.ProcessEnv };

async function identify(client: ApiClient, auth: ApiAuth): Promise<WhoamiDocument> {
  const response = await client.call<Partial<WhoamiDocument>>("GET", "/v1/whoami", { ...auth, phase: "identity" });
  const kind = response.kind;
  if (auth.installation && kind === "installation" && isGrantId(response.grant_id)) {
    return { ok: true, kind, grant_id: response.grant_id };
  }
  if ((auth.installation && kind === "unlinked")
    || (auth.token && (kind === "account_key" || kind === "operator_key"))
    || (!auth.installation && !auth.token && kind === "anonymous")) {
    return { ok: true, kind };
  }
  throw CliError.local("bad_response", "The API returned an unexpected credential status.", EXIT.network);
}

export async function whoami(client: ApiClient, { apiKey, env }: IdentityOptions): Promise<WhoamiDocument> {
  if (apiKey) return identify(client, { token: apiKey });
  const privateKey = await loadInstallation(client.apiUrl, env);
  return identify(client, privateKey ? { installation: { privateKey, grantId: null } } : {});
}

async function installationGrant(client: ApiClient, privateKey: KeyObject): Promise<ApiAuth | null> {
  const status = await identify(client, { installation: { privateKey, grantId: null } });
  return status.kind === "installation" ? { installation: { privateKey, grantId: status.grant_id } } : null;
}

export async function uploadAuth(client: ApiClient, { apiKey, env }: IdentityOptions, requireAccount: boolean): Promise<ApiAuth> {
  if (apiKey) {
    if (requireAccount && (await identify(client, { token: apiKey })).kind !== "account_key") {
      throw CliError.local("operator_key", "The explicit API key is an operator key. An account credential is required.", EXIT.auth);
    }
    return { token: apiKey };
  }
  const privateKey = await loadInstallation(client.apiUrl, env);
  if (privateKey) {
    const auth = await installationGrant(client, privateKey);
    if (auth) return auth;
    throw CliError.local("installation_unlinked", "This installation has no active account approval.", EXIT.auth);
  }
  if (requireAccount) throw CliError.local("account_required", "This installation needs an account credential.", EXIT.auth);
  return {};
}

export async function deleteAuth(client: ApiClient, token: string | null, env: NodeJS.ProcessEnv): Promise<ApiAuth> {
  if (token) return { token };
  const privateKey = await loadInstallation(client.apiUrl, env);
  const auth = privateKey && await installationGrant(client, privateKey);
  if (auth) return auth;
  throw CliError.local("delete_credential_required", "Deleting an artifact requires a management credential.", EXIT.usage);
}

export function isApprovalUrl(value: unknown, apiOrigin: string): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    const api = new URL(apiOrigin);
    // A browser can open the development console as a virtual host on the local API's port.
    const local = url.protocol === "http:" && api.protocol === "http:" && isLoopbackHost(api.hostname)
      && (isLoopbackHost(url.hostname) || (url.hostname === "console.localhost" && url.port === api.port));
    return (url.protocol === "https:" || local) && !url.username && !url.password
      && url.pathname === "/link/" && !url.search && /^#[A-Za-z0-9._~-]+$/.test(url.hash)
      && (apiOrigin !== DEFAULT_API_URL || url.origin === "https://console.instahost.dev");
  } catch {
    return false;
  }
}

async function requestApproval(client: ApiClient, privateKey: KeyObject, label: string): Promise<LinkDocument> {
  const response = await client.call<Partial<LinkDocument>>("POST", "/v1/link", {
    body: { label },
    installation: { privateKey, grantId: null },
    phase: "identity",
  });
  const { approval_url, comparison_code, expires_at } = response;
  if (!isApprovalUrl(approval_url, client.apiUrl) || typeof comparison_code !== "string" || !/^[a-z0-9]{8}$/i.test(comparison_code)
    || typeof expires_at !== "string" || !/^\d{4}-\d{2}-\d{2}T.*Z$/.test(expires_at) || !Number.isFinite(Date.parse(expires_at))) {
    throw CliError.local("bad_response", "The API returned an invalid installation approval.", EXIT.network);
  }
  return { ok: true, approval_url, comparison_code, expires_at };
}

export async function linkInstallation(client: ApiClient, env: NodeJS.ProcessEnv, name?: string): Promise<LinkDocument | WhoamiDocument> {
  const label = (name ?? ([...hostname()].slice(0, 64).join("") || "InstaHost CLI")).trim();
  if ([...label].length > 64 || !label.isWellFormed() || !/[\p{L}\p{N}\p{P}\p{S}]/u.test(label)
    || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u.test(label)) {
    throw usageError("--label must be 1 to 64 printable characters.");
  }
  let privateKey = await loadInstallation(client.apiUrl, env, true);
  if (!privateKey) {
    const { privateKey: newKey } = generateKeyPairSync("ed25519");
    const approval = await requestApproval(client, newKey, label);
    privateKey = await saveInstallation(client.apiUrl, env, newKey);
    if (privateKey === newKey) return approval;
    // A concurrent link stored its key first. Only show an approval for the stored key.
  }
  const status = await identify(client, { installation: { privateKey, grantId: null } });
  return status.kind === "installation" ? status : requestApproval(client, privateKey, label);
}
