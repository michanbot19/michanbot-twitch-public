import type {
  BrainDiagnosticCheck,
  BrainDiagnosticStep,
  BrainHealthDiagnostics,
  BrainModelDiagnostic,
  BrainTwitchReplyDiagnostic,
  TwitchEnvironment
} from "../types.ts";
import { getTwitchIdentity, resolveEffectiveEnv, type TwitchIdentity } from "../config/identity.ts";
import { getTwitchInstructions } from "../platform-instructions.ts";
import { getBotAccessToken } from "../oauth/token.ts";
import {
  isValidEventSubSecretFormat,
  listEventSubSubscriptionsForCallback,
  mintTwitchAppAccessToken,
  type SafeEventSubSummary
} from "../setup/twitch-api.ts";
import {
  TWITCH_FEATURES,
  loadTwitchFeatureFlags,
  resolveFeatureEnabledFlag
} from "./features.ts";
import { describeTwitchModuleConfiguration } from "../modules/status.ts";
import { twitchEventToMessage } from "../eventsub/normalize.ts";
import { attachSupplementaryEmoteContext } from "../eventsub/queue.ts";
import { classifyQueuedMessage } from "../triggers.ts";

const TWITCH_VALIDATE_URL = "https://id.twitch.tv/oauth2/validate";
const REQUIRED_BOT_CHAT_SCOPES = ["user:read:chat", "user:write:chat", "user:bot"] as const;
const MAX_DEBUG_TEST_MESSAGE_LENGTH = 500;

export interface AdminDebugHealthReport {
  readonly ok: boolean;
  readonly checkedAt: number;
  readonly summary: string;
  readonly counts: {
    readonly ok: number;
    readonly warn: number;
    readonly fail: number;
  };
  readonly botLogin: string | null;
  readonly broadcasterLogin: string | null;
  readonly brainBotLogin: string | null;
  readonly chatEventSubActive: boolean;
  readonly models: readonly BrainModelDiagnostic[];
  readonly twitchChecks: readonly BrainDiagnosticCheck[];
  readonly brainChecks: readonly BrainDiagnosticCheck[];
}

export interface AdminDebugTestResult {
  readonly ok: boolean;
  readonly failedStage: string | null;
  readonly reason: string;
  readonly fix?: string;
  readonly testMessage: string;
  readonly channelLogin: string | null;
  readonly botLogin: string | null;
  readonly replyText: string | null;
  readonly model: string | null;
  readonly delivered: boolean;
  readonly twitchMessageId: string | null;
  readonly chatEventSubWarning: string | null;
  readonly totalDurationMs: number;
  readonly steps: readonly BrainDiagnosticStep[];
}

interface TwitchValidateResponse {
  client_id?: string;
  login?: string;
  scopes?: string[] | null;
  user_id?: string;
  expires_in?: number;
}

function scrubPossibleSecrets(text: string): string {
  return text
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/OAuth\s+\S+/gi, "OAuth [redacted]")
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, "[redacted-api-key]")
    .slice(0, 240);
}

function safeErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) {
    return scrubPossibleSecrets(error.message.trim());
  }
  return "Unexpected error";
}

function isRpcMethodMissingError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error || "");
  return /not a function|does not have a method|no such method|unimplemented/i.test(msg);
}

function describeEventSubStatusFailure(status: string): { reason: string; fix: string } {
  switch (status) {
    case "authorization_revoked":
      return {
        reason: "Twitch revoked the Chat EventSub subscription because the broadcaster or bot authorization was revoked.",
        fix: "Reconnect Streamer and Bot accounts in Core, then open Mention Replies → Permissions / Set up EventSub to re-enable it."
      };
    case "notification_failures_exceeded":
      return {
        reason: "Twitch disabled the Chat EventSub webhook after repeated delivery errors (notification_failures_exceeded).",
        fix: "Verify TWITCH_EVENTSUB_SECRET and Worker health, then open Mention Replies → Permissions to re-register EventSub."
      };
    case "webhook_callback_verification_failed":
      return {
        reason: "Twitch could not verify this Worker's /twitch webhook URL (webhook_callback_verification_failed).",
        fix: "Confirm TWITCH_EVENTSUB_SECRET is set (10–100 ASCII characters) and re-enable EventSub in Mention Replies."
      };
    case "webhook_callback_verification_pending":
      return {
        reason: "Chat EventSub is still waiting for Twitch webhook verification (webhook_callback_verification_pending).",
        fix: "Wait a few seconds and refresh. If it stays pending, re-enable EventSub in Mention Replies."
      };
    case "user_removed":
      return {
        reason: "Twitch disabled Chat EventSub because the channel or bot user account was removed or suspended.",
        fix: "Check both Twitch accounts in Core and re-enable EventSub in Mention Replies."
      };
    default:
      return {
        reason: `Chat EventSub subscription is not active (status: ${status}).`,
        fix: "Open Mention Replies → Permissions / Set up EventSub to re-enable channel.chat.message."
      };
  }
}

function eventSubMatchesIdentity(
  sub: SafeEventSubSummary,
  type: string,
  identity: TwitchIdentity
): boolean {
  if (sub.type !== type) return false;
  if (type === "channel.chat.message") {
    return (
      sub.condition.broadcaster_user_id === identity.broadcasterId &&
      sub.condition.user_id === identity.botId
    );
  }
  if (type === "channel.channel_points_custom_reward_redemption.add") {
    return sub.condition.broadcaster_user_id === identity.broadcasterId;
  }
  if (type === "channel.follow") {
    return (
      sub.condition.broadcaster_user_id === identity.broadcasterId &&
      sub.condition.moderator_user_id === identity.botId
    );
  }
  return false;
}

function summarizeChatEventSub(
  subs: readonly SafeEventSubSummary[],
  identity: TwitchIdentity,
  callbackUrl: string
): { active: boolean; status: "ok" | "fail"; summary: string; fix?: string } {
  const allChatSubs = subs.filter(sub => sub.type === "channel.chat.message");
  const matching = allChatSubs.filter(sub => eventSubMatchesIdentity(sub, "channel.chat.message", identity));
  const enabledMatch = matching.find(sub => sub.status === "enabled");
  if (enabledMatch) {
    return {
      active: true,
      status: "ok",
      summary: `Chat EventSub (channel.chat.message) is enabled for #${identity.broadcasterLogin} as @${identity.botLogin}.`
    };
  }
  if (matching.length > 0) {
    const details = describeEventSubStatusFailure(matching[0].status || "unknown");
    return {
      active: false,
      status: "fail",
      summary: details.reason,
      fix: details.fix
    };
  }
  if (allChatSubs.length > 0) {
    return {
      active: false,
      status: "fail",
      summary: `Chat EventSub is registered for a different broadcaster/bot ID than @${identity.broadcasterLogin} / @${identity.botLogin}, so Twitch events are ignored.`,
      fix: "Open Mention Replies → Set up EventSub to register channel.chat.message for your current accounts."
    };
  }
  return {
    active: false,
    status: "fail",
    summary: `No Chat EventSub (channel.chat.message) subscription is registered for ${callbackUrl}. Twitch is not forwarding chat messages to this bot.`,
    fix: "Open Mention Replies → Set up EventSub to enable Twitch chat listening."
  };
}

function isEmotesConfigError(msg: string): boolean {
  return (
    msg.startsWith("Twitch emotes configuration") ||
    msg.startsWith("MODULE_EMOTES") ||
    msg.includes("required module emotes")
  );
}

/**
 * Live read-only health checks across both michanbot-twitch and michanbot-brain.
 * Does not spend Gemini tokens, post to Twitch chat, or expose secrets/persona text.
 */
export async function runAdminHealthDiagnostics(
  env: TwitchEnvironment,
  url: URL,
  requestFn: typeof fetch = fetch,
  options: { now?: () => number } = {}
): Promise<AdminDebugHealthReport> {
  const nowFn = typeof options.now === "function" ? options.now : Date.now;
  const checkedAt = nowFn();
  const effectiveEnv = await resolveEffectiveEnv(env, url);
  const twitchChecks: BrainDiagnosticCheck[] = [];
  const brainChecks: BrainDiagnosticCheck[] = [];

  // 1. Twitch secrets
  const missingSecrets: string[] = [];
  const hasClientId = typeof effectiveEnv.TWITCH_CLIENT_ID === "string" && effectiveEnv.TWITCH_CLIENT_ID.trim().length > 0;
  const hasClientSecret = typeof effectiveEnv.TWITCH_CLIENT_SECRET === "string" && effectiveEnv.TWITCH_CLIENT_SECRET.trim().length > 0;
  const hasEventSubSecret = typeof effectiveEnv.TWITCH_EVENTSUB_SECRET === "string" && effectiveEnv.TWITCH_EVENTSUB_SECRET.trim().length > 0;
  const validEventSubSecret = isValidEventSubSecretFormat(effectiveEnv.TWITCH_EVENTSUB_SECRET);

  if (!hasClientId) missingSecrets.push("TWITCH_CLIENT_ID");
  if (!hasClientSecret) missingSecrets.push("TWITCH_CLIENT_SECRET");
  if (!hasEventSubSecret) missingSecrets.push("TWITCH_EVENTSUB_SECRET");

  if (missingSecrets.length > 0) {
    twitchChecks.push({
      id: "twitch_secrets",
      label: "Twitch App Secrets",
      status: "fail",
      summary: `Missing required Twitch secret(s): ${missingSecrets.join(", ")}.`,
      fix: "Add the missing secrets in Cloudflare Dashboard → michanbot-twitch → Settings → Variables and Secrets."
    });
  } else if (!validEventSubSecret) {
    twitchChecks.push({
      id: "twitch_secrets",
      label: "Twitch App Secrets",
      status: "fail",
      summary: "TWITCH_EVENTSUB_SECRET has an invalid format (Twitch requires 10–100 printable ASCII characters).",
      fix: "Update TWITCH_EVENTSUB_SECRET in Cloudflare Dashboard to a 10–100 character ASCII secret, then re-register EventSub in Core."
    });
  } else {
    twitchChecks.push({
      id: "twitch_secrets",
      label: "Twitch App Secrets",
      status: "ok",
      summary: "TWITCH_CLIENT_ID, TWITCH_CLIENT_SECRET, and TWITCH_EVENTSUB_SECRET are configured."
    });
  }

  // 2. Twitch identity
  let identity: TwitchIdentity | null = null;
  try {
    identity = getTwitchIdentity(effectiveEnv);
    if (identity.broadcasterId === identity.botId) {
      twitchChecks.push({
        id: "twitch_identity",
        label: "Streamer & Bot Accounts",
        status: "fail",
        summary: `Streamer and Bot are set to the same Twitch account (@${identity.botLogin}). The bot ignores its own messages, so it will never reply to you.`,
        fix: "Open Core → Change Usernames and configure a separate Twitch account for the Bot."
      });
    } else {
      twitchChecks.push({
        id: "twitch_identity",
        label: "Streamer & Bot Accounts",
        status: "ok",
        summary: `Channel #${identity.broadcasterLogin} with bot @${identity.botLogin}.`
      });
    }
  } catch (error) {
    twitchChecks.push({
      id: "twitch_identity",
      label: "Streamer & Bot Accounts",
      status: "fail",
      summary: `Twitch accounts are not configured (${safeErrorMessage(error)}).`,
      fix: "Open Core → Twitch Accounts and save your Streamer and Bot usernames."
    });
  }

  // 3. Platform instructions & emotes in TWITCH_CONFIG KV
  if (typeof effectiveEnv.TWITCH_CONFIG?.get !== "function") {
    twitchChecks.push({
      id: "twitch_instructions",
      label: "Platform Instructions & Emotes (KV)",
      status: "fail",
      summary: "TWITCH_CONFIG KV binding is missing on michanbot-twitch.",
      fix: "Bind the TWITCH_CONFIG KV namespace to michanbot-twitch in Cloudflare Dashboard."
    });
  } else {
    try {
      const composed = await getTwitchInstructions(effectiveEnv);
      twitchChecks.push({
        id: "twitch_instructions",
        label: "Platform Instructions & Emotes (KV)",
        status: "ok",
        summary: `Twitch instructions and emote config are valid (${composed.length.toLocaleString()} chars with adapter context).`
      });
    } catch (error) {
      const msg = safeErrorMessage(error);
      twitchChecks.push({
        id: "twitch_instructions",
        label: "Platform Instructions & Emotes (KV)",
        status: "fail",
        summary: `Twitch instructions or emote config failed validation: ${msg}`,
        fix: isEmotesConfigError(msg)
          ? "Open Emotes and fix or re-save the emote configuration."
          : "Open Core → Platform Instructions, write your Twitch chat instructions, and click Save Instructions."
      });
    }
  }

  const featureFlags = await loadTwitchFeatureFlags(effectiveEnv);
  const coreEnabled = resolveFeatureEnabledFlag("core", featureFlags.core);
  const mentionsEnabled = resolveFeatureEnabledFlag("mentions", featureFlags.mentions);
  const followsEnabled = coreEnabled && resolveFeatureEnabledFlag("follows", featureFlags.follows);

  if (!coreEnabled) {
    twitchChecks.push({
      id: "twitch_core_switch",
      label: "Core Master Switch",
      status: "fail",
      summary: "Core master kill switch is turned off. All Twitch features (Mention Replies, Emotes, Point Redemption, Follower Greeting, and Break Reminder) are paused.",
      fix: "Open Core and turn on the master switch to resume bot features."
    });
  } else if (!mentionsEnabled) {
    twitchChecks.push({
      id: "twitch_mentions_switch",
      label: "Mention Replies Switch",
      status: "warn",
      summary: "Mention Replies is turned off, so incoming @mentions in Twitch chat will not trigger replies.",
      fix: "Open Mention Replies and switch it on if you want the bot to reply to @mentions."
    });
  }

  // 4. Live Bot OAuth token check (refresh if expired + validate against id.twitch.tv/oauth2/validate)
  const checkBotOAuth = async (): Promise<BrainDiagnosticCheck> => {
    let accessToken: string;
    try {
      accessToken = await getBotAccessToken(effectiveEnv, requestFn);
    } catch (error) {
      const msg = safeErrorMessage(error);
      return {
        id: "twitch_bot_oauth",
        label: "Bot OAuth Token & Scopes (Live)",
        status: "fail",
        summary: `Bot OAuth token is unavailable or could not refresh (${msg}).`,
        fix: "Open Core → Bot Account → Copy Login URL, open it in an Incognito window, and sign in with your bot Twitch account."
      };
    }

    let response: Response;
    try {
      response = await requestFn(TWITCH_VALIDATE_URL, {
        headers: { Authorization: `OAuth ${accessToken}` },
        signal: AbortSignal.timeout(10000)
      });
    } catch (error) {
      return {
        id: "twitch_bot_oauth",
        label: "Bot OAuth Token & Scopes (Live)",
        status: "fail",
        summary: `Could not reach Twitch OAuth validation endpoint (${safeErrorMessage(error)}).`,
        fix: "Retry in a moment. If this persists, reconnect the Bot Account in Core."
      };
    }

    if (response.status === 401) {
      return {
        id: "twitch_bot_oauth",
        label: "Bot OAuth Token & Scopes (Live)",
        status: "fail",
        summary: "Twitch rejected the Bot OAuth token (HTTP 401 — revoked or expired).",
        fix: "Open Core → Bot Account → Copy Login URL, open it in an Incognito window, and reconnect your bot Twitch account."
      };
    }

    if (!response.ok) {
      return {
        id: "twitch_bot_oauth",
        label: "Bot OAuth Token & Scopes (Live)",
        status: "fail",
        summary: `Twitch OAuth token validation returned HTTP ${response.status}.`,
        fix: "Try refreshing in a moment, or reconnect the Bot Account in Core."
      };
    }

    let payload: TwitchValidateResponse;
    try {
      payload = await response.json() as TwitchValidateResponse;
    } catch {
      return {
        id: "twitch_bot_oauth",
        label: "Bot OAuth Token & Scopes (Live)",
        status: "fail",
        summary: "Twitch OAuth validation returned an unreadable response.",
        fix: "Try refreshing in a moment."
      };
    }

    if (hasClientId && payload.client_id && payload.client_id !== effectiveEnv.TWITCH_CLIENT_ID.trim()) {
      return {
        id: "twitch_bot_oauth",
        label: "Bot OAuth Token & Scopes (Live)",
        status: "fail",
        summary: "The stored Bot OAuth token belongs to a different Twitch Client ID than TWITCH_CLIENT_ID.",
        fix: "Open Core → Bot Account and reconnect the bot account so it is authorized for the current Twitch app."
      };
    }

    if (identity && payload.user_id && payload.user_id !== identity.botId) {
      const actualLogin = typeof payload.login === "string" && payload.login.trim()
        ? `@${payload.login.trim()}`
        : `user ID ${payload.user_id}`;
      return {
        id: "twitch_bot_oauth",
        label: "Bot OAuth Token & Scopes (Live)",
        status: "fail",
        summary: `The Bot OAuth token is signed in as ${actualLogin}, NOT the configured bot @${identity.botLogin}!`,
        fix: "Open Core → Bot Account → Copy Login URL, open an Incognito window, and log in with the BOT Twitch account (not your streamer account)."
      };
    }

    const grantedScopes = Array.isArray(payload.scopes) ? payload.scopes.map(String) : [];
    const missingChatScopes = REQUIRED_BOT_CHAT_SCOPES.filter(scope => !grantedScopes.includes(scope));
    if (missingChatScopes.length > 0) {
      return {
        id: "twitch_bot_oauth",
        label: "Bot OAuth Token & Scopes (Live)",
        status: "fail",
        summary: `Bot OAuth token is missing required chat scope(s): ${missingChatScopes.join(", ")}.`,
        fix: "Open Core → Bot Account → Reconnect (in Incognito) to grant all required chat scopes."
      };
    }

    if (followsEnabled && !grantedScopes.includes("moderator:read:followers")) {
      return {
        id: "twitch_bot_oauth",
        label: "Bot OAuth Token & Scopes (Live)",
        status: "warn",
        summary: "Bot chat token is valid (chat replies work), but Follower Greeting is enabled without moderator:read:followers scope.",
        fix: "Open Follower Greeting → Permissions and reconnect the Bot Account if you want follower greetings."
      };
    }

    const loginLabel = typeof payload.login === "string" && payload.login.trim()
      ? `@${payload.login.trim()}`
      : (identity ? `@${identity.botLogin}` : "bot account");
    return {
      id: "twitch_bot_oauth",
      label: "Bot OAuth Token & Scopes (Live)",
      status: "ok",
      summary: `Live Twitch token valid for ${loginLabel} with required chat scopes (${REQUIRED_BOT_CHAT_SCOPES.join(", ")}).`
    };
  };

  // 5. Live Twitch EventSub check
  const callbackUrl = `${url.origin}/twitch`;
  const checkEventSub = async (): Promise<{ check: BrainDiagnosticCheck; chatActive: boolean }> => {
    if (!hasClientId || !hasClientSecret) {
      return {
        chatActive: false,
        check: {
          id: "twitch_eventsub",
          label: "Twitch EventSub Webhooks (Live)",
          status: "fail",
          summary: "Cannot inspect EventSub because TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET are missing.",
          fix: "Configure TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET in Cloudflare Secrets first."
        }
      };
    }

    if (!identity) {
      return {
        chatActive: false,
        check: {
          id: "twitch_eventsub",
          label: "Twitch EventSub Webhooks (Live)",
          status: "fail",
          summary: "Cannot verify EventSub subscriptions until Streamer and Bot accounts are configured.",
          fix: "Save your Streamer and Bot usernames in Core first."
        }
      };
    }

    try {
      const appToken = await mintTwitchAppAccessToken(
        effectiveEnv.TWITCH_CLIENT_ID,
        effectiveEnv.TWITCH_CLIENT_SECRET,
        requestFn
      );
      const subs = await listEventSubSubscriptionsForCallback(
        effectiveEnv.TWITCH_CLIENT_ID,
        appToken,
        callbackUrl,
        requestFn
      );

      const chat = summarizeChatEventSub(subs, identity, callbackUrl);
      if (!chat.active) {
        return {
          chatActive: false,
          check: {
            id: "twitch_eventsub",
            label: "Twitch EventSub Webhooks (Live)",
            status: "fail",
            summary: chat.summary,
            fix: chat.fix
          }
        };
      }

      // Check optional enabled features for stale/missing EventSub without failing Core chat.
      const featureWarnings: string[] = [];
      for (const spec of TWITCH_FEATURES) {
        if (spec.locked || spec.id === "core" || spec.id === "mentions" || !spec.eventSubType) continue;
        const enabled = coreEnabled && resolveFeatureEnabledFlag(spec.id, featureFlags[spec.id]);
        if (!enabled) continue;
        // Only warn if the user explicitly turned on a feature (for default-true redemptions, only warn if rules exist or flag explicitly true).
        if (spec.id === "redemptions" && !featureFlags.redemptions) continue;
        const match = subs.find(
          sub => eventSubMatchesIdentity(sub, spec.eventSubType!, identity!) && sub.status === "enabled"
        );
        if (!match) {
          featureWarnings.push(`${spec.label} (${spec.eventSubType})`);
        }
      }

      if (featureWarnings.length > 0) {
        return {
          chatActive: true,
          check: {
            id: "twitch_eventsub",
            label: "Twitch EventSub Webhooks (Live)",
            status: "warn",
            summary: `Chat EventSub is active, but optional enabled feature subscription(s) are inactive: ${featureWarnings.join(", ")}.`,
            fix: "Open the affected feature tab and click Permissions to re-enable its EventSub subscription."
          }
        };
      }

      return {
        chatActive: true,
        check: {
          id: "twitch_eventsub",
          label: "Twitch EventSub Webhooks (Live)",
          status: "ok",
          summary: chat.summary
        }
      };
    } catch (error) {
      return {
        chatActive: false,
        check: {
          id: "twitch_eventsub",
          label: "Twitch EventSub Webhooks (Live)",
          status: "fail",
          summary: `Unable to check Twitch EventSub subscriptions: ${safeErrorMessage(error)}`,
          fix: "Verify TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET match your Twitch Developer Console app."
        }
      };
    }
  };

  // 6. Queue, D1 & Modules check
  const checkBindingsAndModules = async (): Promise<BrainDiagnosticCheck> => {
    const problems: string[] = [];
    if (typeof effectiveEnv.MICHANBOT_QUEUE?.send !== "function") {
      problems.push("MICHANBOT_QUEUE producer binding is missing");
    }
    const moduleStatus = describeTwitchModuleConfiguration(effectiveEnv);
    if (!moduleStatus.configurationValid) {
      const invalidModules = Object.entries(moduleStatus.modules)
        .filter(([, desc]) => !desc.valid)
        .map(([name]) => `MODULE_${name.toUpperCase()}`);
      problems.push(`invalid or missing module var(s): ${invalidModules.join(", ")}`);
    }
    if (typeof effectiveEnv.TWITCH_REMINDERS_DB?.prepare !== "function") {
      problems.push("TWITCH_REMINDERS_DB D1 binding is missing");
    } else {
      try {
        await effectiveEnv.TWITCH_REMINDERS_DB.prepare("SELECT 1").bind().all();
      } catch (error) {
        problems.push(`TWITCH_REMINDERS_DB query failed (${safeErrorMessage(error)})`);
      }
    }

    if (problems.length > 0) {
      return {
        id: "twitch_bindings",
        label: "Queue, D1 & Modules",
        status: "fail",
        summary: `Twitch Worker binding/module issue(s): ${problems.join("; ")}.`,
        fix: "Check MICHANBOT_QUEUE, TWITCH_REMINDERS_DB, and MODULE_* settings on michanbot-twitch."
      };
    }

    return {
      id: "twitch_bindings",
      label: "Queue, D1 & Modules",
      status: "ok",
      summary: "MICHANBOT_QUEUE, TWITCH_REMINDERS_DB (D1), and Twitch modules are ready."
    };
  };

  // 7. Brain health RPC
  const checkBrain = async (): Promise<{
    brainReport: BrainHealthDiagnostics | null;
    connectionCheck: BrainDiagnosticCheck;
  }> => {
    if (!effectiveEnv.MICHANBOT_BRAIN) {
      return {
        brainReport: null,
        connectionCheck: {
          id: "brain_connection",
          label: "Twitch → Brain Service Binding",
          status: "fail",
          summary: "MICHANBOT_BRAIN service binding is missing on michanbot-twitch.",
          fix: "Bind michanbot-brain as MICHANBOT_BRAIN in michanbot-twitch Settings → Bindings."
        }
      };
    }

    if (typeof effectiveEnv.MICHANBOT_BRAIN.getHealthDiagnostics !== "function") {
      return {
        brainReport: null,
        connectionCheck: {
          id: "brain_connection",
          label: "Twitch → Brain Service Binding",
          status: "warn",
          summary: "MICHANBOT_BRAIN is bound, but this Brain deployment does not support live diagnostics yet.",
          fix: "Deploy/merge the updated michanbot-brain Worker first, then refresh."
        }
      };
    }

    try {
      const report = await effectiveEnv.MICHANBOT_BRAIN.getHealthDiagnostics();
      if (!report || !Array.isArray(report.checks)) {
        return {
          brainReport: null,
          connectionCheck: {
            id: "brain_connection",
            label: "Twitch → Brain Service Binding",
            status: "fail",
            summary: "Brain returned an unexpected diagnostics response.",
            fix: "Make sure both michanbot-brain and michanbot-twitch are deployed to the latest version."
          }
        };
      }
      return {
        brainReport: report,
        connectionCheck: {
          id: "brain_connection",
          label: "Twitch → Brain Service Binding",
          status: "ok",
          summary: "Connected to michanbot-brain via service binding RPC."
        }
      };
    } catch (error) {
      if (isRpcMethodMissingError(error)) {
        return {
          brainReport: null,
          connectionCheck: {
            id: "brain_connection",
            label: "Twitch → Brain Service Binding",
            status: "warn",
            summary: "Connected to michanbot-brain, but it does not expose getHealthDiagnostics() yet.",
            fix: "Deploy/merge the updated michanbot-brain Worker first, then refresh."
          }
        };
      }
      return {
        brainReport: null,
        connectionCheck: {
          id: "brain_connection",
          label: "Twitch → Brain Service Binding",
          status: "fail",
          summary: `Could not reach michanbot-brain (${safeErrorMessage(error)}).`,
          fix: "Verify michanbot-brain is deployed in the same Cloudflare account and bound as MICHANBOT_BRAIN."
        }
      };
    }
  };

  // Run independent live checks in parallel to stay fast and responsive.
  const [botOAuthCheck, eventSubResult, bindingsCheck, brainResult] = await Promise.all([
    checkBotOAuth(),
    checkEventSub(),
    checkBindingsAndModules(),
    checkBrain()
  ]);

  twitchChecks.push(botOAuthCheck, eventSubResult.check, bindingsCheck);
  brainChecks.push(brainResult.connectionCheck);

  const brainReport = brainResult.brainReport;
  const brainBotLogin = brainReport?.botLogin ?? null;

  if (brainReport) {
    if (identity && brainBotLogin) {
      const matches = identity.botLogin.toLowerCase() === brainBotLogin.toLowerCase();
      brainChecks.push({
        id: "brain_bot_login_match",
        label: "Bot Username Match (Twitch ↔ Brain)",
        status: matches ? "ok" : "fail",
        summary: matches
          ? `Both Workers agree on bot handle @${identity.botLogin}.`
          : `Bot username mismatch! Twitch expects @${identity.botLogin}, but Brain's BOT_LOGIN is @${brainBotLogin}. Brain will silently ignore all @${identity.botLogin} mentions!`,
        ...(matches
          ? {}
          : {
              fix: `Set BOT_LOGIN to "${identity.botLogin}" in michanbot-brain (Cloudflare Dashboard → Settings → Variables and Secrets), or change Bot Username in Core.`
            })
      });
    }
    brainChecks.push(...brainReport.checks);
  }

  const allChecks = [...twitchChecks, ...brainChecks];
  const counts = {
    ok: allChecks.filter(c => c.status === "ok").length,
    warn: allChecks.filter(c => c.status === "warn").length,
    fail: allChecks.filter(c => c.status === "fail").length
  };

  const summary = counts.fail > 0
    ? `Found ${counts.fail} issue${counts.fail === 1 ? "" : "s"} that can stop the bot from responding.`
    : counts.warn > 0
      ? `Core checks passed, with ${counts.warn} warning${counts.warn === 1 ? "" : "s"} to review.`
      : "All live Twitch and Brain health checks passed.";

  return {
    ok: counts.fail === 0,
    checkedAt,
    summary,
    counts,
    botLogin: identity?.botLogin ?? null,
    broadcasterLogin: identity?.broadcasterLogin ?? null,
    brainBotLogin,
    chatEventSubActive: eventSubResult.chatActive,
    models: brainReport?.models ?? [],
    twitchChecks,
    brainChecks
  };
}

async function checkChatEventSubWarning(
  env: TwitchEnvironment,
  url: URL,
  identity: TwitchIdentity,
  requestFn: typeof fetch
): Promise<string | null> {
  if (!env.TWITCH_CLIENT_ID?.trim() || !env.TWITCH_CLIENT_SECRET?.trim()) {
    return "TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET are missing, so real Twitch EventSub webhooks cannot be verified.";
  }
  try {
    const appToken = await mintTwitchAppAccessToken(
      env.TWITCH_CLIENT_ID,
      env.TWITCH_CLIENT_SECRET,
      requestFn
    );
    const subs = await listEventSubSubscriptionsForCallback(
      env.TWITCH_CLIENT_ID,
      appToken,
      `${url.origin}/twitch`,
      requestFn
    );
    const chat = summarizeChatEventSub(subs, identity, `${url.origin}/twitch`);
    return chat.active ? null : `${chat.summary} ${chat.fix || ""}`.trim();
  } catch {
    return null;
  }
}

/**
 * Full end-to-end live reply test for the /admin Debug UI.
 * Always runs the complete pipeline including posting the bot's reply to live Twitch chat
 * (Twitch preflight -> Brain mention gate / rate limit / context assembly / Gemini -> Brain -> Twitch Helix chat send).
 */
export async function runAdminEndToEndTest(
  env: TwitchEnvironment,
  url: URL,
  body: Record<string, unknown>,
  requestFn: typeof fetch = fetch,
  options: { now?: () => number } = {}
): Promise<AdminDebugTestResult> {
  const nowFn = typeof options.now === "function" ? options.now : Date.now;
  const startedAt = nowFn();
  const effectiveEnv = await resolveEffectiveEnv(env, url);
  const steps: BrainDiagnosticStep[] = [];

  const failEarly = (
    failedStage: string,
    reason: string,
    fix: string,
    extra: Partial<Pick<AdminDebugTestResult, "testMessage" | "channelLogin" | "botLogin" | "chatEventSubWarning">> = {}
  ): AdminDebugTestResult => ({
    ok: false,
    failedStage,
    reason,
    fix,
    testMessage: extra.testMessage ?? "",
    channelLogin: extra.channelLogin ?? null,
    botLogin: extra.botLogin ?? null,
    replyText: null,
    model: null,
    delivered: false,
    twitchMessageId: null,
    chatEventSubWarning: extra.chatEventSubWarning ?? null,
    totalDurationMs: Math.max(0, nowFn() - startedAt),
    steps
  });

  // Step 1: Twitch Identity & Platform Instructions preflight
  const step1Start = nowFn();
  let identity: TwitchIdentity;
  try {
    identity = getTwitchIdentity(effectiveEnv);
  } catch (error) {
    const reason = `Twitch Streamer and Bot accounts are not configured (${safeErrorMessage(error)}).`;
    const fix = "Open Core → Twitch Accounts and save your Streamer and Bot usernames first.";
    steps.push({
      id: "twitch_preflight",
      label: "Twitch Configuration & Instructions",
      status: "fail",
      summary: reason,
      fix,
      durationMs: Math.max(0, nowFn() - step1Start)
    });
    return failEarly("twitch_preflight", reason, fix);
  }

  if (identity.broadcasterId === identity.botId) {
    const reason = `Streamer and Bot are configured as the same account (@${identity.botLogin}). TwitchEvent normalization rejects messages sent by the bot itself.`;
    const fix = "Open Core → Change Usernames and use two separate Twitch accounts.";
    steps.push({
      id: "twitch_preflight",
      label: "Twitch Configuration & Instructions",
      status: "fail",
      summary: reason,
      fix,
      durationMs: Math.max(0, nowFn() - step1Start)
    });
    return failEarly("twitch_preflight", reason, fix, {
      channelLogin: identity.broadcasterLogin,
      botLogin: identity.botLogin
    });
  }

  const featureFlags = await loadTwitchFeatureFlags(effectiveEnv);
  if (!resolveFeatureEnabledFlag("core", featureFlags.core)) {
    const reason = "Core master kill switch is turned off — all Twitch features are paused.";
    const fix = "Open Core and turn on the master switch to resume bot replies.";
    steps.push({
      id: "twitch_preflight",
      label: "Twitch Configuration & Instructions",
      status: "fail",
      summary: reason,
      fix,
      durationMs: Math.max(0, nowFn() - step1Start)
    });
    return failEarly("twitch_preflight", reason, fix, {
      channelLogin: identity.broadcasterLogin,
      botLogin: identity.botLogin
    });
  }

  try {
    await getTwitchInstructions(effectiveEnv);
  } catch (error) {
    const msg = safeErrorMessage(error);
    const reason = `Twitch instructions or emote configuration failed validation: ${msg}`;
    const fix = isEmotesConfigError(msg)
      ? "Open Emotes and fix the emote glossary."
      : "Open Core → Platform Instructions, enter your instructions, and click Save Instructions.";
    steps.push({
      id: "twitch_preflight",
      label: "Twitch Configuration & Instructions",
      status: "fail",
      summary: reason,
      fix,
      durationMs: Math.max(0, nowFn() - step1Start)
    });
    return failEarly("twitch_preflight", reason, fix, {
      channelLogin: identity.broadcasterLogin,
      botLogin: identity.botLogin
    });
  }

  steps.push({
    id: "twitch_preflight",
    label: "Twitch Configuration & Instructions",
    status: "ok",
    summary: `Ready for #${identity.broadcasterLogin} with bot @${identity.botLogin}.`,
    durationMs: Math.max(0, nowFn() - step1Start)
  });

  // Prepare the test message (defaulting to a standard @mention of the configured bot)
  const rawMessage = typeof body.message === "string" ? body.message.trim() : "";
  const testMessage = rawMessage || `@${identity.botLogin} Hi! Testing if you can reply.`;
  if (testMessage.length > MAX_DEBUG_TEST_MESSAGE_LENGTH) {
    const reason = `Test message is too long (${testMessage.length} chars; maximum is ${MAX_DEBUG_TEST_MESSAGE_LENGTH}).`;
    const fix = `Shorten the test message to ${MAX_DEBUG_TEST_MESSAGE_LENGTH} characters or fewer.`;
    steps.push({
      id: "twitch_message",
      label: "Prepare Test Message",
      status: "fail",
      summary: reason,
      fix
    });
    return failEarly("twitch_message", reason, fix, {
      testMessage: testMessage.slice(0, MAX_DEBUG_TEST_MESSAGE_LENGTH),
      channelLogin: identity.broadcasterLogin,
      botLogin: identity.botLogin
    });
  }

  const normalized = twitchEventToMessage(
    {
      broadcaster_user_id: identity.broadcasterId,
      broadcaster_user_login: identity.broadcasterLogin,
      chatter_user_id: identity.broadcasterId,
      chatter_user_login: identity.broadcasterLogin,
      message_id: `debug-${crypto.randomUUID()}`,
      message: { text: testMessage }
    },
    identity
  );

  if (!normalized) {
    const reason = "Could not normalize the test message into a Twitch chat event.";
    const fix = "Check Streamer and Bot usernames in Core and try a simpler test message.";
    steps.push({
      id: "twitch_message",
      label: "Prepare Test Message",
      status: "fail",
      summary: reason,
      fix
    });
    return failEarly("twitch_message", reason, fix, {
      testMessage,
      channelLogin: identity.broadcasterLogin,
      botLogin: identity.botLogin
    });
  }

  const trigger = classifyQueuedMessage(normalized, identity);
  const queuedMessage = trigger.requiresGeneration
    ? await attachSupplementaryEmoteContext(effectiveEnv, normalized, trigger.emoteCandidateTexts)
    : normalized;

  // Check inbound EventSub in parallel with Brain's end-to-end diagnostic run so we can warn if webhooks are off.
  const eventSubWarningPromise = checkChatEventSubWarning(effectiveEnv, url, identity, requestFn);

  if (!effectiveEnv.MICHANBOT_BRAIN) {
    const reason = "MICHANBOT_BRAIN service binding is missing on michanbot-twitch.";
    const fix = "Bind michanbot-brain as MICHANBOT_BRAIN in michanbot-twitch Settings → Bindings.";
    steps.push({
      id: "brain_rpc",
      label: "Brain End-to-End Pipeline",
      status: "fail",
      summary: reason,
      fix
    });
    return failEarly("brain_rpc", reason, fix, {
      testMessage,
      channelLogin: identity.broadcasterLogin,
      botLogin: identity.botLogin,
      chatEventSubWarning: await eventSubWarningPromise
    });
  }

  if (typeof effectiveEnv.MICHANBOT_BRAIN.diagnoseTwitchReply !== "function") {
    const reason = "michanbot-brain does not support the diagnoseTwitchReply() RPC yet.";
    const fix = "Merge/deploy the updated michanbot-brain Worker first, then re-run this test.";
    steps.push({
      id: "brain_rpc",
      label: "Brain End-to-End Pipeline",
      status: "fail",
      summary: reason,
      fix
    });
    return failEarly("brain_rpc", reason, fix, {
      testMessage,
      channelLogin: identity.broadcasterLogin,
      botLogin: identity.botLogin,
      chatEventSubWarning: await eventSubWarningPromise
    });
  }

  let brainResult: BrainTwitchReplyDiagnostic;
  try {
    brainResult = await effectiveEnv.MICHANBOT_BRAIN.diagnoseTwitchReply(queuedMessage);
  } catch (error) {
    const missingRpc = isRpcMethodMissingError(error);
    const reason = missingRpc
      ? "michanbot-brain does not expose diagnoseTwitchReply() yet."
      : `Calling michanbot-brain failed (${safeErrorMessage(error)}).`;
    const fix = missingRpc
      ? "Merge/deploy the updated michanbot-brain Worker first, then re-run this test."
      : "Check that michanbot-brain is deployed and bound as MICHANBOT_BRAIN.";
    steps.push({
      id: "brain_rpc",
      label: "Brain End-to-End Pipeline",
      status: "fail",
      summary: reason,
      fix
    });
    return failEarly("brain_rpc", reason, fix, {
      testMessage,
      channelLogin: identity.broadcasterLogin,
      botLogin: identity.botLogin,
      chatEventSubWarning: await eventSubWarningPromise
    });
  }

  const chatEventSubWarning = await eventSubWarningPromise;
  const combinedSteps: BrainDiagnosticStep[] = [...steps, ...(Array.isArray(brainResult.steps) ? brainResult.steps : [])];

  return {
    ok: Boolean(brainResult.ok),
    failedStage: brainResult.failedStage ?? null,
    reason: brainResult.reason || (brainResult.ok ? "Bot replied in Twitch chat." : "Bot failed to respond."),
    ...(brainResult.fix ? { fix: brainResult.fix } : {}),
    testMessage,
    channelLogin: identity.broadcasterLogin,
    botLogin: identity.botLogin,
    replyText: brainResult.replyText ?? null,
    model: brainResult.model ?? null,
    delivered: Boolean(brainResult.delivered),
    twitchMessageId: brainResult.twitchMessageId ?? null,
    chatEventSubWarning,
    totalDurationMs: Math.max(0, nowFn() - startedAt),
    steps: combinedSteps
  };
}
