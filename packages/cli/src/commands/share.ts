// instahost share <file>.
// Refuses symlinks, and refuses names that look like credentials: the shared name (--name or the
// file's own name), the real file's name, and every directory on its real path (so a file inside
// ~/.ssh or .git is refused even if its own name looks harmless).
import { lstat, realpath } from "node:fs/promises";
import { basename, resolve, sep } from "node:path";
import { isLoopbackHost } from "../config.ts";
import { CliError, EXIT, inputError } from "../errors.ts";
import type { PublishedDocument } from "../output.ts";
import { type Lifetime, lifetimeFields } from "../ttl.ts";
import { afterCreate, createArtifact, uploadAndComplete } from "../upload.ts";
import { sensitiveRule, validatePath } from "../vendor/paths.ts";
import { hashFile } from "../walk.ts";
import type { CommandContext } from "./context.ts";

export interface ShareOptions {
  file: string;
  lifetime: Lifetime | null;
  access: "unlisted" | "public" | "private";
  name: string | undefined;
  contentType: string | undefined;
}

function refuseSensitive(label: string, path: string): void {
  const rule = sensitiveRule(path);
  if (rule) throw inputError("sensitive_file", `Refusing to share ${label}: it looks like a credential or VCS data (${rule}).`, { paths: [{ path: basename(path), reason: rule }] });
}

function checkPrivateAccess(value: unknown, artifactUrl: string, apiOrigin: string): void {
  if (typeof value === "string") {
    try {
      const access = new URL(value);
      const artifact = new URL(artifactUrl);
      const local = access.protocol === "http:" && apiOrigin.startsWith("http:")
        && (isLoopbackHost(access.hostname) || access.hostname === "files.localhost");
      if ((access.protocol === "https:" || local) && !access.username && !access.password && !access.hash
        && !artifact.username && !artifact.password && !artifact.search && !artifact.hash
        && access.origin === artifact.origin && access.pathname === artifact.pathname
        && access.searchParams.get("token")) return;
    } catch {}
  }
  throw CliError.local("bad_response", "The API returned no usable private access URL.", EXIT.network);
}

export async function share(ctx: CommandContext, options: ShareOptions): Promise<PublishedDocument> {
  const display = options.file;
  let info;
  try {
    info = await lstat(options.file);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") throw inputError("file_not_found", `${display} does not exist.`, { path: display });
    throw inputError("unreadable_file", `${display} cannot be read (${code ?? "error"}).`, { path: display });
  }
  if (info.isSymbolicLink()) throw inputError("symlink_refused", `${display} is a symbolic link; share the file it points to instead.`, { path: display });
  if (info.isDirectory()) throw inputError("not_a_file", `${display} is a directory; use instahost publish for directories.`, { path: display });
  if (!info.isFile()) throw inputError("not_a_file", `${display} is not a regular file.`, { path: display });

  const real = await realpath(options.file);
  const name = (options.name ?? basename(resolve(options.file))).normalize("NFC");
  const check = validatePath(name);
  if (!check.ok || name.includes("/")) {
    throw inputError("invalid_path", `The file name ${JSON.stringify(name)} cannot be used${check.ok ? " (no / allowed)" : ` (${check.reason})`}; pass --name.`, {
      paths: [{ path: name, reason: check.ok ? "slash" : check.reason }],
    });
  }
  refuseSensitive(JSON.stringify(name), name);
  refuseSensitive(display, basename(real));
  refuseSensitive(display, real.split(sep).filter(Boolean).join("/"));

  const { size, md5, dev, ino } = await hashFile(options.file, display);
  const file = { path: name, size, md5, content_type: options.contentType };
  const auth = await ctx.uploadAuth();
  const created = await createArtifact(ctx.client, {
    type: "file", access: options.access, ...lifetimeFields(options.lifetime), files: [file],
  }, auth);
  const linkedPrivate = auth.installation && options.access === "private";
  const artifact = await afterCreate(created, auth, async () => {
    if (linkedPrivate) {
      if (created.artifact.access !== "private") throw CliError.local("bad_response", "The API did not confirm private access.", EXIT.network);
      checkPrivateAccess(created.access_url, created.artifact.url, ctx.client.apiUrl);
    }
    if (created.upload.protocol !== "gateway-v1" && !created.upload.files.length) {
      throw CliError.local("bad_response", "The API returned no upload URL.", EXIT.network);
    }
    const published = await uploadAndComplete({
      client: ctx.client,
      created,
      auth,
      files: [{ path: name, absPath: options.file, size, md5, dev, ino }],
      concurrency: 1,
      onProgress: ctx.onProgress,
      fetch: ctx.fetch,
    });
    if (linkedPrivate) {
      if (published.access !== "private") throw CliError.local("bad_response", "The API did not confirm private access.", EXIT.network);
      checkPrivateAccess(created.access_url, published.url, ctx.client.apiUrl);
    }
    return published;
  });
  return {
    ok: true,
    id: artifact.id,
    type: "file",
    access: artifact.access,
    url: artifact.url,
    expires_at: artifact.expires_at,
    ...(auth.installation ? {} : { delete_token: created.delete_token }),
    access_token: created.access_token ?? null,
    access_url: created.access_url ?? null,
    ...(!auth.installation && typeof created.claim_url === "string" && created.claim_url ? { claim_url: created.claim_url } : {}),
    file_count: artifact.file_count,
    total_bytes: artifact.total_bytes,
    skipped: [],
    warnings: [],
  };
}
