// Share cards: publish --card-image <path> --card-title <text> adds the optional `card` object to
// the site's create request, which the service turns into the page at <site URL>share. The rules
// are src/vendor/cards.ts, a verbatim copy of those the API enforces, so the CLI checks the card
// locally before any request.
//
// - --card-image and --card-player name walked files: first as a path inside the published
//   directory, then relative to the current directory when that lands inside it. Both are matched
//   as manifest paths ("/"-separated, NFC), like the walk.
// - Without --card-size, the advertised player size is the poster's pixel size, read from its PNG,
//   GIF, JPEG or WebP header without any dependency.
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { inputError, usageError } from "./errors.ts";
import { type Card, CARD_MAX_DIMENSION, isSharePath, validateCard } from "./vendor/cards.ts";
import type { LocalFile, Skipped } from "./walk.ts";

export type { Card };

/** The card options, in the order the help and README list them. */
export const CARD_OPTIONS = ["card-image", "card-title", "card-description", "card-alt", "card-player", "card-size"] as const;
export type CardOption = (typeof CARD_OPTIONS)[number];

export interface CardOptions {
  image: string;
  title: string;
  description?: string;
  alt?: string;
  player?: string;
  /** From --card-size; absent means the poster's own pixel size. */
  size?: { width: number; height: number };
}

const CARD_SIZE = /^[1-9][0-9]*[xX][1-9][0-9]*$/;

/**
 * The card options of a publish, or null when none was given. Argument errors (exit 2): a card
 * option without both --card-image and --card-title, or a --card-size that is not <W>x<H>.
 */
export function parseCardOptions(values: Partial<Record<CardOption, string>>): CardOptions | null {
  if (!CARD_OPTIONS.some((option) => values[option] !== undefined)) return null;
  const { "card-image": image, "card-title": title, "card-size": rawSize } = values;
  if (image === undefined || title === undefined) {
    const missing = [image === undefined ? "--card-image" : null, title === undefined ? "--card-title" : null].filter(Boolean).join(" and ");
    throw usageError(`A share card needs both --card-image and --card-title; ${missing} ${missing.includes(" and ") ? "are" : "is"} missing.`);
  }
  let size: CardOptions["size"];
  if (rawSize !== undefined) {
    if (!CARD_SIZE.test(rawSize)) throw usageError("--card-size must be <W>x<H> in pixels, for example 640x480.");
    const [width, height] = rawSize.toLowerCase().split("x").map(Number) as [number, number];
    size = { width, height };
  }
  const { "card-description": description, "card-alt": alt, "card-player": player } = values;
  return {
    image,
    title,
    ...(description === undefined ? {} : { description }),
    ...(alt === undefined ? {} : { alt }),
    ...(player === undefined ? {} : { player }),
    ...(size ? { size } : {}),
  };
}

export interface ImageSize {
  width: number;
  height: number;
}

const startsWith = (b: Uint8Array, at: number, text: string) =>
  at + text.length <= b.length && Array.from(text).every((c, i) => b[at + i] === c.charCodeAt(0));
const positive = (width: number, height: number): ImageSize | null => (width >= 1 && height >= 1 ? { width, height } : null);

/** JPEG: walk the marker segments to the first frame header (SOF0 to SOF15, except DHT, JPG and DAC). */
function jpegSize(b: Uint8Array, view: DataView): ImageSize | null {
  let i = 2;
  while (i < b.length) {
    if (b[i] !== 0xff) return null;
    while (b[i] === 0xff) i++; // fill bytes before a marker
    const marker = b[i++];
    if (marker === undefined || marker === 0x00) return null;
    // Standalone markers have no length: TEM, RST0 to RST7 and SOI.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    // End of image, or the start of scan data, before any frame header.
    if (marker === 0xd9 || marker === 0xda) return null;
    if (i + 2 > b.length) return null;
    const length = view.getUint16(i);
    if (length < 2) return null;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      // Length (2), sample precision (1), height (2), width (2).
      if (length < 7 || i + 7 > b.length) return null;
      return positive(view.getUint16(i + 5), view.getUint16(i + 3));
    }
    i += length;
  }
  return null;
}

/** WebP: the first chunk after RIFF....WEBP is VP8 (lossy), VP8L (lossless) or VP8X (extended). */
function webpSize(b: Uint8Array, view: DataView): ImageSize | null {
  if (startsWith(b, 12, "VP8 ")) {
    // A key frame: a 3-byte frame tag whose low bit is 0, the start code 9d 01 2a, then 14-bit sizes.
    if (b.length < 30 || ((b[20] as number) & 1) !== 0 || b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
    return positive(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
  }
  if (startsWith(b, 12, "VP8L")) {
    // The signature 0x2f, then width - 1 and height - 1 in 14 bits each.
    if (b.length < 25 || b[20] !== 0x2f) return null;
    const bits = view.getUint32(21, true);
    return positive((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  if (startsWith(b, 12, "VP8X")) {
    // Flags (1), reserved (3), then canvas width - 1 and height - 1 in 24 bits each.
    if (b.length < 30) return null;
    const uint24 = (at: number) => (b[at] as number) | ((b[at + 1] as number) << 8) | ((b[at + 2] as number) << 16);
    return positive(uint24(24) + 1, uint24(27) + 1);
  }
  return null;
}

/** The pixel size in a PNG, GIF, JPEG or WebP header, or null when there is none to read. */
export function imageSize(bytes: Uint8Array): ImageSize | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // PNG: the signature, then the IHDR chunk, whose data starts with the width and height.
  if (startsWith(bytes, 0, "\x89PNG\r\n\x1a\n")) {
    return bytes.length >= 24 && startsWith(bytes, 12, "IHDR") ? positive(view.getUint32(16), view.getUint32(20)) : null;
  }
  // GIF: the logical screen width and height, little-endian.
  if (startsWith(bytes, 0, "GIF87a") || startsWith(bytes, 0, "GIF89a")) {
    return bytes.length >= 10 ? positive(view.getUint16(6, true), view.getUint16(8, true)) : null;
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return jpegSize(bytes, view);
  if (startsWith(bytes, 0, "RIFF") && startsWith(bytes, 8, "WEBP")) return webpSize(bytes, view);
  return null;
}

/** A path under root as a manifest path, or null when it is root itself or outside it. */
function manifestPath(root: string, target: string): string | null {
  const rel = relative(root, target);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return rel.split(sep).join("/").normalize("NFC");
}

interface Walked {
  files: LocalFile[];
  skipped: Skipped[];
}

/**
 * The manifest path a --card-image or --card-player value names: a path inside the published
 * directory, else one relative to the current directory that lands inside it. Refuses (exit 3) a
 * value that names no published file.
 */
export function resolveCardFile(value: string, option: "--card-image" | "--card-player", dir: string, walked: Walked): string {
  const root = resolve(dir);
  const candidates = [manifestPath(root, resolve(root, value)), manifestPath(root, resolve(value))];
  for (const path of candidates) if (path !== null && walked.files.some((f) => f.path === path)) return path;
  const skipped = walked.skipped.find((s) => candidates.includes(s.path));
  const why = skipped ? `it is skipped (${skipped.reason})` : `pass a path inside the directory, relative to it or to the current directory`;
  throw inputError("card_file_not_found", `${option} ${value} is not a file published from ${dir}: ${why}.`, { option, path: value, directory: dir });
}

const NOFOLLOW = constants.O_NOFOLLOW ?? 0;

/** The poster's pixel size from its header; refuses (exit 3) a size it cannot read or that exceeds the card limit. */
export async function posterSize(file: Pick<LocalFile, "path" | "absPath">): Promise<ImageSize> {
  let bytes: Uint8Array;
  let handle;
  try {
    handle = await open(file.absPath, constants.O_RDONLY | NOFOLLOW);
    bytes = await handle.readFile();
  } catch (err) {
    throw inputError("unreadable_file", `${file.path} cannot be read (${(err as NodeJS.ErrnoException).code ?? "error"}).`, { path: file.path });
  } finally {
    await handle?.close();
  }
  const size = imageSize(bytes);
  if (!size) {
    throw inputError("card_size_unknown", `The pixel size of ${file.path} cannot be read from its header; pass --card-size <W>x<H>.`, { path: file.path });
  }
  if (size.width > CARD_MAX_DIMENSION || size.height > CARD_MAX_DIMENSION) {
    throw inputError("card_size_unknown", `${file.path} is ${size.width}x${size.height} pixels, more than the card's ${CARD_MAX_DIMENSION}-pixel limit; pass --card-size <W>x<H>.`, { path: file.path, ...size });
  }
  return size;
}

const OPTION_FOR_FIELD: Record<string, string> = {
  "card.title": "--card-title",
  "card.description": "--card-description",
  "card.image": "--card-image",
  "card.image_alt": "--card-alt",
  "card.player": "--card-player",
  "card.width": "--card-size",
  "card.height": "--card-size",
};

/** The vendored rules' verdict, or a local refusal (exit 3) naming the field and its option. */
function checkCard(input: Record<string, unknown>, files: readonly { path: string; size: number }[]): Card {
  const check = validateCard(input, files);
  if (check.ok) return check.card;
  if (check.field === "card") {
    const paths = files.filter((f) => isSharePath(f.path)).map((f) => f.path);
    throw inputError("share_path_conflict", check.message, { field: check.field, paths: paths.slice(0, 20), count: paths.length });
  }
  const option = OPTION_FOR_FIELD[check.field];
  throw inputError("invalid_card", option ? `${option} is invalid: ${check.message}` : check.message, { field: check.field, ...(option ? { option } : {}) });
}

/**
 * The canonical card for a create request (text in NFC, optional fields left out), checked with
 * the API's own rules against the walked files. No request is made.
 */
export async function prepareCard(options: CardOptions, dir: string, walked: Walked): Promise<Card> {
  const image = resolveCardFile(options.image, "--card-image", dir, walked);
  const player = options.player === undefined ? undefined : resolveCardFile(options.player, "--card-player", dir, walked);
  const fields: Record<string, unknown> = {
    title: options.title,
    ...(options.description === undefined ? {} : { description: options.description }),
    image,
    ...(options.alt === undefined ? {} : { image_alt: options.alt }),
    ...(player === undefined ? {} : { player }),
  };
  const files = walked.files.map(({ path, size }) => ({ path, size }));
  if (options.size) return checkCard({ ...fields, ...options.size }, files);
  // Check everything but the size first, so a poster that is not an image is reported as such
  // rather than as a size the CLI cannot read.
  checkCard({ ...fields, width: 1, height: 1 }, files);
  const poster = walked.files.find((f) => f.path === image) as LocalFile;
  return checkCard({ ...fields, ...(await posterSize(poster)) }, files);
}

