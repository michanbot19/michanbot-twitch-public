import type {
  TwitchEnvironment,
  TwitchQueueProducer,
  QueuedTwitchChatJob,
  QueuedTwitchMessage,
  TwitchBrainGenerator
} from "../../src/types.ts";
import type { TwitchModuleEnv } from "../../src/modules/contracts.ts";
import { createTwitchModules } from "../../src/modules/runtime.ts";
import { createDeliveryModule } from "../../src/modules/delivery.ts";
import { createReminderModule } from "../../src/modules/reminders.ts";
import { describeTwitchModuleConfiguration } from "../../src/modules/status.ts";

// The production entrypoints must accept the complete typed Worker environment.
declare const worker: TwitchEnvironment;
createTwitchModules(worker);
createDeliveryModule(worker);
createReminderModule(worker);

// Read-only status only needs module selection, not KV or secrets.
const moduleOnly: TwitchModuleEnv = {
  MODULE_DELIVERY: "twitch-api",
  MODULE_REMINDERS: "disabled"
};
describeTwitchModuleConfiguration(moduleOnly);

// @ts-expect-error incomplete environment must not compile for production module factories
createTwitchModules(moduleOnly);

// @ts-expect-error required KV/D1/OAuth/Brain bindings cannot be omitted
createDeliveryModule({ MODULE_DELIVERY: "twitch-api", MODULE_REMINDERS: "native" });

// @ts-expect-error the scheduled reminder module also requires production Worker bindings
createReminderModule({ MODULE_REMINDERS: "native" });

const message: QueuedTwitchMessage = {
  platform: "twitch",
  channelId: "100000001",
  userId: "viewer-id",
  username: "viewer",
  text: "hello",
  languageText: "hello",
  messageId: "m1",
  sourceChannelId: "100000001",
  sourceChannelLogin: "example_streamer",
  sourceMessageId: "m1",
  sharedChat: false,
  reply: null,
  context: []
};

const payload: QueuedTwitchChatJob = { version: 1, message };
declare const queue: TwitchQueueProducer;
queue.send(payload);

// @ts-expect-error the Brain consumer expects only version-one queue envelopes
const wrongEnvelope: QueuedTwitchChatJob = { version: 2, message };
void wrongEnvelope;

// @ts-expect-error a Queue payload must contain a fully normalized Twitch message
const unnormalized: QueuedTwitchChatJob = { version: 1, message: { text: "hello" } };
void unnormalized;

declare const brain: TwitchBrainGenerator;
brain.generateText({
  prompt: "Please make a break reminder",
  language: "English",
  maxLength: 250
});
brain.generateText({
  prompt: "Please make a break reminder",
  language: "Thai",
  maxLength: 250
});

// @ts-expect-error the Brain reminder generation RPC requires a string language
brain.generateText({ prompt: "hello", language: 123, maxLength: 250 });

void payload;
