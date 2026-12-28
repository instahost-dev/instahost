// Private JSON results. The .key suffix keeps receipts out of share and publish,
// even if a user includes dotfiles or sets XDG_CONFIG_HOME inside a project.
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath, unlink, type FileHandle } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { isApprovalUrl } from "./commands/identity.ts";
import { DEFAULT_API_URL, isLoopbackHost, resolveDeleteToken } from "./config.ts";
import { CliError, inputError } from "./errors.ts";
import { checkDirectories, configDirectory } from "./installation.ts";
import { errorDocument, type ReceiptLinksDocument, type ResultDocument } from "./output.ts";

export interface Receipt {
  private_file: string;
  private_fields: string[];
}

const PRIVATE_FIELDS = ["delete_token", "access_token", "access_url", "claim_url", "approval_url", "comparison_code"] as const;
const MAX_BYTES = 16 * 1024 * 1024;

async function checkFile(file: FileHandle, uid: number): Promise<number> {
  const stat = await file.stat();
  if (!stat.isFile() || stat.uid !== uid || stat.nlink !== 1 || (stat.mode & 0o777) !== 0o600) {
    throw new Error("Expected an owner-only file.");
  }
  return stat.size;
}

/** Reserve a new owner-only file before any request. Never fall back to printing private values. */
export async function withPrivateFile(
  origin: string, env: NodeJS.ProcessEnv, execute: () => Promise<ResultDocument>, site?: string,
): Promise<{ result: ResultDocument | CliError; receipt?: Receipt }> {
  let path: string;
  let file: FileHandle;
  try {
    const uid = process.getuid?.();
    if (uid === undefined) throw new Error();
    const directory = await checkDirectories(configDirectory(env), uid, true);
    if (site !== undefined) {
      const root = await realpath(site).catch(() => undefined);
      if (root && (directory === root || directory.startsWith(join(root, sep)))) {
        throw inputError("receipt_storage", "Set XDG_CONFIG_HOME to a private directory outside the site before publishing.");
      }
    }
    path = join(directory, `receipt-${randomUUID()}.key`);
    file = await open(path, "wx", 0o600);
    try {
      await file.chmod(0o600);
      await checkFile(file, uid);
    } catch (err) {
      await file.close();
      await unlink(path);
      throw err;
    }
  } catch (err) {
    if (err instanceof CliError) throw err;
    throw inputError("receipt_storage", "Cannot create an owner-only receipt. No request was sent.");
  }

  let keep = false;
  try {
    const result = await execute().catch((err: unknown) => {
      if (err instanceof CliError) return err;
      throw err;
    });
    const source = result instanceof CliError ? result.artifact : result;
    // No new private values for an existing installation, a public linked upload, or a pre-create error.
    const fields = PRIVATE_FIELDS.filter(key => source && Object.hasOwn(source, key) && Reflect.get(source, key) != null);
    if (!fields.length) return { result };
    const doc = result instanceof CliError ? errorDocument(result) : result;
    keep = true;
    try {
      const data = JSON.stringify({ ...doc, receipt_origin: origin }) + "\n";
      if (Buffer.byteLength(data) > MAX_BYTES) throw new Error();
      await file.writeFile(data);
      await file.sync();
    } catch {
      throw inputError("receipt_write", `Could not finish the private receipt at ${path}. The operation may have completed.`, {
        path, id: source && "id" in source ? source.id : undefined,
      });
    }
    return { result, receipt: { private_file: path, private_fields: fields } };
  } finally {
    await file.close();
    if (!keep) await unlink(path);
  }
}

/** The caller converts all read and parse failures to a fixed message. JSON errors can quote secrets. */
async function readReceipt(path: string, origin: string): Promise<Record<string, unknown>> {
  const uid = process.getuid?.();
  if (uid === undefined) throw new Error();
  const absolute = resolve(path);
  const directory = await checkDirectories(dirname(absolute), uid, false);
  const file = await open(join(directory, basename(absolute)), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const size = await checkFile(file, uid);
    if (!size || size > MAX_BYTES) throw new Error();
    const doc = JSON.parse(await file.readFile("utf8"));
    if (doc?.receipt_origin !== origin) throw new Error();
    return doc;
  } finally {
    await file.close();
  }
}

/** Bind a receipt to the selected service and artifact. Never take a request URL from disk. */
export async function receiptToken(path: string, origin: string, id: string): Promise<string> {
  try {
    const doc = await readReceipt(path, origin);
    const error = doc.error as { details?: { artifact?: Record<string, unknown> } } | undefined;
    const artifact = doc.ok === true ? doc : doc.ok === false ? error?.details?.artifact : undefined;
    if (artifact?.id !== id || typeof artifact.delete_token !== "string") throw new Error();
    const token = resolveDeleteToken(artifact.delete_token, {});
    if (!token) throw new Error();
    return token;
  } catch {
    throw inputError("invalid_receipt", "Cannot read a private delete token for this upload from that receipt.");
  }
}

function checkedUrl(value: unknown, origin: string, host: "files" | "console"): URL {
  if (typeof value !== "string" || /ih[dku]_[\w-]{43}/.test(decodeURIComponent(value))) throw new Error();
  const url = new URL(value);
  const local = origin.startsWith("http:") && url.protocol === "http:"
    && (isLoopbackHost(url.hostname) || url.hostname === `${host}.localhost`);
  if ((!local && url.protocol !== "https:") || url.username || url.password || url.href !== value) throw new Error();
  const expected = host === "files" ? "https://files.instahost.cloud" : "https://console.instahost.dev";
  if (origin === DEFAULT_API_URL && url.origin !== expected) throw new Error();
  return url;
}

/** An explicit, offline view for a private conversation. Never forward the receipt itself. */
export async function receiptLinks(path: string, origin: string): Promise<ReceiptLinksDocument> {
  try {
    const doc = await readReceipt(path, origin);
    if (doc.ok !== true) throw new Error();
    if (doc.approval_url !== undefined) {
      const url = checkedUrl(doc.approval_url, origin, "console");
      if (!isApprovalUrl(url.href, origin) || !url.hash.startsWith("#ihl_")
        || typeof doc.comparison_code !== "string" || !/^[a-z0-9]{8}$/i.test(doc.comparison_code)) throw new Error();
      return { ok: true, links: { approval_url: url.href, comparison_code: doc.comparison_code } };
    }
    if (typeof doc.id !== "string" || !/^[a-z2-7]{26}$/.test(doc.id)) throw new Error();
    const links: ReceiptLinksDocument["links"] = {};
    if (doc.access_url != null) {
      const url = checkedUrl(doc.access_url, origin, "files");
      if (doc.type !== "file" || doc.access !== "private" || !url.pathname.startsWith(`/${doc.id}/`)
        || !/^\?token=iha_[\w-]{43}$/.test(url.search) || url.hash
        || doc.url !== url.origin + url.pathname || doc.access_token !== url.searchParams.get("token")) throw new Error();
      links.access_url = url.href;
    }
    if (doc.claim_url != null) {
      const url = checkedUrl(doc.claim_url, origin, "console");
      if (url.pathname !== `/claim/${doc.id}` || url.search || !/^#ihc_[\w-]{43}$/.test(url.hash)) throw new Error();
      links.claim_url = url.href;
    }
    return { ok: true, links };
  } catch {
    throw inputError("invalid_link_receipt", "Cannot show private links from this receipt.");
  }
}
