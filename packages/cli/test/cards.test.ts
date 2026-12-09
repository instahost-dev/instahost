// Share cards (publish --card-*): poster sizes from image headers, argument errors, local refusals,
// both path forms, the dry run, the create body and output against the in-process fake API, and the
// refusal from a service without share cards.
import assert from "node:assert/strict";
import { truncate } from "node:fs/promises";
import { join, relative } from "node:path";
import { describe, it } from "node:test";
import { imageSize } from "../src/card.ts";
import { type Fake, type FakeOptions, startFake } from "./fake-server.ts";
import { fileTempDir, run, writeTree } from "./helpers.ts";

const u16be = (n: number) => [(n >> 8) & 0xff, n & 0xff];
const u16le = (n: number) => [n & 0xff, (n >> 8) & 0xff];
const u32be = (n: number) => [(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
const u32le = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff];
const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));

/** A PNG signature and IHDR chunk (the CRC is not checked). */
const png = (width: number, height: number) =>
  Buffer.from([0x89, ...ascii("PNG\r\n\x1a\n"), ...u32be(13), ...ascii("IHDR"), ...u32be(width), ...u32be(height), 8, 6, 0, 0, 0, 0, 0, 0, 0]);
const gif = (version: "87a" | "89a", width: number, height: number) => Buffer.from([...ascii(`GIF${version}`), ...u16le(width), ...u16le(height), 0xf7, 0, 0]);
/** A JPEG segment: marker, then a length that counts itself. */
const segment = (marker: number, body: number[]) => [0xff, marker, ...u16be(body.length + 2), ...body];
const sof = (marker: number, width: number, height: number) => segment(marker, [8, ...u16be(height), ...u16be(width), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
/** SOI, APP0 (JFIF), a DHT and a DAC (neither is a frame header), fill bytes, standalone TEM and RST markers, then the frame header. */
const jpeg = (sofMarker: number, width: number, height: number) => Buffer.from([
  0xff, 0xd8,
  ...segment(0xe0, [...ascii("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0]),
  ...segment(0xc4, [0x00, ...Array(16).fill(0)]),
  ...segment(0xcc, [0x00, 0x10]),
  0xff, 0xff, 0xff, 0x01,
  0xff, 0xd3,
  ...sof(sofMarker, width, height),
  ...segment(0xda, [1, 1, 0, 0, 0x3f, 0]),
  0x12, 0x34, 0xff, 0xd9,
]);
const riff = (chunk: string, data: number[]) => Buffer.from([...ascii("RIFF"), ...u32le(4 + 8 + data.length), ...ascii("WEBP"), ...ascii(chunk), ...u32le(data.length), ...data]);
/** A lossy key frame; the top two bits of each size are scaling bits, which are not part of it. */
const webpLossy = (width: number, height: number) => riff("VP8 ", [0x50, 0x02, 0x00, 0x9d, 0x01, 0x2a, ...u16le(width | 0x4000), ...u16le(height | 0x8000), 0, 0]);
const webpLossless = (width: number, height: number) => {
  const bits = (width - 1) | ((height - 1) << 14);
  return riff("VP8L", [0x2f, ...u32le(bits), 0, 0, 0, 0, 0]);
};
const webpExtended = (width: number, height: number) =>
  riff("VP8X", [0x10, 0, 0, 0, (width - 1) & 0xff, ((width - 1) >> 8) & 0xff, ((width - 1) >> 16) & 0xff, (height - 1) & 0xff, ((height - 1) >> 8) & 0xff, ((height - 1) >> 16) & 0xff]);

describe("poster sizes from image headers", () => {
  it("reads PNG, GIF, JPEG and WebP headers", () => {
    const cases: [string, Buffer, number, number][] = [
      ["PNG", png(640, 480), 640, 480],
      ["GIF87a", gif("87a", 300, 200), 300, 200],
      ["GIF89a", gif("89a", 1, 4096), 1, 4096],
      ["baseline JPEG (SOF0)", jpeg(0xc0, 1200, 630), 1200, 630],
      ["progressive JPEG (SOF2)", jpeg(0xc2, 800, 600), 800, 600],
      ["arithmetic JPEG (SOF9)", jpeg(0xc9, 64, 32), 64, 32],
      ["lossy WebP (VP8)", webpLossy(1024, 512), 1024, 512],
      ["lossless WebP (VP8L)", webpLossless(16383, 1), 16383, 1],
      ["extended WebP (VP8X)", webpExtended(5000, 3000), 5000, 3000],
    ];
    for (const [name, bytes, width, height] of cases) assert.deepEqual(imageSize(bytes), { width, height }, name);
  });

  it("returns null for other, truncated or zero-sized images", () => {
    const sosFirst = Buffer.from([0xff, 0xd8, ...segment(0xda, [1, 1, 0, 0, 0x3f, 0]), ...sof(0xc0, 10, 10)]);
    const cases: [string, Buffer][] = [
      ["empty", Buffer.alloc(0)],
      ["text", Buffer.from("<svg width='10' height='10'/>")],
      ["truncated PNG", png(640, 480).subarray(0, 20)],
      ["PNG without IHDR first", Buffer.from(png(640, 480).toString("latin1").replace("IHDR", "IDAT"), "latin1")],
      ["zero-width PNG", png(0, 480)],
      ["truncated GIF", gif("89a", 10, 10).subarray(0, 8)],
      ["GIF of an unknown version", Buffer.from(gif("89a", 10, 10).toString("latin1").replace("89a", "90a"), "latin1")],
      ["JPEG with scan data before any frame header", sosFirst],
      ["JPEG cut inside its frame header", jpeg(0xc0, 10, 10).subarray(0, 60)],
      ["JPEG with a height defined later (DNL)", Buffer.from([0xff, 0xd8, ...sof(0xc0, 10, 0)])],
      ["JPEG with a marker missing its 0xff", Buffer.from([0xff, 0xd8, 0x00, 0xc0])],
      ["JPEG with a segment length below 2", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x01, 0xff, 0xc0])],
      ["lossy WebP that is not a key frame", (() => { const b = webpLossy(10, 10); b[20] = 0x51; return b; })()],
      ["lossy WebP without its start code", (() => { const b = webpLossy(10, 10); b[23] = 0; return b; })()],
      ["lossless WebP without its signature", (() => { const b = webpLossless(10, 10); b[20] = 0; return b; })()],
      ["WebP with an unknown first chunk", riff("ALPH", Array(10).fill(0))],
      ["RIFF that is not WebP", Buffer.from(webpLossy(10, 10).toString("latin1").replace("WEBP", "AVI "), "latin1")],
    ];
    for (const [name, bytes] of cases) assert.equal(imageSize(bytes), null, name);
  });
});

const dir = await fileTempDir();
const site = join(dir, "site");
const NFD_TITLE = "Café cube";
await writeTree(site, {
  "index.html": "<p>cube</p>",
  "player.html": "<canvas></canvas>",
  "poster.png": png(640, 480),
  "img/poster.jpg": jpeg(0xc0, 1200, 630),
  "img/poster.webp": webpExtended(800, 418),
  "img/anim.gif": gif("89a", 320, 240),
  "img/huge.png": png(5000, 300),
  "img/broken.png": "not an image",
  "notes.txt": "notes",
  "café.png": png(10, 20),
  ".poster.png": png(10, 10),
});
const bigSite = join(dir, "big-site");
await writeTree(bigSite, { "index.html": "<p>big</p>", "poster.png": png(640, 480) });
await truncate(join(bigSite, "poster.png"), 5_242_881);
const shareSite = join(dir, "share-site");
await writeTree(shareSite, { "index.html": "<p>s</p>", "poster.png": png(640, 480), "share/index.html": "<p>mine</p>", "share/a.css": "p{}" });

async function withFake<T>(options: FakeOptions, fn: (fake: Fake) => Promise<T>): Promise<T> {
  const fake = await startFake(options);
  try {
    return await fn(fake);
  } finally {
    await fake.stop();
  }
}

const creates = (fake: Fake) => fake.requests.filter((r) => r.method === "POST" && r.path === "/v1/artifacts");
const createBodies = (fake: Fake) => creates(fake).map((r) => JSON.parse(r.body.toString()) as Record<string, any>);
const card = ["--card-image", "poster.png", "--card-title", "A cube, in motion"];

describe("card arguments", () => {
  it("refuses incomplete card options, card options on other commands and a malformed --card-size as usage errors (exit 2)", async () => {
    const cases: [string[], RegExp][] = [
      [["publish", site, "--card-image", "poster.png"], /--card-title is missing/],
      [["publish", site, "--card-title", "A cube"], /--card-image is missing/],
      [["publish", site, "--card-description", "d", "--card-size", "10x10"], /--card-image and --card-title are missing/],
      [["publish", site, "--card-player", "player.html", "--card-image", "poster.png", "--dry-run"], /--card-title is missing/],
      [["share", join(site, "notes.txt"), "--card-title", "A cube"], /--card-title does not apply to share: share cards are for sites, made with publish/],
      [["share", join(site, "notes.txt"), ...card], /--card-image does not apply to share/],
      [["delete", "a".repeat(26), "--card-size", "10x10"], /--card-size does not apply to delete/],
      ...["640", "640x", "x480", "0x480", "640x0", "640*480", " 640x480", "640x480 ", "640x480px", "-1x5", "06x5", "640×480", "1.5x2", "640xx480", ""]
        .map((size): [string[], RegExp] => [["publish", site, ...card, `--card-size=${size}`], /--card-size must be <W>x<H> in pixels/]),
    ];
    await withFake({ cards: true }, async (fake) => {
      for (const [args, message] of cases) {
        const json = await run([...args, "--json", "--api-url", fake.apiUrl]);
        assert.deepEqual([json.code, json.stderr, json.json.error.code, json.json.error.exit_code], [2, "", "usage", 2], args.join(" "));
        assert.match(json.json.error.message, message, args.join(" "));
        const human = await run([...args, "--api-url", fake.apiUrl]);
        assert.equal(human.code, 2);
        assert.match(human.stderr, message);
      }
      assert.equal(fake.requests.length, 0);
    });
  });

  it("accepts an upper-case X in --card-size", async () => {
    const r = await run(["publish", site, ...card, "--card-size", "640X360", "--dry-run", "--json"]);
    assert.equal(r.code, 0, r.stdout);
    assert.deepEqual([r.json.card.width, r.json.card.height], [640, 360]);
  });
});

describe("card refusals before any request", () => {
  it("refuses with exit 3, naming the field, option and directory", async () => {
    const tooLong = "x".repeat(71);
    const cases: { args: string[]; code: string; message: RegExp; details?: Record<string, unknown>; target?: string }[] = [
      { args: ["--card-image", "missing.png", "--card-title", "t"], code: "card_file_not_found", message: new RegExp(`^--card-image missing\\.png is not a file published from ${site.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: pass a path inside`), details: { option: "--card-image", path: "missing.png", directory: site } },
      { args: ["--card-image", ".poster.png", "--card-title", "t"], code: "card_file_not_found", message: /it is skipped \(dotfile\)\.$/ },
      { args: [...card, "--card-player", "nope.html"], code: "card_file_not_found", message: /^--card-player nope\.html is not a file published from/ },
      { args: ["--card-image", "../site/../outside.png", "--card-title", "t"], code: "card_file_not_found", message: /outside\.png/ },
      { args: ["--card-image", "notes.txt", "--card-title", "t"], code: "invalid_card", message: /^--card-image is invalid: card\.image must end in \.png, \.jpg, \.jpeg, \.webp, \.gif\.$/, details: { field: "card.image", option: "--card-image" } },
      { args: ["--card-image", "poster.png", "--card-title", tooLong], code: "invalid_card", message: /^--card-title is invalid: card\.title is required and must be 1 to 70 characters/, details: { field: "card.title", option: "--card-title" } },
      { args: ["--card-image", "poster.png", "--card-title", "two\nlines"], code: "invalid_card", message: /^--card-title is invalid/ },
      { args: ["--card-image", "poster.png", "--card-title", ""], code: "invalid_card", message: /^--card-title is invalid/ },
      { args: [...card, "--card-description", "​"], code: "invalid_card", message: /^--card-description is invalid: card\.description must be 1 to 200/, details: { field: "card.description", option: "--card-description" } },
      { args: [...card, "--card-alt", "y".repeat(421)], code: "invalid_card", message: /^--card-alt is invalid: card\.image_alt must be 1 to 420/, details: { field: "card.image_alt", option: "--card-alt" } },
      { args: [...card, "--card-player", "poster.png"], code: "invalid_card", message: /^--card-player is invalid: card\.player must end in \.html or \.htm\.$/, details: { field: "card.player", option: "--card-player" } },
      { args: [...card, "--card-size", "4097x480"], code: "invalid_card", message: /^--card-size is invalid: card\.width is required and must be an integer from 1 to 4096\.$/, details: { field: "card.width", option: "--card-size" } },
      { args: [...card, "--card-size", "640x99999999999999999999"], code: "invalid_card", message: /^--card-size is invalid: card\.height/, details: { field: "card.height", option: "--card-size" } },
      { args: ["--card-image", "img/broken.png", "--card-title", "t"], code: "card_size_unknown", message: /^The pixel size of img\/broken\.png cannot be read from its header; pass --card-size <W>x<H>\.$/, details: { path: "img/broken.png" } },
      { args: ["--card-image", "img/huge.png", "--card-title", "t"], code: "card_size_unknown", message: /^img\/huge\.png is 5000x300 pixels, more than the card's 4096-pixel limit; pass --card-size <W>x<H>\.$/, details: { path: "img/huge.png", width: 5000, height: 300 } },
      { args: card, target: bigSite, code: "invalid_card", message: /^--card-image is invalid: card\.image may be at most 5242880 bytes\.$/ },
      { args: card, target: shareSite, code: "share_path_conflict", message: /cannot hold a file at share or under share\//, details: { field: "card", paths: ["share/a.css", "share/index.html"], count: 2 } },
    ];
    await withFake({ cards: true }, async (fake) => {
      for (const { args, code, message, details, target } of cases) {
        for (const dryRun of [[], ["--dry-run"]]) {
          const label = `${args.join(" ")} ${dryRun.join("")}`;
          const r = await run(["publish", target ?? site, ...args, ...dryRun, "--json", "--api-url", fake.apiUrl]);
          assert.deepEqual([r.code, r.stderr, r.json.error.code, r.json.error.exit_code], [3, "", code, 3], label);
          assert.match(r.json.error.message, message, label);
          if (details) assert.deepEqual(r.json.error.details, details, label);
          assert.ok(r.json.error.fix.length > 0);
        }
      }
      assert.equal(fake.requests.length, 0);
    });
  });

  it("prints the refusal, the conflicting paths and the fix in human mode", async () => {
    const r = await run(["publish", shareSite, ...card]);
    assert.equal(r.code, 3);
    assert.equal(r.stdout, "");
    assert.deepEqual(r.stderr.split("\n"), [
      "instahost: A site with a card cannot hold a file at share or under share/, where its card page is served.",
      "  share/a.css",
      "  share/index.html",
      "  fix:  Rename or move the files in `details.paths`, because a site with a card serves its card page at `share`, or publish without the card options.",
      "",
    ]);
    const size = await run(["publish", site, "--card-image", "img/broken.png", "--card-title", "t"]);
    assert.equal(size.code, 3);
    assert.match(size.stderr, /^instahost: The pixel size of img\/broken\.png cannot be read from its header; pass --card-size <W>x<H>\.\n {2}fix: {2}Pass the player size with `--card-size <W>x<H>`, each side from 1 to 4096 pixels\.\n$/);
  });

  it("uses --card-size instead of a header it cannot read", async () => {
    const r = await run(["publish", site, "--card-image", "img/broken.png", "--card-title", "t", "--card-size", "100x50", "--dry-run", "--json"]);
    assert.equal(r.code, 0, r.stdout);
    assert.deepEqual(r.json.card, { title: "t", image: "img/broken.png", width: 100, height: 50 });
  });
});

describe("card paths", () => {
  const preview = async (args: string[]) => {
    const r = await run(["publish", ...args, "--dry-run", "--json"]);
    assert.equal(r.code, 0, r.stdout);
    return r.json.card as Record<string, unknown>;
  };

  it("names a file inside the directory by its path there", async () => {
    assert.equal((await preview([site, ...card])).image, "poster.png");
    assert.equal((await preview([site, "--card-image", "./img/../img/poster.jpg", "--card-title", "t"])).image, "img/poster.jpg");
    assert.equal((await preview([site, "--card-image", "img/anim.gif", "--card-title", "t", "--card-player", "player.html"])).player, "player.html");
  });

  it("also names a file by its path from the current directory, or an absolute path, when it lands inside the directory", async () => {
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      // publish ./site --card-image site/poster.png: site/site/poster.png does not exist, ./site/poster.png does.
      const viaCwd = await preview(["./site", "--card-image", "site/poster.png", "--card-title", "t", "--card-player", "./site/player.html"]);
      assert.deepEqual([viaCwd.image, viaCwd.player], ["poster.png", "player.html"]);
      assert.equal((await preview(["site", "--card-image", join("site", "img", "poster.webp"), "--card-title", "t"])).image, "img/poster.webp");
      // A path from the current directory that leaves the published directory names nothing in it.
      await writeTree(dir, { "outside.png": png(10, 10) });
      const outside = await run(["publish", "site", "--card-image", "outside.png", "--card-title", "t", "--dry-run", "--json"]);
      assert.deepEqual([outside.code, outside.json.error.code], [3, "card_file_not_found"]);
    } finally {
      process.chdir(cwd);
    }
    assert.equal((await preview([site, "--card-image", join(site, "poster.png"), "--card-title", "t"])).image, "poster.png");
    assert.equal((await preview([site, "--card-image", relative(cwd, join(site, "img", "anim.gif")), "--card-title", "t"])).image, "img/anim.gif");
  });

  it("matches names in NFC, as the walk writes manifest paths", async () => {
    for (const name of ["café.png", "café.png"]) assert.equal((await preview([site, "--card-image", name, "--card-title", "t"])).image, "café.png");
  });
});

describe("publish --dry-run with a card", () => {
  it("shows the canonical card it would request in JSON, without contacting InstaHost", async () => {
    await withFake({ cards: true }, async (fake) => {
      const full = await run(["publish", site, "--card-image", "img/poster.jpg", "--card-title", NFD_TITLE, "--card-description", "A Three.js scene.",
        "--card-alt", "A blue cube", "--card-player", "player.html", "--dry-run", "--json", "--api-url", fake.apiUrl]);
      assert.deepEqual([full.code, full.stderr], [0, ""], full.stdout);
      assert.deepEqual(full.json.card, { title: "Café cube", description: "A Three.js scene.", image: "img/poster.jpg", image_alt: "A blue cube", player: "player.html", width: 1200, height: 630 });
      assert.deepEqual(Object.keys(full.json), ["ok", "dry_run", "type", "files", "file_count", "total_bytes", "card", "skipped", "warnings"]);
      const minimal = await run(["publish", site, ...card, "--dry-run", "--json", "--api-url", fake.apiUrl]);
      assert.deepEqual(minimal.json.card, { title: "A cube, in motion", image: "poster.png", width: 640, height: 480 });
      const none = await run(["publish", site, "--dry-run", "--json", "--api-url", fake.apiUrl]);
      assert.equal(Object.hasOwn(none.json, "card"), false);
      assert.equal(fake.requests.length, 0);
    });
  });

  it("lists the card after the files in human output", async () => {
    const r = await run(["publish", site, "--card-image", "img/poster.webp", "--card-title", "A cube", "--card-description", "Spinning.", "--card-alt", "A blue cube", "--card-player", "player.html", "--dry-run"]);
    assert.equal(r.code, 0, r.stderr);
    const lines = r.stdout.split("\n");
    assert.deepEqual(lines.slice(lines.indexOf("Card (would be requested):")), [
      "Card (would be requested):",
      "  title        A cube",
      "  description  Spinning.",
      "  image        img/poster.webp",
      "  image_alt    A blue cube",
      "  player       player.html",
      "  size         800x418",
      "",
    ]);
    const minimal = await run(["publish", site, ...card, "--dry-run"]);
    assert.ok(minimal.stdout.endsWith("Card (would be requested):\n  title        A cube, in motion\n  image        poster.png\n  player       the site root\n  size         640x480\n"), minimal.stdout);
  });
});

describe("the create request and result", () => {
  it("sends the canonical card as a top-level field and reports card_url next to url", async () => {
    await withFake({ cards: true }, async (fake) => {
      const r = await run(["publish", site, "--card-image", "poster.png", "--card-title", NFD_TITLE, "--card-alt", "A blue cube", "--json", "--api-url", fake.apiUrl]);
      assert.deepEqual([r.code, r.stderr], [0, ""], r.stdout);
      const [body] = createBodies(fake);
      assert.deepEqual(body?.card, { title: "Café cube", image: "poster.png", image_alt: "A blue cube", width: 640, height: 480 });
      assert.deepEqual(Object.keys(body ?? {}), ["type", "access", "files", "card"]);
      const artifact = fake.artifacts.get(r.json.id);
      assert.deepEqual(artifact?.card, body?.card);
      assert.equal(r.json.card_url, `http://sites.localhost:9/${r.json.id}/share`);
      const keys = Object.keys(r.json);
      assert.equal(keys.indexOf("card_url"), keys.indexOf("url") + 1);

      const human = await run(["publish", site, ...card, "--api-url", fake.apiUrl]);
      assert.equal(human.code, 0, human.stderr);
      const lines = human.stdout.split("\n");
      assert.match(lines[0] ?? "", /^URL {6}http:\/\/sites\.localhost:9\/([a-z2-7]{26})\/$/);
      const id = /\/([a-z2-7]{26})\//.exec(lines[0] ?? "")?.[1];
      assert.equal(lines[1], `Card     http://sites.localhost:9/${id}/share`);
    });
  });

  it("sends no card key at all without card options, and reports no card_url", async () => {
    await withFake({ cards: true }, async (fake) => {
      const published = await run(["publish", site, "--json", "--api-url", fake.apiUrl]);
      const shared = await run(["share", join(site, "notes.txt"), "--json", "--api-url", fake.apiUrl]);
      for (const r of [published, shared]) {
        assert.equal(r.code, 0, r.stdout);
        assert.equal(Object.hasOwn(r.json, "card_url"), false);
      }
      for (const request of creates(fake)) {
        assert.equal(Object.hasOwn(JSON.parse(request.body.toString()), "card"), false);
        assert.doesNotMatch(request.body.toString(), /"card"/);
      }
      const human = await run(["publish", site, "--api-url", fake.apiUrl]);
      assert.doesNotMatch(human.stdout, /^Card/m);
    });
  });

  it("sends the same card with the gateway, on every create retry and after a protocol fallback", async () => {
    const gateway = { limits: { anonymous: true, api_key: true, single_request_max_bytes: 104_857_600 }, admission: "all" } as const;
    const cases: { options: FakeOptions; protocols: (string | undefined)[]; sameKey: boolean }[] = [
      { options: { cards: true, gateway }, protocols: ["gateway-v1"], sameKey: true },
      { options: { cards: true, gateway, hooks: { create: (_req, { attempt }) => (attempt === 1 ? "drop-after-create" : null) } }, protocols: ["gateway-v1", "gateway-v1"], sameKey: true },
      { options: { cards: true, hooks: { create: (_req, { attempt }) => (attempt === 1 ? { status: 503, body: { error: { code: "service_unavailable" } } } : null) } }, protocols: [undefined, undefined], sameKey: true },
      { options: { cards: true, gateway, hooks: { create: (_req, { attempt }) => (attempt === 1 ? { status: 400, body: { error: { code: "upload_protocol_unsupported" } } } : null) } }, protocols: ["gateway-v1", undefined], sameKey: false },
    ];
    for (const { options, protocols, sameKey } of cases) {
      await withFake(options, async (fake) => {
        const r = await run(["publish", site, ...card, "--card-player", "player.html", "--json", "--api-url", fake.apiUrl]);
        assert.equal(r.code, 0, r.stdout);
        assert.equal(r.json.card_url, `http://sites.localhost:9/${r.json.id}/share`);
        const bodies = createBodies(fake);
        assert.deepEqual(bodies.map((b) => b.upload_protocol), protocols);
        for (const body of bodies) assert.deepEqual(body.card, { title: "A cube, in motion", image: "poster.png", player: "player.html", width: 640, height: 480 });
        const requests = creates(fake);
        if (sameKey) {
          assert.equal(new Set(requests.map((q) => q.body.toString())).size, 1);
          assert.equal(new Set(requests.map((q) => q.headers["idempotency-key"])).size, 1);
        }
      });
    }
  });
});

describe("a service without share cards", () => {
  it("refuses the card field (exit 5) with advice to publish without the card options", async () => {
    const fix = "Publish without `--card-image`, `--card-title` and the other card options, because this InstaHost service does not support share cards yet.";
    await withFake({}, async (fake) => {
      const json = await run(["publish", site, ...card, "--json", "--api-url", fake.apiUrl]);
      assert.deepEqual([json.code, json.stderr], [5, ""]);
      assert.deepEqual(json.json.error, {
        code: "invalid_request",
        message: "Unknown field card.",
        details: { field: "card" },
        fix,
        docs: `${fake.apiUrl}/docs/api/#error-invalid_request`,
        exit_code: 5,
      });
      const human = await run(["publish", site, ...card, "--api-url", fake.apiUrl]);
      assert.equal(human.code, 5);
      assert.deepEqual(human.stderr.split("\n").slice(0, 2), ["instahost: Unknown field card.", `  fix:  ${fix}`]);
      assert.equal(fake.artifacts.size, 0);
      // The same service still accepts a publish without a card.
      const plain = await run(["publish", site, "--json", "--api-url", fake.apiUrl]);
      assert.equal(plain.code, 0, plain.stdout);
    });
  });
});
