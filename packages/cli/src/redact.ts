// Masks credentials and signatures in diagnostics. Applied to every line
// written to stderr and to error messages; the result document itself carries the tokens the user
// asked for (including the private claim link) and is not masked.

const TOKEN = /\bih([dakuc])_[A-Za-z0-9_-]+/g;
const LINK_TOKEN = /\bihl_[A-Za-z0-9_.-]+/g;
const UPLOAD_OR_CLAIM_TOKEN = /ih([uc])_[A-Za-z0-9_-]{43}/g;
const SIGNED_PARAM = /\b(X-Amz-(?:Signature|Credential|Security-Token))=[^&\s"']+/gi;
const TOKEN_PARAM = /([?&]token=)[^&\s"']+/gi;
const BEARER = /\b(Bearer\s+)[^\s"']+/gi;
const INSTALLATION_AUTH = /\b(?:InstaHost\s+)?[A-Za-z0-9_-]{43}\.\d+\.[A-Za-z0-9_-]{22}\.(?:-|[a-f0-9-]{36})\.(?:[A-Za-z0-9_-]{86}|\*{3})/gi;
const LINK_FRAGMENT = /(\/link\/#)[^\s"'<>]+/gi;

/** Recovery may expose delete and access tokens. Upload and claim credentials are private to other flows. */
export function redactUploadAndClaimTokens(text: string): string {
  return text.replace(UPLOAD_OR_CLAIM_TOKEN, "ih$1_***");
}

/** Masks credentials without swallowing placeholders in guidance such as `Bearer <token>`. */
export function redactCredentials(text: string): string {
  return redactParameters(redactUploadAndClaimTokens(text)
    .replace(TOKEN, (_m, kind: string) => `ih${kind}_***`)
    .replace(LINK_TOKEN, "ihl_***"));
}

/** A content URL must stay usable for names like ihd_report.pdf. Mask full credentials in its path. */
export function redactContentUrl(url: string): string {
  return redactParameters(url.replace(/ih([dakuc])_[\w-]{43,}/g, "ih$1_***").replace(/ihl_[\w.-]{43,}/g, "ihl_***"))
    .replace(BEARER, "$1***");
}

function redactParameters(text: string): string {
  return text
    .replace(SIGNED_PARAM, "$1=***")
    .replace(TOKEN_PARAM, "$1***")
    .replace(INSTALLATION_AUTH, "***")
    .replace(LINK_FRAGMENT, "$1***");
}

export function redact(text: string): string {
  return redactCredentials(text).replace(BEARER, "$1***");
}

/** A URL safe for diagnostics: origin and path only (no query string, which may hold a signature). */
export function describeUrl(url: string): string {
  try {
    const u = new URL(url);
    return redact(`${u.origin}${u.pathname}`);
  } catch {
    return "<invalid url>";
  }
}
