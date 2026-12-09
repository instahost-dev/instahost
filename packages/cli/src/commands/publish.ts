// instahost publish <dir>. Like share,
// it refuses a directory whose real path crosses a sensitive directory (publishing ~/.ssh or a .git
// folder whole); the walk then applies the exclusions to the paths inside it. A share card
// (--card-*) is resolved and checked against the walked files before any request.
import { realpath, stat } from "node:fs/promises";
import { sep } from "node:path";
import { type Card, type CardOptions, prepareCard } from "../card.ts";
import { inputError } from "../errors.ts";
import { sensitiveRule } from "../vendor/paths.ts";
import type { PublishPreviewDocument, PublishedDocument, Warning } from "../output.ts";
import { redactUploadAndClaimTokens } from "../redact.ts";
import { type Lifetime, lifetimeFields } from "../ttl.ts";
import { afterCreate, createArtifact, uploadAndComplete } from "../upload.ts";
import { type RootAbsoluteReference, findRootAbsoluteReferences, walkSite } from "../walk.ts";
import type { CommandContext } from "./context.ts";

interface SiteOptions {
  dir: string;
  includeDotfiles: boolean;
  /** From the --card-* options; null without them. */
  card: CardOptions | null;
}

export interface PublishOptions extends SiteOptions {
  lifetime: Lifetime | null;
  access: "unlisted" | "public";
  concurrency: number;
}

const MAX_WARNING_PATHS = 20;

async function prepareSite(options: SiteOptions) {
  const display = options.dir;
  try {
    if (!(await stat(options.dir)).isDirectory()) throw inputError("not_a_directory", `${display} is not a directory; use instahost share for a single file.`, { path: display });
  } catch (err) {
    if ((err as { name?: string }).name === "CliError") throw err;
    throw inputError("file_not_found", `${display} does not exist.`, { path: display });
  }
  const rule = sensitiveRule(`${(await realpath(options.dir)).split(sep).filter(Boolean).join("/")}/index.html`);
  if (rule) throw inputError("sensitive_file", `Refusing to publish ${display}: it is inside a credential or VCS directory (${rule}).`, { paths: [{ path: display, reason: rule }] });
  const walked = await walkSite(options.dir, { includeDotfiles: options.includeDotfiles });
  if (walked.files.length === 0) {
    throw inputError("empty_directory", `${display} has no files to publish.`, { path: display, skipped: walked.skipped.length });
  }
  if (!walked.files.some((f) => f.path === "index.html")) {
    throw inputError("missing_index", `${display} has no index.html at its root; a site needs one.`, { path: display });
  }
  const card = options.card ? await prepareCard(options.card, display, walked) : null;
  const skipped = walked.skipped.map((entry) => ({ ...entry, path: redactUploadAndClaimTokens(entry.path) }));
  return { ...walked, skipped, card, rootAbsolute: await findRootAbsoluteReferences(walked.files) };
}

/** The card as a preview shows it: its paths masked like the file list's. */
function previewCard(card: Card): Card {
  return {
    ...card,
    image: redactUploadAndClaimTokens(card.image),
    ...(card.player === undefined ? {} : { player: redactUploadAndClaimTokens(card.player) }),
  };
}

function siteWarnings(rootAbsolute: RootAbsoluteReference[], pathname?: string): Warning[] {
  if (!rootAbsolute.length || pathname === "/") return [];
  const impact = pathname ? `break under ${redactUploadAndClaimTokens(pathname)}` : "can break when a site is served under a path";
  return [{
    code: "root_absolute_reference",
    message: `${rootAbsolute.length} file(s) use root-absolute URLs ("/app.js")${rootAbsolute.some((ref) => ref.base) ? " or <base href=\"/\">" : ""}, which ${impact}; use relative URLs (for example Vite base: "./")`,
    paths: rootAbsolute.slice(0, MAX_WARNING_PATHS).map((ref) => redactUploadAndClaimTokens(ref.path)),
  }];
}

export async function previewPublish(options: SiteOptions): Promise<PublishPreviewDocument> {
  const walked = await prepareSite(options);
  return {
    ok: true,
    dry_run: true,
    type: "site",
    files: walked.files.map(({ path, size }) => ({ path: redactUploadAndClaimTokens(path), size })),
    file_count: walked.files.length,
    total_bytes: walked.totalBytes,
    ...(walked.card ? { card: previewCard(walked.card) } : {}),
    skipped: walked.skipped,
    warnings: siteWarnings(walked.rootAbsolute),
  };
}

export async function publish(ctx: CommandContext, options: PublishOptions): Promise<PublishedDocument> {
  const walked = await prepareSite(options);
  const auth = await ctx.uploadAuth();
  const created = await createArtifact(ctx.client, {
    type: "site",
    access: options.access,
    ...lifetimeFields(options.lifetime),
    files: walked.files.map((f) => ({ path: f.path, size: f.size, md5: f.md5 })),
    ...(walked.card ? { card: walked.card } : {}),
  }, auth);
  const artifact = await afterCreate(created, auth, () =>
    uploadAndComplete({
      client: ctx.client,
      created,
      auth,
      files: walked.files,
      concurrency: options.concurrency,
      onProgress: ctx.onProgress,
      fetch: ctx.fetch,
    }),
  );

  // Servers with share cards report the card page on create and complete; complete's answer wins.
  const cardUrl = [artifact.card_url, created.artifact.card_url].find((u): u is string => typeof u === "string" && u.length > 0);
  return {
    ok: true,
    id: artifact.id,
    type: "site",
    access: artifact.access,
    url: artifact.url,
    ...(cardUrl === undefined ? {} : { card_url: cardUrl }),
    expires_at: artifact.expires_at,
    ...(auth.installation ? {} : { delete_token: created.delete_token }),
    access_token: null,
    access_url: null,
    ...(!auth.installation && typeof created.claim_url === "string" && created.claim_url ? { claim_url: created.claim_url } : {}),
    file_count: artifact.file_count,
    total_bytes: artifact.total_bytes,
    skipped: walked.skipped,
    warnings: walked.rootAbsolute.length ? siteWarnings(walked.rootAbsolute, new URL(artifact.url).pathname) : [],
  };
}
