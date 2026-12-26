const encoder = new TextEncoder();

export const UI_CSP = [
  "default-src 'none'",
  "img-src https://static-cdn.jtvnw.net data:",
  "style-src 'unsafe-inline'",
  "script-src 'unsafe-inline'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'"
].join("; ");

export function uiSecurityHeaders(
  contentType: string,
  extra?: Record<string, string>
): Record<string, string> {
  return {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": UI_CSP,
    ...extra
  };
}

export function uiJsonResponse(
  data: unknown,
  status = 200,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: uiSecurityHeaders("application/json; charset=utf-8", extraHeaders)
  });
}

export function uiHtmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: uiSecurityHeaders("text/html; charset=utf-8")
  });
}

export function uiNotFoundResponse(): Response {
  return new Response("Not found", {
    status: 404,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }
  });
}

export async function readUiJsonBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const parsed = await request.json();
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fall through to validation error.
  }
  throw new Error("Invalid JSON request body.");
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");
}

function fromHex(hex: string): Uint8Array | null {
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2 !== 0) {
    return null;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.slice(i, i + 2), 16);
  }
  return bytes;
}

function randomHex(byteLength: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
  return Array.from(bytes)
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

function readCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) {
    return null;
  }
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex === -1) continue;
    if (trimmed.slice(0, eqIndex) === name) {
      return trimmed.slice(eqIndex + 1);
    }
  }
  return null;
}

/**
 * Timing-safe comparison of a submitted passphrase against the configured secret.
 * Uses a per-call random HMAC key so length differences and byte positions do not leak.
 */
export async function verifyTokenTimingSafe(
  submitted: string,
  expected: string
): Promise<boolean> {
  if (typeof submitted !== "string" || typeof expected !== "string" || !expected) {
    return false;
  }
  const randomKey = crypto.getRandomValues(new Uint8Array(32));
  const hmacKey = await crypto.subtle.importKey(
    "raw",
    randomKey,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
  const expectedMac = await crypto.subtle.sign("HMAC", hmacKey, encoder.encode(expected));
  return crypto.subtle.verify("HMAC", hmacKey, expectedMac, encoder.encode(submitted));
}

export interface UiSessionAuthOptions {
  readonly cookieName: string;
  readonly path: string;
  readonly ttlMs: number;
  readonly csrfHeaderValue: string;
}

export interface UiSessionAuth {
  verifyToken(submitted: string, expected: string): Promise<boolean>;
  createSessionCookie(secret: string, requestUrl: URL, now?: number): Promise<string>;
  clearSessionCookie(requestUrl: URL): string;
  verifySessionCookie(request: Request, secret: string, now?: number): Promise<boolean>;
  verifyCsrf(request: Request, url: URL): boolean;
}

/**
 * Factory creating HMAC-signed HttpOnly session cookie + CSRF helpers
 * shared across browser UI surfaces (/setup, /admin).
 */
export function createUiSessionAuth(options: UiSessionAuthOptions): UiSessionAuth {
  const { cookieName, path, ttlMs, csrfHeaderValue } = options;

  return {
    verifyToken: verifyTokenTimingSafe,

    async createSessionCookie(
      secret: string,
      requestUrl: URL,
      now = Date.now()
    ): Promise<string> {
      const payload = `${now}.${randomHex(16)}`;
      const key = await importHmacKey(secret);
      const sig = toHex(await crypto.subtle.sign("HMAC", key, encoder.encode(payload)));
      const secureFlag = requestUrl.protocol === "https:" ? "; Secure" : "";
      return `${cookieName}=${payload}.${sig}; Path=${path}; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(ttlMs / 1000)}${secureFlag}`;
    },

    clearSessionCookie(requestUrl: URL): string {
      const secureFlag = requestUrl.protocol === "https:" ? "; Secure" : "";
      return `${cookieName}=; Path=${path}; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag}`;
    },

    async verifySessionCookie(
      request: Request,
      secret: string,
      now = Date.now()
    ): Promise<boolean> {
      const raw = readCookieValue(request.headers.get("Cookie"), cookieName);
      if (!raw) {
        return false;
      }
      const parts = raw.split(".");
      if (parts.length !== 3) {
        return false;
      }
      const [issuedRaw, nonce, sigHex] = parts;
      const issuedAt = Number(issuedRaw);
      if (
        !Number.isFinite(issuedAt) ||
        !/^[0-9]+$/.test(issuedRaw) ||
        !/^[0-9a-f]{32}$/.test(nonce) ||
        issuedAt > now + 60_000 ||
        now - issuedAt > ttlMs
      ) {
        return false;
      }
      const sigBytes = fromHex(sigHex);
      if (!sigBytes) {
        return false;
      }
      const key = await importHmacKey(secret);
      return crypto.subtle.verify("HMAC", key, sigBytes, encoder.encode(`${issuedRaw}.${nonce}`));
    },

    verifyCsrf(request: Request, url: URL): boolean {
      if (request.headers.get("X-Requested-With") !== csrfHeaderValue) {
        return false;
      }
      const origin = request.headers.get("Origin");
      if (origin && origin !== url.origin) {
        return false;
      }
      return true;
    }
  };
}
