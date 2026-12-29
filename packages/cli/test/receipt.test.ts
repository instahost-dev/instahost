import assert from "node:assert/strict";
import { chmod, link, mkdir, readFile, readdir, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { type FakeOptions, startFake } from "./fake-server.ts";
import { fileTempDir, run, type Run, writeTree } from "./helpers.ts";

const dir = await fileTempDir();
const input = join(dir, "report.pdf");
const site = join(dir, "dist");
await writeTree(dir, { "report.pdf": "hello", "dist/index.html": "site" });
const setup = async (options: FakeOptions = {}) => {
  const fake = await startFake(options);
  const home = join(await fileTempDir(), "home with spaces");
  const config = join(home, ".config");
  const env = { HOME: home, XDG_CONFIG_HOME: config, INSTAHOST_API_URL: fake.apiUrl };
  const call = (...args: string[]) => run([...args, "--json"], { env });
  return { fake, env, config, call };
};

function checkOutput(r: Run, ...hidden: string[]) {
  const text = r.stdout + r.stderr;
  assert.doesNotMatch(text, /ih[dakcul]_[\w.-]{20,}|[?&]token=[^*\s]|\/link\/#(?!\*{3})|ABCDEFG2/);
  for (const secret of hidden) assert.ok(!text.includes(secret), "private value appeared in output");
}

async function saved(r: Run) {
  const path = r.json.private_file;
  assert.equal(typeof path, "string");
  assert.equal((await stat(dirname(path))).mode & 0o777, 0o700);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  const doc = JSON.parse(await readFile(path, "utf8"));
  assert.equal(doc.ok, r.json.ok);
  for (const key of r.json.private_fields) {
    const source = doc.ok ? doc : doc.error.details.artifact;
    assert.ok(source[key]);
    assert.equal((doc.ok ? r.json : r.json.error.details.artifact)[key], undefined);
    checkOutput(r, source[key]);
  }
  return doc;
}

describe("private receipts", () => {
  it("keeps a private share's credentials off both streams, then deletes with only the path and id", async () => {
    const { fake, call, env } = await setup();
    try {
      const r = await call("share", input, "--access", "private", "--verbose", "--private-file");
      assert.equal(r.code, 0);
      assert.deepEqual(r.json.private_fields, ["delete_token", "access_token", "access_url", "claim_url"]);
      const doc = await saved(r);
      assert.equal(doc.id, r.json.id);
      assert.equal(doc.url, r.json.url);
      assert.equal(doc.delete_token, fake.artifacts.get(doc.id)?.deleteToken);
      assert.equal(doc.access_url, doc.url + "?token=" + doc.access_token);
      assert.ok(doc.claim_url.endsWith("#" + fake.artifacts.get(doc.id)?.claimToken));
      const deleted = await run(["delete", doc.url, "--receipt", r.json.private_file, "--json", "--verbose"], {
        env: { ...env, INSTAHOST_DELETE_TOKEN: "invalid", INSTAHOST_API_KEY: "invalid" },
      });
      assert.equal(deleted.code, 0);
      checkOutput(deleted, doc.delete_token);
      assert.equal(fake.artifacts.get(doc.id)?.status, "deleted");
      assert.deepEqual(await saved(r), doc);
    } finally { await fake.stop(); }
  });

  it("preserves ordinary file names that start with a credential prefix in both output formats", async () => {
    const { fake, call, env } = await setup();
    try {
      for (const name of ["ihd_report.pdf", "iha_notes.txt"]) {
        const args = ["share", input, "--name", name, "--private-file"];
        const result = await call(...args);
        const doc = await saved(result);
        assert.equal(result.json.url, doc.url);
        assert.ok(result.json.url.endsWith("/" + name));
        const human = await run(args, { env });
        checkOutput(human);
        assert.ok(human.stdout.includes("/" + name));
      }
    } finally { await fake.stop(); }
  });

  it("still masks a full token in a content URL with receipts enabled", async () => {
    const { fake, call, env } = await setup();
    try {
      const token = "ihd_" + "A".repeat(43);
      const args = ["share", input, "--name", `notes_${token}.pdf`, "--private-file"];
      const result = await call(...args);
      const doc = await saved(result);
      assert.ok(doc.url.includes(token));
      checkOutput(result, token);
      const human = await run(args, { env });
      assert.equal(human.code, 0);
      checkOutput(human, token);
    } finally { await fake.stop(); }
  });

  it("creates distinct receipts for concurrent publishes and preserves type, URL, warnings and expiry", async () => {
    const { fake, call } = await setup();
    try {
      const results = await Promise.all([1, 2].map(() => call("publish", site, "--private-file")));
      assert.equal(new Set(results.map(r => r.json.private_file)).size, 2);
      for (const r of results) {
        assert.equal(r.code, 0);
        assert.equal(r.stderr, "");
        const doc = await saved(r);
        assert.equal(r.json.type, "site");
        assert.equal(r.json.url, doc.url);
        assert.equal(r.json.expires_at, doc.expires_at);
        assert.deepEqual(r.json.warnings, doc.warnings);
        assert.deepEqual(r.json.private_fields, ["delete_token", "claim_url"]);
        assert.equal((await call("delete", r.json.id, "--receipt", r.json.private_file)).code, 0);
      }
    } finally { await fake.stop(); }
  });

  it("keeps the approval URL and code in the receipt and uses installation auth for linked uploads", async () => {
    const { fake, call } = await setup();
    try {
      const r = await call("link", "--private-file", "--verbose");
      assert.equal(r.code, 0);
      assert.deepEqual(r.json.private_fields, ["approval_url", "comparison_code"]);
      const doc = await saved(r);
      assert.equal(doc.comparison_code, "ABCDEFG2");
      assert.ok(fake.approve(doc.approval_url));
      const linked = await call("link", "--private-file");
      assert.equal(linked.json.kind, "installation");
      assert.equal(linked.json.private_file, undefined);
      const privateUpload = await call("share", input, "--require-account", "--access", "private", "--private-file");
      assert.deepEqual(privateUpload.json.private_fields, ["access_token", "access_url"]);
      const receipt = await saved(privateUpload);
      assert.equal(receipt.delete_token, undefined);
      assert.equal((await call("delete", receipt.id, "--receipt", privateUpload.json.private_file)).code, 3);
      assert.equal((await call("delete", receipt.id)).code, 0);
      const publicUpload = await call("publish", site, "--require-account", "--private-file");
      assert.equal(publicUpload.code, 0);
      assert.equal(publicUpload.json.private_file, undefined);
      assert.equal((await call("delete", publicUpload.json.id)).code, 0);
    } finally { await fake.stop(); }
  });

  it("retains cleanup data after create without exposing it or changing the failure exit code", async () => {
    const { fake, call, env } = await setup({ hooks: { complete: () => ({ status: 422, body: { error: { code: "upload_mismatch", message: "Mismatch" } } }) } });
    try {
      const args = ["share", input, "--access", "private", "--private-file"];
      const r = await call(...args);
      assert.equal(r.code, 8);
      assert.equal(r.stderr, "");
      assert.equal(r.json.error.exit_code, 8);
      assert.equal(r.json.error.code, "upload_mismatch");
      assert.match(r.json.error.fix, /--receipt/);
      const artifact = (await saved(r)).error.details.artifact;
      assert.equal(artifact.delete_token, fake.artifacts.get(artifact.id)?.deleteToken);
      assert.equal(r.json.error.details.artifact.id, artifact.id);
      assert.equal((await call("delete", artifact.id, "--receipt", r.json.private_file)).code, 0);
      const human = await run(args, { env, tty: true });
      assert.equal(human.code, 8);
      checkOutput(human);
      assert.match(human.stderr, /Private receipt .*\.key/);
      assert.match(human.stderr, /--receipt/);
    } finally { await fake.stop(); }
  });

  it("withholds private values in human output too", async () => {
    const { fake, env } = await setup();
    try {
      for (const args of [["share", input, "--access", "private"], ["publish", site], ["link"]]) {
        const r = await run([...args, "--private-file", "--verbose"], { env });
        assert.equal(r.code, 0);
        checkOutput(r);
        assert.match(r.stdout, /Private receipt .*\.key/);
        assert.doesNotMatch(r.stdout, /--token/);
      }
    } finally { await fake.stop(); }
  });

  it("keeps the receipt directory outside the site even through a directory alias", async () => {
    const { fake, env } = await setup();
    try {
      const build = await fileTempDir();
      await writeTree(build, { "index.html": "never uploaded" });
      const alias = join(await fileTempDir(), "output");
      await symlink(build, alias);
      const r = await run(["publish", alias, "--private-file", "--include-dotfiles", "--json"], {
        env: { ...env, XDG_CONFIG_HOME: join(build, "settings") },
      });
      assert.equal(r.json.error.code, "receipt_storage");
      assert.equal(fake.requests.length, 0);
    } finally { await fake.stop(); }
  });

  it("stops before any request if the receipt storage cannot be protected", async () => {
    const { fake, call, config } = await setup();
    try {
      await mkdir(config, { recursive: true });
      const path = join(config, "instahost");
      await symlink(dir, path);
      assert.equal((await call("share", input, "--private-file")).json.error.code, "receipt_storage");
      await unlink(path);
      await mkdir(path);
      await chmod(path, 0o755);
      for (const args of [["publish", site], ["share", input], ["link"]]) {
        const r = await call(...args, "--private-file");
        assert.equal(r.code, 3);
        assert.equal(r.json.error.code, "receipt_storage");
      }
      assert.equal(fake.requests.length, 0);
      assert.deepEqual(await readdir(path), []);
    } finally { await fake.stop(); }
  });

  it("rejects the wrong id, origin, explicit credentials, symlinks, shared or corrupt files before delete", async () => {
    const { fake, call } = await setup();
    try {
      const r = await call("share", input, "--private-file");
      const { id, private_file: path } = r.json;
      const doc = await saved(r);
      const before = fake.requests.length;
      const remove = (path: string, ref = id, ...extra: string[]) => call("delete", ref, "--receipt", path, ...extra);
      for (const arg of ["--token", "--api-key"]) assert.equal((await remove(path, id, arg, "other")).code, 2);
      assert.equal((await remove(path, "a".repeat(26))).code, 3);
      await symlink(path, path + ".symlink");
      assert.equal((await remove(path + ".symlink")).code, 3);
      await link(path, path + ".second");
      assert.equal((await remove(path)).code, 3);
      await unlink(path + ".second");
      await chmod(path, 0o640);
      assert.equal((await remove(path)).code, 3);
      await chmod(path, 0o600);
      for (const value of [
        JSON.stringify({ ...doc, receipt_origin: "https://example.org" }),
        JSON.stringify({ ...doc, delete_token: "bad" }),
        JSON.stringify({ ...doc, delete_token: undefined }),
        doc.delete_token + " broken json",
      ]) {
        await writeFile(path, value);
        const failure = await remove(path, id, "--verbose");
        checkOutput(failure, doc.delete_token);
        assert.equal(failure.json.error.code, "invalid_receipt");
      }
      assert.equal(fake.requests.length, before);
    } finally { await fake.stop(); }
  });

  it("does not create receipts for previews or pre-create errors and refuses to share saved receipts", async () => {
    const { fake, call, config } = await setup();
    try {
      const preview = await call("publish", site, "--private-file", "--dry-run");
      assert.equal(preview.json.dry_run, true);
      await assert.rejects(stat(config), { code: "ENOENT" });
      assert.equal((await call("share", input + ".missing", "--private-file")).code, 3);
      assert.deepEqual(await readdir(join(config, "instahost")), []);
      assert.equal(fake.requests.length, 0);
      const r = await call("share", input, "--private-file");
      const again = await call("share", r.json.private_file, "--name", "notes.txt");
      assert.equal(again.json.error.code, "sensitive_file");
      assert.equal(fake.artifacts.size, 1);
    } finally { await fake.stop(); }
  });
});

describe("show-links", () => {
  it("reads access and claim links locally without showing the delete token, raw access field or other data", async () => {
    const { fake, call, env } = await setup();
    try {
      const r = await call("share", input, "--access", "private", "--private-file");
      const doc = await saved(r);
      const before = fake.requests.length;
      const args = ["show-links", "--receipt", r.json.private_file, "--verbose"];
      const shown = await call(...args);
      assert.equal(shown.code, 0);
      assert.equal(shown.stderr, "");
      assert.deepEqual(Object.keys(shown.json).sort(), ["links", "ok"]);
      assert.deepEqual(Object.keys(shown.json.links).sort(), ["access_url", "claim_url"]);
      assert.ok(shown.json.links.access_url === doc.access_url && shown.json.links.claim_url === doc.claim_url);
      const human = await run(args, { env });
      assert.equal(human.code, 0);
      assert.ok(human.stdout.includes(doc.access_url) && human.stdout.includes(doc.claim_url));
      assert.equal(human.stderr, "");
      for (const text of [shown.stdout, human.stdout]) {
        assert.ok(!text.includes(doc.delete_token) && !text.includes("access_token"));
      }
      assert.equal(fake.requests.length, before);
      assert.equal((await call("delete", doc.id, "--receipt", r.json.private_file)).code, 0);
    } finally { await fake.stop(); }
  });

  it("keeps a site's claim separate from the public link and shows nothing for a token-only receipt", async () => {
    for (const claimLinks of [true, false]) {
      const { fake, call } = await setup({ claimLinks });
      try {
        const r = await call("publish", site, "--private-file");
        const doc = await saved(r);
        const shown = await call("show-links", "--receipt", r.json.private_file);
        assert.equal(shown.code, 0);
        assert.deepEqual(Object.keys(shown.json.links), claimLinks ? ["claim_url"] : []);
        assert.ok(shown.json.links.claim_url === doc.claim_url);
        assert.ok(!shown.stdout.includes(doc.delete_token));
      } finally { await fake.stop(); }
    }
  });

  it("shows the approval and code together without starting another link, then only access for an account upload", async () => {
    const { fake, call } = await setup();
    try {
      const r = await call("link", "--private-file");
      const doc = await saved(r);
      const before = fake.requests.length;
      const shown = await call("show-links", "--receipt", r.json.private_file);
      assert.ok(shown.json.links.approval_url === doc.approval_url && shown.json.links.comparison_code === doc.comparison_code);
      assert.deepEqual(Object.keys(shown.json.links).sort(), ["approval_url", "comparison_code"]);
      assert.equal(fake.requests.length, before);
      assert.ok(fake.approve(shown.json.links.approval_url));
      const linked = await call("share", input, "--access", "private", "--require-account", "--private-file");
      const upload = await saved(linked);
      const access = await call("show-links", "--receipt", linked.json.private_file);
      assert.deepEqual(Object.keys(access.json.links), ["access_url"]);
      assert.ok(access.json.links.access_url === upload.access_url);
    } finally { await fake.stop(); }
  });

  it("accepts only the expected file and console hosts for a default-service receipt, offline", async () => {
    const path = join(await fileTempDir(), "test.key");
    const id = "b".repeat(26);
    const url = `https://files.instahost.cloud/${id}/report%20%231.pdf`;
    const access_token = "iha_" + "A".repeat(43);
    const access_url = url + "?token=" + access_token;
    const claim_url = `https://console.instahost.dev/claim/${id}#ihc_${"B".repeat(43)}`;
    const base = { ok: true, receipt_origin: "https://instahost.dev" };
    const upload = { ...base, id, type: "file", access: "private", url, access_token, access_url, claim_url };
    const approval = { ...base, approval_url: "https://console.instahost.dev/link/#ihl_test.challenge", comparison_code: "ABCDEFG2" };
    let requests = 0;
    const show = async (data: object) => {
      await writeFile(path, JSON.stringify(data), { mode: 0o600 });
      return run(["show-links", "--receipt", path, "--json"], { fetch: async () => { requests++; throw new Error(); } });
    };
    assert.equal((await show(upload)).code, 0);
    assert.equal((await show(approval)).code, 0);
    const foreign = (s: string) => s.replace(new URL(s).host, "example.org");
    for (const doc of [
      { ...upload, url: foreign(url), access_url: foreign(access_url) },
      { ...upload, claim_url: foreign(claim_url) },
      { ...approval, approval_url: foreign(approval.approval_url) },
      { ...approval, comparison_code: null },
    ]) {
      const refused = await show(doc);
      assert.equal(refused.code, 3);
      checkOutput(refused);
    }
    assert.equal(requests, 0);
  });

  it("refuses unsafe, failed or malformed receipts without echoing the contents", async () => {
    const { fake, call } = await setup();
    try {
      const r = await call("share", input, "--access", "private", "--private-file");
      const path = r.json.private_file;
      const doc = await saved(r);
      const before = fake.requests.length;
      const reject = async (file: string) => {
        const refused = await call("show-links", "--receipt", file, "--verbose");
        assert.equal(refused.code, 3);
        assert.equal(refused.json.error.code, "invalid_link_receipt");
        checkOutput(refused, doc.delete_token, doc.access_token);
      };
      assert.equal((await call("show-links")).code, 2);
      await symlink(path, path + ".link");
      await reject(path + ".link");
      await chmod(path, 0o644);
      await reject(path);
      await chmod(path, 0o600);
      for (const value of [
        { ...doc, receipt_origin: "https://example.org" },
        { ...doc, ok: false },
        { ...doc, claim_url: doc.claim_url + doc.delete_token },
        { ...doc, access_url: doc.access_url + "&other=" + doc.delete_token },
        { ...doc, approval_url: doc.access_url, comparison_code: doc.delete_token },
        { ...doc, access_url: "file:///tmp/report" },
        { ...doc, claim_url: "not a URL" },
      ]) {
        await writeFile(path, JSON.stringify(value));
        await reject(path);
      }
      await writeFile(path, doc.delete_token + " truncated");
      await reject(path);
      assert.equal(fake.requests.length, before);
    } finally { await fake.stop(); }
  });
});
