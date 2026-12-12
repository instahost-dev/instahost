// Output.
// --json: exactly one JSON document on stdout, on success and on failure; nothing on stderr unless
// --verbose. Human mode: the result on stdout; skipped files, warnings, errors and progress (only
// when stderr is a TTY) on stderr. No colour is used, so NO_COLOR needs no handling.
import type { Card } from "./card.ts";
import type { CliError } from "./errors.ts";
import { redact, redactCredentials, redactUploadAndClaimTokens } from "./redact.ts";
import type { Skipped } from "./walk.ts";

export interface Warning {
  code: string;
  message: string;
  paths?: string[];
}

export interface PublishedDocument {
  ok: true;
  id: string;
  type: "file" | "site";
  access: string;
  url: string;
  /** The share card page, when the site has a card. */
  card_url?: string;
  expires_at: string | null;
  delete_token?: string;
  access_token: string | null;
  access_url: string | null;
  claim_url?: string;
  file_count: number;
  total_bytes: number;
  skipped: Skipped[];
  warnings: Warning[];
}

export interface DeletedDocument {
  ok: true;
  id: string;
  status: string;
  deleted_at: string | null;
}

export interface PublishPreviewDocument {
  ok: true;
  dry_run: true;
  type: "site";
  files: { path: string; size: number }[];
  file_count: number;
  total_bytes: number;
  /** The share card the publish would request, in the canonical form it would send. */
  card?: Card;
  skipped: Skipped[];
  warnings: Warning[];
}

export interface LinkDocument {
  ok: true;
  approval_url: string;
  comparison_code: string;
  expires_at: string;
}

export type WhoamiDocument = { ok: true } & (
  | { kind: "installation"; grant_id: string }
  | { kind: "account_key" | "operator_key" | "anonymous" | "unlinked"; grant_id?: never }
);

export type ResultDocument = PublishedDocument | DeletedDocument | PublishPreviewDocument | LinkDocument | WhoamiDocument;

export interface ErrorDocument {
  ok: false;
  error: { code: string; message: string; details?: Record<string, unknown>; fix: string; docs?: string; exit_code: number };
}

const ARTIFACT_FIX = "The artifact in `details.artifact` may exist: delete it with its `delete_token`.";
const LINKED_ARTIFACT_FIX = "The artifact in `details.artifact` may exist. Run delete with its id from the installation that created it, or use the InstaHost Console if that approval is no longer active.";

export interface Streams {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  stderrIsTty: boolean;
}

/** Redacts every string inside a JSON-like value (never the serialised text, which it could corrupt). */
export function redactValue(value: unknown): unknown {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map(redactValue);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [redactCredentials(k), redactValue(v)]));
  return value;
}

/**
 * The --json failure document. An artifact created before the failure keeps its usable delete
 * token and access URL for recovery.
 */
export function errorDocument(err: CliError): ErrorDocument {
  let details = err.details && Object.keys(err.details).length ? (redactValue(err.details) as Record<string, unknown>) : undefined;
  if (err.artifact) {
    const a = err.artifact;
    details = { ...details, artifact: {
      id: redactUploadAndClaimTokens(a.id),
      url: redact(a.url),
      ...(a.delete_token !== undefined ? { delete_token: redactUploadAndClaimTokens(a.delete_token) } : {}),
      ...(a.access_url !== undefined ? { access_url: a.access_url === null ? null : redactUploadAndClaimTokens(a.access_url) } : {}),
    } };
  }
  const artifactFix = err.artifact?.delete_token === undefined ? LINKED_ARTIFACT_FIX : ARTIFACT_FIX;
  const fix = redactCredentials(err.fix) + (err.artifact ? ` ${artifactFix}` : "");
  return {
    ok: false,
    error: {
      code: redactCredentials(err.code),
      message: redact(err.message),
      ...(details ? { details } : {}),
      fix,
      ...(err.docs ? { docs: redactCredentials(err.docs) } : {}),
      exit_code: err.exitCode,
    },
  };
}

/**
 * The delete command printed in human output. It names the scoped package on purpose: most users run
 * the CLI through npx and have no `instahost` on PATH, and the obvious fix, `npx instahost`, would run
 * the unrelated unscoped npm package and hand it the delete token.
 */
export const DELETE_COMMAND = "npx -y @instahost/cli delete";

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
/** Text for a terminal: control, line-separator and bidi characters become visible escapes. */
export function terminalSafe(text: string): string {
  return text.replace(CONTROL, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

export function printJson(streams: Streams, doc: unknown): void {
  streams.stdout(`${JSON.stringify(doc)}\n`);
}

const SKIP_LABEL: Record<Skipped["reason"], string> = {
  sensitive: "looks like a credential or VCS data",
  os_metadata: "operating-system metadata",
  dotfile: "dotfile (use --include-dotfiles)",
  symlink: "symbolic link (never followed)",
  special: "not a regular file",
};

// Human output escapes control characters: file names and server strings are untrusted and could
// otherwise carry terminal escape sequences (clipboard writes, hidden or rewritten lines).
export function printHuman(streams: Streams, doc: ResultDocument): void {
  const t = terminalSafe;
  if ("approval_url" in doc) {
    streams.stdout(`Approve (private)  ${t(doc.approval_url)}\nComparison code   ${t(doc.comparison_code)}\nExpires           ${t(doc.expires_at)}\nOpen the approval link in the InstaHost Console and confirm that the code matches.\n`);
    return;
  }
  if ("kind" in doc) {
    const descriptions = {
      account_key: "Account API key",
      operator_key: "Operator API key",
      anonymous: "Anonymous",
      installation: "Linked installation",
      unlinked: "Unlinked installation. Approve the pending link or run `npx -y @instahost/cli link` again.",
    };
    streams.stdout(`${descriptions[doc.kind]}\n`);
    return;
  }
  if ("skipped" in doc) {
    for (const s of doc.skipped) streams.stderr(`skipped  ${t(s.path)}  (${SKIP_LABEL[s.reason]})\n`);
    for (const w of doc.warnings) streams.stderr(`warning  ${t(w.message)}${w.paths?.length ? `: ${t(w.paths.join(", "))}` : ""}\n`);
  }
  if ("dry_run" in doc) {
    const lines = [`Dry run: would publish ${doc.file_count} file(s) (${doc.total_bytes} bytes). Nothing uploaded.`];
    for (const file of doc.files) lines.push(`  ${t(file.path)}  (${file.size} bytes)`);
    if (doc.card) {
      const c = doc.card;
      lines.push("Card (would be requested):", `  title        ${t(c.title)}`);
      if (c.description !== undefined) lines.push(`  description  ${t(c.description)}`);
      lines.push(`  image        ${t(c.image)}`);
      if (c.image_alt !== undefined) lines.push(`  image_alt    ${t(c.image_alt)}`);
      lines.push(`  player       ${c.player === undefined ? "the site root" : t(c.player)}`, `  size         ${c.width}x${c.height}`);
    }
    streams.stdout(`${lines.join("\n")}\n`);
    return;
  }
  if ("skipped" in doc) {
    const lines = [`URL      ${t(doc.url)}`];
    if (doc.card_url) lines.push(`Card     ${t(doc.card_url)}`);
    if (doc.access_url) lines.push(`Access (private)  ${t(doc.access_url)}`);
    if (doc.claim_url) lines.push(`Claim (private)  ${t(doc.claim_url)}`);
    const token = doc.delete_token === undefined ? "" : ` --token ${t(doc.delete_token)}`;
    lines.push(`Expires  ${t(doc.expires_at ?? "never")}`, `Delete   ${DELETE_COMMAND} ${t(doc.id)}${token}`);
    streams.stdout(`${lines.join("\n")}\n`);
    return;
  }
  streams.stdout(`${doc.status === "blocked" ? "Blocked (taken down by the operator)" : "Deleted"}  ${t(doc.id)}\n`);
}

export function printHumanError(streams: Streams, err: CliError): void {
  const t = (text: string) => terminalSafe(redact(text));
  const lines = [`instahost: ${t(err.message)}`];
  const details = err.details ?? {};
  const paths = Array.isArray(details.paths) ? (details.paths as unknown[]) : [];
  for (const p of paths.slice(0, 20)) {
    if (typeof p === "string") lines.push(`  ${t(p)}`);
    else if (p && typeof p === "object" && "path" in p) lines.push(`  ${t(String((p as { path: unknown }).path))}${"reason" in p ? `  (${t(String((p as { reason: unknown }).reason))})` : ""}`);
  }
  if (typeof details.reason === "string" && !paths.length && !err.message.includes(details.reason)) lines[0] += ` (${t(details.reason)})`;
  lines.push(`  fix:  ${terminalSafe(redactCredentials(err.fix))}`);
  if (err.docs) lines.push(`  docs: ${terminalSafe(redactCredentials(err.docs))}`);
  if (err.artifact) {
    const a = err.artifact;
    if (a.delete_token === undefined) {
      lines.push(`instahost: the artifact may exist (${t(a.url)}). From the creating installation, run ${DELETE_COMMAND} ${t(a.id)}. If the approval is inactive, use the InstaHost Console.`);
    } else {
      lines.push(`instahost: the artifact may exist (${t(a.url)}); delete it with: ${DELETE_COMMAND} ${t(a.id)} --token ${terminalSafe(redactUploadAndClaimTokens(a.delete_token))}`);
    }
  }
  streams.stderr(`${lines.join("\n")}\n`);
}
