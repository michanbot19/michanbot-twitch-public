import type { TwitchEnvironment, QueuedTwitchMessage } from "../types.ts";
import { textResponse } from "../utils.ts";
import { requireBindingMethod } from "../config/validation.ts";
import { getReplyQueue, getReplyQueueBindingName } from "../config/bindings.ts";
import { CONFIG } from "../config.ts";
import { getTwitchIdentity } from "../config/identity.ts";
import { ensureDeduplicationTable } from "../delivery/dedup.ts";
import { createEmotesModule } from "../modules/emotes.ts";
import { formatSupplementaryEmoteContext, stripEmoteCodes } from "../emotes.ts";
import { isEmoteUsageEnabled } from "../emotes/usage.ts";
import { buildTwitchSupplementaryEmoteEntry } from "../context-provider.ts";
import {
  classifyQueuedMessage,
  type ResolvedTwitchTrigger
} from "../triggers.ts";

function appendSupplementaryEntry(
  input: QueuedTwitchMessage,
  supplementaryContext: string
): QueuedTwitchMessage["contextEntries"] {
  const existing = Array.isArray(input.contextEntries) ? input.contextEntries : [];
  const filtered = existing.filter(entry => entry.type !== "supplementary_context");
  return [
    ...filtered,
    buildTwitchSupplementaryEmoteEntry(supplementaryContext, {
      channelId: input.channelId,
      userId: input.userId,
      messageId: input.messageId
    })
  ];
}

export async function attachSupplementaryEmoteContext(
  env: TwitchEnvironment,
  input: QueuedTwitchMessage,
  candidateTexts: readonly (string | null | undefined)[]
): Promise<QueuedTwitchMessage> {
  if (input.supplementaryContext !== undefined) {
    return input;
  }
  // Skip creating the module or reading KV if there are no candidate tokens.
  if (!candidateTexts.some(t => typeof t === "string" && /[A-Za-z0-9_]{2,64}/.test(t))) {
    return input;
  }

  try {
    const emotesModule = createEmotesModule(env);
    if (!emotesModule) {
      return input;
    }
    if (typeof emotesModule.matchForMessage === "function") {
      const matched = await emotesModule.matchForMessage(candidateTexts);
      const emoteRepliesEnabled = Object.keys(matched).length > 0
        ? await isEmoteUsageEnabled(env).catch(() => false)
        : false;
      const supplementaryContext = formatSupplementaryEmoteContext(matched, { emoteRepliesEnabled });
      if (!supplementaryContext) {
        return input;
      }
      const cleanedLanguageText = stripEmoteCodes(input.languageText, matched);
      return {
        ...input,
        languageText: cleanedLanguageText,
        supplementaryContext,
        contextEntries: appendSupplementaryEntry(input, supplementaryContext)
      };
    }
    const supplementaryContext = await emotesModule.resolveForMessage(candidateTexts);
    if (!supplementaryContext) {
      return input;
    }
    return {
      ...input,
      supplementaryContext,
      contextEntries: appendSupplementaryEntry(input, supplementaryContext)
    };
  } catch (error) {
    // Emote lookup is optional supplementary information; never drop or fail
    // a viewer message if KV emote configuration is unavailable or disabled.
    console.warn("Twitch emote supplementary lookup skipped", {
      messageId: input.messageId,
      reason: error instanceof Error ? error.name : "unknown_error"
    });
    return input;
  }
}

// Queue producer skips deduplication for ordinary chat (D1 chat_messages
// already uses INSERT OR IGNORE on message_id) and records mention/redemption
// enqueue markers in D1 rather than the OAuth token KV.
export async function enqueueTwitchMessage(
  env: TwitchEnvironment,
  input: QueuedTwitchMessage,
  resolved?: ResolvedTwitchTrigger
): Promise<Response> {
  const identity = getTwitchIdentity(env);
  const queue = getReplyQueue(env);
  const queueBindingName = getReplyQueueBindingName(env);
  requireBindingMethod(queue, queueBindingName, "send", "queues.producers");

  const trigger = resolved ?? classifyQueuedMessage(input, identity);
  const requiresGeneration = trigger.requiresGeneration;

  const enqueueKey =
    `enqueued:${input.platform}:${input.messageId}`;

  const legacyEnqueueKey =
    `enqueued:${input.messageId}`;

  if (requiresGeneration) {
    requireBindingMethod(env.TWITCH_REMINDERS_DB, "TWITCH_REMINDERS_DB", "prepare", "d1_databases");
    const db = env.TWITCH_REMINDERS_DB;
    await ensureDeduplicationTable(db);

    const existing = await db.prepare(`
      SELECT dedup_key
      FROM twitch_message_dedup
      WHERE dedup_key IN (?, ?)
        AND expires_at >= ?
      LIMIT 1
    `).bind(enqueueKey, legacyEnqueueKey, Date.now()).all();

    if (existing.results && existing.results.length > 0) {
      console.log("Duplicate webhook skipped", {
        messageId: input.messageId
      });

      return textResponse("OK");
    }
  }

  const queuedMessage = requiresGeneration
    ? await attachSupplementaryEmoteContext(env, input, trigger.emoteCandidateTexts)
    : input;

  await queue!.send({
    version: 1,
    message: queuedMessage
  });

  // Queue.send() has already succeeded. Treat a D1 marker failure as
  // degraded deduplication, not a failed enqueue: returning 5xx would ask
  // Twitch to replay a message already accepted by the Queue.
  let markerRecorded = false;
  if (requiresGeneration) {
    markerRecorded = true;
    try {
      await env.TWITCH_REMINDERS_DB.prepare(`
        INSERT OR REPLACE INTO twitch_message_dedup
          (dedup_key, expires_at)
        VALUES (?, ?)
      `).bind(
        enqueueKey,
        Date.now() + CONFIG.enqueueDeduplicationSeconds * 1000
      ).run();
    } catch (error) {
      markerRecorded = false;
      console.error("Twitch enqueue marker write failed after Queue acknowledgement", {
        messageId: input.messageId,
        reason: error instanceof Error ? error.name : "unknown_error"
      });
    }
  }

  console.log("Twitch message queued", {
    messageId: input.messageId,
    sharedChat: input.sharedChat,
    markerRecorded,
    sourceChannel: input.sourceChannelLogin,
    isReply: Boolean(input.reply),
    parentMessageId:
      input.reply?.parentMessageId || null,
    ...trigger.logContext
  });

  return textResponse("OK");
}

