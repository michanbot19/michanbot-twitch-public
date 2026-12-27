import type { TwitchEnvironment } from "../types.ts";
import { getTokensKv } from "../config/bindings.ts";
import {
  getTwitchIdentity,
  hasConfiguredIdentityVars,
  isConfiguredRedirectUri,
  parseStoredTwitchIdentity,
  resolveEffectiveEnv,
  TWITCH_IDENTITY_KV_KEY,
  TWITCH_REDIRECT_URI_KV_KEY,
  type TwitchIdentity
} from "../config/identity.ts";
import { requireBindingMethod } from "../config/validation.ts";
import {
  EMOTE_CODE_PATTERN,
  TWITCH_EMOTES_KEY,
  parseTwitchEmotesObject,
  type TwitchEmoteGlossary
} from "../emotes.ts";
import {
  BOT_EMOTES_SCOPE,
  EmoteScopeMissingError,
  buildEmoteUsagePolicy,
  loadEmoteUsageFlag,
  loadTwitchEmoteCatalog,
  saveEmoteUsageFlag,
  type TwitchEmoteCatalog
} from "../emotes/usage.ts";
import {
  ALLOWED_REDEMPTION_LANGUAGES,
  MAX_REWARD_PROMPT_LENGTH,
  MAX_WEIGHTED_PROMPTS,
  TWITCH_REDEMPTIONS_KEY,
  loadTwitchChannelRewards,
  parseTwitchRedemptionsObject,
  serializeTwitchRedemptions,
  type ChannelRewardsLoadResult
} from "../redemptions.ts";
import {
  DEFAULT_FOLLOW_PROMPT,
  MAX_FOLLOW_PROMPTS,
  MAX_FOLLOW_PROMPT_LENGTH,
  TWITCH_FOLLOWS_KEY,
  parseTwitchFollowConfig,
  serializeTwitchFollowConfig
} from "../follows/config.ts";
import {
  ALLOWED_REMINDER_LANGUAGES,
  DEFAULT_REMINDER_INSTRUCTIONS,
  DEFAULT_REMINDER_INTERVAL_MINUTES,
  DEFAULT_REMINDER_LANGUAGE,
  MAX_REMINDER_INSTRUCTIONS_LENGTH,
  MAX_REMINDER_INTERVAL_MINUTES,
  MIN_REMINDER_INTERVAL_MINUTES,
  TWITCH_REMINDERS_KEY,
  buildDefaultReminderConfig,
  parseTwitchReminderConfig,
  serializeTwitchReminderConfig,
  type TwitchReminderConfig
} from "../reminders/config.ts";
import { sendSampleReminder } from "../reminders/service.ts";
import {
  MAX_PLATFORM_INSTRUCTIONS_LENGTH,
  TWITCH_INSTRUCTIONS_KEY,
  composeTwitchInstructions
} from "../platform-instructions.ts";
import { TWITCH_BROADCASTER_GRANTS_KEY } from "../oauth/handlers.ts";
import {
  clearObsoleteBroadcasterCredentials,
  loadOAuthValidationStatus
} from "../oauth/validation.ts";
import {
  EventSubPermissionError,
  ensureEventSubSubscription,
  fetchTwitchChannelEmotes,
  fetchTwitchUserProfiles,
  isValidEventSubSecretFormat,
  listEventSubSubscriptionsForCallback,
  mintTwitchAppAccessToken,
  removeEventSubSubscriptions,
  resolveTwitchAccountsByLogin,
  type SafeEventSubSummary,
  type TwitchChannelEmote,
  type TwitchUserProfile
} from "../setup/twitch-api.ts";
import {
  TWITCH_FEATURES,
  getFeatureSpec,
  isTwitchFeatureEnabled,
  loadTwitchFeatureFlags,
  resolveFeatureEnabledFlag,
  saveTwitchFeatureFlag
} from "./features.ts";
import {
  clearAdminSessionCookie,
  createAdminSessionCookie,
  isAdminAvailable,
  verifyAdminCsrf,
  verifyAdminSessionCookie,
  verifyAdminToken
} from "./auth.ts";
import {
  readUiJsonBody,
  renderAdminDashboardHtml,
  renderAdminUnlockHtml,
  uiHtmlResponse,
  uiJsonResponse,
  uiNotFoundResponse
} from "../ui/index.ts";
import {
  runAdminEndToEndTest,
  runAdminHealthDiagnostics
} from "./debug.ts";
import {
  loadDiagnosticReplyFlag,
  saveDiagnosticReplyFlag
} from "../delivery/diagnostic.ts";

const MAX_EMOTE_ENTRIES = 500;
const MAX_EMOTE_MEANING_LENGTH = 500;
const MAX_REDEMPTION_RULES = 200;

const adminJson = uiJsonResponse;
const adminHtml = uiHtmlResponse;
const notFound = uiNotFoundResponse;
const readJsonBody = readUiJsonBody;

function isModuleDisabled(raw: string | undefined): boolean {
  return typeof raw === "string" && raw.trim().toLowerCase() === "disabled";
}

function validateEmotesForAdmin(raw: unknown): TwitchEmoteGlossary {
  const glossary = parseTwitchEmotesObject(raw);
  const entries = Object.entries(glossary);
  if (entries.length > MAX_EMOTE_ENTRIES) {
    throw new Error(`Too many emotes (${entries.length}). Maximum allowed is ${MAX_EMOTE_ENTRIES}.`);
  }
  for (const [code, meaning] of entries) {
    if (meaning.length > MAX_EMOTE_MEANING_LENGTH) {
      throw new Error(
        `Meaning for "${code}" exceeds the ${MAX_EMOTE_MEANING_LENGTH}-character limit.`
      );
    }
  }
  return glossary;
}

function computeAdapterContextPreview(effectiveEnv: TwitchEnvironment): {
  overhead: number;
  preview: string;
} {
  try {
    const composedEmpty = composeTwitchInstructions(effectiveEnv, "", "unknown");
    return {
      overhead: composedEmpty.length,
      preview: composedEmpty.trim()
    };
  } catch {
    const fallback = [
      "TWITCH CONTEXT FROM THE ADAPTER:",
      "You are the bot @<bot_login>. The streamer is the separate person who owns @<broadcaster_login>.",
      "Live status is unknown right now, so don't say whether the stream is live or what the streamer is doing."
    ].join("\n");
    return {
      overhead: fallback.length + 2,
      preview: fallback
    };
  }
}

async function loadBroadcasterGrants(
  env: Pick<TwitchEnvironment, "TWITCH_CONFIG">
): Promise<string[]> {
  if (typeof env.TWITCH_CONFIG?.get !== "function") {
    return [];
  }
  try {
    const raw = await env.TWITCH_CONFIG.get(TWITCH_BROADCASTER_GRANTS_KEY);
    if (typeof raw !== "string" || !raw.trim()) {
      return [];
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return [];
    }
    return Object.keys(parsed as Record<string, unknown>);
  } catch {
    return [];
  }
}

async function buildAdminConfigSnapshot(
  env: TwitchEnvironment,
  url: URL,
  requestFn: typeof fetch
): Promise<Record<string, unknown>> {
  const effectiveEnv = await resolveEffectiveEnv(env, url);
  const hasConfigRead = typeof env.TWITCH_CONFIG?.get === "function";
  const hasConfigWrite = typeof env.TWITCH_CONFIG?.put === "function";

  const hasClientId = typeof env.TWITCH_CLIENT_ID === "string" && env.TWITCH_CLIENT_ID.trim().length > 0;
  const hasClientSecret = typeof env.TWITCH_CLIENT_SECRET === "string" && env.TWITCH_CLIENT_SECRET.trim().length > 0;
  const hasEventSubSecret = typeof env.TWITCH_EVENTSUB_SECRET === "string" && env.TWITCH_EVENTSUB_SECRET.trim().length > 0;
  const eventSubSecretValid = isValidEventSubSecretFormat(env.TWITCH_EVENTSUB_SECRET);

  const identityControlledByEnv = hasConfiguredIdentityVars(env);
  let identity: TwitchIdentity | null = null;
  let identityInfo: Record<string, unknown> = {
    configured: false,
    source: "none",
    editableInKv: !identityControlledByEnv
  };
  try {
    const resolved = getTwitchIdentity(effectiveEnv);
    const isPlaceholder =
      resolved.broadcasterLogin.startsWith("replace_") ||
      resolved.botLogin.startsWith("replace_");
    if (!isPlaceholder) {
      identity = resolved;
      identityInfo = {
        configured: true,
        source: identityControlledByEnv ? "env" : "kv",
        editableInKv: !identityControlledByEnv,
        broadcasterId: identity.broadcasterId,
        broadcasterLogin: identity.broadcasterLogin,
        botId: identity.botId,
        botLogin: identity.botLogin
      };
    }
  } catch {
    // Identity not configured yet.
  }

  let botConnected = false;
  let botScopes: string[] = [];
  const tokensKv = getTokensKv(env);
  if (typeof tokensKv?.get === "function") {
    const stored = await tokensKv.get("bot_oauth", "json");
    if (stored && typeof stored.access_token === "string" && stored.access_token.trim().length > 0) {
      botConnected = true;
      if (Array.isArray(stored.scope)) {
        botScopes = stored.scope.map(String);
      } else if (typeof stored.scope === "string" && stored.scope.trim()) {
        botScopes = stored.scope.trim().split(/\s+/);
      }
    }
  }

  const broadcasterGrants = await loadBroadcasterGrants(env);
  const featureFlags = await loadTwitchFeatureFlags(env);

  // Fetch live EventSub status, Twitch avatars & channel emotes with an App Access Token while verifying
  // the bot's actual usable emotes via its User Access Token (user:read:emotes).
  const webhookUrl = `${url.origin}/twitch`;
  let eventSubChecked = false;
  let eventSubError: string | null = null;
  let eventSubList: SafeEventSubSummary[] = [];
  let profiles: ReadonlyMap<string, TwitchUserProfile> = new Map();
  let channelEmotes: readonly TwitchChannelEmote[] = Object.freeze([]);
  let channelEmotesChecked = false;
  let channelEmoteImages: Readonly<Record<string, string>> = Object.freeze({});

  const appTokenTask = (async () => {
    if (!hasClientId || !hasClientSecret) {
      return;
    }
    try {
      const appToken = await mintTwitchAppAccessToken(
        env.TWITCH_CLIENT_ID,
        env.TWITCH_CLIENT_SECRET,
        requestFn
      );
      const [subs, userProfiles, fetchedChannelEmotes] = await Promise.all([
        listEventSubSubscriptionsForCallback(env.TWITCH_CLIENT_ID, appToken, webhookUrl, requestFn)
          .then(list => {
            eventSubChecked = true;
            return list;
          })
          .catch(err => {
            eventSubError = err instanceof Error ? err.message : "Unable to check EventSub subscriptions.";
            return [] as SafeEventSubSummary[];
          }),
        identity
          ? fetchTwitchUserProfiles(
              env.TWITCH_CLIENT_ID,
              appToken,
              [identity.broadcasterId, identity.botId],
              requestFn
            ).catch(() => new Map<string, TwitchUserProfile>())
          : Promise.resolve(new Map<string, TwitchUserProfile>()),
        identity
          ? fetchTwitchChannelEmotes(
              env.TWITCH_CLIENT_ID,
              appToken,
              identity.broadcasterId,
              requestFn
            )
              .then(list => {
                channelEmotesChecked = true;
                return list;
              })
              .catch(() => Object.freeze([] as TwitchChannelEmote[]))
          : Promise.resolve(Object.freeze([] as TwitchChannelEmote[]))
      ]);
      eventSubList = subs;
      profiles = userProfiles;
      channelEmotes = Object.freeze(fetchedChannelEmotes.filter(item => EMOTE_CODE_PATTERN.test(item.code)));
      const images: Record<string, string> = {};
      for (const item of fetchedChannelEmotes) {
        if (item.imageUrl) {
          images[item.code] = item.imageUrl;
        }
      }
      channelEmoteImages = Object.freeze(images);
    } catch (error) {
      eventSubError = error instanceof Error ? error.message : "Unable to contact Twitch API.";
    }
  })();

  const emoteCatalogTask = (async (): Promise<{ catalog: TwitchEmoteCatalog | null; scopeGranted: boolean }> => {
    if (!botConnected) {
      return { catalog: null, scopeGranted: false };
    }
    const hasRecordedEmoteScope = botScopes.length === 0 || botScopes.includes(BOT_EMOTES_SCOPE);
    let scopeGranted = botScopes.includes(BOT_EMOTES_SCOPE);
    if (!identity || !hasClientId || !hasRecordedEmoteScope) {
      return { catalog: null, scopeGranted };
    }
    try {
      const catalog = await loadTwitchEmoteCatalog(effectiveEnv, {
        request: requestFn,
        forceRefresh: true
      });
      return { catalog, scopeGranted: true };
    } catch (error) {
      if (error instanceof EmoteScopeMissingError) {
        scopeGranted = false;
      }
      return { catalog: null, scopeGranted };
    }
  })();

  const channelRewardsTask = (async (): Promise<ChannelRewardsLoadResult> => {
    if (!identity || !hasClientId) {
      return Object.freeze({
        status: "unconfigured",
        checked: false,
        rewards: Object.freeze([]),
        tokenStored: false,
        error: null
      });
    }
    return loadTwitchChannelRewards(effectiveEnv, {
      broadcasterId: identity.broadcasterId,
      request: requestFn
    });
  })();

  const [, emoteResult, channelRewardsResult] = await Promise.all([
    appTokenTask,
    emoteCatalogTask,
    channelRewardsTask
  ]);
  const adminEmoteCatalog = emoteResult.catalog;
  const emoteScopeGranted = emoteResult.scopeGranted;

  const findActiveSub = (type: string): SafeEventSubSummary | null => {
    const matching = eventSubList.filter(s => s.type === type);
    return matching.find(s => s.status === "enabled") || matching[0] || null;
  };

  const chatSub = findActiveSub("channel.chat.message");
  const redSub = findActiveSub("channel.channel_points_custom_reward_redemption.add");
  const chatSubActive = Boolean(chatSub && chatSub.status === "enabled");
  const redSubActive = Boolean(redSub && redSub.status === "enabled");

  const broadcasterConnected = Boolean(
    identity && (chatSubActive || redSubActive || broadcasterGrants.includes("channel:bot"))
  );

  const broadcasterProfile = identity ? profiles.get(identity.broadcasterId) : undefined;
  const botProfile = identity ? profiles.get(identity.botId) : undefined;

  const adapterContext = computeAdapterContextPreview(effectiveEnv);

  let instructionsText = "";
  let instructionsError: string | null = null;
  if (hasConfigRead) {
    const raw = await env.TWITCH_CONFIG.get(TWITCH_INSTRUCTIONS_KEY);
    if (typeof raw === "string") {
      instructionsText = raw.trim();
    }
  } else {
    instructionsError = "TWITCH_CONFIG KV binding is missing.";
  }

  let emotesEntries: Record<string, string> = {};
  let emotesError: string | null = null;
  let emotesRaw: string | null = null;
  if (hasConfigRead) {
    const raw = await env.TWITCH_CONFIG.get(TWITCH_EMOTES_KEY);
    if (typeof raw === "string" && raw.trim()) {
      try {
        emotesEntries = { ...parseTwitchEmotesObject(JSON.parse(raw)) };
      } catch (error) {
        emotesError = error instanceof Error ? error.message : "Invalid emotes configuration in KV.";
        emotesRaw = raw;
      }
    }
  }

  const emoteUsageFlag = hasConfigRead ? await loadEmoteUsageFlag(env) : true;
  const emoteUsagePolicy = adminEmoteCatalog
    ? buildEmoteUsagePolicy(Object.freeze({ ...emotesEntries }), adminEmoteCatalog)
    : null;
  const lockedFollowerSet = new Set(adminEmoteCatalog?.lockedFollower ?? []);
  const lockedFollowerCodes = adminEmoteCatalog
    ? Object.keys(emotesEntries).filter(code => lockedFollowerSet.has(code))
    : [];

  let redemptionRules: Record<string, Record<string, unknown>> = {};
  let redemptionsError: string | null = null;
  let redemptionsRaw: string | null = null;
  if (hasConfigRead) {
    const raw = await env.TWITCH_CONFIG.get(TWITCH_REDEMPTIONS_KEY);
    if (typeof raw === "string" && raw.trim()) {
      try {
        const parsed = parseTwitchRedemptionsObject(JSON.parse(raw));
        redemptionRules = serializeTwitchRedemptions(parsed);
      } catch (error) {
        redemptionsError = error instanceof Error ? error.message : "Invalid redemptions configuration in KV.";
        redemptionsRaw = raw;
      }
    }
  }

  let followsConfig: Record<string, unknown> | null = null;
  let followsError: string | null = null;
  let followsRaw: string | null = null;
  if (hasConfigRead) {
    const raw = await env.TWITCH_CONFIG.get(TWITCH_FOLLOWS_KEY);
    if (typeof raw === "string" && raw.trim()) {
      try {
        followsConfig = serializeTwitchFollowConfig(parseTwitchFollowConfig(JSON.parse(raw)));
      } catch (error) {
        followsError = error instanceof Error ? error.message : "Invalid follower greeting configuration in KV.";
        followsRaw = raw;
      }
    }
  }

  let defaultReminderConfig = {
    intervalMinutes: DEFAULT_REMINDER_INTERVAL_MINUTES,
    language: DEFAULT_REMINDER_LANGUAGE,
    instructions: DEFAULT_REMINDER_INSTRUCTIONS
  };
  let remindersConfig: Record<string, unknown> | null = null;
  let remindersError: string | null = null;
  let remindersRaw: string | null = null;
  try {
    defaultReminderConfig = serializeTwitchReminderConfig(buildDefaultReminderConfig(effectiveEnv));
  } catch (error) {
    remindersError = error instanceof Error ? error.message : "Invalid REMINDER_LANGUAGE configuration.";
  }
  if (hasConfigRead) {
    const raw = await env.TWITCH_CONFIG.get(TWITCH_REMINDERS_KEY);
    if (typeof raw === "string" && raw.trim()) {
      try {
        remindersConfig = serializeTwitchReminderConfig(
          parseTwitchReminderConfig(JSON.parse(raw), defaultReminderConfig.language)
        );
      } catch (error) {
        remindersError = error instanceof Error ? error.message : "Invalid break reminder configuration in KV.";
        remindersRaw = raw;
      }
    }
  }

  const emotesEnvDisabled = isModuleDisabled(effectiveEnv.MODULE_EMOTES);
  const redemptionsEnvDisabled = isModuleDisabled(effectiveEnv.MODULE_REDEMPTIONS);
  const remindersEnvDisabled = isModuleDisabled(effectiveEnv.MODULE_REMINDERS);
  const coreFlagEnabled = resolveFeatureEnabledFlag("core", featureFlags.core);
  const emotesFlagEnabled = featureFlags.emotes !== undefined
    ? featureFlags.emotes.enabled
    : emoteUsageFlag;
  const coreSetupComplete = Boolean(identity && botConnected && broadcasterConnected);
  // Legacy bot tokens may lack a stored scope list; treat the base chat scopes as granted then.
  const botHasScopes = (scope: string): boolean =>
    scope.split(/\s+/).filter(Boolean).every(item =>
      botScopes.includes(item) || (botScopes.length === 0 && item.startsWith("user:"))
    );

  const features = TWITCH_FEATURES.map(spec => {
    const hasEventSub = Boolean(spec.eventSubType);
    const sub = spec.eventSubType ? findActiveSub(spec.eventSubType) : null;
    const subActive = Boolean(sub && sub.status === "enabled");
    const envDisabled =
      (spec.id === "emotes" && emotesEnvDisabled) ||
      (spec.id === "redemptions" && redemptionsEnvDisabled) ||
      (spec.id === "reminders" && remindersEnvDisabled);
    const flagEntry = featureFlags[spec.id];

    const flagEnabled = spec.id === "core"
      ? coreFlagEnabled
      : spec.id === "mentions"
        ? resolveFeatureEnabledFlag("mentions", flagEntry)
        : spec.id === "emotes"
          ? Boolean(!envDisabled && emotesFlagEnabled)
          : hasEventSub
            ? Boolean(!envDisabled && subActive && resolveFeatureEnabledFlag(spec.id, flagEntry))
            : Boolean(!envDisabled && resolveFeatureEnabledFlag(spec.id, flagEntry));

    const enabled = spec.id === "core"
      ? coreFlagEnabled
      : Boolean(coreFlagEnabled && flagEnabled);

    const permissions = spec.permissions.map(perm => {
      const granted = perm.targetAccount === "bot"
        ? perm.scope === BOT_EMOTES_SCOPE
          ? Boolean(botConnected && emoteScopeGranted)
          : Boolean(botConnected && (subActive || botHasScopes(perm.scope)))
        : perm.scope === "channel:bot"
          ? Boolean(chatSubActive || broadcasterGrants.includes("channel:bot"))
          : Boolean(redSubActive || broadcasterGrants.includes(perm.scope));
      return {
        targetAccount: perm.targetAccount,
        scope: perm.scope,
        label: perm.label,
        authorizePath: perm.authorizePath,
        ...(perm.note ? { note: perm.note } : {}),
        granted
      };
    });

    return {
      id: spec.id,
      label: spec.label,
      description: spec.description,
      locked: spec.locked,
      enabled,
      flagEnabled,
      pausedByCore: spec.id !== "core" && !coreFlagEnabled && flagEnabled,
      setupComplete: spec.id === "core"
        ? coreSetupComplete
        : hasEventSub
          ? subActive
          : !envDisabled,
      envDisabled,
      eventSub: hasEventSub
        ? {
            type: spec.eventSubType,
            status: sub?.status || "not_registered",
            active: subActive,
            checked: eventSubChecked
          }
        : null,
      permissions
    };
  });

  const envRedirect = isConfiguredRedirectUri(env.TWITCH_REDIRECT_URI)
    ? env.TWITCH_REDIRECT_URI.trim()
    : null;
  const rawKvRedirect = !envRedirect && hasConfigRead
    ? await env.TWITCH_CONFIG.get(TWITCH_REDIRECT_URI_KV_KEY)
    : null;
  const kvRedirect = isConfiguredRedirectUri(rawKvRedirect) ? rawKvRedirect.trim() : null;
  const redirectUri = {
    value: envRedirect ?? kvRedirect ?? `${url.origin}/oauth/callback`,
    source: envRedirect ? "env" : (kvRedirect ? "kv" : "auto")
  };

  const diagnosticReplyFlag = hasConfigRead ? await loadDiagnosticReplyFlag(env) : false;
  const oauthValidationStatus = await loadOAuthValidationStatus(env);
  const botValidation = oauthValidationStatus.bot;
  const broadcasterRedemptionsValidation = oauthValidationStatus.broadcasterRedemptions;

  const botRevoked = !botConnected && botValidation.status === "revoked";
  const botValidationPending = botConnected && botValidation.status === "unverifiable";
  const redemptionsTokenStatus = channelRewardsResult.status === "ok"
    ? "valid"
    : (!channelRewardsResult.tokenStored && broadcasterRedemptionsValidation.status === "revoked")
      ? "revoked"
      : broadcasterRedemptionsValidation.status;
  const channelRewardsError = channelRewardsResult.error ?? (
    channelRewardsResult.status === "needs_auth" && broadcasterRedemptionsValidation.status === "revoked"
      ? "Broadcaster Channel Points authorization was revoked or invalidated on Twitch. Re-authorize your Streamer account with channel:read:redemptions to restore live reward listing."
      : channelRewardsResult.status === "needs_auth" && broadcasterRedemptionsValidation.reason === "broadcaster_identity_changed"
        ? "Configured Streamer account changed and previous Channel Points credentials were removed. Authorize the new Streamer account with channel:read:redemptions."
        : null
  );

  return {
    workerOrigin: url.origin,
    redirectUri,
    secrets: {
      configured: hasClientId && hasClientSecret && hasEventSubSecret && eventSubSecretValid,
      clientId: hasClientId,
      clientSecret: hasClientSecret,
      eventSubSecret: hasEventSubSecret,
      eventSubSecretValidFormat: eventSubSecretValid
    },
    identity: identityInfo,
    accounts: {
      broadcaster: {
        configured: Boolean(identity),
        connected: broadcasterConnected,
        login: identity?.broadcasterLogin || null,
        displayName: broadcasterProfile?.displayName || identity?.broadcasterLogin || null,
        avatarUrl: broadcasterConnected ? (broadcasterProfile?.avatarUrl || null) : null,
        grantedScopes: broadcasterGrants,
        redemptionsTokenStatus,
        authorizePath: "/oauth/broadcaster/start?feature=core&return_to=%2Fadmin%3Foauth%3Dok%26feature%3Dcore%23core"
      },
      bot: {
        configured: Boolean(identity),
        connected: botConnected,
        login: identity?.botLogin || null,
        displayName: botProfile?.displayName || identity?.botLogin || null,
        avatarUrl: botConnected ? (botProfile?.avatarUrl || null) : null,
        scopes: botScopes,
        reauthorizationRequired: botRevoked,
        tokenValidation: {
          status: botConnected && botValidation.status === "missing" ? "valid" : botValidation.status,
          reason: botConnected && botValidation.status === "revoked" ? null : botValidation.reason,
          checkedAt: botValidation.checkedAt,
          lastValidAt: botValidation.lastValidAt
        },
        ...(botRevoked
          ? { statusMessage: "Bot OAuth authorization was revoked on Twitch. Reconnect your bot account to resume chat replies." }
          : {}),
        ...(botValidationPending
          ? { validationWarning: "Temporary error validating Bot OAuth token with Twitch; will retry automatically." }
          : {}),
        authorizePath: "/oauth/start?return_to=%2Fadmin%3Foauth%3Dok%26feature%3Dcore%23core"
      }
    },
    eventSubError,
    features,
    bindings: {
      configKvRead: hasConfigRead,
      configKvWrite: hasConfigWrite
    },
    modules: {
      emotesEnabled: !emotesEnvDisabled,
      redemptionsEnabled: !redemptionsEnvDisabled,
      remindersEnabled: !remindersEnvDisabled
    },
    instructions: {
      text: instructionsText,
      length: instructionsText.length,
      maxLength: MAX_PLATFORM_INSTRUCTIONS_LENGTH,
      adapterContextOverhead: adapterContext.overhead,
      adapterContextPreview: adapterContext.preview,
      error: instructionsError
    },
    emotes: {
      entries: emotesEntries,
      images: channelEmoteImages,
      channelEmotes,
      channelEmotesChecked,
      count: Object.keys(emotesEntries).length,
      maxEntries: MAX_EMOTE_ENTRIES,
      maxMeaningLength: MAX_EMOTE_MEANING_LENGTH,
      error: emotesError,
      raw: emotesRaw,
      usage: {
        enabled: Boolean(coreFlagEnabled && !emotesEnvDisabled && emotesFlagEnabled),
        flagEnabled: Boolean(!emotesEnvDisabled && emotesFlagEnabled),
        envDisabled: emotesEnvDisabled,
        botConnected,
        scopeGranted: emoteScopeGranted,
        authorizePath: "/oauth/start?feature=emotes&return_to=%2Fadmin%23emotes",
        catalogChecked: adminEmoteCatalog !== null,
        usable: emoteUsagePolicy ? Object.keys(emoteUsagePolicy.allowed) : [],
        notUsable: emoteUsagePolicy
          ? Object.keys(emotesEntries).filter(code => !Object.prototype.hasOwnProperty.call(emoteUsagePolicy.allowed, code))
          : [],
        lockedFollower: lockedFollowerCodes,
        catalogUsable: adminEmoteCatalog ? [...adminEmoteCatalog.usable] : [],
        catalogRestricted: adminEmoteCatalog ? [...adminEmoteCatalog.restricted] : [],
        catalogLockedFollower: adminEmoteCatalog ? [...adminEmoteCatalog.lockedFollower] : []
      }
    },
    redemptions: {
      rules: redemptionRules,
      count: Object.keys(redemptionRules).length,
      channelRewards: channelRewardsResult.rewards,
      channelRewardsStatus: channelRewardsResult.status,
      channelRewardsChecked: channelRewardsResult.checked,
      channelRewardsError,
      broadcasterTokenStored: channelRewardsResult.tokenStored,
      tokenValidation: {
        status: redemptionsTokenStatus,
        reason: channelRewardsResult.status === "ok" ? null : broadcasterRedemptionsValidation.reason,
        checkedAt: broadcasterRedemptionsValidation.checkedAt,
        lastValidAt: broadcasterRedemptionsValidation.lastValidAt
      },
      authorizePath: "/oauth/broadcaster/start?feature=redemptions&return_to=%2Fadmin%3Foauth%3Dok%26feature%3Dredemptions%23redemptions",
      allowedLanguages: ALLOWED_REDEMPTION_LANGUAGES,
      maxPromptLength: MAX_REWARD_PROMPT_LENGTH,
      maxWeightedPrompts: MAX_WEIGHTED_PROMPTS,
      maxRules: MAX_REDEMPTION_RULES,
      error: redemptionsError,
      raw: redemptionsRaw
    },
    follows: {
      config: followsConfig,
      defaultPrompt: DEFAULT_FOLLOW_PROMPT,
      maxPromptLength: MAX_FOLLOW_PROMPT_LENGTH,
      maxPrompts: MAX_FOLLOW_PROMPTS,
      error: followsError,
      raw: followsRaw
    },
    reminders: {
      config: remindersConfig,
      defaultConfig: defaultReminderConfig,
      allowedLanguages: ALLOWED_REMINDER_LANGUAGES,
      minIntervalMinutes: MIN_REMINDER_INTERVAL_MINUTES,
      maxIntervalMinutes: MAX_REMINDER_INTERVAL_MINUTES,
      maxInstructionsLength: MAX_REMINDER_INSTRUCTIONS_LENGTH,
      error: remindersError,
      raw: remindersRaw
    },
    developer: {
      diagnosticReply: {
        enabled: diagnosticReplyFlag,
        effectiveEnabled: Boolean(coreFlagEnabled && diagnosticReplyFlag)
      }
    }
  };
}

/**
 * Handle all /admin and /admin/api/* requests.
 * Fails closed with 404 Not Found whenever ADMIN_TOKEN is absent or shorter than 16 chars.
 */
export async function handleAdminRequest(
  request: Request,
  url: URL,
  env: TwitchEnvironment,
  requestFn: typeof fetch = fetch
): Promise<Response> {
  if (!isAdminAvailable(env)) {
    return notFound();
  }

  const adminToken = env.ADMIN_TOKEN as string;
  const path = url.pathname;

  if (path === "/admin" || path === "/admin/") {
    if (request.method !== "GET") {
      return adminJson({ error: "Method not allowed." }, 405);
    }
    const authenticated = await verifyAdminSessionCookie(request, adminToken);
    return adminHtml(authenticated ? renderAdminDashboardHtml() : renderAdminUnlockHtml());
  }

  if (path === "/admin/api/unlock") {
    if (request.method !== "POST") {
      return adminJson({ error: "Method not allowed." }, 405);
    }
    if (!verifyAdminCsrf(request, url)) {
      return adminJson({ error: "Cross-origin admin request rejected." }, 403);
    }
    try {
      const body = await readJsonBody(request);
      const submitted = typeof body.token === "string" ? body.token : "";
      if (!(await verifyAdminToken(submitted, adminToken))) {
        return adminJson({ error: "Invalid ADMIN_TOKEN." }, 401);
      }
      const cookie = await createAdminSessionCookie(adminToken, url);
      return adminJson({ ok: true }, 200, { "Set-Cookie": cookie });
    } catch (error) {
      return adminJson({ error: error instanceof Error ? error.message : "Invalid request." }, 400);
    }
  }

  if (path === "/admin/api/logout") {
    if (request.method !== "POST") {
      return adminJson({ error: "Method not allowed." }, 405);
    }
    if (!verifyAdminCsrf(request, url)) {
      return adminJson({ error: "Cross-origin admin request rejected." }, 403);
    }
    return adminJson({ ok: true }, 200, { "Set-Cookie": clearAdminSessionCookie(url) });
  }

  // All remaining /admin/api/* endpoints require an authenticated admin session cookie.
  if (!(await verifyAdminSessionCookie(request, adminToken))) {
    return adminJson({ error: "Admin session expired or unauthenticated." }, 401);
  }

  if (request.method !== "GET" && request.method !== "HEAD" && !verifyAdminCsrf(request, url)) {
    return adminJson({ error: "Cross-origin admin request rejected." }, 403);
  }

  if (path === "/admin/api/config") {
    if (request.method !== "GET") {
      return adminJson({ error: "Method not allowed." }, 405);
    }
    const snapshot = await buildAdminConfigSnapshot(env, url, requestFn);
    return adminJson(snapshot);
  }

  if (path === "/admin/api/identity") {
    if (request.method !== "POST" && request.method !== "PUT") {
      return adminJson({ error: "Method not allowed." }, 405);
    }
    try {
      if (hasConfiguredIdentityVars(env)) {
        return adminJson({
          error: "Twitch accounts are controlled by Wrangler environment variables (TWITCH_BROADCASTER_* / TWITCH_BOT_*). Update those vars in your Wrangler config and redeploy, or remove them to edit accounts in KV here."
        }, 409);
      }
      if (!env.TWITCH_CLIENT_ID?.trim() || !env.TWITCH_CLIENT_SECRET?.trim()) {
        return adminJson({
          error: "Configure TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET in Cloudflare Secrets first."
        }, 400);
      }
      requireBindingMethod(env.TWITCH_CONFIG, "TWITCH_CONFIG", "put", "kv_namespaces");
      const body = await readJsonBody(request);
      const previousIdentity = typeof env.TWITCH_CONFIG?.get === "function"
        ? parseStoredTwitchIdentity(await env.TWITCH_CONFIG.get(TWITCH_IDENTITY_KV_KEY))
        : null;
      const appToken = await mintTwitchAppAccessToken(env.TWITCH_CLIENT_ID, env.TWITCH_CLIENT_SECRET, requestFn);
      const resolvedIdentity = await resolveTwitchAccountsByLogin(
        env.TWITCH_CLIENT_ID,
        appToken,
        body.broadcasterLogin,
        body.botLogin,
        requestFn
      );
      await env.TWITCH_CONFIG.put!(TWITCH_IDENTITY_KV_KEY, JSON.stringify(resolvedIdentity));
      if (url.protocol === "https:") {
        await env.TWITCH_CONFIG.put!(TWITCH_REDIRECT_URI_KV_KEY, `${url.origin}/oauth/callback`);
      }
      const broadcasterCredentialsCleared = await clearObsoleteBroadcasterCredentials(env, {
        previousBroadcasterId: previousIdentity?.broadcasterId,
        nextBroadcasterId: resolvedIdentity.broadcasterId
      });
      return adminJson({ ok: true, identity: resolvedIdentity, broadcasterCredentialsCleared });
    } catch (error) {
      return adminJson({
        error: error instanceof Error ? error.message : "Failed to save Twitch accounts."
      }, 400);
    }
  }

  if (path === "/admin/api/features/toggle") {
    if (request.method !== "POST") {
      return adminJson({ error: "Method not allowed." }, 405);
    }
    try {
      const body = await readJsonBody(request);
      const featureId = typeof body.featureId === "string" ? body.featureId.trim() : "";
      const spec = getFeatureSpec(featureId);
      if (!spec) {
        return adminJson({ error: "Unknown feature." }, 400);
      }
      if (typeof body.enabled !== "boolean") {
        return adminJson({ error: "enabled must be true or false." }, 400);
      }

      if (spec.locked && !body.enabled) {
        return adminJson({ error: `${spec.label} is required and cannot be disabled.` }, 400);
      }

      requireBindingMethod(env.TWITCH_CONFIG, "TWITCH_CONFIG", "put", "kv_namespaces");

      if (!body.enabled) {
        // Flag first: even if Twitch cleanup below fails, the trigger drops events.
        await saveTwitchFeatureFlag(env, spec.id, false);
        if (spec.id === "emotes") {
          await saveEmoteUsageFlag(env, false);
        }
        if (spec.unsubscribeOnDisable && spec.eventSubType && env.TWITCH_CLIENT_ID?.trim() && env.TWITCH_CLIENT_SECRET?.trim()) {
          try {
            const appToken = await mintTwitchAppAccessToken(
              env.TWITCH_CLIENT_ID,
              env.TWITCH_CLIENT_SECRET,
              requestFn
            );
            const removed = await removeEventSubSubscriptions(
              {
                clientId: env.TWITCH_CLIENT_ID,
                appToken,
                callbackUrl: `${url.origin}/twitch`,
                type: spec.eventSubType
              },
              requestFn
            );
            return adminJson({ ok: true, featureId: spec.id, enabled: false, unsubscribed: removed });
          } catch (error) {
            return adminJson({
              ok: false,
              code: "unsubscribe_failed",
              featureId: spec.id,
              enabled: false,
              error: `${spec.label} is paused, but removing the Twitch "${spec.eventSubType}" subscription failed ` +
                `(${error instanceof Error ? error.message : "unknown error"}). Switch it ON and OFF again to retry.`
            }, 502);
          }
        }
        return adminJson({ ok: true, featureId: spec.id, enabled: false });
      }

      if (spec.id === "emotes" && isModuleDisabled(env.MODULE_EMOTES)) {
        return adminJson({
          ok: false,
          code: "env_disabled",
          featureId: spec.id,
          error: "MODULE_EMOTES is set to \"disabled\" in Wrangler vars."
        }, 409);
      }

      if (spec.id === "redemptions" && isModuleDisabled(env.MODULE_REDEMPTIONS)) {
        return adminJson({
          ok: false,
          code: "env_disabled",
          featureId: spec.id,
          error: "MODULE_REDEMPTIONS is set to \"disabled\" in Wrangler vars."
        }, 409);
      }

      if (spec.id === "reminders" && isModuleDisabled(env.MODULE_REMINDERS)) {
        return adminJson({
          ok: false,
          code: "env_disabled",
          featureId: spec.id,
          error: "MODULE_REMINDERS is set to \"disabled\" in Wrangler vars."
        }, 409);
      }

      if (!spec.eventSubType || !spec.buildCondition) {
        if (!spec.locked) {
          await saveTwitchFeatureFlag(env, spec.id, true);
          if (spec.id === "emotes") {
            await saveEmoteUsageFlag(env, true);
          }
        }
        return adminJson({
          ok: true,
          featureId: spec.id,
          enabled: true
        });
      }

      if (
        !env.TWITCH_CLIENT_ID?.trim() ||
        !env.TWITCH_CLIENT_SECRET?.trim() ||
        !isValidEventSubSecretFormat(env.TWITCH_EVENTSUB_SECRET)
      ) {
        return adminJson({
          ok: false,
          code: "missing_secrets",
          featureId: spec.id,
          eventSubType: spec.eventSubType,
          permissions: spec.permissions,
          error: "Configure TWITCH_CLIENT_ID, TWITCH_CLIENT_SECRET, and TWITCH_EVENTSUB_SECRET in Cloudflare Secrets first."
        }, 409);
      }

      const effectiveEnv = await resolveEffectiveEnv(env, url);
      let identity: TwitchIdentity;
      try {
        identity = getTwitchIdentity(effectiveEnv);
      } catch {
        return adminJson({
          ok: false,
          code: "missing_identity",
          featureId: spec.id,
          eventSubType: spec.eventSubType,
          permissions: spec.permissions,
          error: "Configure Streamer and Bot Twitch accounts in Core first."
        }, 409);
      }

      try {
        const appToken = await mintTwitchAppAccessToken(
          env.TWITCH_CLIENT_ID,
          env.TWITCH_CLIENT_SECRET,
          requestFn
        );
        const subscription = await ensureEventSubSubscription(
          {
            clientId: env.TWITCH_CLIENT_ID,
            appToken,
            eventSubSecret: env.TWITCH_EVENTSUB_SECRET,
            callbackUrl: `${url.origin}/twitch`,
            type: spec.eventSubType,
            version: spec.eventSubVersion || "1",
            condition: spec.buildCondition(identity)
          },
          requestFn
        );
        if (!spec.locked) {
          await saveTwitchFeatureFlag(env, spec.id, true);
        }
        return adminJson({
          ok: true,
          featureId: spec.id,
          enabled: true,
          subscription
        });
      } catch (error) {
        if (error instanceof EventSubPermissionError) {
          return adminJson({
            ok: false,
            code: "missing_permission",
            featureId: spec.id,
            eventSubType: spec.eventSubType,
            permissions: spec.permissions,
            error: error.message
          }, 409);
        }
        return adminJson({
          ok: false,
          code: "eventsub_error",
          featureId: spec.id,
          eventSubType: spec.eventSubType,
          permissions: spec.permissions,
          error: error instanceof Error ? error.message : "Unable to enable EventSub for this feature."
        }, 400);
      }
    } catch (error) {
      return adminJson({
        error: error instanceof Error ? error.message : "Failed to toggle feature."
      }, 400);
    }
  }

  if (path === "/admin/api/emotes") {
    if (request.method !== "PUT" && request.method !== "POST") {
      return adminJson({ error: "Method not allowed." }, 405);
    }
    try {
      requireBindingMethod(env.TWITCH_CONFIG, "TWITCH_CONFIG", "put", "kv_namespaces");
      const body = await readJsonBody(request);
      const normalized = validateEmotesForAdmin(body.emotes);
      await env.TWITCH_CONFIG.put!(TWITCH_EMOTES_KEY, JSON.stringify(normalized, null, 2));
      return adminJson({
        ok: true,
        emotes: normalized,
        count: Object.keys(normalized).length
      });
    } catch (error) {
      return adminJson({
        error: error instanceof Error ? error.message : "Failed to save emote meanings."
      }, 400);
    }
  }

  if (path === "/admin/api/emote-usage") {
    if (request.method !== "PUT" && request.method !== "POST") {
      return adminJson({ error: "Method not allowed." }, 405);
    }
    try {
      requireBindingMethod(env.TWITCH_CONFIG, "TWITCH_CONFIG", "put", "kv_namespaces");
      const body = await readJsonBody(request);
      if (typeof body.enabled !== "boolean") {
        return adminJson({ error: "\"enabled\" must be true or false." }, 400);
      }
      await saveEmoteUsageFlag(env, body.enabled);
      await saveTwitchFeatureFlag(env, "emotes", body.enabled);
      return adminJson({ ok: true, enabled: body.enabled });
    } catch (error) {
      return adminJson({
        error: error instanceof Error ? error.message : "Failed to save emote reply setting."
      }, 400);
    }
  }

  if (path === "/admin/api/redemptions") {
    if (request.method !== "PUT" && request.method !== "POST") {
      return adminJson({ error: "Method not allowed." }, 405);
    }
    try {
      requireBindingMethod(env.TWITCH_CONFIG, "TWITCH_CONFIG", "put", "kv_namespaces");
      const body = await readJsonBody(request);
      const validated = parseTwitchRedemptionsObject(body.rules);
      const count = Object.keys(validated).length;
      if (count > MAX_REDEMPTION_RULES) {
        return adminJson({
          error: `Too many redemption rules (${count}). Maximum allowed is ${MAX_REDEMPTION_RULES}.`
        }, 400);
      }
      const serialized = serializeTwitchRedemptions(validated);
      await env.TWITCH_CONFIG.put!(TWITCH_REDEMPTIONS_KEY, JSON.stringify(serialized, null, 2));
      return adminJson({
        ok: true,
        rules: serialized,
        count
      });
    } catch (error) {
      return adminJson({
        error: error instanceof Error ? error.message : "Failed to save redemption rules."
      }, 400);
    }
  }

  if (path === "/admin/api/follows") {
    if (request.method !== "PUT" && request.method !== "POST") {
      return adminJson({ error: "Method not allowed." }, 405);
    }
    try {
      requireBindingMethod(env.TWITCH_CONFIG, "TWITCH_CONFIG", "put", "kv_namespaces");
      const body = await readJsonBody(request);
      const serialized = serializeTwitchFollowConfig(parseTwitchFollowConfig(body.config));
      await env.TWITCH_CONFIG.put!(TWITCH_FOLLOWS_KEY, JSON.stringify(serialized, null, 2));
      return adminJson({ ok: true, config: serialized });
    } catch (error) {
      return adminJson({
        error: error instanceof Error ? error.message : "Failed to save follower greeting."
      }, 400);
    }
  }

  if (path === "/admin/api/reminders") {
    if (request.method !== "PUT" && request.method !== "POST") {
      return adminJson({ error: "Method not allowed." }, 405);
    }
    try {
      requireBindingMethod(env.TWITCH_CONFIG, "TWITCH_CONFIG", "put", "kv_namespaces");
      const body = await readJsonBody(request);
      let fallbackLanguage = DEFAULT_REMINDER_LANGUAGE;
      try {
        fallbackLanguage = buildDefaultReminderConfig(env).language;
      } catch {
        // Allow saving an explicit valid language even if REMINDER_LANGUAGE is invalid.
      }
      const serialized = serializeTwitchReminderConfig(
        parseTwitchReminderConfig(body.config, fallbackLanguage)
      );
      await env.TWITCH_CONFIG.put!(TWITCH_REMINDERS_KEY, JSON.stringify(serialized, null, 2));
      return adminJson({ ok: true, config: serialized });
    } catch (error) {
      return adminJson({
        error: error instanceof Error ? error.message : "Failed to save break reminder settings."
      }, 400);
    }
  }

  if (path === "/admin/api/reminders/sample") {
    if (request.method !== "POST") {
      return adminJson({ error: "Method not allowed." }, 405);
    }
    try {
      const effectiveEnv = await resolveEffectiveEnv(env, url);
      if (effectiveEnv.MODULE_REMINDERS === "disabled") {
        return adminJson({
          error: "MODULE_REMINDERS is set to \"disabled\" in Wrangler vars. Enable it to send break reminders.",
          code: "env_disabled"
        }, 409);
      }
      if (!(await isTwitchFeatureEnabled(effectiveEnv, "core"))) {
        return adminJson({
          error: "Core master switch is turned off. Switch Core back on before sending a sample break reminder.",
          code: "core_disabled"
        }, 409);
      }
      if (!(await isTwitchFeatureEnabled(effectiveEnv, "reminders"))) {
        return adminJson({
          error: "Break Reminder is turned off. Switch it on before sending a sample break reminder.",
          code: "feature_disabled"
        }, 409);
      }

      const body = await readJsonBody(request);
      let sampleConfig: TwitchReminderConfig | undefined;
      if (body.config !== undefined && body.config !== null) {
        let fallbackLanguage = DEFAULT_REMINDER_LANGUAGE;
        try {
          fallbackLanguage = buildDefaultReminderConfig(effectiveEnv).language;
        } catch {
          // Allow testing an explicit valid language even if REMINDER_LANGUAGE is invalid.
        }
        try {
          sampleConfig = parseTwitchReminderConfig(body.config, fallbackLanguage);
        } catch (error) {
          return adminJson({
            error: error instanceof Error ? error.message : "Invalid break reminder settings."
          }, 400);
        }
      }

      const result = await sendSampleReminder(effectiveEnv, sampleConfig);
      return adminJson({
        ok: true,
        delivered: result.delivered,
        text: result.text,
        model: result.model,
        twitchMessageId: result.twitchMessageId
      });
    } catch (error) {
      return adminJson({
        error: error instanceof Error ? error.message : "Failed to send sample break reminder."
      }, 502);
    }
  }

  if (path === "/admin/api/instructions") {
    if (request.method !== "PUT" && request.method !== "POST") {
      return adminJson({ error: "Method not allowed." }, 405);
    }
    try {
      requireBindingMethod(env.TWITCH_CONFIG, "TWITCH_CONFIG", "put", "kv_namespaces");
      const body = await readJsonBody(request);
      const text = typeof body.instructions === "string" ? body.instructions.trim() : "";
      if (!text) {
        return adminJson({ error: "Instructions cannot be empty." }, 400);
      }
      const effectiveEnv = await resolveEffectiveEnv(env, url);
      let composedLength = text.length;
      try {
        getTwitchIdentity(effectiveEnv);
        composedLength = composeTwitchInstructions(effectiveEnv, text, "unknown").length;
      } catch (err) {
        if (err instanceof Error && err.message.includes("too long")) {
          throw err;
        }
        if (text.length > MAX_PLATFORM_INSTRUCTIONS_LENGTH) {
          throw new Error(
            `Instructions exceed the ${MAX_PLATFORM_INSTRUCTIONS_LENGTH}-character limit.`
          );
        }
      }
      await env.TWITCH_CONFIG.put!(TWITCH_INSTRUCTIONS_KEY, text);
      return adminJson({
        ok: true,
        length: text.length,
        composedLength
      });
    } catch (error) {
      return adminJson({
        error: error instanceof Error ? error.message : "Failed to save platform instructions."
      }, 400);
    }
  }

  if (path === "/admin/api/developer/diagnostic-reply") {
    if (request.method !== "PUT" && request.method !== "POST") {
      return adminJson({ error: "Method not allowed." }, 405);
    }
    try {
      requireBindingMethod(env.TWITCH_CONFIG, "TWITCH_CONFIG", "put", "kv_namespaces");
      const body = await readJsonBody(request);
      if (typeof body.enabled !== "boolean") {
        return adminJson({ error: "\"enabled\" must be true or false." }, 400);
      }
      await saveDiagnosticReplyFlag(env, body.enabled);
      return adminJson({ ok: true, enabled: body.enabled });
    } catch (error) {
      return adminJson({
        error: error instanceof Error ? error.message : "Failed to save diagnostic reply setting."
      }, 400);
    }
  }

  if (path === "/admin/api/debug/health") {
    if (request.method !== "GET") {
      return adminJson({ error: "Method not allowed." }, 405);
    }
    try {
      const report = await runAdminHealthDiagnostics(env, url, requestFn);
      return adminJson(report);
    } catch (error) {
      return adminJson({
        error: error instanceof Error ? error.message : "Failed to run health checks."
      }, 500);
    }
  }

  if (path === "/admin/api/debug/test-reply") {
    if (request.method !== "POST") {
      return adminJson({ error: "Method not allowed." }, 405);
    }
    try {
      const body = await readJsonBody(request);
      const result = await runAdminEndToEndTest(env, url, body, requestFn);
      return adminJson(result);
    } catch (error) {
      return adminJson({
        error: error instanceof Error ? error.message : "Failed to run end-to-end reply test."
      }, 400);
    }
  }

  return notFound();
}
