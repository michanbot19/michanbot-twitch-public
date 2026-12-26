import test from "node:test";
import assert from "node:assert/strict";
import { createTwitchModules } from "../src/modules/runtime.ts";

const request = {
  platform: "twitch",
  channelId: "100000001",
  messageId: "message-1",
  username: "viewer_123",
  text: "hello"
};

function harness() {
  const calls = [];
  const handlers = {
    async deliver(env, input) {
      calls.push({ operation: "deliver", env, input });
      return { delivered: true, duplicate: false };
    },
    async checkReminder(env) {
      calls.push({ operation: "reminder", env });
    }
  };
  return { calls, handlers };
}

test("explicitly configured adapters dispatch to existing delivery and reminder handlers", async () => {
  const { calls, handlers } = harness();
  const env = { MODULE_DELIVERY: "twitch-api", MODULE_REMINDERS: "native" };
  const modules = createTwitchModules(env, handlers);
  assert.deepEqual(await modules.delivery.deliver(request), {
    delivered: true,
    duplicate: false
  });
  await modules.reminders.check();
  assert.deepEqual(calls.map(c => c.operation), ["deliver", "reminder"]);
  assert.equal(calls[0].input, request);
  assert.equal(calls[0].env, env);
});

test("reminders can be disabled without affecting required delivery", async () => {
  const { calls, handlers } = harness();
  const modules = createTwitchModules({ MODULE_DELIVERY: "twitch-api", MODULE_REMINDERS: "disabled" }, handlers);
  assert.equal(modules.reminders, null);
  assert.equal((await modules.delivery.deliver(request)).delivered, true);
  assert.deepEqual(calls.map(c => c.operation), ["deliver"]);
});

test("unknown module names fail loudly instead of silently disabling capabilities", () => {
  const { handlers } = harness();
  assert.throws(
    () => createTwitchModules({ MODULE_DELIVERY: "disabled" }, handlers),
    /Required module delivery cannot be disabled/
  );
  assert.throws(
    () => createTwitchModules({ MODULE_DELIVERY: "not-registered" }, handlers),
    /Unknown implementation for required module delivery/
  );
  assert.throws(
    () => createTwitchModules({ MODULE_DELIVERY: "twitch-api", MODULE_REMINDERS: "typo" }, handlers),
    /Unknown implementation for required module reminders/
  );
});

test("required delivery errors propagate to caller", async () => {
  const { handlers } = harness();
  handlers.deliver = async () => { throw new Error("delivery rejected"); };
  const modules = createTwitchModules({ MODULE_DELIVERY: "twitch-api", MODULE_REMINDERS: "native" }, handlers);
  await assert.rejects(
    modules.delivery.deliver(request),
    /delivery rejected/
  );
});
