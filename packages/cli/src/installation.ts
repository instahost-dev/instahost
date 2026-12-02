import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject, randomBytes, sign } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { link, lstat, mkdir, open, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { CliError, EXIT } from "./errors.ts";

export interface InstallationAuth {
  privateKey: KeyObject;
  grantId: string | null;
}

export const isGrantId = (id: unknown): id is string =>
  typeof id === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id);

export function installationHeader(auth: InstallationAuth, method: string, url: URL, body?: string, idempotencyKey?: string): string {
  const publicKey = createPublicKey(auth.privateKey).export({ format: "jwk" }).x;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(16).toString("base64url");
  const grant = auth.grantId ?? "-";
  const message = [
    "instahost-installation-v1", method.toUpperCase(), url.origin + url.pathname + url.search,
    timestamp, nonce, grant, idempotencyKey ?? "", createHash("sha256").update(body ?? "").digest("hex"),
  ].join("\n");
  const signature = sign(null, Buffer.from(message, "utf8"), auth.privateKey).toString("base64url");
  return `InstaHost ${publicKey}.${timestamp}.${nonce}.${grant}.${signature}`;
}

function storagePath(origin: string, env: NodeJS.ProcessEnv): string {
  const home = env.HOME && isAbsolute(env.HOME) ? env.HOME : homedir();
  const base = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME)
    ? env.XDG_CONFIG_HOME
    : join(home, ".config");
  const scope = createHash("sha256").update(origin).digest("hex");
  return join(resolve(base), "instahost", `installation-${scope}.key`);
}

function errorCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException).code;
}

async function statIfPresent(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(path);
  } catch (err) {
    const code = errorCode(err);
    if (code !== "ENOENT" && code !== "ENOTDIR") throw err;
  }
}

/** Walk top-down so an untrusted user cannot swap a checked path component before use. */
async function checkDirectories(path: string, uid: number, create: boolean, ownerOnly = true): Promise<void> {
  const parent = dirname(path);
  if (parent !== path) await checkDirectories(parent, uid, create, false);
  let stat = await statIfPresent(path);
  if (!stat && create) {
    try {
      await mkdir(path, { mode: 0o700 });
    } catch (err) {
      if (errorCode(err) !== "EEXIST") throw err;
    }
    stat = await lstat(path);
  }
  if (!stat?.isDirectory()) throw new Error("Use a real directory path without symbolic links.");
  if (ownerOnly) {
    if (stat.uid !== uid || (stat.mode & 0o777) !== 0o700) {
      throw new Error("The InstaHost configuration directory must belong to you and have mode 0700.");
    }
  } else if ((stat.uid !== uid && stat.uid !== 0) || ((stat.mode & 0o022) && !(stat.mode & 0o1000))) {
    throw new Error("Use a configuration path whose parent directories cannot be replaced by other users.");
  }
}

async function readKey(path: string, uid: number): Promise<KeyObject | null> {
  // O_NONBLOCK avoids hanging on a FIFO. Check the descriptor before reading any bytes.
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((err) => {
    if (errorCode(err) !== "ENOENT") throw err;
    return null;
  });
  if (!file) return null;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.uid !== uid || (stat.mode & 0o777) !== 0o600) {
      throw new Error("The key must be a regular file you own with mode 0600.");
    }
    const buffer = Buffer.alloc(1025);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    const der = buffer.subarray(0, bytesRead);
    try {
      if (bytesRead !== stat.size || bytesRead >= buffer.length) throw new Error();
      const key = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
      if (key.asymmetricKeyType !== "ed25519" || !key.export({ format: "der", type: "pkcs8" }).equals(der)) throw new Error();
      return key;
    } catch {
      throw new Error("The installation key is unreadable or corrupt.");
    }
  } finally {
    await file.close();
  }
}

/** Publish a complete key atomically without overwriting the winner of a concurrent link. */
async function createKey(path: string, uid: number): Promise<KeyObject> {
  const { privateKey } = generateKeyPairSync("ed25519");
  const temporary = join(dirname(path), `.${randomBytes(16).toString("hex")}-${basename(path)}`);
  const file = await open(temporary, "wx", 0o600);
  try {
    try {
      await file.writeFile(privateKey.export({ format: "der", type: "pkcs8" }));
      await file.sync();
    } finally {
      await file.close();
    }
    try {
      await link(temporary, path);
    } catch (err) {
      if (errorCode(err) !== "EEXIST") throw err;
    }
    const stored = await readKey(path, uid);
    if (!stored) throw new Error("The installation key disappeared during setup.");
    return stored;
  } finally {
    await unlink(temporary);
  }
}

export function loadInstallation(origin: string, env: NodeJS.ProcessEnv, create: true): Promise<KeyObject>;
export function loadInstallation(origin: string, env: NodeJS.ProcessEnv, create?: false): Promise<KeyObject | null>;
export async function loadInstallation(origin: string, env: NodeJS.ProcessEnv, create = false): Promise<KeyObject | null> {
  const path = storagePath(origin, env);
  const directory = dirname(path);
  try {
    // Probe only the key for this origin. lstat also detects dangling key symlinks.
    if (!create && !await statIfPresent(path)) return null;
    const uid = process.getuid?.();
    if (uid === undefined) throw new Error("Installation linking requires a filesystem with POSIX owner permissions.");
    await checkDirectories(directory, uid, create);
    return await readKey(path, uid) ?? (create ? await createKey(path, uid) : null);
  } catch (err) {
    const code = errorCode(err);
    const reason = code ? `Cannot access the installation key (${code}).` : err instanceof Error ? err.message : "Cannot access the installation key.";
    throw CliError.local("installation_storage", reason, EXIT.auth, { path });
  }
}
