---
name: instahost
description: Share a local file or publish a built static site with the InstaHost CLI (npx -y @instahost/cli). Use when the user asks for an HTTPS link to a file or site, wants a site link that previews with a poster or plays a live demo in an X post, wants to link a CLI installation for future account uploads, or asks to remove an InstaHost link.
---

# InstaHost

InstaHost turns a local file or a built static site into an HTTPS URL. No account or login is needed for temporary links. The CLI needs Node.js 20 or later and runs with `npx`.

The npm package named `instahost` (without the `@instahost/` scope) is unrelated to this project. Always run `@instahost/cli`.

## When to use

- The user wants a link to a file they have or you produced: a report, screenshot, PDF, JSON, audio or video.
- The user wants a built static site online: a directory with `index.html` at its root.
- The user wants a site's link to show a poster and title in link previews, or to play a live demo of the site inside an X post (a share card).
- The user wants to remove a link you created earlier.

Do not use it for secrets or private data unless the user explicitly asks for that file to be shared (see Cautions).

## Save a private receipt

Use `--private-file --json` every time you share, publish or request approval. The CLI writes private values to an owner-only receipt. It prints the absolute path in `private_file` and the names of the saved fields in `private_fields`. Use a private POSIX configuration directory outside the project and any upload. If the CLI rejects the option, stop and ask the user to update the CLI. Never retry without it.

Never read the whole receipt into the conversation, attach it, or print a delete token or standalone access token. Use the receipt path for deletion. Never upload again just to recover a link.

In CI, use a short lifetime or delete the upload before the job ends. A user can also open the complete `claim_url` privately before expiry, sign in and select **Claim artifact** in the same tab. Leave that step to them.

## Hand over private links

If `private_fields` includes `delete_token`, give this warning in your first reply, whether the session is private or shared.

> This receipt may be the only copy of the delete token. Save it securely before the workspace closes.

**Shared, logged, CI or uncertain session, or the user asks to keep links out of chat.** Give the user only the receipt path and a description of the private fields. Keep private links and codes out of replies, tool output and logs. Skip `show-links`. If the user cannot open the file, help them move to a confirmed private channel. A request for a private upload alone does not establish who can read the chat.

**Confirmed private one-to-one chat with the publisher.** If only the publisher can see the conversation and tool output, give the relevant links immediately in your first reply after success. No extra request is needed. When the result lists a private link in `private_fields`, use the exact `private_file` path to get just the links and any comparison code.

```sh
npx -y @instahost/cli show-links --receipt "<private_file>" --json
```

- For a private file, give the full `links.access_url` and expiry. Anyone with the link can open the file. The ordinary `url` will not open it.
- If present, give `links.claim_url` separately to the publisher to manage the upload. Keep its entire fragment. Do not forward it to a file recipient.
- For installation approval, give `links.approval_url`, `links.comparison_code` and the expiry together. Leave approval to the publisher.

These links remain in private chat history. If the command fails, give the receipt path instead. Never paste a private link into another destination.

## Share a file

```sh
npx -y @instahost/cli share report.pdf --private-file --json
```

## Publish a site

The directory must have `index.html` at its root. Assets must use relative URLs (for Vite, set `base: "./"`).

Publish only a build output directory such as `dist/`, `build/` or `out/`: never a repository root or a home directory. Preview it first:

```sh
npx -y @instahost/cli publish ./dist --dry-run --json
```

Check that every path in `files` is meant to be reachable by anyone who has the link, and review `skipped` and `warnings`. The preview is local: it makes no InstaHost API requests and cannot confirm server limits. Use the same directory and options for the real publish. If the preview fails, fix the problem before publishing.

```sh
npx -y @instahost/cli publish ./dist --private-file --json
```

## Add a share card

A card is a page at `<site URL>share` that gives link previews a poster, title and description, and lets X play the site from a post. Use one when the user wants the link to preview with a poster or to play on X, for example a live demo of something you built. Present the card as a preview of the site, not as a way to distribute an app or game. Follow [X's card rules](https://docs.x.com/developer-terms/policy): no third-party sponsored content without X's approval, and no monetary incentives, including virtual currency, in or from the card.

1. Make the poster: the CLI does not capture it. Screenshot the rendered page, for example with a headless browser, and save it in the published directory as a PNG, JPEG, WebP or GIF file of at most 5 MiB. For X, keep it under 5,000,000 bytes and at least 68,600 pixels in total (for example 1200×630), with the player's aspect ratio.
2. Check the player. The card plays the site root, or the page named by `--card-player <path>`. That page should fill its frame, work both on its own and inside a frame on another site, and give anything that moves or makes sound a visible pause control. Add `--card-size <W>x<H>` when the player's size differs from the poster's pixel size.
3. Preview, check `card` in the result, then publish with the same options. The card stops working when the site expires (after 24 hours without `--ttl`), so choose a lifetime for how long the post should play:

```sh
npx -y @instahost/cli publish ./dist --card-image poster.png --card-title "Orbit demo" --card-description "A live WebGL scene. Press play to watch it turn." --card-alt "A blue cube on a dark background" --dry-run --json
npx -y @instahost/cli publish ./dist --card-image poster.png --card-title "Orbit demo" --card-description "A live WebGL scene. Press play to watch it turn." --card-alt "A blue cube on a dark background" --private-file --json
```

4. Check the card page: `curl -s -A "Twitterbot/1.0" "<card_url>"` should return the page with `<meta name="twitter:card" content="player"` and the poster's absolute URL.
5. Give the user `card_url`, not `url`, and the expiry. The card has the site's lifetime, access and delete token, and is deleted with the site.

`--card-title` takes 1 to 70 characters, `--card-description` 1 to 200 and `--card-alt` 1 to 420, on one line. Cards work on public and unlisted sites. A site with a card cannot hold a file at `share` or under `share/`. X can cache a card for about a week, so publish a corrected card as a new site. On desktop X the card shows the poster and plays in the post after a click. In the iPhone X app the poster appears once the post is opened, and tapping play opens it in X's popup; the timeline may show only the link. Other clients are untested.

## Upload to the publisher's account

Use `--require-account` when the publisher wants the upload in their account. Check the selected credential first.

```sh
npx -y @instahost/cli whoami --json
```

If `kind` is `operator_key`, use an account API key or omit `--api-key` and unset `INSTAHOST_API_KEY` for the commands that should use the installation. Run `whoami` again with that credential selection. An explicit key continues to take precedence after approval. If `kind` is `anonymous` or `unlinked` and there is no pending approval to finish, start a link.

```sh
npx -y @instahost/cli link --label "Reporting workspace" --private-file --json
```

Follow [Hand over private links](#hand-over-private-links) for the approval link and code. Ask the publisher to sign in to the console, compare the name and code, and approve before `expires_at`. The approval link lasts ten minutes. Once they approve, check `whoami` again and proceed when `kind` is `installation` or `account_key`. Each separate credential store needs its own approval. Start a fresh link if it expires or the installation is revoked and the user wants to link it again.

```sh
npx -y @instahost/cli share report.pdf --access private --require-account --private-file --json
```

## Read the result

Always pass `--json`: the CLI then prints exactly one JSON document on stdout, whatever happens. Parse it instead of reading the human output. npm may add its own notices on stderr; they are not errors. If stdout is not one JSON document, the CLI did not run (npx could not fetch or start it, for example offline): report the npm error from stderr instead.

The following fields describe a successful share or publish. The initial command saves private values in the receipt. When there are none, the CLI omits the receipt path and field list.

| Field | Meaning |
|---|---|
| `ok` | `true` |
| `id` | The artifact id (26 characters). |
| `type` | `file` or `site`. |
| `access` | `unlisted`, `public` or `private`. |
| `url` | The content URL for public or unlisted artifacts. For private files use `access_url`. |
| `expires_at` | When the link stops working (ISO 8601), or `null` for a persistent artifact. |
| `delete_token` | Saved for deletion. Linked uploads omit it. |
| `access_token`, `access_url` | Set for private files only; `access_url` opens the file. Otherwise `null`. |
| `claim_url` | Optional one-time link for the publisher to add an anonymous upload to their account. Keyed uploads and older servers omit it. |
| `file_count`, `total_bytes` | What was uploaded. |
| `skipped` | Files `publish` left out, as `{path, reason}`. |
| `warnings` | Problems worth telling the user about, as `{code, message, paths}`. |

Failure: `{"ok": false, "error": {"code": "...", "message": "...", "fix": "...", "docs": "...", "exit_code": 4}}`.

### Handle a failure

Check `error.fix` and `error.details`. If `error.details.artifact` is present, an upload may exist. Use its `id` and the receipt for cleanup as described below. For a linked upload, use the creating installation or the console. If saving the receipt failed, check the upload status before retrying. Never repeat an upload just to retrieve a link.

## Lifetimes and access

- `--ttl` takes a number with `s`, `m`, `h` or `d` (for example `30m` or `2h`), or plain seconds. Anonymous uploads last up to 7 days. Linked installations and self-serve account keys allow up to 90 days. `--ttl never` requires an operator key and enabled persistence.
- `--access unlisted` (the default): anyone with the URL can open it; search engines are asked not to index it.
- `--access public`: anyone with the URL can open it, and search engines may index it.
- `--access private` (share only): the file opens only through `access_url`. Sites cannot be private.

Pick the shortest lifetime that fits the task, for example:

```sh
npx -y @instahost/cli share chart.png --ttl 1h --private-file --json
npx -y @instahost/cli share data.json --access private --ttl 30m --private-file --json
```

## Delete

For a linked upload, use the artifact id from the installation and approval that created it. Omit explicit API keys and delete tokens so the CLI uses the installation. If the approval is inactive, the publisher can delete it in the console.

```sh
npx -y @instahost/cli delete <id> --json
```

When `private_fields` includes `delete_token`, use the upload ID and the exact `private_file` path. The CLI reads the token itself. Keep the receipt until deletion succeeds.

```sh
npx -y @instahost/cli delete <id> --receipt "<private_file>" --json
```

If the user has only a copied token, ask them to run the delete command privately in their terminal. Do not ask them to paste it into chat.

## Exit codes

| Exit | Meaning |
|---|---|
| 0 | Success. |
| 1 | Internal error in the CLI. |
| 2 | Usage error or unsupported Node.js version. |
| 3 | Local input refused. |
| 4 | Authentication or authorization, including HTTP 401 or 403 and a missing or unusable account credential. |
| 5 | Request rejected by the server. |
| 6 | Rate limited or over quota (HTTP 429). |
| 7 | Network or server failure. |
| 8 | Publication failed after create. |
| 9 | Not found (HTTP 404). |

## Cautions

- Anyone who has an unlisted or public content URL can open it.
- Never upload credentials, keys, `.env` files or other private data unless the user explicitly asked for that file to be shared. The CLI refuses common credential names and skips dotfiles when publishing, but it checks names only, not contents.
- Give the user the content URL and expiry for public and unlisted uploads. For private files, follow [Hand over private links](#hand-over-private-links). Keep receipts and private links out of uploaded files, issues, posts and logs.
- Check https://instahost.dev/v1/limits for current lifetimes, file and site size limits, file counts and quotas.
- Users can create an account key in the console and supply it through `INSTAHOST_API_KEY`. Use a key only if the user provides it. [InstaHost Console](https://console.instahost.dev/)

Docs: https://instahost.dev/docs/
