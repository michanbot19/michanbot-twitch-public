/** Synthetic test-only Twitch account fixtures. */
export const identity = Object.freeze({
  broadcasterId: "100000001",
  broadcasterLogin: "example_streamer",
  botId: "200000002",
  botLogin: "example_bot"
});

export const identityEnv = Object.freeze({
  TWITCH_BROADCASTER_ID: identity.broadcasterId,
  TWITCH_BROADCASTER_LOGIN: identity.broadcasterLogin,
  TWITCH_BOT_ID: identity.botId,
  TWITCH_BOT_LOGIN: identity.botLogin
});

/** Test-only TWITCH_CONFIG KV binding that serves "instructions", optional "emotes", and any extra keys. */
export function configKv(instructions, emotes = null, extra = {}) {
  return Object.freeze({
    async get(key) {
      if (key === "instructions") return instructions;
      if (key === "emotes") return emotes;
      if (Object.prototype.hasOwnProperty.call(extra, key)) {
        return extra[key];
      }
      return null;
    }
  });
}
