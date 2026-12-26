import test from "node:test";
import assert from "node:assert/strict";
import { createDeliveryModule } from "../src/modules/delivery.ts";
import { createReminderModule } from "../src/modules/reminders.ts";
import { createEmotesModule } from "../src/modules/emotes.ts";
import { createTwitchModules } from "../src/modules/runtime.ts";

const input = {
  platform: "twitch", channelId: "100000001",
  messageId: "m1", username: "viewer", text: "hello"
};

test("required delivery factory selects allowlisted Twitch implementation", async () => {
  const env = { MODULE_DELIVERY: "twitch-api" };
  const observed = [];
  const module = createDeliveryModule(env, async (receivedEnv, request) => {
    observed.push({ env: receivedEnv, request });
    return { delivered: true, duplicate: false };
  });
  assert.deepEqual(await module.deliver(input), { delivered: true, duplicate: false });
  assert.deepEqual(observed, [{ env, request: input }]);
  assert.throws(
    () => createDeliveryModule({ MODULE_DELIVERY: "disabled" }, async () => ({})),
    /Required module delivery cannot be disabled/
  );
  assert.throws(
    () => createDeliveryModule({ MODULE_DELIVERY: "typo" }, async () => ({})),
    /Unknown implementation for required module delivery/
  );
});

test("optional reminder factory uses configured selection and never runs when disabled", async () => {
  let calls = 0;
  const env = { MODULE_REMINDERS: "native" };
  const reminder = createReminderModule(env, async receivedEnv => {
    assert.strictEqual(receivedEnv, env);
    calls++;
  });
  assert.ok(reminder);
  await reminder.check();
  assert.equal(calls, 1);

  const disabled = createReminderModule(
    { MODULE_REMINDERS: "disabled" },
    async () => { throw new Error("must not run"); }
  );
  assert.strictEqual(disabled, null);
  assert.throws(
    () => createReminderModule({ MODULE_REMINDERS: "typo" }, async () => {}),
    /Unknown implementation for required module reminders/
  );
});

test("optional emotes factory can be enabled, swapped with a custom handler, or disabled without breaking the system", async () => {
  let calls = 0;
  const env = { MODULE_EMOTES: "kv" };
  const emotes = createEmotesModule(env, async receivedEnv => {
    assert.strictEqual(receivedEnv, env);
    calls++;
    return "CUSTOM EMOTES BLOCK";
  });
  assert.ok(emotes);
  assert.equal(await emotes.loadInstructions(), "CUSTOM EMOTES BLOCK");
  assert.equal(calls, 1);

  const disabled = createEmotesModule(
    { MODULE_EMOTES: "disabled" },
    async () => { throw new Error("must not run when disabled"); }
  );
  assert.strictEqual(disabled, null);

  assert.throws(
    () => createEmotesModule({ MODULE_EMOTES: "typo" }, async () => ""),
    /Unknown implementation for required module emotes/
  );
  const blankDefaultsToKv = createEmotesModule({ MODULE_EMOTES: "   " }, async () => "FALLBACK");
  assert.ok(blankDefaultsToKv);
  assert.equal(await blankDefaultsToKv.loadInstructions(), "FALLBACK");
});

test("composed runtime preserves independent delivery, reminders, and emotes selection", async () => {
  const calls = [];
  const env = { MODULE_DELIVERY: "twitch-api", MODULE_REMINDERS: "disabled", MODULE_EMOTES: "disabled" };
  const module = createTwitchModules(env, {
    async deliver(receivedEnv, request) {
      calls.push({ op: "delivery", receivedEnv, request });
      return { delivered: true, duplicate: false };
    },
    async checkReminder() {
      throw new Error("disabled reminders must not run");
    },
    async loadEmotes() {
      throw new Error("disabled emotes must not run");
    }
  });
  assert.strictEqual(module.reminders, null);
  assert.strictEqual(module.emotes, null);
  assert.deepEqual(await module.delivery.deliver(input), { delivered: true, duplicate: false });
  assert.deepEqual(calls, [{ op: "delivery", receivedEnv: env, request: input }]);
});

