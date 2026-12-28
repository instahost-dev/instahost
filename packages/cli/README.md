# @instahost/cli

Instant hosting and sharing for AI agents. `share` a file or `publish` a built static site and get back an HTTPS URL with an access mode and a lifetime. No account and no login are needed for links that last up to 7 days. The service runs at [instahost.dev](https://instahost.dev).

> The npm package named `instahost` (without the `@instahost/` scope) is unrelated to this project. Do not install it. Use `@instahost/cli`.

Requires Node.js 20 or later. The package has no runtime dependencies.

## Quick start

These examples print private values. For agent sessions or logs, use [private receipts](#private-receipts).

```sh
echo 'Hello from InstaHost' > hello.txt
mkdir -p hello-site && echo 'Hello from InstaHost' > hello-site/index.html
npx -y @instahost/cli share hello.txt --ttl 1h --json
npx -y @instahost/cli publish hello-site --ttl 1h --json
```

Or install it once:

```sh
npm i -g @instahost/cli
instahost publish ./dist --json
```

## Commands

```text
instahost share <file>    [--ttl 24h] [--access unlisted|public|private] [--name <filename>] [--content-type <type>] [--require-account] [--private-file]
instahost publish <dir>   [--ttl 24h] [--access unlisted|public] [--include-dotfiles] [--concurrency 6] [--dry-run] [--require-account] [--private-file] [--card-image <path> --card-title <text> [--card-description <text>] [--card-alt <text>] [--card-player <path>] [--card-size <W>x<H>]]
instahost delete <id|url> [--token <ihd_...>] [--receipt <path>]
instahost link            [--label <name>] [--private-file]
instahost whoami
instahost show-links      --receipt <path>
```

```sh
npx -y @instahost/cli share ./report.pdf --json
npx -y @instahost/cli share ./data.json --access private --ttl 1h --json
npx -y @instahost/cli publish ./dist --ttl 7d --json
npx -y @instahost/cli delete <id or URL> --token <delete_token> --json
```

A site is a directory with `index.html` at its root. Its pages must use relative URLs (for Vite, set `base: "./"`).

## Options

| Option | Commands | Meaning |
|---|---|---|
| `--json` | all | Print exactly one JSON document on stdout for every outcome, and nothing on stderr unless `--verbose`. |
| `--api-key <key>` | all | Use this key (`ihk_...`) or set `INSTAHOST_API_KEY`. `link` always signs with the installation key. Create a self-serve account key for uploads lasting up to 90 days. [InstaHost Console](https://console.instahost.dev/) |
| `--verbose` | all | Diagnostics on stderr, with tokens and URL signatures masked. |
| `--help`, `-h` | all | Usage. With `--json`: `{"ok": true, "help": "..."}`. |
| `--version` | all | The CLI version. With `--json`: `{"ok": true, "version": "..."}`. |
| `--ttl <lifetime>` | share, publish | A duration such as `30m`, `24h`, `7d` or a number of seconds. Defaults to 24 hours. Anonymous uploads can last up to 7 days. Linked installations and account keys allow up to 90 days. `never` requires an operator key and enabled persistence. |
| `--access <mode>` | share, publish | `unlisted` (default), `public`, or `private` (share only). |
| `--name <filename>` | share | The name to share the file under (no `/`); the default is the file's own name. |
| `--content-type <type>` | share | Declare the media type instead of deriving it from the extension. |
| `--include-dotfiles` | publish | Also publish dot-prefixed files and directories. Credentials, VCS data and OS metadata stay excluded. |
| `--concurrency <n>` | publish | Parallel uploads, 1 to 16 (default 6). |
| `--dry-run` | publish | Show which files would be published and which skipped, without contacting InstaHost. |
| `--require-account` | share, publish | Require an approved installation or an account API key before uploading. |
| `--card-image <path>` | publish | The poster of a [share card](#share-cards): a published PNG, JPEG, WebP or GIF file of at most 5 MiB. Needs `--card-title`. |
| `--card-title <text>` | publish | The share card's title, 1 to 70 characters. Needs `--card-image`. |
| `--card-description <text>` | publish | The share card's description, 1 to 200 characters. |
| `--card-alt <text>` | publish | The poster's alt text, 1 to 420 characters. |
| `--card-player <path>` | publish | The published HTML page the card plays. Defaults to the site root. |
| `--card-size <W>x<H>` | publish | The player size the card advertises, each side 1 to 4096 pixels. Defaults to the poster's pixel size. |
| `--private-file` | share, publish, link | Save private values in an owner-only JSON receipt and print the file location. |
| `--receipt <path>` | delete, show-links | Read the private receipt for deletion or for a private link handoff. |
| `--token <ihd_...>` | delete | The artifact's delete token. |
| `--label <name>` | link | The installation name shown in the console. Defaults to the hostname. |

An option given to a command it does not belong to is a usage error. `delete` takes an artifact id or any of its URLs. Without `--receipt`, it uses the first available credential in this order: `--token`, `--api-key`, `INSTAHOST_DELETE_TOKEN`, `INSTAHOST_API_KEY`, then the installation's active approval. Use the environment to keep a token out of the process list.

## Private receipts

```sh
npx -y @instahost/cli share ./report.pdf --access private --private-file --json
```

With `--private-file`, the CLI saves the full result when it has private values. It prints `private_file` (the absolute path) and `private_fields` (the names of the values in the receipt). The printed JSON omits the delete token, access token, private access URL, claim URL, approval URL and comparison code. The same values stay out of human output. A private file needs the full `access_url` to open. Anyone with an ordinary public or unlisted `url` can still open it.

The receipt holds the usual JSON result plus `receipt_origin`, which identifies the service that issued it. A failure after creation can also produce a receipt. Use the ID in `error.details.artifact.id` in that case. A preview, an already linked installation or a result without private values leaves no receipt. Without `--private-file`, output is unchanged.

In a private terminal or confirmed one-to-one conversation with the publisher, retrieve the links from a successful receipt without printing the delete token.

```sh
npx -y @instahost/cli show-links --receipt "<private_file>" --json
```

This command reads the receipt locally. The `links` object contains the available `access_url`, `claim_url`, or `approval_url` and `comparison_code`. It can be empty. A private access URL contains the credential needed to open the file. Only the publisher should receive a claim or approval link. The CLI cannot determine who sees its output. In shared, logged, CI or uncertain sessions, give the receipt location and skip this command. It does not check whether a link is still active.

To remove an upload when `private_fields` includes `delete_token`, substitute the ID and the exact receipt path in this command.

```sh
npx -y @instahost/cli delete <id> --receipt "<private_file>" --json
```

The CLI checks the service, artifact ID and file permissions before sending the delete request. For deletion, the receipt takes precedence over environment credentials and cannot be combined with `--token` or `--api-key`. A linked installation uses its approval to delete without `--receipt`.

The CLI creates a fresh `receipt-*.key` file (mode `0600`) in `$XDG_CONFIG_HOME/instahost` or `~/.config/instahost` (mode `0700`). Use a private POSIX filesystem outside your project. The CLI stops before requesting an upload or approval if it cannot create a private file. Other processes under your user account can read it. If a write fails later, check the operation before retrying. It may already have succeeded.

Keep the file until you have finished with the upload or approval. It may be your only copy of the delete token. Save it securely before a cloud workspace closes or a CI job ends. Deleting an upload leaves the receipt on disk. Remove the receipt yourself when you no longer need it.

## Link an installation

```sh
npx -y @instahost/cli link --label "Reporting workspace" --json
npx -y @instahost/cli whoami --json
npx -y @instahost/cli share ./report.pdf --access private --require-account --json
```

Without `--private-file`, `link` returns `approval_url`, `comparison_code`, and `expires_at` when approval is needed. It saves a new installation key after receiving a valid approval link. Open the full URL privately, sign in, and confirm that the installation name and eight-character code match. The link expires after ten minutes. If the installation already has an active approval, `link --json` returns `ok: true`, `kind: "installation"`, and `grant_id`. Run `link` again if the approval link expired or the installation was revoked.

`whoami --json` returns `ok` and a `kind` of `anonymous`, `unlinked`, `installation`, `account_key`, or `operator_key`. An approved installation also returns `grant_id`. Once approved, `share` and `publish` use the installation for future uploads. An explicit API key takes precedence. An installation without active approval stops the upload and tells you how to recover.

The key is stored on a POSIX filesystem under `$XDG_CONFIG_HOME/instahost` when `XDG_CONFIG_HOME` is absolute, or `~/.config/instahost` by default. The directory has mode `0700` and the key has mode `0600`. Workspaces using the same credential store share an installation. A workspace with its own store needs its own approval.

To return to anonymous uploads, move that installation's `installation-*.key` file out of the directory above. For an individual command, you can point `XDG_CONFIG_HOME` to an empty absolute directory. In either case, omit `--api-key` and `--require-account` and unset `INSTAHOST_API_KEY`.

You can list and revoke installations in the console. A new approval covers future uploads. Use the console to manage artifacts from an earlier approval after revoking it. To add an earlier anonymous upload to the account, use the artifact's own claim link. [InstaHost Console](https://console.instahost.dev/)

## Access and lifetimes

| Access | Who can open it |
|---|---|
| `unlisted` (default) | Anyone with the URL. Sent with `X-Robots-Tag: noindex, nofollow`. |
| `public` | Anyone with the URL; it may be indexed. |
| `private` | Files only: only with the access token, through `access_url`. |

`expires_at` is fixed at create and counted from creation. Expiry and deletion take effect on the next request. Current limits are at [instahost.dev/v1/limits](https://instahost.dev/v1/limits).

## What share and publish refuse or skip

- `share` refuses symbolic links, directories, names that look like credentials, and any file whose real path goes through a credential or VCS directory (`.ssh`, `.git`, `.aws`, ...).
- `publish` refuses a directory inside such a directory, and one without a root `index.html`. It never follows symbolic links, and it skips credential and VCS names, OS metadata (`.DS_Store`, `Thumbs.db`, `desktop.ini`, `._*`, `__MACOSX/`) and dot-prefixed paths except `.well-known` (unless `--include-dotfiles`). Each skipped path is listed under `skipped` with its reason.
- Both refuse a file that changes between hashing and upload.

Detection is by name only: the CLI does not read file contents to find secrets. Publish a build output directory (`dist/`, `build/`, `out/`), never a repository root or home directory.

## Preview a publish

```sh
npx -y @instahost/cli publish ./dist --dry-run --json
```

The preview checks the options, the API key's format, the files and any share card, including `--include-dotfiles` if set. It runs locally. Account approval, server limits and quotas are checked during the upload. Without `--json`, it prints included paths and sizes to stdout, and skips and warnings to stderr. With `--json`, it prints one document.

```json
{"ok": true, "dry_run": true, "type": "site", "files": [{"path": "index.html", "size": 42}],
 "file_count": 1, "total_bytes": 42, "skipped": [{"path": ".env", "reason": "sensitive"}], "warnings": []}
```

Paths are relative to the site root and sizes are in bytes. Warnings can flag root-absolute URLs that may break if the published site is served under a path. With [share card](#share-cards) options, the preview also shows the `card` it would request. Local failures use the usual error document and exit code.

## Share cards

```sh
npx -y @instahost/cli publish ./dist --card-image poster.png --card-title "A cube, in motion" --json
```

`--card-image` and `--card-title` ask the service for a share card: a page at `<site URL>share` with Open Graph and X player card tags, generated from the card's fields. Link previews can show its poster, title and description, and X can play the site in the card. Post `card_url` rather than `url` to show the card. The card has the site's lifetime, access and delete token, and is deleted with the site.

- `--card-image` names the poster: a `.png`, `.jpg`, `.jpeg`, `.webp` or `.gif` file of at most 5 MiB. The CLI does not make it, so capture it before publishing.
- `--card-player` names the HTML page the card plays. It defaults to the site root. The page should work on its own and inside a frame.
- `--card-size <W>x<H>` is the player size the card advertises, each side from 1 to 4096 pixels. Without it, the CLI reads the poster's pixel size from its PNG, JPEG, WebP or GIF header.
- `--card-title` (1 to 70 characters), `--card-description` (1 to 200) and `--card-alt` (the poster's alt text, 1 to 420) take text without control, line-break or invisible characters.
- `--card-image` and `--card-player` name published files, by their path inside the directory (`poster.png`) or from the current directory (`dist/poster.png`). Skipped files, such as dotfiles, cannot be used.
- A site with a card cannot hold a file at `share` or under `share/`.

The CLI checks the card with the service's own rules before uploading anything. A card option without both `--card-image` and `--card-title`, or a malformed `--card-size`, is a usage error (exit 2). A card that breaks a rule, names no published file or has a poster size the CLI cannot read is refused with exit 3, and `error.details` names the card field, option or file. With `--dry-run`, the preview shows the card it would request, with its text in Unicode NFC:

```json
{"ok": true, "dry_run": true, "type": "site", "files": [{"path": "index.html", "size": 42}, {"path": "poster.png", "size": 48211}],
 "file_count": 2, "total_bytes": 48253,
 "card": {"title": "A cube, in motion", "image": "poster.png", "width": 640, "height": 480},
 "skipped": [], "warnings": []}
```

A published site with a card adds `card_url` next to `url` in JSON, and a `Card` line in human output:

```json
{"ok": true, "id": "...", "type": "site", "access": "unlisted", "url": "https://<id>.instahost.cloud/",
 "card_url": "https://<id>.instahost.cloud/share",
 "expires_at": "2026-11-29T10:00:00Z", "delete_token": "ihd_...", "access_token": null, "access_url": null,
 "claim_url": "https://console.instahost.dev/claim/<id>#<one-time-token>",
 "file_count": 2, "total_bytes": 48253, "skipped": [], "warnings": []}
```

A service without share cards refuses the request with `invalid_request` and `error.details.field` set to `card` (exit 5). Publish without the card options there.

## Output

The examples below show the default output. With [private receipts](#private-receipts), the CLI puts private values in the receipt and prints its path, including for recovery after a failed upload.

Without `--json`, stdout shows the content URL, any share card link, any private access or claim link, the expiry and the delete command. Skipped files, warnings and errors go to stderr. An anonymous `share` or `publish` with `--json` can return the following document.

```json
{"ok": true, "id": "...", "type": "site", "access": "unlisted", "url": "https://<id>.instahost.cloud/",
 "expires_at": "2026-11-29T10:00:00Z", "delete_token": "ihd_...", "access_token": null, "access_url": null,
 "claim_url": "https://console.instahost.dev/claim/<id>#<one-time-token>",
 "file_count": 12, "total_bytes": 482113,
 "skipped": [{"path": ".git/", "reason": "sensitive"}],
 "warnings": []}
```

`access_url` contains the credential that opens a private file. Give it to the intended recipient through a private channel and keep it out of shared logs and public posts. `claim_url` lets the publisher add an anonymous upload to their account. It appears as **Claim (private)** in the terminal. Give the full claim link only to the publisher through a private channel. Open it before the upload expires, sign in and select **Claim artifact** in the same browser tab.

Linked uploads omit `delete_token` and `claim_url`. To delete a linked upload, run the following from the installation with the approval that created it, or delete it in the console.

```sh
npx -y @instahost/cli delete <id or URL> --json
```

`delete` prints `{"ok": true, "id": "...", "status": "deleted", "deleted_at": "..."}`. Every failure prints one document:

```json
{"ok": false, "error": {"code": "persistent_requires_api_key", "message": "Persistent artifacts need an API key.",
 "fix": "Remove `--ttl never` to use the default lifetime, or pass an operator key with `--api-key` or `INSTAHOST_API_KEY`.",
 "docs": "https://instahost.dev/docs/api/#error-persistent_requires_api_key", "exit_code": 4}}
```

`error.fix` says what to do next. When the CLI recognises the API's advice, it rewrites it in CLI terms. It names the CLI's own options and environment variables and states values such as the longest `--ttl` or a quota reset time. For a request the API could not read, it says to try the latest CLI. Most other API advice is passed through as the API wrote it and can name HTTP fields. Values it refers to, such as paths, appear in `error.details` when available. API errors can also include an `error.docs` link to the relevant entry. Human output shows the fix and docs link when available. [API error reference](https://instahost.dev/docs/api/#errors)

When a failure happens after the artifact was created, `error.details.artifact` identifies it. For a linked upload it holds `{id, url}`. Run `delete` with the id from the installation and approval that created it, or use the console if that approval is inactive. For other uploads, `--private-file` saves the recovery fields in the receipt. Use `delete <id> --receipt "<private_file>"` for cleanup. Without this option the details include `delete_token` and `access_url`. Keep that recovery output private.

## Exit codes

| Exit | Meaning |
|---|---|
| 0 | Success. |
| 1 | Internal error in the CLI (`internal_error`, `cli_load_failed`). |
| 2 | Usage: unknown command or option, bad value, missing credential, unsupported Node.js version. |
| 3 | Local input or storage error. Before any request, the CLI can refuse a missing or unsupported file, a symbolic link, a credential-like name, an invalid or duplicate path, a directory without `index.html`, an empty directory, over 10,000 files, an invalid share card or an unusable receipt. After creation, a file can change or become unreadable (see `error.details.artifact`), or saving the receipt can fail. |
| 4 | Authentication or authorization. Includes HTTP 401 or 403, missing account approval and unusable installation credentials. |
| 5 | Rejected by the server: 400, 413, 415, 422 and other 4xx not listed here. |
| 6 | Rate limited or over quota: HTTP 429. `error.details.retry_after_seconds` carries `Retry-After`. |
| 7 | Network or server failure: 5xx, connection errors, storage refusing an upload after retries, a malformed answer, or an unsafe URL from the server. |
| 8 | Publication failed during the uploads or `complete`: 409, 410 or 422. |
| 9 | Not found: HTTP 404. |

## Retries and safety

- Each upload is retried up to 3 times (after 1, 2 and 4 s) on network errors, 429 and 5xx. A URL close to expiry is refreshed before use, and a 403 gets a fresh URL once per file.
- API calls retry up to 3 times on network errors, 502, 503 and 504, and on 429 `rate_limited` after `Retry-After` (up to 60 s).
- `share` and `publish` send the same key and body on every attempt to create an artifact. A retry within the replay window can recover the original response. Create also retries on 500 and can retry a quota refusal after a network error or 5xx. When every request times out, a create can take about two minutes to report failure. [Retrying a create](https://instahost.dev/docs/api/#retry-create)
- Credentials are sent only to the API origin. Upload URLs must be `https`, and the API's own follow-up URLs must be on its origin. Redirects are refused.
- Linked API requests use a fresh signature on every attempt. Storage uploads use their own upload instructions.

## Programmatic use

The package's JavaScript exports exist for InstaHost's own tests. They are not a supported SDK and may change in any release. Run the `instahost` bin instead.

## License

MIT. Source: [github.com/instahost-dev/instahost](https://github.com/instahost-dev/instahost).
