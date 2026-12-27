import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { identity, identityEnv } from "./support/twitch-identity.js";
import { handleTwitchQueue, processTwitchQueueMessage } from "../src/queue/consumer.ts";
import {
  getBrainService,
  getBrainServiceBindingName,
  getReplyQueue,
  getReplyQueueBindingName,
  getTokensKv,
  getTokensKvBindingName
} from "../src/config/bindings.ts";
import { enqueueTwitchMessage } from "../src/eventsub/queue.ts";
import { getBotAccessToken } from "../src/oauth/token.ts";

function makeMessage(overrides = {}) {
  return {
    platform: "twitch",
    channelId: identity.broadcasterId,
    channelLogin: identity.broadcasterLogin,
    userId: "555555",
    username: "viewer_one",
    text: `@${identity.botLogin} hello there!`,
    languageText: "hello there!",
    messageId: "msg-100",
    sourceChannelId: identity.broadcasterId,
    sourceChannelLogin: identity.broadcasterLogin,
    sourceMessageId: "msg-100",
    sharedChat: false,
    reply: null,
    context: [],
    ...overrides
  };
}

function makeJob(body, attempts = 1) {
  const outcomes = [];
  return {
    outcomes,
    job: {
      body,
      attempts,
      ack() {
        outcomes.push({ type: "ack" });
      },
      retry(opts) {
        outcomes.push({ type: "retry", delaySeconds: opts?.delaySeconds });
      }
    }
  };
}

const silentLogger = {
  log() {},
  warn() {},
  error() {}
};

test("MiChanBotTwitch default Worker entrypoint exposes queue() consumer method", () => {
  const workerSource = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8");
  assert.match(workerSource, /async queue\(batch: TwitchQueueBatch\): Promise<void>/);
  assert.match(workerSource, /handleTwitchQueue\(batch, this\.env\)/);
});

test("config bindings support TWITCH_TOKENS, REPLY_QUEUE, and BRAIN_SERVICE with legacy fallback", async () => {
  const primaryTokens = { async get() { return { access_token: "example-access-a", expires_at: Date.now() + 600_000 }; } };
  const fallbackTokens = { async get() { return { access_token: "example-access-b", expires_at: Date.now() + 600_000 }; } };
  const primaryQueue = { async send() {} };
  const fallbackQueue = { async send() {} };
  const primaryBrain = { async generateText() { return { text: "p", model: "m" }; } };
  const fallbackBrain = { async generateText() { return { text: "f", model: "m" }; } };

  const bothEnv = {
    TWITCH_TOKENS: primaryTokens,
    MICHANBOT_TOKENS: fallbackTokens,
    REPLY_QUEUE: primaryQueue,
    MICHANBOT_QUEUE: fallbackQueue,
    BRAIN_SERVICE: primaryBrain,
    MICHANBOT_BRAIN: fallbackBrain
  };
  assert.equal(getTokensKv(bothEnv), primaryTokens);
  assert.equal(getTokensKvBindingName(bothEnv), "TWITCH_TOKENS");
  assert.equal(getReplyQueue(bothEnv), primaryQueue);
  assert.equal(getReplyQueueBindingName(bothEnv), "REPLY_QUEUE");
  assert.equal(getBrainService(bothEnv), primaryBrain);
  assert.equal(getBrainServiceBindingName(bothEnv), "BRAIN_SERVICE");
  assert.equal(await getBotAccessToken(bothEnv), "example-access-a");

  const legacyOnlyEnv = {
    MICHANBOT_TOKENS: fallbackTokens,
    MICHANBOT_QUEUE: fallbackQueue,
    MICHANBOT_BRAIN: fallbackBrain
  };
  assert.equal(getTokensKv(legacyOnlyEnv), fallbackTokens);
  assert.equal(getTokensKvBindingName(legacyOnlyEnv), "MICHANBOT_TOKENS");
  assert.equal(getReplyQueue(legacyOnlyEnv), fallbackQueue);
  assert.equal(getReplyQueueBindingName(legacyOnlyEnv), "MICHANBOT_QUEUE");
  assert.equal(getBrainService(legacyOnlyEnv), fallbackBrain);
  assert.equal(getBrainServiceBindingName(legacyOnlyEnv), "MICHANBOT_BRAIN");
  assert.equal(await getBotAccessToken(legacyOnlyEnv), "example-access-b");

  // Generic REPLY_QUEUE works directly with enqueueTwitchMessage.
  const sent = [];
  const res = await enqueueTwitchMessage(
    {
      ...identityEnv,
      REPLY_QUEUE: { async send(payload) { sent.push(payload); } }
    },
    makeMessage({ text: "ordinary chat" })
  );
  assert.equal(res.status, 200);
  assert.equal(sent.length, 1);
});

test("queue consumer processes ordinary chat and ! commands without loading Twitch platform context", async () => {
  const rpcCalls = [];
  let contextLoads = 0;
  const env = {
    ...identityEnv,
    BRAIN_SERVICE: {
      async generateText() { return { text: "ok", model: "m" }; },
      async processTwitchMessage(input) {
        rpcCalls.push(input);
        return { action: "ack", reason: "ordinary_chat_saved" };
      }
    }
  };

  const chat = makeJob({ version: 1, message: makeMessage({ text: "just chatting here" }) });
  const command = makeJob({ version: 1, message: makeMessage({ messageId: "msg-cmd", text: `!uptime @${identity.botLogin}` }) });

  await handleTwitchQueue({ messages: [chat.job, command.job] }, env, {
    async loadPlatformContextEntries() {
      contextLoads += 1;
      throw new Error("ordinary chat and ! commands must not load Twitch instructions or stream status");
    },
    logger: silentLogger
  });

  assert.equal(contextLoads, 0);
  assert.equal(rpcCalls.length, 2);
  assert.equal(rpcCalls[0].botLogin, identity.botLogin);
  assert.equal(rpcCalls[0].platformContextEntries, undefined);
  assert.equal(rpcCalls[1].platformContextEntries, undefined);
  assert.deepEqual(chat.outcomes, [{ type: "ack" }]);
  assert.deepEqual(command.outcomes, [{ type: "ack" }]);
});

test("queue consumer orchestrates mention reply end-to-end with broadcast-language continuation and delivery commit", async () => {
  const rpcCalls = [];
  const finalizeCalls = [];
  const lookupCalls = [];
  const deliveries = [];

  const deliveryCommit = {
    viewerKey: { platform: "twitch", channelId: identity.broadcasterId, userId: "555555" },
    messageId: "msg-100",
    claimedIntroduction: true,
    establishedLanguageCode: "ja"
  };

  const env = {
    ...identityEnv,
    BRAIN_SERVICE: {
      async generateText() { return { text: "ok", model: "m" }; },
      async processTwitchMessage(input) {
        rpcCalls.push(input);
        if (rpcCalls.length === 1) {
          return { action: "need_broadcast_language", userId: input.message.userId };
        }
        return {
          action: "reply",
          text: "こんにちは！",
          model: "gemini-primary",
          deliveryCommit
        };
      },
      async finalizeTwitchDelivery(input) {
        finalizeCalls.push(input);
        return { ok: true };
      }
    }
  };

  const contextEntries = [
    {
      schemaVersion: 1,
      type: "platform_instructions",
      source: "twitch",
      trust: "platform",
      mechanism: "on_demand",
      content: "Be warm and brief."
    }
  ];

  const { job, outcomes } = makeJob({ version: 1, message: makeMessage() }, 2);
  await processTwitchQueueMessage(job, env, {
    async loadPlatformContextEntries() {
      return contextEntries;
    },
    async lookupBroadcastLanguage(_env, input) {
      lookupCalls.push(input);
      return { ok: true, broadcasterLanguage: "ja", status: 200, reason: "ok" };
    },
    async deliverReply(_env, input) {
      deliveries.push(input);
      return { delivered: true, duplicate: false, twitchMessageId: "tw-reply-1" };
    },
    logger: silentLogger
  });

  assert.equal(rpcCalls.length, 2);
  assert.equal(rpcCalls[0].attempt, 2);
  assert.deepEqual(rpcCalls[0].platformContextEntries, contextEntries);
  assert.equal(rpcCalls[0].skipMemoryWrite, undefined);
  assert.equal(rpcCalls[0].skipRateLimit, undefined);
  assert.equal(rpcCalls[0].broadcastLanguageLookup, undefined);

  assert.deepEqual(lookupCalls, [{ userId: "555555" }]);
  assert.equal(rpcCalls[1].skipMemoryWrite, true);
  assert.equal(rpcCalls[1].skipRateLimit, true);
  assert.deepEqual(rpcCalls[1].broadcastLanguageLookup, {
    ok: true,
    broadcasterLanguage: "ja",
    status: 200,
    reason: "ok"
  });

  assert.deepEqual(deliveries, [{
    platform: "twitch",
    channelId: identity.broadcasterId,
    messageId: "msg-100",
    username: "viewer_one",
    text: "こんにちは！"
  }]);

  assert.deepEqual(finalizeCalls, [{
    ...deliveryCommit,
    delivered: true
  }]);
  assert.deepEqual(outcomes, [{ type: "ack" }]);
});

test("queue consumer releases claimed intro, sends diagnostic failure, and retries when Twitch delivery fails", async () => {
  const finalizeCalls = [];
  const diagnostics = [];
  const deliveryCommit = {
    viewerKey: { platform: "twitch", channelId: identity.broadcasterId, userId: "555555" },
    messageId: "msg-fail",
    claimedIntroduction: true,
    establishedLanguageCode: null
  };

  const env = {
    ...identityEnv,
    MICHANBOT_BRAIN: {
      async generateText() { return { text: "ok", model: "m" }; },
      async processTwitchMessage() {
        return {
          action: "reply",
          text: "Hi!",
          model: "gemini-primary",
          deliveryCommit
        };
      },
      async finalizeTwitchDelivery(input) {
        finalizeCalls.push(input);
        return { ok: true };
      }
    }
  };

  const { job, outcomes } = makeJob({ version: 1, message: makeMessage({ messageId: "msg-fail" }) });
  await processTwitchQueueMessage(job, env, {
    async loadPlatformContextEntries() { return []; },
    async deliverReply() {
      throw new Error("Twitch chat send failed: HTTP 403");
    },
    async deliverDiagnosticFailure(_env, input) {
      diagnostics.push(input);
      return { delivered: true };
    },
    logger: silentLogger
  });

  assert.deepEqual(finalizeCalls, [{
    ...deliveryCommit,
    delivered: false
  }]);
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].stage, "delivery");
  assert.equal(diagnostics[0].reason, "delivery_failure");
  assert.equal(diagnostics[0].status, 403);
  assert.deepEqual(outcomes, [{ type: "retry", delaySeconds: 30 }]);
});

test("queue consumer still acknowledges after confirmed delivery even if finalizeTwitchDelivery fails", async () => {
  const env = {
    ...identityEnv,
    BRAIN_SERVICE: {
      async generateText() { return { text: "ok", model: "m" }; },
      async processTwitchMessage() {
        return {
          action: "reply",
          text: "Delivered!",
          model: "gemini-primary",
          deliveryCommit: {
            viewerKey: { platform: "twitch", channelId: identity.broadcasterId, userId: "555555" },
            messageId: "msg-commit-err",
            claimedIntroduction: false,
            establishedLanguageCode: "en"
          }
        };
      },
      async finalizeTwitchDelivery() {
        throw new Error("transient Brain D1 outage");
      }
    }
  };

  const { job, outcomes } = makeJob({ version: 1, message: makeMessage({ messageId: "msg-commit-err" }) });
  await processTwitchQueueMessage(job, env, {
    async loadPlatformContextEntries() { return []; },
    async deliverReply() { return { delivered: true, duplicate: false, twitchMessageId: "tw-1" }; },
    logger: silentLogger
  });

  assert.deepEqual(outcomes, [{ type: "ack" }]);
});

test("queue consumer forwards diagnosticFailure on Brain drop and retry actions, and acks invalid payloads", async () => {
  const diagnostics = [];
  const actions = [
    {
      action: "drop",
      reason: "daily_quota_exhausted",
      diagnosticFailure: { stage: "generation", reason: "daily_quota_exhausted", retryable: false }
    },
    {
      action: "retry",
      reason: "gemini_rate_limit",
      delaySeconds: 45,
      diagnosticFailure: { stage: "generation", reason: "gemini_rate_limit", status: 429, retryable: true }
    }
  ];

  const env = {
    ...identityEnv,
    BRAIN_SERVICE: {
      async generateText() { return { text: "ok", model: "m" }; },
      async processTwitchMessage() {
        return actions.shift();
      }
    }
  };

  const invalidJob = makeJob({ version: 2, message: null });
  const dropJob = makeJob({ version: 1, message: makeMessage({ messageId: "msg-drop" }) });
  const retryJob = makeJob({ version: 1, message: makeMessage({ messageId: "msg-retry" }) });

  await handleTwitchQueue({ messages: [invalidJob.job, dropJob.job, retryJob.job] }, env, {
    async loadPlatformContextEntries() { return []; },
    async deliverDiagnosticFailure(_env, input) {
      diagnostics.push(input);
      return { delivered: true };
    },
    logger: silentLogger
  });

  assert.deepEqual(invalidJob.outcomes, [{ type: "ack" }]);
  assert.deepEqual(dropJob.outcomes, [{ type: "ack" }]);
  assert.deepEqual(retryJob.outcomes, [{ type: "retry", delaySeconds: 45 }]);
  assert.equal(diagnostics.length, 2);
  assert.equal(diagnostics[0].reason, "daily_quota_exhausted");
  assert.equal(diagnostics[1].reason, "gemini_rate_limit");
  assert.equal(diagnostics[1].status, 429);
});

test("queue consumer retries after pre-Brain context or RPC failure without bypassing rate limits on attempt 2", async () => {
  const rpcCalls = [];
  const deliveries = [];
  const diagnostics = [];
  let contextCalls = 0;

  const env = {
    ...identityEnv,
    BRAIN_SERVICE: {
      async generateText() { return { text: "ok", model: "m" }; },
      async processTwitchMessage(input) {
        rpcCalls.push(input);
        // Simulate Brain enforcing rate limits conservatively on attempt > 1.
        return {
          action: "drop",
          reason: "user_rate_limited",
          diagnosticFailure: {
            stage: "rate_limit",
            reason: "user_rate_limit",
            retryable: false
          }
        };
      }
    }
  };

  // Attempt 1: platform context retrieval fails before Brain is ever called.
  const payload = { version: 1, message: makeMessage({ messageId: "msg-ctx-retry" }) };
  const attempt1 = makeJob(payload, 1);
  await processTwitchQueueMessage(attempt1.job, env, {
    async loadPlatformContextEntries() {
      contextCalls += 1;
      throw new Error("temporary KV/Helix error");
    },
    async deliverReply(_env, req) {
      deliveries.push(req);
      return { delivered: true };
    },
    async deliverDiagnosticFailure(_env, req) {
      diagnostics.push(req);
      return { delivered: true };
    },
    logger: silentLogger
  });

  assert.equal(contextCalls, 1);
  assert.equal(rpcCalls.length, 0, "Attempt 1 failed before reaching Brain");
  assert.deepEqual(attempt1.outcomes, [{ type: "retry", delaySeconds: 30 }]);

  // Attempt 2: platform context succeeds; Twitch invokes Brain WITHOUT skipRateLimit.
  const attempt2 = makeJob(payload, 2);
  await processTwitchQueueMessage(attempt2.job, env, {
    async loadPlatformContextEntries() {
      contextCalls += 1;
      return [];
    },
    async deliverReply(_env, req) {
      deliveries.push(req);
      return { delivered: true };
    },
    async deliverDiagnosticFailure(_env, req) {
      diagnostics.push(req);
      return { delivered: true };
    },
    logger: silentLogger
  });

  assert.equal(contextCalls, 2);
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].attempt, 2);
  assert.equal(rpcCalls[0].skipRateLimit, undefined);
  assert.equal(rpcCalls[0].broadcastLanguageLookup, undefined);
  assert.equal(deliveries.length, 0, "Rate-limited retry must never deliver a chat reply");
  assert.deepEqual(attempt2.outcomes, [{ type: "ack" }]);
  assert.equal(diagnostics.at(-1)?.stage, "rate_limit");
  assert.equal(diagnostics.at(-1)?.reason, "user_rate_limit");

  // Also verify transient Brain RPC failure on attempt 1 -> rate-limited drop on attempt 2.
  const rpcFailureCalls = [];
  let rpcCount = 0;
  const rpcEnv = {
    ...identityEnv,
    BRAIN_SERVICE: {
      async generateText() { return { text: "ok", model: "m" }; },
      async processTwitchMessage(input) {
        rpcCount += 1;
        rpcFailureCalls.push(input);
        if (rpcCount === 1) {
          throw new Error("transient Brain RPC disconnect");
        }
        return {
          action: "drop",
          reason: "channel_rate_limited",
          diagnosticFailure: {
            stage: "rate_limit",
            reason: "channel_rate_limit",
            retryable: false
          }
        };
      }
    }
  };

  const rpcPayload = { version: 1, message: makeMessage({ messageId: "msg-rpc-retry" }) };
  const rpcAttempt1 = makeJob(rpcPayload, 1);
  await processTwitchQueueMessage(rpcAttempt1.job, rpcEnv, {
    async loadPlatformContextEntries() { return []; },
    async deliverReply(_env, req) {
      deliveries.push(req);
      return { delivered: true };
    },
    logger: silentLogger
  });
  assert.deepEqual(rpcAttempt1.outcomes, [{ type: "retry", delaySeconds: 30 }]);

  const rpcAttempt2 = makeJob(rpcPayload, 2);
  await processTwitchQueueMessage(rpcAttempt2.job, rpcEnv, {
    async loadPlatformContextEntries() { return []; },
    async deliverReply(_env, req) {
      deliveries.push(req);
      return { delivered: true };
    },
    logger: silentLogger
  });
  assert.equal(rpcFailureCalls.length, 2);
  assert.equal(rpcFailureCalls[1].attempt, 2);
  assert.equal(rpcFailureCalls[1].skipRateLimit, undefined);
  assert.equal(deliveries.length, 0);
  assert.deepEqual(rpcAttempt2.outcomes, [{ type: "ack" }]);
});
