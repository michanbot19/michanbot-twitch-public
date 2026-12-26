import type { TwitchEnvironment } from "../types.ts";
import { getTwitchIdentity } from "../config/identity.ts";
import { isTwitchFeatureEnabled } from "../admin/features.ts";
import { ensureDeduplicationTable } from "./dedup.ts";
import { sendTwitchChatMessage } from "./twitch.ts";
import { deliveryLog } from "./log.ts";

/** KV key in TWITCH_CONFIG storing the Developer → Diagnostic Reply toggle (OFF by default). */
export const TWITCH_DIAGNOSTIC_REPLY_KEY = "diagnostic_reply";

const DIAGNOSTIC_DEDUP_TTL_MS = 60 * 60 * 1000;
const USERNAME_PATTERN = /^[a-z0-9_]{1,25}$/i;
const ENV_NAME_PATTERN = /^[A-Z][A-Z0-9_]{1,40}$/;

export interface DiagnosticFailureRequest {
  readonly platform: string;
  readonly channelId: string;
  readonly userId?: string;
  readonly username: string;
  readonly messageId: string;
  readonly stage: string;
  readonly reason: string;
  readonly detail?: string | null;
  readonly status?: number;
  readonly retryable?: boolean;
}

export interface DiagnosticFailureResult {
  readonly delivered: boolean;
  readonly skipped?: boolean;
  readonly reason?: string;
  readonly twitchMessageId?: string | null;
}

/**
 * Load the Developer → Diagnostic Reply toggle from KV.
 * Defaults to false (OFF) when unset or malformed.
 */
export async function loadDiagnosticReplyFlag(
  env: Pick<TwitchEnvironment, "TWITCH_CONFIG">
): Promise<boolean> {
  if (typeof env.TWITCH_CONFIG?.get !== "function") {
    return false;
  }
  const raw = await env.TWITCH_CONFIG.get(TWITCH_DIAGNOSTIC_REPLY_KEY);
  if (typeof raw !== "string" || !raw.trim()) {
    return false;
  }
  try {
    const parsed = JSON.parse(raw) as { enabled?: unknown } | null;
    if (parsed && typeof parsed === "object" && typeof parsed.enabled === "boolean") {
      return parsed.enabled;
    }
  } catch {
    // Malformed flag fails closed (OFF).
  }
  return false;
}

/** Persist the Developer → Diagnostic Reply toggle in TWITCH_CONFIG KV. */
export async function saveDiagnosticReplyFlag(
  env: Pick<TwitchEnvironment, "TWITCH_CONFIG">,
  enabled: boolean
): Promise<void> {
  if (typeof env.TWITCH_CONFIG?.put !== "function") {
    throw new Error("TWITCH_CONFIG KV binding with put() is required to save diagnostic reply settings.");
  }
  await env.TWITCH_CONFIG.put(TWITCH_DIAGNOSTIC_REPLY_KEY, JSON.stringify({ enabled }));
}

/** Effective state: requires both Core master switch ON and Diagnostic Reply ON. */
export async function isDiagnosticReplyEnabled(
  env: Pick<TwitchEnvironment, "TWITCH_CONFIG">
): Promise<boolean> {
  if (!(await isTwitchFeatureEnabled(env, "core"))) {
    return false;
  }
  return loadDiagnosticReplyFlag(env);
}

function extractSafeConfigNames(detail: string | null | undefined): string {
  if (typeof detail !== "string" || !detail.trim()) {
    return "";
  }
  const tokens = detail
    .split(/[^A-Za-z0-9_]+/)
    .filter(token => ENV_NAME_PATTERN.test(token));
  const unique = Array.from(new Set(tokens)).slice(0, 3);
  return unique.join(", ");
}

function classifyGenerationDetail(detail: string | null | undefined): string {
  if (typeof detail !== "string" || !detail.trim()) {
    return "";
  }
  const lower = detail.toLowerCase();
  if (lower.includes("instructions are missing") || lower.includes("instructions are empty")) {
    return "Twitch instructions are missing";
  }
  if (lower.includes("instructions are too long")) {
    return "Twitch instructions exceed the character limit";
  }
  if (lower.includes("persona") && (lower.includes("missing") || lower.includes("empty"))) {
    return "Core persona is missing in Brain KV";
  }
  if (lower.includes("timeout") || lower.includes("timed out") || lower.includes("abort")) {
    return "AI request timed out";
  }
  if (lower.includes("quota")) {
    return "Gemini quota exceeded";
  }
  return "";
}

/**
 * Build a concise, secret-free Twitch chat explanation of why a reply failed.
 * Strictly maps allowlisted failure categories so secrets, tokens, prompts,
 * and arbitrary provider payloads can never leak to public chat.
 */
export function formatDiagnosticFailureMessage(
  input: Pick<DiagnosticFailureRequest, "stage" | "reason" | "detail" | "status">
): string {
  const reason = String(input.reason || "").trim().toLowerCase();
  const stage = String(input.stage || "").trim().toLowerCase();
  const status = typeof input.status === "number" && Number.isInteger(input.status) && input.status >= 100 && input.status <= 599
    ? input.status
    : 0;

  if (reason === "user_rate_limit" || reason === "user_rate_limited") {
    return "[Diagnostic] Could not reply: per-user rate limit reached.";
  }
  if (reason === "channel_rate_limit" || reason === "channel_rate_limited") {
    return "[Diagnostic] Could not reply: channel rate limit reached.";
  }
  if (reason === "daily_quota_exhausted" || reason === "all_models_daily_limited") {
    return "[Diagnostic] Could not reply: Gemini daily quota exhausted on all models.";
  }
  if (reason === "gemini_rate_limit") {
    return "[Diagnostic] Could not reply: Gemini rate limited (HTTP 429).";
  }
  if (reason === "gemini_empty_response") {
    return "[Diagnostic] Could not reply: Gemini returned an empty or filtered response.";
  }
  if (reason === "non_retryable_gemini_error") {
    return status
      ? `[Diagnostic] Could not reply: Gemini API error (HTTP ${status}).`
      : "[Diagnostic] Could not reply: Gemini API error.";
  }
  if (reason === "context_authorization_failed") {
    return "[Diagnostic] Could not reply: Brain rejected the message context.";
  }
  if (reason === "configuration_failed") {
    const names = extractSafeConfigNames(input.detail);
    return names
      ? `[Diagnostic] Could not reply: missing or invalid configuration (${names}).`
      : "[Diagnostic] Could not reply: missing or invalid Brain configuration.";
  }
  if (reason === "module_configuration_failed") {
    return "[Diagnostic] Could not reply: invalid Brain module configuration.";
  }
  if (reason === "delivery_failure" || stage === "delivery") {
    return status
      ? `[Diagnostic] Could not send reply to Twitch (HTTP ${status}).`
      : "[Diagnostic] Could not send reply to Twitch chat.";
  }
  if (reason === "generation_failure" || stage === "generation") {
    const hint = classifyGenerationDetail(input.detail);
    if (hint) {
      return `[Diagnostic] Could not reply: ${hint}.`;
    }
    if (status) {
      return `[Diagnostic] Could not reply: Gemini/generation error (HTTP ${status}).`;
    }
    return "[Diagnostic] Could not reply: reply generation failed.";
  }

  return "[Diagnostic] Could not reply due to an unexpected error.";
}

export function diagnosticDedupKey(channelId: string, messageId: string): string {
  return `diag:twitch:${channelId}:${messageId}`;
}

/**
 * Post a concise, deduplicated diagnostic failure explanation to Twitch chat
 * when Developer → Diagnostic Reply is enabled. Never throws to the caller so
 * diagnostic failures can never interfere with Brain's queue ack/retry logic.
 */
export async function deliverDiagnosticFailure(
  env: TwitchEnvironment,
  input: DiagnosticFailureRequest
): Promise<DiagnosticFailureResult> {
  try {
    if (!(await isDiagnosticReplyEnabled(env))) {
      return { delivered: false, skipped: true, reason: "disabled" };
    }

    const identity = getTwitchIdentity(env);
    if (
      !input ||
      input.platform !== "twitch" ||
      input.channelId !== identity.broadcasterId ||
      typeof input.username !== "string" ||
      !USERNAME_PATTERN.test(input.username) ||
      typeof input.messageId !== "string" ||
      !input.messageId.trim()
    ) {
      return { delivered: false, skipped: true, reason: "invalid_request" };
    }

    const dedupKey = diagnosticDedupKey(input.channelId, input.messageId);
    const db = env.TWITCH_REMINDERS_DB;
    if (db && typeof db.prepare === "function") {
      try {
        await ensureDeduplicationTable(db);
        const existing = await db.prepare(`
          SELECT dedup_key
          FROM twitch_message_dedup
          WHERE dedup_key = ?
            AND expires_at >= ?
          LIMIT 1
        `).bind(dedupKey, Date.now()).all();
        if (existing.results && existing.results.length > 0) {
          return { delivered: false, skipped: true, reason: "already_sent" };
        }
      } catch {
        // Proceed best-effort if D1 dedup lookup fails during diagnostics.
      }
    }

    const text = formatDiagnosticFailureMessage(input);
    const result = await sendTwitchChatMessage(env, {
      platform: "twitch",
      channelId: input.channelId,
      messageId: input.messageId,
      username: input.username,
      text
    });

    if (db && typeof db.prepare === "function") {
      try {
        await ensureDeduplicationTable(db);
        await db.prepare(`
          INSERT OR REPLACE INTO twitch_message_dedup
            (dedup_key, expires_at)
          VALUES (?, ?)
        `).bind(dedupKey, Date.now() + DIAGNOSTIC_DEDUP_TTL_MS).run();
      } catch {
        // Non-fatal: diagnostic reply was already posted.
      }
    }

    deliveryLog("diagnostic_reply_sent", {
      messageId: input.messageId,
      stage: input.stage,
      reason: input.reason
    });

    return {
      delivered: true,
      twitchMessageId: result?.data?.[0]?.message_id || null
    };
  } catch (error) {
    deliveryLog("diagnostic_reply_failed", {
      messageId: input?.messageId || null,
      reason: error instanceof Error ? error.name : "unknown_error"
    }, true);
    return { delivered: false, skipped: false, reason: "send_failed" };
  }
}
