// A verbatim copy of the path rules the InstaHost API enforces on the server. Do not edit it
// here: changes start in the service, whose tests fail when this copy differs from its source.

// Share card rules shared by the InstaHost API and the CLI (docs/SHARE-CARDS-DESIGN.md section 3):
// the optional `card` object of a site create, which the sites Worker turns into the page at
// `<site URL>share`.
//
// This file must stay self-contained and runtime-neutral (no imports, no Node or Workers APIs).
// The CLI ships a verbatim copy, with a header naming where it came from, and the service's tests
// fail if that copy drifts from the rules the API enforces. The character rules repeat those of
// paths.ts, which a test keeps in step, so that file and its published copy stay unchanged.

/** The generated page's path. A site with a card may hold no file at this path or under it. */
export const SHARE_PATH = "share";

export const CARD_TITLE_MAX_CHARS = 70;
export const CARD_DESCRIPTION_MAX_CHARS = 200;
export const CARD_IMAGE_ALT_MAX_CHARS = 420;
/** 5 MiB, X's limit for a card image. */
export const CARD_IMAGE_MAX_BYTES = 5_242_880;
/** Largest advertised player width or height, in CSS pixels. */
export const CARD_MAX_DIMENSION = 4096;
export const CARD_IMAGE_EXTENSIONS: readonly string[] = [".png", ".jpg", ".jpeg", ".webp", ".gif"];
export const CARD_PLAYER_EXTENSIONS: readonly string[] = [".html", ".htm"];

/** A valid card, in its canonical form: text in NFC, optional fields left out when absent. */
export interface Card {
  title: string;
  description?: string;
  image: string;
  image_alt?: string;
  /** A manifest path; absent means the site root. */
  player?: string;
  width: number;
  height: number;
}

export type CardCheck = { ok: true; card: Card } | { ok: false; field: string; message: string };

const CARD_FIELDS = new Set(["title", "description", "image", "image_alt", "player", "width", "height"]);

// The character rules of paths.ts (C0 and C1 controls, line separators, and invisible characters
// outside the contexts text needs). Kept in step with it by packages/shared/test/cards.test.mjs.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/u;
const LINE_SEPARATOR = /[\u2028\u2029]/u;
const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
const ZWNJ = 0x200c;
const ZWJ = 0x200d;
const VS15 = 0xfe0e;
const VS16 = 0xfe0f;
const KEYCAP = 0x20e3;
const JOINER_NEIGHBOUR = /[\p{L}\p{M}\p{Extended_Pictographic}\p{Emoji_Modifier}]/u;
const EMOJI = /\p{Emoji}/u;
const LETTER_OR_SYMBOL = /[\p{L}\p{S}]/u;
/** At least one visible letter, number, punctuation mark or symbol. */
const VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u;

const isVariationSelector = (c: number) => (c >= 0xfe00 && c <= 0xfe0f) || (c >= 0xe0100 && c <= 0xe01ef);
const isVisible = (c: number | undefined): c is number => c !== undefined && !INVISIBLE.test(String.fromCodePoint(c)) && !CONTROL.test(String.fromCodePoint(c));
const isAsciiKeycapBase = (c: number) => (c >= 0x30 && c <= 0x39) || c === 0x23 || c === 0x2a;

/** The same verdict as paths.ts hasInvisibleCharacter for the same string. */
function hasInvisibleCharacter(text: string): boolean {
  if (!INVISIBLE.test(text)) return false;
  const cps = Array.from(text, (ch) => ch.codePointAt(0) as number);
  for (let i = 0; i < cps.length; i++) {
    const c = cps[i] as number;
    if (!INVISIBLE.test(String.fromCodePoint(c))) continue;
    const prev = cps[i - 1];
    const next = cps[i + 1];
    if (c === ZWNJ || c === ZWJ) {
      const prevOk = prev === VS16 || (isVisible(prev) && prev > 0x7f && JOINER_NEIGHBOUR.test(String.fromCodePoint(prev)));
      const nextOk = isVisible(next) && next > 0x7f && JOINER_NEIGHBOUR.test(String.fromCodePoint(next));
      if (prevOk && nextOk) continue;
      return true;
    }
    if (isVariationSelector(c) && isVisible(prev)) {
      if (c === VS15 || c === VS16) {
        if (prev > 0x7f ? EMOJI.test(String.fromCodePoint(prev)) : isAsciiKeycapBase(prev) && c === VS16 && next === KEYCAP) continue;
      } else if (prev > 0x7f && LETTER_OR_SYMBOL.test(String.fromCodePoint(prev))) continue;
    }
    return true;
  }
  return false;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Card text in NFC, or null when it breaks a rule: a well-formed string of 1 to `maxChars` code
 * points after NFC normalization, with at least one visible character and none of the path rules'
 * control, line-separator or invisible characters.
 */
export function cardText(value: unknown, maxChars: number): string | null {
  if (typeof value !== "string" || value.length === 0 || !value.isWellFormed()) return null;
  // Every code point is at most two UTF-16 units, and NFC rarely lengthens text: refuse huge input before normalizing.
  if (value.length > maxChars * 4) return null;
  const text = value.normalize("NFC");
  const chars = [...text].length;
  if (chars < 1 || chars > maxChars) return null;
  if (CONTROL.test(text) || LINE_SEPARATOR.test(text) || hasInvisibleCharacter(text) || !VISIBLE.test(text)) return null;
  return text;
}

/** True for the generated page's path and every path under it. */
export function isSharePath(path: string): boolean {
  return path === SHARE_PATH || path.startsWith(`${SHARE_PATH}/`);
}

const hasExtension = (path: string, extensions: readonly string[]) => {
  const lower = path.toLowerCase();
  return extensions.some((ext) => lower.endsWith(ext) && lower.length > ext.length && !lower.endsWith(`/${ext}`));
};

const fail = (field: string, message: string): CardCheck => ({ ok: false, field, message });

/**
 * Validates a site create's `card` against its validated manifest (paths already pass the path
 * rules). Returns the canonical card, or the first failing field in this order: the object and its
 * fields, title, description, image, image_alt, player, width, height, then file paths at `share`.
 */
export function validateCard(input: unknown, files: readonly { path: string; size: number }[]): CardCheck {
  if (!isObject(input)) return fail("card", "card must be an object.");
  for (const key of Object.keys(input)) if (!CARD_FIELDS.has(key)) return fail(`card.${key}`, `Unknown field card.${key}.`);
  const { title, description, image, image_alt: imageAlt, player, width, height } = input;

  // undefined: an optional field left out; null: a value that breaks the text rules.
  const text = (value: unknown, max: number, required: boolean): string | null | undefined =>
    value === undefined && !required ? undefined : cardText(value, max);
  const textRule = (field: string, max: number, required: boolean) =>
    `card.${field} ${required ? "is required and " : ""}must be 1 to ${max} characters of text with no control, line-break or invisible characters.`;

  const cleanTitle = text(title, CARD_TITLE_MAX_CHARS, true);
  if (!cleanTitle) return fail("card.title", textRule("title", CARD_TITLE_MAX_CHARS, true));
  const cleanDescription = text(description, CARD_DESCRIPTION_MAX_CHARS, false);
  if (cleanDescription === null) return fail("card.description", textRule("description", CARD_DESCRIPTION_MAX_CHARS, false));

  if (typeof image !== "string") return fail("card.image", "card.image is required and must be the path of an image in files.");
  const imageFile = files.find((f) => f.path === image);
  if (!imageFile) return fail("card.image", "card.image must be the path of a file in files.");
  if (!hasExtension(image, CARD_IMAGE_EXTENSIONS)) return fail("card.image", `card.image must end in ${CARD_IMAGE_EXTENSIONS.join(", ")}.`);
  if (imageFile.size > CARD_IMAGE_MAX_BYTES) return fail("card.image", `card.image may be at most ${CARD_IMAGE_MAX_BYTES} bytes.`);

  const cleanAlt = text(imageAlt, CARD_IMAGE_ALT_MAX_CHARS, false);
  if (cleanAlt === null) return fail("card.image_alt", textRule("image_alt", CARD_IMAGE_ALT_MAX_CHARS, false));

  if (player !== undefined) {
    if (typeof player !== "string" || !files.some((f) => f.path === player)) return fail("card.player", "card.player must be the path of an HTML file in files.");
    if (!hasExtension(player, CARD_PLAYER_EXTENSIONS)) return fail("card.player", `card.player must end in ${CARD_PLAYER_EXTENSIONS.join(" or ")}.`);
  }

  for (const [field, value] of [["width", width], ["height", height]] as const) {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > CARD_MAX_DIMENSION) {
      return fail(`card.${field}`, `card.${field} is required and must be an integer from 1 to ${CARD_MAX_DIMENSION}.`);
    }
  }

  if (files.some((f) => isSharePath(f.path))) {
    return fail("card", `A site with a card cannot hold a file at ${SHARE_PATH} or under ${SHARE_PATH}/, where its card page is served.`);
  }

  const card: Card = {
    title: cleanTitle,
    ...(cleanDescription === undefined ? {} : { description: cleanDescription }),
    image,
    ...(cleanAlt === undefined ? {} : { image_alt: cleanAlt }),
    ...(player === undefined ? {} : { player }),
    width: width as number,
    height: height as number,
  };
  return { ok: true, card };
}
