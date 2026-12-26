import {
  DEFAULT_REMINDER_INSTRUCTIONS,
  normalizeReminderInstructions
} from "./config.ts";

/** Persona-neutral, language-aware break reminder themes and prompt builder. */
const THEMES = [
  "invite everyone to rest their eyes from the screen",
  "remind everyone to sip some water and stay hydrated",
  "suggest stretching arms, shoulders, and wrists",
  "encourage relaxing hands and fingers for a moment",
  "remind everyone to take a breath and not overwork themselves",
  "suggest shifting around and checking posture",
  "invite everyone to look away into the distance to relax their eyes",
  "offer a quick, gentle moment of encouragement and a breather"
];

export interface BuildReminderPromptOptions {
  readonly language?: string;
  readonly instructions?: string;
}

export function buildReminderPrompt(
  slot: number,
  previous: string[],
  languageOrOptions: string | BuildReminderPromptOptions = "English"
): string {
  const options: BuildReminderPromptOptions = typeof languageOrOptions === "string"
    ? { language: languageOrOptions }
    : (languageOrOptions || {});

  const targetLanguage = (options.language || "English").trim() || "English";
  const normalizedInstructions = normalizeReminderInstructions(options.instructions);
  const effectiveInstructions = normalizedInstructions || DEFAULT_REMINDER_INSTRUCTIONS;
  const isDefaultInstructions = effectiveInstructions === DEFAULT_REMINDER_INSTRUCTIONS;

  const examples = previous.length
    ? previous.map((item, i) => `${i + 1}. ${item}`).join("\n")
    : "None yet";

  const themeSection = isDefaultInstructions
    ? [
        "",
        "Main theme for this reminder:",
        THEMES[(slot - 1) % THEMES.length]
      ].join("\n")
    : "";

  return `
${effectiveInstructions}${themeSection}

Requirements:
- Write naturally in ${targetLanguage} in a tone that fits your persona
- Keep it to 1-2 short sentences ready to post in Twitch chat
- Do not start with @username
- Do not include headings, explanations, or Markdown
- Vary wording and phrasing naturally across reminders
- Not every message needs an emoji

Previously sent reminders:
${examples}

Do not repeat phrasing or jokes from the previously sent reminders.

Reply with only the chat message to send.
`.trim();
}
