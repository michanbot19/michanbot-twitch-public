/** Stable OAuth API for Worker routes and the shared Twitch API clients. */
export {
  BROADCASTER_REDEMPTIONS_SCOPE,
  BROADCASTER_REDEMPTIONS_TOKEN_KEY,
  BroadcasterRedemptionsTokenError,
  getBotAccessToken,
  getBroadcasterRedemptionsAccessToken
} from "./oauth/token.ts";
export type { BroadcasterRedemptionsTokenErrorReason } from "./oauth/token.ts";
export {
  BOT_OAUTH_TOKEN_KEY,
  OAUTH_SCHEDULED_REFRESH_BUFFER_MS,
  OAUTH_VALIDATION_CRON_STEP_MINUTES,
  OAUTH_VALIDATION_INTERVAL_MS,
  OAUTH_VALIDATION_RETRY_MS,
  OAUTH_VALIDATION_STATUS_KEY,
  clearObsoleteBroadcasterCredentials,
  loadOAuthValidationStatus,
  revokeStoredOAuthToken,
  revokeStoredOAuthTokenIfCurrent,
  runScheduledOAuthValidation,
  validateStoredOAuthToken,
  validateTwitchAccessToken
} from "./oauth/validation.ts";
export type {
  ConditionalRevokeResult,
  OAuthTokenRole,
  OAuthValidationEntry,
  OAuthValidationState,
  OAuthValidationStatusSnapshot,
  RevokeStoredOAuthTokenOptions,
  ScheduledOAuthValidationResult,
  TokenMaintenanceResult,
  TwitchTokenValidateOutcome
} from "./oauth/validation.ts";
export { startOAuth, startBroadcasterOAuth, finishOAuth } from "./oauth/handlers.ts";
