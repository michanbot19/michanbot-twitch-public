import type { TwitchEnvironment } from "../types.ts";
import { createUiSessionAuth } from "../ui/security.ts";

/** Minimum length for the ADMIN_TOKEN secret arming /admin. */
export const MIN_ADMIN_TOKEN_LENGTH = 16;

/**
 * /admin is only reachable when ADMIN_TOKEN secret is explicitly configured (>= 16 chars).
 * Deployments without ADMIN_TOKEN fail closed and return HTTP 404.
 */
export function isAdminAvailable(env: Pick<TwitchEnvironment, "ADMIN_TOKEN">): boolean {
  return (
    typeof env.ADMIN_TOKEN === "string" &&
    env.ADMIN_TOKEN.trim().length >= MIN_ADMIN_TOKEN_LENGTH
  );
}

const adminAuth = createUiSessionAuth({
  cookieName: "michanbot_admin",
  path: "/admin",
  ttlMs: 2 * 60 * 60 * 1000,
  csrfHeaderValue: "michanbot-admin"
});

export const verifyAdminToken = adminAuth.verifyToken;
export const createAdminSessionCookie = adminAuth.createSessionCookie;
export const clearAdminSessionCookie = adminAuth.clearSessionCookie;
export const verifyAdminSessionCookie = adminAuth.verifySessionCookie;
export const verifyAdminCsrf = adminAuth.verifyCsrf;
