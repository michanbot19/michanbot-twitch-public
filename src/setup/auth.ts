import { createUiSessionAuth } from "../ui/security.ts";

const setupAuth = createUiSessionAuth({
  cookieName: "michanbot_setup",
  path: "/setup",
  ttlMs: 30 * 60 * 1000,
  csrfHeaderValue: "michanbot-setup"
});

export const verifySetupToken = setupAuth.verifyToken;
export const createSetupSessionCookie = setupAuth.createSessionCookie;
export const clearSetupSessionCookie = setupAuth.clearSessionCookie;
export const verifySetupSessionCookie = setupAuth.verifySessionCookie;
export const verifySetupCsrf = setupAuth.verifyCsrf;
