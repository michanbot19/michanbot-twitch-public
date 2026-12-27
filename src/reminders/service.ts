import type { TwitchEnvironment } from "../types.ts";
import { getBrainService, getBrainServiceBindingName } from "../config/bindings.ts";
import { SETTINGS, log } from "./shared.ts";
import { getStreamStatus, deliverIfLive, sendReminder } from "./twitch.ts";
import { calculateTiming } from "./timing.ts";
import { ensureTable, claimSlot, updateSlot, loadPrevious } from "./repository.ts";
import { buildReminderPrompt } from "./prompt.ts";
import { loadTwitchReminderConfig, type TwitchReminderConfig } from "./config.ts";
import { isTwitchFeatureEnabled } from "../admin/features.ts";
import {
  composeTwitchInstructionsWithEmoteUsage,
  loadTwitchInstructions
} from "../platform-instructions.ts";
import { loadEmoteUsageBlock } from "../stream-context.ts";
import { buildTwitchPlatformInstructionsEntry } from "../context-provider.ts";
import { prepareOutgoingEmoteText } from "../emotes/usage.ts";

// Twitch reminder orchestrator: preserves the original claim → generate → recheck → send → mark flow.
async function generateReminder(
  env: TwitchEnvironment,
  slot: number,
  previous: string[],
  config: TwitchReminderConfig
): Promise<{ text: string; model: string }> {
  const brain = getBrainService(env);
  if (
    typeof brain?.generateText !==
    "function"
  ) {
    throw new Error(
      `${getBrainServiceBindingName(env)} RPC unavailable.`
    );
  }

  // The caller already verified a live stream for this reminder.
  const [baseInstructions, emoteUsageBlock] = await Promise.all([
    loadTwitchInstructions(env),
    loadEmoteUsageBlock(env)
  ]);
  const platformInstructions = composeTwitchInstructionsWithEmoteUsage(
    env,
    baseInstructions,
    "live",
    emoteUsageBlock
  );
  const contextEntries = [
    buildTwitchPlatformInstructionsEntry(platformInstructions, {
      mechanism: "request",
      channelId: env.TWITCH_BROADCASTER_ID,
      streamStatus: "live",
      observedAt: new Date().toISOString()
    })
  ];

  const language = config.language;

  const result =
    await brain.generateText({
      prompt: buildReminderPrompt(slot, previous, {
        language,
        instructions: config.instructions
      }),
      language,
      maxLength: SETTINGS.maxLength,
      platform: "twitch",
      platformInstructions,
      contextEntries
    });

  const text = String(result?.text || "")
    .replace(/\s+/g, " ")
    .trim();

  if (!text || Array.from(text).length < 5) {
    throw new Error(
      "Generic generation returned empty or too-short reminder text."
    );
  }

  if (
    language.toLowerCase() === "thai" &&
    (text.match(/[\u0E00-\u0E7F]/g) || []).length < 5
  ) {
    throw new Error(
      "Generic generation returned no Thai text."
    );
  }

  return {
    text,
    model: result.model
  };
}

export interface SampleReminderResult {
  readonly delivered: boolean;
  readonly text: string;
  readonly model: string;
  readonly twitchMessageId: string | null;
}

/**
 * Generate and immediately post a sample break reminder to Twitch chat.
 * Works even while the stream is offline and never claims or writes D1
 * scheduled reminder slots so live stream timing stays unaffected.
 */
export async function sendSampleReminder(
  env: TwitchEnvironment,
  overrideConfig?: TwitchReminderConfig
): Promise<SampleReminderResult> {
  const config = overrideConfig || await loadTwitchReminderConfig(env);
  const slot = Math.floor(Math.random() * 8) + 1;
  const generated = await generateReminder(env, slot, [], config);
  const formattedText = await prepareOutgoingEmoteText(env, generated.text);
  const delivery = await sendReminder(env, formattedText);

  log("sample_reminder_sent", {
    slot,
    model: generated.model
  });

  return {
    delivered: true,
    text: formattedText,
    model: generated.model,
    twitchMessageId: delivery.twitchMessageId || null
  };
}

export async function runReminderCheck(env: TwitchEnvironment): Promise<unknown> {
  if (!(await isTwitchFeatureEnabled(env, "reminders"))) {
    return {
      skipped: true,
      reason: "disabled"
    };
  }

  const stream = await getStreamStatus(env);

  if (!stream.online) {
    return {
      skipped: true,
      reason: "offline"
    };
  }

  const config = await loadTwitchReminderConfig(env);
  const timing = calculateTiming(stream, Date.now(), config.intervalMinutes * 60 * 1000);

  if (!timing.due) {
    return {
      skipped: true,
      reason: timing.reason
    };
  }

  const db = env.TWITCH_REMINDERS_DB;

  if (!db?.prepare) {
    throw new Error(
      "TWITCH_REMINDERS_DB unavailable."
    );
  }

  await ensureTable(db);

  const { startedAt } = stream;
  const streamId = stream.streamId!;
  const slot = timing.slot!;
  const target = timing.target!;

  const claimed = await claimSlot(
    db,
    streamId,
    slot
  );

  if (!claimed) {
    return {
      skipped: true,
      reason: "already_claimed"
    };
  }

  log("reminder_claimed", {
    streamId,
    slot,
    startedAt,
    intervalMinutes: config.intervalMinutes
  });

  try {
    const previous = await loadPrevious(
      db,
      streamId
    );

    const generated = await generateReminder(
      env,
      slot,
      previous,
      config
    );

    log("reminder_generated", {
      streamId,
      slot,
      model: generated.model
    });

    const delivery = await deliverIfLive(
      env,
      stream,
      generated.text,
      target
    );

    if (!delivery.delivered) {
      await updateSlot(
        db,
        streamId,
        slot,
        "skipped"
      );

      log("reminder_skipped", {
        streamId,
        slot,
        reason: delivery.reason
      });

      return delivery;
    }

    await updateSlot(
      db,
      streamId,
      slot,
      "sent",
      generated.text
    );

    log("reminder_sent", {
      streamId,
      slot,
      model: generated.model
    });

    return {
      delivered: true,
      slot
    };

  } catch (error) {
    log("reminder_failed", {
      streamId,
      slot,
      reason:
        error instanceof Error ? error.name : "unknown_error"
    }, true);

    try {
      await updateSlot(
        db,
        streamId,
        slot,
        "failed"
      );
    } catch (databaseError) {
      log("reminder_db_update_failed", {
        slot,
        reason:
          databaseError instanceof Error ? databaseError.name : "database_error"
      }, true);
    }

    return {
      skipped: true,
      reason: "reminder_failed"
    };
  }
}
