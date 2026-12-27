import type {
  QueuedTwitchMessage,
  TwitchEnvironment,
  TwitchMessageRpcResult,
  TwitchQueueBatch,
  TwitchQueueJob
} from "../types.ts";
import type { ContextEntry } from "../context-provider.ts";
import type { DeliveryRequest, DeliveryResult } from "../modules/contracts.ts";
import {
  getBrainService,
  getBrainServiceBindingName
} from "../config/bindings.ts";
import { getTwitchIdentity, resolveEffectiveEnv } from "../config/identity.ts";
import { isBotMention } from "../triggers.ts";
import { getTwitchChatContextEntries } from "../stream-context.ts";
import {
  lookupViewerBroadcastLanguage,
  type ViewerBroadcastLanguageRequest,
  type ViewerBroadcastLanguageResult
} from "../viewer-language.ts";
import { createTwitchModules } from "../modules/runtime.ts";
import {
  deliverDiagnosticFailure,
  type DiagnosticFailureRequest,
  type DiagnosticFailureResult
} from "../delivery/diagnostic.ts";
import { errorMessage } from "../utils.ts";

const DEFAULT_RETRY_DELAY_SECONDS = 30;
const MAX_RETRY_DELAY_SECONDS = 43200;

export interface ProcessTwitchQueueOptions {
  readonly loadPlatformContextEntries?: (env: TwitchEnvironment) => Promise<readonly ContextEntry[]>;
  readonly lookupBroadcastLanguage?: (
    env: TwitchEnvironment,
    input: ViewerBroadcastLanguageRequest
  ) => Promise<ViewerBroadcastLanguageResult>;
  readonly deliverReply?: (
    env: TwitchEnvironment,
    input: DeliveryRequest
  ) => Promise<DeliveryResult>;
  readonly deliverDiagnosticFailure?: (
    env: TwitchEnvironment,
    input: DiagnosticFailureRequest
  ) => Promise<DiagnosticFailureResult>;
  readonly logger?: Pick<Console, "log" | "warn" | "error">;
}

function logQueueEvent(
  logger: Pick<Console, "log" | "warn" | "error">,
  event: string,
  fields: Record<string, unknown>,
  isError = false
): void {
  const payload = JSON.stringify({
    component: "michanbot-twitch",
    event,
    timestamp: new Date().toISOString(),
    ...fields
  });
  if (isError) {
    logger.error(payload);
  } else {
    logger.log(payload);
  }
}

function clampRetryDelay(delaySeconds: unknown, fallback = DEFAULT_RETRY_DELAY_SECONDS): number {
  if (typeof delaySeconds !== "number" || !Number.isFinite(delaySeconds)) {
    return fallback;
  }
  return Math.max(0, Math.min(MAX_RETRY_DELAY_SECONDS, Math.round(delaySeconds)));
}

function extractHttpStatus(error: unknown): number | undefined {
  if (error && typeof error === "object" && "status" in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599) {
      return status;
    }
  }
  const msg = errorMessage(error);
  const match = msg.match(/\bHTTP\s+(\d{3})\b/i);
  if (match) {
    const parsed = Number(match[1]);
    if (Number.isInteger(parsed) && parsed >= 100 && parsed <= 599) {
      return parsed;
    }
  }
  return undefined;
}

function decodeQueuedTwitchMessage(body: unknown): QueuedTwitchMessage | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return null;
  }
  const record = body as Record<string, unknown>;
  if (record.version !== 1 || !record.message || typeof record.message !== "object" || Array.isArray(record.message)) {
    return null;
  }
  const msg = record.message as Record<string, unknown>;
  if (
    msg.platform !== "twitch" ||
    typeof msg.channelId !== "string" || !msg.channelId.trim() ||
    typeof msg.userId !== "string" || !msg.userId.trim() ||
    typeof msg.username !== "string" || !msg.username.trim() ||
    typeof msg.messageId !== "string" || !msg.messageId.trim() ||
    typeof msg.text !== "string" || !msg.text.trim()
  ) {
    return null;
  }
  return msg as unknown as QueuedTwitchMessage;
}

function shouldLoadReplyContext(message: QueuedTwitchMessage, botLogin: string): boolean {
  if (Boolean(message.redemption) || Boolean(message.follow)) {
    return true;
  }
  const trimmed = message.text.trim();
  if (!trimmed || trimmed.startsWith("!")) {
    return false;
  }
  return isBotMention(message.text, botLogin);
}

async function sendDiagnosticBestEffort(
  deliverDiag: (env: TwitchEnvironment, input: DiagnosticFailureRequest) => Promise<DiagnosticFailureResult>,
  env: TwitchEnvironment,
  message: QueuedTwitchMessage,
  failure: {
    readonly stage: string;
    readonly reason: string;
    readonly detail?: string | null;
    readonly status?: number;
    readonly retryable?: boolean;
  }
): Promise<void> {
  try {
    await deliverDiag(env, {
      platform: "twitch",
      channelId: message.channelId,
      userId: message.userId,
      username: message.username,
      messageId: message.messageId,
      stage: failure.stage,
      reason: failure.reason,
      ...(failure.detail !== undefined ? { detail: failure.detail } : {}),
      ...(typeof failure.status === "number" ? { status: failure.status } : {}),
      ...(typeof failure.retryable === "boolean" ? { retryable: failure.retryable } : {})
    });
  } catch {
    // Diagnostic replies must never interfere with Queue ack/retry decisions.
  }
}

/**
 * Consume a single Twitch chat Queue message using the one-way Twitch → Brain
 * orchestration flow (no Brain → Twitch Service Binding required).
 */
export async function processTwitchQueueMessage(
  job: TwitchQueueJob,
  env: TwitchEnvironment,
  options: ProcessTwitchQueueOptions = {}
): Promise<void> {
  const logger = options.logger ?? console;
  const loadPlatformContextEntries = options.loadPlatformContextEntries ?? getTwitchChatContextEntries;
  const lookupBroadcastLanguage = options.lookupBroadcastLanguage ?? lookupViewerBroadcastLanguage;
  const deliverReplyFn = options.deliverReply ?? ((e, req) => createTwitchModules(e).delivery.deliver(req));
  const deliverDiag = options.deliverDiagnosticFailure ?? deliverDiagnosticFailure;

  const message = decodeQueuedTwitchMessage(job?.body);
  if (!message) {
    logQueueEvent(logger, "invalid_queue_message", { reason: "decode_failed" }, true);
    job.ack();
    return;
  }

  const attempt =
    typeof job.attempts === "number" && Number.isFinite(job.attempts) && job.attempts > 0
      ? Math.floor(job.attempts)
      : 1;

  const effectiveEnv = await resolveEffectiveEnv(env);

  let identity;
  try {
    identity = getTwitchIdentity(effectiveEnv);
  } catch (error) {
    logQueueEvent(logger, "queue_identity_unavailable", {
      messageId: message.messageId,
      attempt,
      reason: error instanceof Error ? error.name : "unknown_error"
    }, true);
    job.retry({ delaySeconds: DEFAULT_RETRY_DELAY_SECONDS });
    return;
  }

  const brain = getBrainService(effectiveEnv);
  if (typeof brain?.processTwitchMessage !== "function") {
    logQueueEvent(logger, "queue_brain_rpc_unavailable", {
      messageId: message.messageId,
      attempt,
      binding: getBrainServiceBindingName(effectiveEnv)
    }, true);
    job.retry({ delaySeconds: DEFAULT_RETRY_DELAY_SECONDS });
    return;
  }

  const needsContext = shouldLoadReplyContext(message, identity.botLogin);
  let platformContextEntries: readonly ContextEntry[] | undefined;

  if (needsContext) {
    try {
      platformContextEntries = await loadPlatformContextEntries(effectiveEnv);
    } catch (error) {
      logQueueEvent(logger, "queue_platform_context_failed", {
        messageId: message.messageId,
        attempt,
        reason: error instanceof Error ? error.name : "unknown_error"
      }, true);
      await sendDiagnosticBestEffort(deliverDiag, effectiveEnv, message, {
        stage: "generation",
        reason: "generation_failure",
        detail: errorMessage(error),
        retryable: true
      });
      job.retry({ delaySeconds: DEFAULT_RETRY_DELAY_SECONDS });
      return;
    }
  }

  let result: TwitchMessageRpcResult;
  try {
    // Never pass skipRateLimit on the initial RPC call of any queue attempt
    // (including retries where attempt > 1) so earlier pre-Brain failures
    // cannot bypass Brain's per-user or per-channel rate limiters.
    result = await brain.processTwitchMessage({
      message,
      botLogin: identity.botLogin,
      ...(platformContextEntries ? { platformContextEntries } : {}),
      attempt
    });
  } catch (error) {
    logQueueEvent(logger, "queue_brain_rpc_failed", {
      messageId: message.messageId,
      attempt,
      reason: error instanceof Error ? error.name : "unknown_error"
    }, true);
    if (needsContext) {
      await sendDiagnosticBestEffort(deliverDiag, effectiveEnv, message, {
        stage: "generation",
        reason: "generation_failure",
        detail: errorMessage(error),
        retryable: true
      });
    }
    job.retry({ delaySeconds: DEFAULT_RETRY_DELAY_SECONDS });
    return;
  }

  if (result?.action === "need_broadcast_language") {
    const lookup = await lookupBroadcastLanguage(effectiveEnv, {
      userId: result.userId || message.userId
    });
    try {
      // Trusted same-attempt continuation: Brain already enforced rate limits
      // and wrote chat memory before returning `need_broadcast_language`.
      result = await brain.processTwitchMessage({
        message,
        botLogin: identity.botLogin,
        ...(platformContextEntries ? { platformContextEntries } : {}),
        attempt,
        broadcastLanguageLookup: lookup,
        skipMemoryWrite: true,
        skipRateLimit: true
      });
    } catch (error) {
      logQueueEvent(logger, "queue_brain_continuation_failed", {
        messageId: message.messageId,
        attempt,
        reason: error instanceof Error ? error.name : "unknown_error"
      }, true);
      await sendDiagnosticBestEffort(deliverDiag, effectiveEnv, message, {
        stage: "generation",
        reason: "generation_failure",
        detail: errorMessage(error),
        retryable: true
      });
      job.retry({ delaySeconds: DEFAULT_RETRY_DELAY_SECONDS });
      return;
    }
  }

  if (!result || typeof result !== "object") {
    logQueueEvent(logger, "queue_brain_invalid_result", {
      messageId: message.messageId,
      attempt
    }, true);
    job.retry({ delaySeconds: DEFAULT_RETRY_DELAY_SECONDS });
    return;
  }

  if (result.action === "ack") {
    job.ack();
    return;
  }

  if (result.action === "drop") {
    if (result.diagnosticFailure) {
      await sendDiagnosticBestEffort(deliverDiag, effectiveEnv, message, result.diagnosticFailure);
    }
    logQueueEvent(logger, "queue_message_dropped", {
      messageId: message.messageId,
      attempt,
      reason: result.reason
    });
    job.ack();
    return;
  }

  if (result.action === "retry") {
    if (result.diagnosticFailure) {
      await sendDiagnosticBestEffort(deliverDiag, effectiveEnv, message, result.diagnosticFailure);
    }
    const delaySeconds = clampRetryDelay(result.delaySeconds);
    logQueueEvent(logger, "queue_message_retrying", {
      messageId: message.messageId,
      attempt,
      reason: result.reason,
      delaySeconds
    });
    job.retry({ delaySeconds });
    return;
  }

  if (result.action === "reply") {
    let delivery: DeliveryResult;
    try {
      delivery = await deliverReplyFn(effectiveEnv, {
        platform: "twitch",
        channelId: message.channelId,
        messageId: message.messageId,
        username: message.username,
        text: result.text
      });
      if (!delivery?.delivered) {
        throw new Error("Twitch delivery not confirmed");
      }
    } catch (error) {
      if (result.deliveryCommit?.claimedIntroduction && typeof brain.finalizeTwitchDelivery === "function") {
        try {
          await brain.finalizeTwitchDelivery({
            viewerKey: result.deliveryCommit.viewerKey,
            messageId: result.deliveryCommit.messageId,
            delivered: false,
            claimedIntroduction: true,
            establishedLanguageCode: result.deliveryCommit.establishedLanguageCode
          });
        } catch (finalizeError) {
          logQueueEvent(logger, "queue_finalize_release_failed", {
            messageId: message.messageId,
            reason: finalizeError instanceof Error ? finalizeError.name : "unknown_error"
          }, true);
        }
      }
      logQueueEvent(logger, "queue_delivery_failed", {
        messageId: message.messageId,
        attempt,
        reason: error instanceof Error ? error.name : "unknown_error"
      }, true);
      await sendDiagnosticBestEffort(deliverDiag, effectiveEnv, message, {
        stage: "delivery",
        reason: "delivery_failure",
        detail: errorMessage(error),
        status: extractHttpStatus(error),
        retryable: true
      });
      job.retry({ delaySeconds: DEFAULT_RETRY_DELAY_SECONDS });
      return;
    }

    if (result.deliveryCommit && typeof brain.finalizeTwitchDelivery === "function") {
      try {
        await brain.finalizeTwitchDelivery({
          viewerKey: result.deliveryCommit.viewerKey,
          messageId: result.deliveryCommit.messageId,
          delivered: true,
          claimedIntroduction: result.deliveryCommit.claimedIntroduction,
          establishedLanguageCode: result.deliveryCommit.establishedLanguageCode
        });
      } catch (finalizeError) {
        // Reply is already posted to Twitch chat; never retry and cause duplicate chat posts.
        logQueueEvent(logger, "queue_finalize_commit_failed", {
          messageId: message.messageId,
          reason: finalizeError instanceof Error ? finalizeError.name : "unknown_error"
        }, true);
      }
    }

    logQueueEvent(logger, "queue_reply_delivered", {
      messageId: message.messageId,
      model: result.model,
      duplicate: Boolean(delivery.duplicate)
    });
    job.ack();
    return;
  }

  logQueueEvent(logger, "queue_brain_unexpected_action", {
    messageId: message.messageId,
    attempt,
    action: (result as { action?: unknown }).action ?? null
  }, true);
  job.retry({ delaySeconds: DEFAULT_RETRY_DELAY_SECONDS });
}

/** Process a Cloudflare Queue batch of Twitch chat / EventSub messages sequentially. */
export async function handleTwitchQueue(
  batch: TwitchQueueBatch,
  env: TwitchEnvironment,
  options: ProcessTwitchQueueOptions = {}
): Promise<void> {
  for (const message of batch.messages) {
    await processTwitchQueueMessage(message, env, options);
  }
}
