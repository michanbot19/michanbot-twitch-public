/** Account-independent Twitch adapter operational defaults. */
export const CONFIG = {
  maxReplyLength: 250,
  tokenRefreshBufferMs: 5 * 60 * 1000,
  enqueueDeduplicationSeconds: 3600,
  // Preserve the actual delivery sent-marker retention policy (seven days).
  deliveryDeduplicationSeconds: 7 * 24 * 60 * 60
} as const;
