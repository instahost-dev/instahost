// CLI entry. Never interactive.
// --json prints exactly one JSON document on stdout for every outcome: success, argument errors,
// API errors and unexpected exceptions alike.
import { parseArgs } from "node:util";
import { ApiClient } from "./api-client.ts";
import { CARD_OPTIONS, parseCardOptions } from "./card.ts";
import { VERSION, resolveApiKey, resolveApiUrl, resolveDeleteToken } from "./config.ts";
import { CliError, EXIT, usageError } from "./errors.ts";
import type { CredentialSource } from "./guidance.ts";
import { type ResultDocument, type Streams, errorDocument, printHuman, printHumanError, printJson, publicResult } from "./output.ts";
import { type Receipt, receiptLinks, receiptToken, withPrivateFile } from "./receipt.ts";
import { redact } from "./redact.ts";
import { type Lifetime, parseTtl } from "./ttl.ts";
import { DEFAULT_CONCURRENCY } from "./upload.ts";
import type { CommandContext } from "./commands/context.ts";
import { deleteArtifact, parseArtifactRef } from "./commands/delete.ts";
import { linkInstallation, uploadAuth, whoami } from "./commands/identity.ts";
import { previewPublish, publish } from "./commands/publish.ts";
import { share } from "./commands/share.ts";

export const HELP = `instahost ${VERSION}: instant hosting and sharing for AI agents.

Usage:
  instahost share <file>    [--ttl 24h] [--access unlisted|public|private] [--name <filename>] [--content-type <type>] [--require-account] [--private-file]
  instahost publish <dir>   [--ttl 24h] [--access unlisted|public] [--include-dotfiles] [--concurrency 6] [--dry-run] [--require-account] [--private-file]
                            [--card-image <path> --card-title <text> [--card-description <text>] [--card-alt <text>]
                             [--card-player <path>] [--card-size <W>x<H>]]
  instahost delete <id|url> [--token <ihd_...>] [--receipt <path>]
  instahost link            [--label <name>] [--private-file]
  instahost whoami
  instahost show-links      --receipt <path>

Options for every command:
  --json               print exactly one JSON document on stdout (success or failure)
  --api-key <key>      API key for longer lifetimes and higher limits (or INSTAHOST_API_KEY)
  --verbose            diagnostics on stderr (tokens and signatures are masked)
  --help, --version

--ttl takes a number with s, m, h or d (30m, 24h, 7d), plain seconds, or "never" (requires an operator key and enabled persistence).
Account keys from https://console.instahost.dev allow lifetimes up to 90 days.
Anonymous artifacts live 24 hours by default and at most 7 days.
--private-file saves results with private values in a new owner-only file instead of printing
those values. It requires POSIX permissions. Keep the receipt safe, especially in a temporary workspace.
delete <id> --receipt <path> reads the delete token from that receipt. Use it without --token or --api-key.
show-links --receipt <path> reads a successful receipt locally and prints its private links
and any comparison code. Use it only in a private channel. Anyone with an access link can open the file.
Without --private-file, link prints a private approval URL and comparison code, or reports an already linked installation.
whoami reports which upload credential the CLI is using. Explicit API keys take precedence.
--require-account requires an approved installation or an account API key before uploading.
publish skips dotfiles (except .well-known), credentials (.env*, keys, .git, ...) and OS metadata,
and lists them under "skipped". Sites must use relative URLs (Vite: base: "./").
publish --dry-run lists what would be published or skipped without contacting InstaHost.
publish --card-image <path> --card-title <text> also asks for a share card: a page at <site URL>share
whose link previews show the poster and title, and which X can play in the card. Post card_url.
--card-description <text> adds a description, --card-alt <text> the poster's alt text.
--card-player <path> is the HTML page the card plays (default: the site root).
--card-size <W>x<H> is the player size in pixels (default: the poster's size, read from its header).
Card paths name published files, relative to <dir> or to the current directory. The card is checked
with the service's rules before anything is uploaded; --dry-run shows it.
Without --receipt, delete uses the first available credential in this order: --token, --api-key, INSTAHOST_DELETE_TOKEN,
INSTAHOST_API_KEY, then this installation's active approval. Use the creating approval for linked uploads.
On a failure, error.fix in the JSON output says what to do next.

Exit codes: 0 ok, 1 internal error, 2 usage, 3 local input (missing file, no index.html, invalid or
sensitive name, invalid share card), 4 authentication or authorization (401, 403), 5 rejected by the
server (400, 413, 415, 422 and other 4xx), 6 rate limited or over quota (429), 7 network or server
failure, 8 publication failed (upload mismatch, incomplete upload, upload window closed), 9 not
found (404).

Run it with npx (Node.js 20 or later), or install it once with npm i -g @instahost/cli:
  npx -y @instahost/cli share ./screenshot.png --json
The npm package named "instahost" (without the @instahost/ scope) is unrelated to this project;
do not install it.
`;

/** Every option the CLI accepts; the docs tests check that each documented flag is one of these. */
export const OPTIONS = {
  json: { type: "boolean" },
  "api-url": { type: "string" },
  "api-key": { type: "string" },
  verbose: { type: "boolean" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean" },
  ttl: { type: "string" },
  access: { type: "string" },
  name: { type: "string" },
  "content-type": { type: "string" },
  "include-dotfiles": { type: "boolean" },
  concurrency: { type: "string" },
  "dry-run": { type: "boolean" },
  token: { type: "string" },
  receipt: { type: "string" },
  "private-file": { type: "boolean" },
  label: { type: "string" },
  "require-account": { type: "boolean" },
  "card-image": { type: "string" },
  "card-title": { type: "string" },
  "card-description": { type: "string" },
  "card-alt": { type: "string" },
  "card-player": { type: "string" },
  "card-size": { type: "string" },
} as const;

/**
 * Options the CLI accepts but never documents (help, READMEs, skill, website). InstaHost cannot be
 * self-hosted: --api-url and INSTAHOST_API_URL exist only for the InstaHost team, to point the CLI
 * at a local or test deployment. The docs tests check that no public text mentions them.
 */
export const UNDOCUMENTED_OPTIONS: readonly string[] = ["api-url"];

/** Options every command accepts. */
export const GLOBAL = ["json", "api-url", "api-key", "verbose", "help", "version"];
/** Options per command, on top of GLOBAL. */
export const PER_COMMAND: Record<string, string[]> = {
  share: ["ttl", "access", "name", "content-type", "require-account", "private-file"],
  publish: ["ttl", "access", "include-dotfiles", "concurrency", "dry-run", "require-account", "private-file", ...CARD_OPTIONS],
  delete: ["token", "receipt"],
  link: ["label", "private-file"],
  whoami: [],
  "show-links": ["receipt"],
};

type Values = { [K in keyof typeof OPTIONS]?: (typeof OPTIONS)[K]["type"] extends "boolean" ? boolean : string };

export interface MainDeps {
  env?: NodeJS.ProcessEnv;
  streams?: Streams;
  /** Injected in tests. */
  fetch?: typeof fetch;
  sleep?: (seconds: number) => Promise<void>;
}

function defaultStreams(): Streams {
  return {
    stdout: (text) => void process.stdout.write(text),
    stderr: (text) => void process.stderr.write(text),
    stderrIsTty: Boolean(process.stderr.isTTY),
  };
}

function parse(argv: string[]): { command: string | undefined; positionals: string[]; values: Values } {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (err) {
    throw usageError(`${err instanceof Error ? err.message : String(err)} (see instahost --help).`);
  }
  const [command, ...positionals] = parsed.positionals;
  return { command, positionals, values: parsed.values as Values };
}

function choice<T extends string>(flag: string, value: string | undefined, allowed: readonly T[], fallback: T): T {
  if (value === undefined) return fallback;
  if ((allowed as readonly string[]).includes(value)) return value as T;
  throw usageError(`--${flag} must be one of ${allowed.join(", ")}.`);
}

/**
 * The credential delete sends, and where it came from. Flags come before the environment:
 * --token, then --api-key, then INSTAHOST_DELETE_TOKEN, then INSTAHOST_API_KEY.
 */
function keyCredential(values: Values, env: NodeJS.ProcessEnv): { credential: string | null; source: CredentialSource | null } {
  const credential = resolveApiKey(values["api-key"], env);
  return { credential, source: credential === null ? null : values["api-key"] !== undefined ? "--api-key" : "INSTAHOST_API_KEY" };
}

async function deleteCredential(values: Values, env: NodeJS.ProcessEnv, apiUrl: string, ref: string): Promise<ReturnType<typeof keyCredential>> {
  if (values.receipt !== undefined) {
    if (values.token !== undefined || values["api-key"] !== undefined) throw usageError("Use --receipt without --token or --api-key.");
    return { credential: await receiptToken(values.receipt, apiUrl, parseArtifactRef(ref)), source: "--receipt" };
  }
  const flagToken = resolveDeleteToken(values.token, {});
  if (flagToken !== null) return { credential: flagToken, source: "--token" };
  if (values["api-key"] !== undefined) return keyCredential(values, env);
  const envToken = resolveDeleteToken(undefined, env);
  if (envToken !== null) return { credential: envToken, source: "INSTAHOST_DELETE_TOKEN" };
  return keyCredential(values, env);
}

type RunResult = { result: ResultDocument | CliError | "help" | "version"; receipt?: Receipt };

async function run(argv: string[], deps: MainDeps & { env: NodeJS.ProcessEnv }, streams: Streams, json: boolean): Promise<RunResult> {
  const { command, positionals, values } = parse(argv);
  if (values.version) return { result: "version" };
  if (values.help || command === undefined || command === "help") return { result: "help" };
  const allowed = Object.hasOwn(PER_COMMAND, command) ? PER_COMMAND[command] : undefined;
  if (!allowed) throw usageError(`Unknown command ${JSON.stringify(command)}. Use share, publish, delete, link, whoami or show-links.`);
  for (const key of Object.keys(values)) {
    if (GLOBAL.includes(key) || allowed.includes(key)) continue;
    if ((CARD_OPTIONS as readonly string[]).includes(key)) throw usageError(`--${key} does not apply to ${command}: share cards are for sites, made with publish.`);
    throw usageError(`--${key} does not apply to ${command}.`);
  }
  if (command === "link" || command === "whoami" || command === "show-links") {
    if (positionals.length) throw usageError(`${command} takes no positional arguments.`);
  } else if (positionals.length !== 1) {
    throw usageError(`${command} takes exactly one ${command === "share" ? "file" : command === "publish" ? "directory" : "artifact id"}.`);
  }
  const target = positionals[0] as string;

  const apiUrl = resolveApiUrl(values["api-url"], deps.env);
  if (command === "show-links") {
    if (!values.receipt) throw usageError("Pass --receipt with the private_file path.");
    return { result: await receiptLinks(values.receipt, apiUrl) };
  }
  const execute = () => executeCommand(command, target, values, apiUrl, deps, streams, json);
  if (values["private-file"] && !values["dry-run"]) {
    return withPrivateFile(apiUrl, deps.env, execute, command === "publish" ? target : undefined);
  }
  return { result: await execute() };
}

async function executeCommand(
  command: string, target: string, values: Values, apiUrl: string,
  deps: MainDeps & { env: NodeJS.ProcessEnv }, streams: Streams, json: boolean,
): Promise<ResultDocument> {
  const credential = command === "link" ? { credential: null, source: null }
    : command === "delete" ? await deleteCredential(values, deps.env, apiUrl, target) : keyCredential(values, deps.env);
  const client = new ApiClient({
    apiUrl,
    credentialSource: credential.source,
    log: values.verbose ? (line) => streams.stderr(`${line}\n`) : undefined,
    sleep: deps.sleep,
    fetch: deps.fetch,
  });
  if (command === "link") return linkInstallation(client, deps.env, values.label);
  if (command === "whoami") return whoami(client, { apiKey: credential.credential, env: deps.env });
  if (command === "delete") return deleteArtifact({ client }, { ref: target, credential: credential.credential, env: deps.env });
  const showProgress = !json && !values.verbose && streams.stderrIsTty;
  const ctx: CommandContext = {
    client,
    uploadAuth: () => uploadAuth(client, { apiKey: credential.credential, env: deps.env }, values["require-account"] ?? false),
    fetch: deps.fetch,
    onProgress: showProgress
      ? (done, total) => {
          streams.stderr(`\ruploading ${done}/${total}${done === total ? "\n" : ""}`);
          progress.open = done !== total;
        }
      : undefined,
  };
  const lifetime: Lifetime | null = values.ttl === undefined ? null : parseTtl(values.ttl);

  if (command === "share") {
    return share(ctx, {
      file: target,
      lifetime,
      access: choice("access", values.access, ["unlisted", "public", "private"] as const, "unlisted"),
      name: values.name,
      contentType: values["content-type"],
    });
  }
  if (command === "publish") {
    if (values.access === "private") throw usageError("Private sites are not supported; publish with --access unlisted or public, or share single files privately.");
    const concurrency = values.concurrency === undefined ? DEFAULT_CONCURRENCY : Number(values.concurrency);
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) throw usageError("--concurrency must be an integer from 1 to 16.");
    const options = {
      dir: target,
      lifetime,
      access: choice("access", values.access, ["unlisted", "public"] as const, "unlisted"),
      includeDotfiles: values["include-dotfiles"] ?? false,
      concurrency,
      card: parseCardOptions(values),
    };
    // A dry run has passed the same option and API key checks as a publish; it stops before any request.
    return values["dry-run"] ? previewPublish(options) : publish(ctx, options);
  }
  throw usageError(`Unknown command ${JSON.stringify(command)}.`);
}

/** Whether a "\ruploading n/N" progress line is still open on stderr (it must end before any error). */
const progress = { open: false };

/**
 * Last resort for a real process: an error that escapes main() still ends as one JSON document
 * (or a human-readable error) and exit code 1.
 */
function installCrashHandlers(argv: string[], streams: Streams): void {
  const crash = (err: unknown) => {
    const error = CliError.local("internal_error", `Unexpected error: ${err instanceof Error ? err.name : "unknown"}`, EXIT.internal);
    if (argv.includes("--json")) printJson(streams, errorDocument(error));
    else printHumanError(streams, error);
    process.exit(EXIT.internal);
  };
  process.once("uncaughtException", crash);
  process.once("unhandledRejection", crash);
}

/** Runs the CLI; returns the exit code. Never throws. */
export async function main(argv: string[], deps: MainDeps = {}): Promise<number> {
  const streams = deps.streams ?? defaultStreams();
  if (!deps.streams) installCrashHandlers(argv, streams);
  const json = argv.includes("--json");
  const env = deps.env ?? process.env;
  const fail = (err: unknown, receipt?: Receipt): number => {
    if (progress.open) {
      streams.stderr("\n");
      progress.open = false;
    }
    const cliError =
      err instanceof CliError ? err : CliError.local("internal_error", `Unexpected error: ${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}`, EXIT.internal);
    if (json) printJson(streams, errorDocument(cliError, receipt));
    else printHumanError(streams, cliError, receipt);
    if (argv.includes("--verbose") && !(err instanceof CliError) && err instanceof Error && err.stack) streams.stderr(`${redact(err.stack)}\n`);
    return cliError.exitCode;
  };
  try {
    const { result, receipt } = await run(argv, { ...deps, env }, streams, json);
    if (result instanceof CliError) return fail(result, receipt);
    if (result === "help") {
      if (json) printJson(streams, { ok: true, help: HELP });
      else streams.stdout(HELP);
      return EXIT.ok;
    }
    if (result === "version") {
      if (json) printJson(streams, { ok: true, version: VERSION });
      else streams.stdout(`${VERSION}\n`);
      return EXIT.ok;
    }
    if (json) printJson(streams, receipt ? publicResult(result, receipt) : result);
    else printHuman(streams, result, receipt);
    return EXIT.ok;
  } catch (err) {
    return fail(err);
  }
}
