/**
 * Fail with setup instructions instead of passing undefined/blank values to
 * Twitch APIs or silently selecting an implementation.
 * Never include a secret's current value in an exception.
 */
export function requireConfiguredString(value: unknown, name: string): string {
  if (typeof value === "string" && value.trim().length > 0) {
    return value;
  }

  const setup = name === "TWITCH_REDIRECT_URI"
    ? "Set vars.TWITCH_REDIRECT_URI in wrangler.jsonc (and register the same callback in Twitch Developer Console)."
    : name.startsWith("MODULE_")
      ? `Set vars.${name} in wrangler.jsonc or the Cloudflare Worker environment before deployment.`
      : `Run 'npx wrangler secret put ${name}' for the target Cloudflare Worker environment.`;

  throw new Error(`${name} is missing or empty. ${setup}`);
}

export function requireBindingMethod(
  binding: unknown,
  name: string,
  method: string,
  section: string
): void {
  if (
    typeof binding === "object" &&
    binding !== null &&
    typeof (binding as Record<string, unknown>)[method] === "function"
  ) {
    return;
  }
  throw new Error(
    `${name} binding is missing or invalid (requires ${method}()). Configure ${name} in wrangler.jsonc ${section} and redeploy.`
  );
}
