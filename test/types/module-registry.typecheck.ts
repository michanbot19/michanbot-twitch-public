import type {
  DeliveryModule, DeliveryRequest, DeliveryResult,
  EmotesModule, ReminderModule, TwitchModuleSet, ModuleSelection
} from "../../src/modules/contracts";
import { selectOptional, selectRequired } from "../../src/modules/registry";

const delivery = {
  async deliver(_input: DeliveryRequest): Promise<DeliveryResult> {
    return { delivered: true, duplicate: false };
  }
} satisfies DeliveryModule;

const reminders = {
  async check(): Promise<void> {}
} satisfies ReminderModule;

const emotes = {
  async loadInstructions(): Promise<string> {
    return "";
  },
  async resolveForMessage(): Promise<string | null> {
    return null;
  }
} satisfies EmotesModule;

const config: ModuleSelection<"twitch-api"> = "twitch-api";
const modules: TwitchModuleSet = {
  delivery: selectRequired("delivery", config, { "twitch-api": delivery }),
  reminders: selectOptional("reminders", "disabled", { native: reminders }),
  emotes: selectOptional("emotes", "kv", { kv: emotes })
};
void modules;

// @ts-expect-error missing required deliver method
const invalid: DeliveryModule = { check: async () => {} };
void invalid;

// @ts-expect-error 'unknown' is not an allowed selection
const wrongSelection: ModuleSelection<"twitch-api"> = "unknown";
void wrongSelection;
