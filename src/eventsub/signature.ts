// The HMAC calculation and timestamp tolerance are unchanged.
const encoder = new TextEncoder();

export async function verifyTwitchSignature(
  request: Request,
  rawBody: string,
  secret: string
): Promise<boolean> {
  const messageId = request.headers.get(
    "Twitch-Eventsub-Message-Id"
  );

  const timestamp = request.headers.get(
    "Twitch-Eventsub-Message-Timestamp"
  );

  const signature = request.headers.get(
    "Twitch-Eventsub-Message-Signature"
  );

  if (
    !messageId ||
    !timestamp ||
    !signature ||
    !secret
  ) {
    return false;
  }

  const messageTime = Date.parse(timestamp);

  if (
    !Number.isFinite(messageTime) ||
    Math.abs(Date.now() - messageTime) >
      10 * 60 * 1000
  ) {
    return false;
  }

  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    {
      name: "HMAC",
      hash: "SHA-256"
    },
    false,
    ["sign"]
  );

  const signed = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(
      messageId + timestamp + rawBody
    )
  );

  const expected =
    "sha256=" +
    Array.from(new Uint8Array(signed))
      .map(byte =>
        byte.toString(16).padStart(2, "0")
      )
      .join("");

  if (expected.length !== signature.length) {
    return false;
  }

  let difference = 0;

  for (let i = 0; i < expected.length; i++) {
    difference |=
      expected.charCodeAt(i) ^
      signature.charCodeAt(i);
  }

  return difference === 0;
}
