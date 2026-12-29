import { execFile } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, type KeyObject, randomBytes, sign } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { link, lstat, mkdir, open, realpath, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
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

export function configDirectory(env: NodeJS.ProcessEnv): string {
  const home = env.HOME && isAbsolute(env.HOME) ? env.HOME : homedir();
  const base = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME)
    ? env.XDG_CONFIG_HOME
    : join(home, ".config");
  return join(resolve(base), "instahost");
}

function storagePath(origin: string, env: NodeJS.ProcessEnv): string {
  const scope = createHash("sha256").update(origin).digest("hex");
  return join(configDirectory(env), `installation-${scope}.key`);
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

const exec = promisify(execFile);

/** The primary group's numeric ID alone tells us nothing about who else belongs to it. */
async function isPrivateGroup(uid: number, gid: number): Promise<boolean> {
  const groupId = String(gid);
  try {
    const options = { timeout: 2_000 };
    const [{ stdout: users }, { stdout: groups }] = await Promise.all([
      exec("/usr/bin/getent", ["passwd"], options),
      exec("/usr/bin/getent", ["group"], options),
    ]);
    const primaryMembers = users.split("\n").map((line) => line.split(":")).filter((user) => user[3] === groupId);
    const [owner] = primaryMembers;
    if (primaryMembers.length !== 1 || owner?.[2] !== String(uid)) return false;
    const entries = groups.split("\n").map((line) => line.split(":")).filter((group) => group[2] === groupId);
    return entries.length > 0 && entries.every((group) => group[3]?.split(",").every((name) => name === "" || name === owner[0]));
  } catch {
    return false;
  }
}

/** Walk top-down and use the checked physical path when a trusted ancestor is a symlink. */
export async function checkDirectories(path: string, uid: number, create: boolean): Promise<string> {
  const gid = process.getgid?.();
  let privateGroup: Promise<boolean> | undefined;
  const unsafeParent = "Use a configuration path with parent directories owned by you or root and protected from writes by other users.";

  async function check(path: string, keyDirectory: boolean): Promise<string> {
    const parent = dirname(path);
    if (parent !== path) path = join(await check(parent, false), basename(path));
    let stat = await statIfPresent(path);
    if (!stat && create) {
      try {
        await mkdir(path, { mode: 0o700 });
      } catch (err) {
        if (errorCode(err) !== "EEXIST") throw err;
      }
      stat = await lstat(path);
    }
    if (keyDirectory) {
      if (!stat?.isDirectory() || stat.uid !== uid || (stat.mode & 0o777) !== 0o700) {
        throw new Error("The InstaHost configuration directory must be a real directory you own with mode 0700.");
      }
      return path;
    }
    if (!stat || (stat.uid !== uid && stat.uid !== 0)) throw new Error(unsafeParent);
    if (stat.isSymbolicLink()) return check(await realpath(path), false);
    if (!stat.isDirectory()) throw new Error("Each parent of the InstaHost configuration directory must resolve to a directory.");
    if (!(stat.mode & 0o1000)) {
      const groupWritable = (stat.mode & 0o020) !== 0;
      if ((stat.mode & 0o002) || (groupWritable && (gid === undefined || stat.gid !== gid
        || !await (privateGroup ??= isPrivateGroup(uid, gid))))) throw new Error(unsafeParent);
    }
    return path;
  }

  return check(path, true);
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
async function saveKey(path: string, uid: number, privateKey: KeyObject): Promise<KeyObject> {
  const temporary = join(dirname(path), `.${randomBytes(16).toString("hex")}-${basename(path)}`);
  const file = await open(temporary, "wx", 0o600);
  try {
    try {
      await file.chmod(0o600);
      await file.writeFile(privateKey.export({ format: "der", type: "pkcs8" }));
      await file.sync();
    } finally {
      await file.close();
    }
    try {
      await link(temporary, path);
      return privateKey;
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

async function withKeyPath<T>(path: string, create: boolean, use: (keyPath: string, uid: number) => Promise<T>): Promise<T> {
  try {
    const uid = process.getuid?.();
    if (uid === undefined) throw new Error("Installation linking requires a filesystem with POSIX owner permissions.");
    const directory = await checkDirectories(dirname(path), uid, create);
    return await use(join(directory, basename(path)), uid);
  } catch (err) {
    const code = errorCode(err);
    const reason = code ? `Cannot access the installation key (${code}).` : err instanceof Error ? err.message : "Cannot access the installation key.";
    throw CliError.local("installation_storage", reason, EXIT.auth, { path });
  }
}

export async function loadInstallation(origin: string, env: NodeJS.ProcessEnv, prepare = false): Promise<KeyObject | null> {
  const path = storagePath(origin, env);
  // Anonymous lookups probe only this origin. Once lstat finds an entry, including a dangling
  // symlink, validate it and report any storage errors.
  if (!prepare && !await lstat(path).catch(() => null)) return null;
  return withKeyPath(path, prepare, readKey);
}

export function saveInstallation(origin: string, env: NodeJS.ProcessEnv, privateKey: KeyObject): Promise<KeyObject> {
  return withKeyPath(storagePath(origin, env), false, (path, uid) => saveKey(path, uid, privateKey));
}
