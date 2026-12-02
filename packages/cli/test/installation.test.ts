import assert from "node:assert/strict";
import { chmod, mkdir, readFile, readdir, realpath, rename, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { ApiClient } from "../src/api-client.ts";
import { RECOGNISED_API_FIXES } from "../src/guidance.ts";
import { loadInstallation } from "../src/installation.ts";
import { type FakeOptions, startFake } from "./fake-server.ts";
import { fileTempDir, run, tempDir, writeTree } from "./helpers.ts";

const ACCOUNT = `ihk_${"a".repeat(12)}_${"A".repeat(43)}`;
const OPERATOR = `ihk_${"b".repeat(12)}_${"B".repeat(43)}`;
const TEMP = await realpath(await fileTempDir());
const PDF = Buffer.from("%PDF-1.7\nInstaHost test\n", "utf8");
await writeTree(TEMP, { "report.pdf": PDF, "site/index.html": "<h1>test</h1>", "site/app.js": "console.log('test')\n" });

async function setup(options?: FakeOptions) {
  const dir = await tempDir();
  const config = join(await realpath(dir.dir), "config");
  const fake = await startFake(options);
  const args = ["--api-url", fake.apiUrl, "--json"];
  const env = { XDG_CONFIG_HOME: config };
  const call = (command: string[], overrides?: NodeJS.ProcessEnv) => run([...command, ...args], { env: { ...env, ...overrides } });
  const link = async (label = "Reporting agent") => {
    const result = await call(["link", "--label", label, "--verbose"]);
    assert.equal(result.code, 0, result.stdout);
    assert.match(result.json.approval_url, /\/link\/#/);
    assert.equal(result.json.comparison_code.length, 8);
    assert.ok(Date.parse(result.json.expires_at) > Date.now());
    assert.doesNotMatch(result.stderr, /ABCDEFG2|#|InstaHost [A-Za-z0-9_-]{43}\./);
    return result.json.approval_url as string;
  };
  const stop = async () => { await fake.stop(); await dir.cleanup(); };
  return { fake, args, env, config, call, link, stop };
}

const privateShare = ["share", join(TEMP, "report.pdf"), "--access", "private", "--require-account"];
const API_GRANT = (header: unknown) => String(header).split(".")[3];

describe("installation credentials", () => {
  it("accepts the browser-only development console on the local API port", async () => {
    const dir = await tempDir();
    const env = { XDG_CONFIG_HOME: await realpath(dir.dir) };
    const approval = async (api: string, consoleOrigin: string) => run(["link", "--json", "--api-url", api], {
      env,
      fetch: async (_, init) => init?.method === "GET" ? Response.json({ kind: "unlinked" }) : Response.json({
        approval_url: `${consoleOrigin}/link/#ihl_test.challenge`,
        comparison_code: "ABCDEFG2",
        expires_at: new Date(Date.now() + 600_000).toISOString(),
      }),
    });
    try {
      const local = "http://localhost:8787";
      const accepted = await approval(local, "http://console.localhost:8787");
      assert.equal(accepted.json.approval_url, "http://console.localhost:8787/link/#ihl_test.challenge");
      for (const origin of ["http://console.localhost:8788", "http://other.localhost:8787"]) {
        assert.equal((await approval(local, origin)).json.error.code, "bad_response");
      }
      assert.equal((await approval("http://console.localhost:8787", "http://console.localhost:8787")).code, 2);
      assert.equal((await approval("https://instahost.dev", "http://console.localhost:8787")).json.error.code, "bad_response");
      assert.equal((await approval("https://instahost.dev", "https://console.example")).json.error.code, "bad_response");
      assert.equal(await loadInstallation("https://instahost.dev", env), null);
      assert.equal((await approval("https://instahost.dev", "https://console.instahost.dev")).code, 0);
    } finally {
      await dir.cleanup();
    }
  });

  it("keeps ordinary uploads anonymous until explicit linking and rejects missing, pending and expired approval", async () => {
    const t = await setup();
    try {
      assert.deepEqual((await t.call(["whoami"])).json, { ok: true, kind: "anonymous" });
      const missing = await t.call(privateShare);
      assert.equal(missing.code, 4);
      assert.equal(missing.json.error.code, "account_required");
      assert.match(missing.json.error.fix, /link/);
      const anonymous = await t.call(["share", join(TEMP, "report.pdf")]);
      assert.equal(anonymous.code, 0, anonymous.stdout);
      assert.match(anonymous.json.claim_url, /\/claim\//);
      assert.match(anonymous.json.delete_token, /^ihd_/);
      await assert.rejects(stat(t.config), { code: "ENOENT" });
      const approvalUrl = await t.link();
      const pending = t.fake.links.get(new URL(approvalUrl).hash.slice(1))!;
      assert.equal(pending.label, "Reporting agent");
      assert.deepEqual((await t.call(["whoami"])).json, { ok: true, kind: "unlinked" });
      const human = await run(["whoami", "--api-url", t.fake.apiUrl], { env: t.env });
      assert.match(human.stdout, /npx -y @instahost\/cli link/);
      const unlinked = await t.call(["share", join(TEMP, "report.pdf")]);
      assert.equal(unlinked.code, 4);
      assert.equal(unlinked.json.error.code, "installation_unlinked");
      assert.match(unlinked.json.error.fix, /pending.*expired.*revoked/);
      assert.match(unlinked.json.error.fix, /XDG_CONFIG_HOME/);
      const missingToken = await t.call(["delete", anonymous.json.id]);
      assert.equal(missingToken.json.error.code, "delete_credential_required");
      assert.match(missingToken.json.error.fix, /--token.*INSTAHOST_DELETE_TOKEN/);
      assert.equal((await t.call(["delete", anonymous.json.id, "--token", anonymous.json.delete_token])).json.status, "deleted");
      pending.expiresAt = Date.now() - 1;
      assert.equal(t.fake.approve(approvalUrl), undefined);
      assert.equal((await t.call(privateShare)).json.error.code, "installation_unlinked");
      assert.equal(t.fake.artifacts.size, 1);
      const before = t.fake.requests.length;
      assert.equal((await t.call(["publish", join(TEMP, "site"), "--dry-run", "--require-account"])).json.dry_run, true);
      assert.equal(t.fake.requests.length, before);
    } finally {
      await t.stop();
    }
  });

  it("reuses one grant for private sharing, batched publishing and deletion, and signs each retry freshly", async () => {
    let first = true;
    const t = await setup({ batchSize: 1, hooks: { create: () => {
      if (!first) return null;
      first = false;
      return "drop-after-create";
    } } });
    try {
      const url = await t.link();
      const grant = t.fake.approve(url);
      assert.ok(grant);
      assert.equal(t.fake.approve(url), undefined);
      assert.deepEqual((await t.call(["whoami"])).json, { ok: true, kind: "installation", grant_id: grant });
      assert.deepEqual((await t.call(["link"])).json, { ok: true, kind: "installation", grant_id: grant });
      assert.equal(t.fake.requests.filter((request) => request.path === "/v1/link").length, 1);
      const shared = await t.call(privateShare);
      assert.equal(shared.code, 0, shared.stdout);
      assert.equal(shared.json.access, "private");
      assert.equal(shared.json.delete_token, undefined);
      assert.equal(shared.json.claim_url, undefined);
      assert.equal(new URL(shared.json.url).search, "");
      assert.equal((await fetch(shared.json.url)).status, 404);
      const download = await fetch(shared.json.access_url);
      assert.equal(download.status, 200);
      assert.deepEqual(Buffer.from(await download.arrayBuffer()), PDF);
      assert.equal(shared.stderr, "");

      const site = await t.call(["publish", join(TEMP, "site"), "--require-account"]);
      assert.equal(site.code, 0, site.stdout);
      assert.equal(site.json.delete_token, undefined);
      assert.equal(t.fake.links.size, 0);
      assert.equal(t.fake.artifacts.size, 2);
      assert.equal((await t.call(["delete", shared.json.access_url])).json.status, "deleted");
      const { requests } = t.fake;
      const artifactApi = requests.filter((request) => request.server === "api" && request.path.startsWith("/v1/artifacts"));
      assert.ok(artifactApi.some((r) => r.path.endsWith("/uploads")));
      assert.ok(artifactApi.every((r) => API_GRANT(r.headers.authorization) === grant));
      const creates = artifactApi.filter((r) => r.path === "/v1/artifacts");
      assert.equal(creates.length, 3);
      assert.equal(creates[0]?.headers["idempotency-key"], creates[1]?.headers["idempotency-key"]);
      assert.deepEqual(creates[0]?.body, creates[1]?.body);
      assert.notEqual(creates[0]?.headers.authorization, creates[1]?.headers.authorization);
      assert.ok(requests.filter((r) => r.server === "s3").every((r) => !r.headers.authorization));
      assert.ok(requests.filter((r) => r.path === "/v1/whoami").every((r) => API_GRANT(r.headers.authorization) === "-"));
    } finally {
      await t.stop();
    }
  });

  it("preserves TTL and service guidance for other linked request errors", async () => {
    const t = await setup({ hooks: { create: ({ body }) => {
      const { ttl_seconds } = JSON.parse(body.toString("utf8"));
      if (ttl_seconds === 7_862_400) {
        return { status: 422, body: { error: {
          code: "ttl_too_long", message: "TTL exceeds the account limit.", details: { max_ttl_seconds: 7_776_000 },
          fix: RECOGNISED_API_FIXES.ttl_too_long[0],
        } } };
      }
      if (ttl_seconds === 3600) {
        return { status: 401, body: { error: {
          code: "unauthorized", message: "The request was refused.", fix: "Contact the service operator.",
        } } };
      }
      return null;
    } } });
    try {
      assert.ok(t.fake.approve(await t.link()));
      const persistent = await t.call([...privateShare, "--ttl", "never"]);
      assert.equal(persistent.json.error.code, "persistent_requires_api_key");
      assert.match(persistent.json.error.fix, /Remove `--ttl never`/);
      const long = await t.call([...privateShare, "--ttl", "91d"]);
      assert.equal(long.json.error.fix, "Use `--ttl 90d` or shorter; see /v1/limits.");
      const refused = await t.call([...privateShare, "--ttl", "1h"]);
      assert.equal(refused.json.error.fix, "Contact the service operator.");
    } finally {
      await t.stop();
    }
  });

  it("signs API URLs with their query and sends only a gateway credential for a gateway PUT", async () => {
    const t = await setup({ gateway: { limits: { anonymous: false, api_key: true, single_request_max_bytes: 100_000 } } });
    try {
      const grant = t.fake.approve(await t.link());
      const privateKey = await loadInstallation(t.fake.apiUrl, t.env);
      assert.ok(privateKey);
      const identity = await new ApiClient({ apiUrl: t.fake.apiUrl }).call("GET", "/v1/whoami?check=%2F&x=1", {
        installation: { privateKey, grantId: null },
        phase: "identity",
      });
      assert.deepEqual(identity, { kind: "installation", grant_id: grant });
      const result = await t.call(privateShare);
      assert.equal(result.code, 0, result.stdout);
      const put = t.fake.requests.find((r) => r.method === "PUT");
      assert.equal(put?.server, "api");
      assert.match(String(put?.headers.authorization), /^Bearer ihu_/);
      assert.equal(API_GRANT(t.fake.requests.find((r) => r.path.endsWith("/complete"))?.headers.authorization), grant);
    } finally {
      await t.stop();
    }
  });

  it("honors explicit credential precedence, including when local storage is unsafe", async () => {
    const t = await setup({ apiKeys: [OPERATOR], accountKeys: [ACCOUNT] });
    try {
      const approval = await t.link();
      assert.ok(t.fake.approve(approval));
      const storage = join(t.config, "instahost");
      await chmod(storage, 0o755);
      assert.equal((await t.call(["whoami"])).json.error.code, "installation_storage");
      const operator = await t.call(privateShare, { INSTAHOST_API_KEY: OPERATOR });
      assert.equal(operator.code, 4);
      assert.equal(operator.json.error.code, "operator_key");
      const stale = await t.call(privateShare, { INSTAHOST_API_KEY: `ihk_${"c".repeat(12)}_${"C".repeat(43)}` });
      assert.equal(stale.code, 4);
      assert.match(stale.json.error.fix, /INSTAHOST_API_KEY/);
      assert.equal(t.fake.artifacts.size, 0);
      const keyed = await t.call([...privateShare, "--api-key", ACCOUNT], { INSTAHOST_API_KEY: OPERATOR });
      assert.equal(keyed.code, 0, keyed.stdout);
      assert.match(keyed.json.delete_token, /^ihd_/);
      const deleted = await t.call(["delete", keyed.json.id, "--token", keyed.json.delete_token], { INSTAHOST_API_KEY: "bad" });
      assert.equal(deleted.code, 0, deleted.stdout);
      assert.ok(t.fake.requests.filter((r) => r.path === "/v1/artifacts").every((r) => r.headers.authorization === `Bearer ${ACCOUNT}`));
    } finally {
      await t.stop();
    }
  });

  it("keeps the creating grant after mid-upload revocation and limits recovery to the creating approval or console", async () => {
    let creatingGrant: string | undefined;
    const t = await setup({ hooks: { put: () => {
      if (creatingGrant) t.fake.revoke(creatingGrant);
      return null;
    } } });
    const other = await tempDir();
    try {
      creatingGrant = t.fake.approve(await t.link());
      assert.ok(creatingGrant);
      const failed = await t.call([...privateShare, "--verbose"]);
      assert.equal(failed.code, 4, failed.stdout);
      const recovery = failed.json.error.details.artifact;
      assert.deepEqual(Object.keys(recovery).sort(), ["id", "url"]);
      assert.doesNotMatch(failed.stdout + failed.stderr, /iha_|ihd_|ihu_|ihc_|InstaHost [A-Za-z0-9_-]{43}\./);
      assert.match(failed.json.error.fix, /creating|created it/);
      assert.equal(t.fake.artifacts.get(recovery.id)?.status, "pending");
      assert.ok(t.fake.objects.size > 0);
      assert.equal(API_GRANT(t.fake.requests.find((r) => r.path.endsWith("/complete"))?.headers.authorization), creatingGrant);
      assert.equal((await t.call(["delete", recovery.id])).json.error.code, "delete_credential_required");
      const otherEnv = { XDG_CONFIG_HOME: await realpath(other.dir) };
      const otherLink = await t.call(["link"], otherEnv);
      assert.ok(t.fake.approve(otherLink.json.approval_url));
      const cross = await t.call(["delete", recovery.id], otherEnv);
      assert.equal(cross.code, 4);
      assert.match(cross.json.error.fix, /approval that created.*Console/);

      const newGrant = t.fake.approve(await t.link());
      assert.ok(newGrant);
      assert.notEqual(newGrant, creatingGrant);
      assert.equal((await t.call(["delete", recovery.id])).code, 4);
      assert.equal((await t.call(privateShare)).code, 0);
    } finally {
      await other.cleanup();
      await t.stop();
    }
  });

  it("reports tokenless recovery for a linked create with missing upload instructions", async () => {
    const t = await setup({ hooks: { create: () => "malformed-after-create" } });
    try {
      const grant = t.fake.approve(await t.link());
      const failed = await t.call(privateShare);
      assert.equal(failed.json.error.code, "bad_response");
      const { id, delete_token, access_url } = failed.json.error.details.artifact;
      assert.equal(delete_token, undefined);
      assert.equal(access_url, undefined);
      assert.equal((await t.call(["delete", id])).code, 0);
      assert.equal(API_GRANT(t.fake.requests.at(-1)?.headers.authorization), grant);
    } finally {
      await t.stop();
    }
  });

  for (const problem of ["a different path", "a token in the content URL"]) {
    it(`rejects a completed private share with ${problem}`, async () => {
      const t = await setup({ hooks: { complete: (request, { artifact }) => ({
        status: 200,
        body: { artifact: {
          id: artifact?.id,
          access: "private",
          url: problem === "a different path"
            ? `http://${request.headers.host}/different.pdf`
            : `http://${request.headers.host}/${artifact?.id}/report.pdf?token=${artifact?.accessToken}`,
        } },
      }) } });
      try {
        assert.ok(t.fake.approve(await t.link()));
        const failed = await t.call(privateShare);
        assert.equal(failed.code, 7);
        assert.equal(failed.json.error.code, "bad_response");
        assert.deepEqual(Object.keys(failed.json.error.details.artifact).sort(), ["id", "url"]);
        assert.doesNotMatch(failed.stdout + failed.stderr, /iha_/);
      } finally {
        await t.stop();
      }
    });
  }
});

describe("installation key storage", () => {
  it("leaves uploads anonymous when the service does not support linking", async () => {
    const t = await setup({ hooks: { link: () => ({ status: 404 }) } });
    try {
      const failed = await t.call(["link"]);
      assert.equal(failed.code, 9);
      assert.equal(await loadInstallation(t.fake.apiUrl, t.env), null);
      assert.match((await t.call(["share", join(TEMP, "report.pdf")])).json.delete_token, /^ihd_/);
      assert.match((await t.call(["publish", join(TEMP, "site")])).json.delete_token, /^ihd_/);
    } finally {
      await t.stop();
    }
  });

  it("uses anonymous credentials in an insecure directory with only another origin's key", async () => {
    const t = await setup();
    const other = await startFake();
    try {
      await t.link();
      const storage = join(t.config, "instahost");
      await chmod(storage, 0o755);
      await chmod(t.config, 0o777);
      const runOther = (command: string[]) => run([...command, "--json", "--api-url", other.apiUrl], { env: t.env });
      assert.deepEqual((await runOther(["whoami"])).json, { ok: true, kind: "anonymous" });
      assert.equal((await runOther(["share", join(TEMP, "report.pdf")])).code, 0);
      assert.equal((await runOther(["publish", join(TEMP, "site")])).code, 0);
      assert.equal((await runOther(privateShare)).json.error.code, "account_required");
      assert.equal((await runOther(["link"])).json.error.code, "installation_storage");
      assert.equal((await t.call(["whoami"])).json.error.code, "installation_storage");
      assert.equal((await t.call(["share", join(TEMP, "report.pdf")])).json.error.code, "installation_storage");
      assert.equal((await t.call(["publish", join(TEMP, "site")])).json.error.code, "installation_storage");
      assert.equal(t.fake.requests.length, 1);
      assert.equal((await readdir(storage)).length, 1);
      assert.equal((await stat(storage)).mode & 0o777, 0o755);
      assert.equal((await stat(t.config)).mode & 0o777, 0o777);
    } finally {
      await other.stop();
      await t.stop();
    }
  });

  it("treats a configuration path blocked by a regular file as having no key", async () => {
    const t = await setup();
    try {
      await writeFile(t.config, "");
      assert.deepEqual((await t.call(["whoami"])).json, { ok: true, kind: "anonymous" });
      assert.equal((await t.call(["link"])).json.error.code, "installation_storage");
    } finally {
      await t.stop();
    }
  });

  it("lets anonymous uploads proceed when the config path cannot be searched", async (test) => {
    const t = await setup();
    try {
      await mkdir(t.config, { mode: 0o000 });
      const probe = await stat(join(t.config, ".config")).catch((err: NodeJS.ErrnoException) => err.code);
      if (probe === "ENOENT") return test.skip("The test process can search directories without execute permission.");
      assert.equal(probe, "EACCES");
      const env = { HOME: t.config, XDG_CONFIG_HOME: undefined };
      assert.match((await t.call(["share", join(TEMP, "report.pdf")], env)).json.delete_token, /^ihd_/);
      assert.equal((await t.call(privateShare, env)).json.error.code, "account_required");
      assert.equal((await t.call(["link"], env)).json.error.code, "installation_storage");
    } finally {
      await chmod(t.config, 0o700);
      await t.stop();
    }
  });

  it("uses one mode-0600 key for concurrent links and a different key for a different origin", async () => {
    const t = await setup();
    const other = await startFake();
    try {
      const approvals = await Promise.all(Array.from({ length: 8 }, () => t.link()));
      assert.equal(new Set(approvals).size, approvals.length);
      const keys = new Set(approvals.map((url) => t.fake.links.get(new URL(url).hash.slice(1))?.publicKey));
      assert.equal(keys.size, 1);
      assert.ok(!keys.has(undefined));
      const storage = join(t.config, "instahost");
      assert.equal((await stat(storage)).mode & 0o777, 0o700);
      const entries = await readdir(storage);
      assert.equal(entries.length, 1);
      assert.equal((await stat(join(storage, entries[0]!))).mode & 0o777, 0o600);
      const second = await run(["link", "--json", "--api-url", other.apiUrl], { env: t.env });
      assert.equal(second.code, 0, second.stdout);
      assert.ok([...other.links.values()].every(({ publicKey }) => !keys.has(publicKey)));
      assert.equal((await readdir(storage)).length, 2);
    } finally {
      await other.stop();
      await t.stop();
    }
  });

  it("uses a trusted symlinked parent and checks the resolved path's permissions", async () => {
    const t = await setup();
    try {
      const target = join(dirname(t.config), "settings");
      await mkdir(target, { mode: 0o700 });
      await symlink(target, t.config);
      const grant = t.fake.approve(await t.link());
      assert.ok(grant);
      assert.deepEqual((await t.call(["whoami"])).json, { ok: true, kind: "installation", grant_id: grant });
      assert.equal((await readdir(join(target, "instahost"))).length, 1);
      await chmod(target, 0o777);
      assert.equal((await t.call(["link"])).json.error.code, "installation_storage");
    } finally {
      await t.stop();
    }
  });

  it("fails closed for a corrupt, symlinked, unreadable or overly accessible key and recovers in place", async () => {
    const t = await setup();
    try {
      assert.ok(t.fake.approve(await t.link()));
      const storage = join(t.config, "instahost");
      const key = join(storage, (await readdir(storage))[0]!);
      await chmod(key, 0o644);
      const badMode = await t.call(privateShare);
      assert.equal(badMode.json.error.code, "installation_storage");
      assert.equal(badMode.json.error.details.path, key);
      assert.equal(t.fake.requests.length, 1);
      await chmod(key, 0o000);
      assert.equal((await t.call(["whoami"])).json.error.code, "installation_storage");
      await chmod(key, 0o600);
      await rename(key, `${key}.backup`);
      await symlink(`${key}.missing`, key);
      assert.equal((await t.call(["whoami"])).json.error.code, "installation_storage");
      await unlink(key);
      await symlink(`${key}.backup`, key);
      const symlinked = await t.call(["link"]);
      assert.equal(symlinked.json.error.code, "installation_storage");
      await rename(`${key}.backup`, key);
      const bytes = await readFile(key);
      await writeFile(key, "corrupt");
      const corrupt = await t.call(["whoami"]);
      assert.equal(corrupt.json.error.code, "installation_storage");
      assert.match(corrupt.json.error.fix, /revoke.*move.*link/);
      assert.equal(t.fake.requests.length, 1);
      await writeFile(key, bytes);
      assert.equal((await t.call(["whoami"])).json.kind, "installation");
      assert.equal((await t.call(["share", key])).json.error.code, "sensitive_file");
    } finally {
      await t.stop();
    }
  });

  it("refuses links through a writable parent or a symlinked configuration directory", async () => {
    const t = await setup();
    try {
      await mkdir(t.config);
      await chmod(t.config, 0o777);
      assert.equal((await t.call(["link"])).json.error.code, "installation_storage");
      await chmod(t.config, 0o700);
      await mkdir(join(t.config, "real"), { mode: 0o700 });
      await symlink(join(t.config, "real"), join(t.config, "instahost"));
      assert.equal((await t.call(["link"])).json.error.code, "installation_storage");
      assert.equal(t.fake.requests.length, 0);
    } finally {
      await t.stop();
    }
  });

  it("keeps signed credentials and approval fragments out of diagnostics and error details", async () => {
    const t = await setup({ hooks: { link: (req) => {
      const secret = "link-secret";
      const header = String(req.headers.authorization);
      const url = `https://console.example/link/#${secret}`;
      return { status: 401, body: { error: { code: "invalid_signature", message: header, details: { authorization: header, signature: header.split(".").at(-1), url } } } };
    } } });
    try {
      const failed = await t.call(["link", "--verbose"]);
      assert.equal(failed.code, 4);
      assert.match(failed.json.error.fix, /system clock.*whoami.*link/);
      assert.doesNotMatch(failed.stdout + failed.stderr, /link-secret|InstaHost [A-Za-z0-9_-]{43}\./);
      assert.equal(failed.json.error.details.signature, "***");
    } finally {
      await t.stop();
    }
  });
});
