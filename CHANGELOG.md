# Changelog

Changes to `@instahost/cli` and its agent skill.

## Unreleased

- The agent skill uses `show-links --receipt <path>` to give private links directly to the publisher in a confirmed one-to-one conversation. In shared, logged or uncertain sessions it gives the receipt path only. Delete tokens stay in the receipt. When a delete token is issued, the skill tells agents to warn the publisher that the receipt may be its only copy.

## 0.7.0

- Added `--private-file` to `share`, `publish` and `link`. Private values go into a new owner-only receipt, including recovery details after a failed upload. Use `delete <id> --receipt <path>` to remove an upload without copying its delete token. Existing invocations keep their output.
- Added `show-links --receipt <path>` to retrieve access, claim and approval links or a comparison code from a successful receipt without displaying the delete token. Use it only in a private conversation or terminal.
- The agent skill adds a share card recipe for CLI 0.6.0 and later. It covers making the poster, checking the player, publishing with `--card-image` and `--card-title`, checking the card as X fetches it and giving the user `card_url`. It presents cards as a live preview of a site and keeps to X's card rules.

## 0.6.0

- Added share cards to `publish`. `--card-image <path> --card-title <text>` asks the service for a page at `<site URL>share` whose link previews show the poster and title, and which X can play in the card. `--card-description`, `--card-alt`, `--card-player` and `--card-size` are optional. Without `--card-size`, the CLI advertises the poster's pixel size, read from its PNG, JPEG, WebP or GIF header.
- The CLI checks a card with the service's own rules before uploading anything, and `publish --dry-run` shows the card it would request. JSON output adds `card_url` next to `url`, and human output adds a `Card` line. Publishes without card options send exactly the same request as before.
- A service without share cards refuses a card with `invalid_request`. The CLI's advice is to publish without the card options.

## 0.5.0

- Added `link` and `whoami`. Approve a named CLI installation once in the console to attach its future uploads to an account.
- Added `--require-account` to `share` and `publish`. The CLI checks the chosen credential before starting the upload. Explicit API keys take precedence.
- Linked uploads use the creating installation's approval for upload and deletion and omit the delete token. If that approval is revoked, the publisher can manage its artifacts in the console.
- Documented private handoffs for approval links and private file access URLs in the CLI reference and agent skill.

## 0.4.1

- Correct `--help`, the CLI advice, the documentation and the agent skill to show that self-serve account keys allow uploads lasting up to 90 days.

## 0.4.0

- After a successful anonymous `share` or `publish`, the CLI prints the service's one-time link on a separate `Claim (private)` line and includes it as `claim_url` in JSON. Open it privately, sign in and confirm in the same tab. Keyed uploads and older servers omit the link.
- The CLI uses the upload gateway when the service advertises it for the upload and every file fits. It can still upload with presigned URLs.
- The agent skill and CLI documentation describe private handoff and self-serve account keys for uploads lasting up to 30 days.

## 0.3.1

- When the CLI recognises the API's advice, `error.fix` now names the CLI's own options and environment variables (`--ttl`, `--api-key`, `INSTAHOST_API_KEY`, `--token`, `INSTAHOST_DELETE_TOKEN` and `--content-type`) instead of HTTP headers and body fields. It also states the value to use, such as the longest `--ttl` or the time a daily quota resets. For example, `share --ttl never` without an API key says to remove `--ttl never` or pass an API key with `--api-key` or `INSTAHOST_API_KEY`.
- Any other API `fix` is handled as in 0.3.0. So is advice whose value in `error.details` is missing or malformed. `code`, `message`, `details`, `docs` and exit codes are unchanged.
- Errors that mean the API could not read the CLI's request, such as `invalid_json`, now say to try the latest CLI and then report the error.

## 0.3.0

- Every CLI failure includes a suggested fix in JSON. API errors can link to the relevant documentation. The agent skill reads the fix and uses the artifact's delete token for cleanup after a failed publication.
- `share` and `publish` retry create with the same key to recover a lost response. If every create attempt times out, the CLI reports the failure after about two minutes. [Retrying a create](https://instahost.dev/docs/api/#retry-create)
- A rate-limited create can wait up to 60 seconds per retry, for up to three minutes of waiting across three retries. Use `--verbose` to see the waits. If the service still refuses the request, the fix points to `details.retry_after_seconds`.

## 0.2.0

- Added `publish --dry-run` to preview which files would be published or skipped, with byte counts and path warnings, without contacting InstaHost. Use `--json` to read the preview from a script or agent.
- The agent skill uses the dry run to review sites before publishing and links to `/v1/limits` instead of repeating service limits.
- CLI tags now get GitHub Releases with notes from this changelog after npm provenance is verified.

## 0.1.2

- Fixed the release workflow to publish the tested tarball by its local path. First npm release via trusted publishing with provenance.

## 0.1.1

- Tagged but not published to npm: the workflow treated the local tarball path as a GitHub repository. Use 0.1.2 instead.

## 0.1.0

- First npm release: `share`, `publish` and `delete`, with machine-readable JSON output and an agent skill in the repository.
