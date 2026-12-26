import type { TwitchModuleEnv } from "./contracts.ts";

/** Non-invasive view of allowlisted selections; no binding calls or secret values. */
export function describeTwitchModuleConfiguration(env: TwitchModuleEnv) {
  const delivery = typeof env.MODULE_DELIVERY === "string"
    ? env.MODULE_DELIVERY : "missing";
  const reminders = typeof env.MODULE_REMINDERS === "string"
    ? env.MODULE_REMINDERS : "missing";

  const baseModules = {
    delivery: { configured: delivery, valid: delivery === "twitch-api" },
    reminders: {
      configured: reminders,
      valid: reminders === "native" || reminders === "disabled"
    }
  };

  const modules: Record<string, { configured: string; valid: boolean }> = {
    ...baseModules
  };
  let configurationValid = baseModules.delivery.valid && baseModules.reminders.valid;

  if (env.MODULE_EMOTES !== undefined) {
    const emotes = typeof env.MODULE_EMOTES === "string"
      ? env.MODULE_EMOTES : "missing";
    const emotesStatus = {
      configured: emotes,
      valid: emotes === "kv" || emotes === "disabled"
    };
    modules.emotes = emotesStatus;
    configurationValid = configurationValid && emotesStatus.valid;
  }

  if (env.MODULE_REDEMPTIONS !== undefined) {
    const redemptions = typeof env.MODULE_REDEMPTIONS === "string"
      ? env.MODULE_REDEMPTIONS : "missing";
    const redemptionsStatus = {
      configured: redemptions,
      valid: redemptions === "kv" || redemptions === "disabled"
    };
    modules.redemptions = redemptionsStatus;
    configurationValid = configurationValid && redemptionsStatus.valid;
  }

  return {
    modules,
    configurationValid
  };
}
