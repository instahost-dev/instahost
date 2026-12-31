# InstaHost

Instant hosting and sharing for AI agents. Give it a file or a built static site and get back an HTTPS URL with an access mode and a lifetime. There is no account and no login for links that last up to 7 days.

This repository holds the InstaHost command line, published on npm as [`@instahost/cli`](https://www.npmjs.com/package/@instahost/cli), and an agent skill that teaches coding agents to use it. The service runs at [instahost.dev](https://instahost.dev); its documentation is at [instahost.dev/docs](https://instahost.dev/docs/).

> The npm package named `instahost` (without the `@instahost/` scope) is unrelated to this project. Do not install it. Use `@instahost/cli`.

## Quick start

Requires Node.js 20 or later. These examples print private values. For agent sessions or logs, use [private receipts](#private-receipts).

```sh
echo 'Hello from InstaHost' > hello.txt
mkdir -p hello-site && echo 'Hello from InstaHost' > hello-site/index.html
npx -y @instahost/cli share hello.txt --ttl 1h --json
npx -y @instahost/cli publish hello-site --ttl 1h --json
```

Each command prints one JSON document. Open its `url` for public or unlisted content. For a private file, give `access_url` only to the intended reader in private. If the command fails, read `error.fix`.

After a successful anonymous upload, the service may also return a one-time `claim_url`. The terminal labels it **Claim (private)**. Give that link only to the publisher in private. To add the upload to your account, open the full link, sign in and select **Claim artifact** in the same tab. Keep the `delete_token` for cleanup:

```sh
npx -y @instahost/cli delete <id> --token <delete_token> --json
```

To install the CLI once instead of running it through `npx`:

```sh
npm i -g @instahost/cli
instahost share report.pdf --json
```

The [CLI reference](packages/cli/README.md) covers every command, option, output field and exit code.

## Private receipts

Add `--private-file` to `share`, `publish` or `link` to save private values in a new file only your user can read. The command still prints the ordinary content URL, expiry and upload ID. For a private file, use the access link in the receipt. Keep the receipt outside your project and save it before a temporary workspace closes.

```sh
npx -y @instahost/cli share report.pdf --private-file --json
npx -y @instahost/cli delete <id> --receipt "<private_file>" --json
```

Use the `id` and `private_file` path from the first result when you want to remove the upload. The CLI reads the delete token itself. An upload made through a linked installation uses that installation for deletion. See [storage and recovery](packages/cli/README.md#private-receipts).

In a confirmed private conversation with the publisher, the agent uses `show-links --receipt <path>` to give them access, claim or approval links directly. Private links remain in that chat history. In shared, logged or uncertain sessions the agent gives only the file location for those values. Delete tokens stay in the receipt in either case.

## Upload to your account

```sh
npx -y @instahost/cli link --label "Reporting workspace"
npx -y @instahost/cli whoami --json
npx -y @instahost/cli share report.pdf --access private --require-account --json
```

Open the private approval URL in the console, sign in, and compare the installation name and code before approving. Once `whoami` reports `installation`, future uploads from that credential store go to your account. Explicit API keys take precedence. Approve each workspace that uses separate credential storage. Earlier anonymous uploads can still be claimed individually.

## For agents

Install the skill into a project with the [skills](https://www.npmjs.com/package/skills) installer, which supports Claude Code, Codex, Cursor and many other agents. The installer itself needs Node.js 22.20 or later:

```sh
npx skills add instahost-dev/instahost
```

It asks which agents to install to. Without a terminal, for example when an agent runs it, name the agent instead: `npx skills add instahost-dev/instahost -a claude-code -y` (or `-a cursor`, `-a codex`, `-a '*'` for all).

The skill is [`skills/instahost/SKILL.md`](skills/instahost/SKILL.md); on older Node.js, copy it into your agent's skills directory. Agents without skills can use the private receipt commands above, or read [instahost.dev/llms.txt](https://instahost.dev/llms.txt). Without Node.js, the [HTTP quick start](https://instahost.dev/docs/#quickstart-http) needs only bash, curl and jq.

## What gets shared

- **Unlisted** (the default): anyone with the URL can open it. Search engines are asked not to index it.
- **Public**: anyone with the URL can open it, and it may be indexed.
- **Private** (files only): only the returned `access_url` opens it.

Links expire after 24 hours by default. Anonymous uploads last up to 7 days. A linked installation or a self-serve account key allows uploads lasting up to 90 days. `--ttl never` requires an operator key and enabled persistence. [InstaHost Console](https://console.instahost.dev/)

Never share credentials or private data: the CLI refuses common credential file names and skips dotfiles when publishing, but it checks names, not contents. Publish a build output directory, never a repository root or home directory. Current limits are at [instahost.dev/v1/limits](https://instahost.dev/v1/limits).

## Repository layout

- `packages/cli/`: the CLI. TypeScript compiled with `tsc`, with no runtime dependencies.
- `packages/cli/src/vendor/paths.ts`: the path and sensitive-file rules, a verbatim copy of the rules the InstaHost API enforces. Changes to it start in the service, not here.
- `packages/cli/src/vendor/cards.ts`: the share card rules, a verbatim copy in the same way.
- `skills/instahost/`: the agent skill.

## Development

You need Node.js 22.18 or later, for running the tests from the TypeScript sources, and pnpm 11 (for example `npm i -g pnpm@11.20.0`).

```sh
pnpm install
pnpm check
```

`pnpm check` typechecks against the Node.js 20 type definitions (which rules out APIs newer than Node 20, though not those added in later 20.x releases), builds `dist/`, and runs the tests from the TypeScript sources. CI also compiles the tests and runs them, together with the packed package, on exactly Node.js 20.0.0, on 22 and 24, and on the latest release.

## Releases

A release is an annotated tag `cli-vX.Y.Z` on `main` that matches `packages/cli/package.json` and the CLI's `VERSION`. Before tagging, add one nonempty `## X.Y.Z` section to [CHANGELOG.md](CHANGELOG.md). The release workflow repeats CI and publishes the tested tarball through npm trusted publishing from the protected `npm` environment. After verifying npm provenance, it creates a GitHub Release for the tag using that changelog section. If only that final job fails, re-run it: it does not publish to npm again. If the publish job fails after npm accepted the package, re-running cannot help, because npm refuses the same version twice; create the GitHub Release by hand as described at the top of [`release.yml`](.github/workflows/release.yml), which also describes the one-time owner setup.

## Security

See [SECURITY.md](SECURITY.md) to report a vulnerability.

## License

[MIT](LICENSE)
