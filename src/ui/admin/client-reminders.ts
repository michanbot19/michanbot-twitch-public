/**
 * Break Reminder settings editor for /admin:
 * - Master ON/OFF switch (ON by default)
 * - Interval in minutes (5-240, default 30)
 * - Language selector (English, Thai, Japanese, default English)
 * - Editable custom instructions with built-in default + Reset to Default
 */
export const ADMIN_REMINDERS_SCRIPT = `
    function remindersConfigToDraft(config, defaultConfig) {
      const defaults = defaultConfig || {
        intervalMinutes: 30,
        language: "English",
        instructions: ""
      };
      if (!config) {
        return {
          intervalMinutes: defaults.intervalMinutes,
          language: defaults.language,
          instructions: defaults.instructions,
          isDefault: true
        };
      }
      return {
        intervalMinutes: config.intervalMinutes ?? defaults.intervalMinutes,
        language: config.language || defaults.language,
        instructions: config.instructions || defaults.instructions,
        isDefault: false
      };
    }

    function updateRemindersCounter() {
      const area = document.getElementById("reminders-instructions");
      const pill = document.getElementById("reminders-count-pill");
      if (!area || !pill) return;
      const max = state.limits.maxReminderInstructions || 2000;
      const len = area.value.replace(/\\r\\n?/g, "\\n").trim().length;
      pill.textContent = len.toLocaleString() + " / " + max.toLocaleString();
      pill.className = "pill " + (len === 0 || len > max ? "pill-err" : (len > max * 0.85 ? "pill-warn" : ""));
    }

    function renderReminders() {
      const draft = state.draft.reminders;
      const minInt = state.limits.minReminderInterval || 5;
      const maxInt = state.limits.maxReminderInterval || 240;
      const intervalInput = document.getElementById("reminders-interval");
      intervalInput.min = String(minInt);
      intervalInput.max = String(maxInt);
      intervalInput.value = String(draft.intervalMinutes ?? 30);

      const langSelect = document.getElementById("reminders-language");
      const allowed = state.limits.allowedReminderLanguages || ["English", "Thai", "Japanese"];
      langSelect.textContent = "";
      allowed.forEach((lang) => {
        const opt = document.createElement("option");
        opt.value = lang;
        opt.textContent = lang;
        langSelect.appendChild(opt);
      });
      langSelect.value = allowed.includes(draft.language) ? draft.language : allowed[0];

      document.getElementById("reminders-instructions").value = draft.instructions || "";
      document.getElementById("reminders-default-note").classList.toggle("hidden", !draft.isDefault);
      updateRemindersCounter();
    }

    function readRemindersDraftFromForm() {
      const minInt = state.limits.minReminderInterval || 5;
      const maxInt = state.limits.maxReminderInterval || 240;
      const maxLen = state.limits.maxReminderInstructions || 2000;
      const allowed = state.limits.allowedReminderLanguages || ["English", "Thai", "Japanese"];

      const rawInterval = Number(document.getElementById("reminders-interval").value);
      if (!Number.isInteger(rawInterval) || rawInterval < minInt || rawInterval > maxInt) {
        throw new Error("Interval must be a whole number between " + minInt + " and " + maxInt + " minutes.");
      }

      const language = String(document.getElementById("reminders-language").value || "").trim();
      if (!allowed.includes(language)) {
        throw new Error("Language must be one of: " + allowed.join(", ") + ".");
      }

      const instructions = String(document.getElementById("reminders-instructions").value || "")
        .replace(/\\r\\n?/g, "\\n")
        .trim();
      if (!instructions || instructions.length > maxLen) {
        throw new Error("Custom instructions must be 1-" + maxLen + " characters.");
      }

      return { intervalMinutes: rawInterval, language, instructions };
    }

    async function saveReminders() {
      const btn = document.getElementById("save-reminders-btn");
      btn.disabled = true;
      setStatus("reminders-status", "Saving...", "info");
      try {
        const payload = readRemindersDraftFromForm();
        const res = await apiRequest("/admin/api/reminders", "PUT", { config: payload });
        if (!res) return;
        state.draft.reminders = remindersConfigToDraft(res.config, state.config?.reminders?.defaultConfig);
        document.getElementById("reminders-kv-error").classList.add("hidden");
        document.getElementById("reminders-raw-repair").classList.add("hidden");
        renderReminders();
        setStatus("reminders-status", "Saved break reminder settings.", "ok");
      } catch (err) {
        setStatus("reminders-status", err.message, "err");
      } finally {
        btn.disabled = false;
      }
    }

    async function sendSampleReminder() {
      const btn = document.getElementById("send-sample-reminder-btn");
      if (btn) btn.disabled = true;
      setStatus("reminders-status", "Sending sample break reminder to Twitch chat...", "info");
      try {
        const payload = readRemindersDraftFromForm();
        const res = await apiRequest("/admin/api/reminders/sample", "POST", { config: payload });
        if (!res) return;
        setStatus(
          "reminders-status",
          res.text ? ("Sent sample to chat: " + res.text) : "Sent sample break reminder to Twitch chat.",
          "ok"
        );
      } catch (err) {
        setStatus("reminders-status", err.message || "Failed to send sample break reminder.", "err");
      } finally {
        if (btn) btn.disabled = false;
      }
    }

    function bindRemindersEvents() {
      const clearDefaultNote = () => {
        if (state.draft.reminders.isDefault) {
          state.draft.reminders.isDefault = false;
          document.getElementById("reminders-default-note").classList.add("hidden");
        }
      };

      document.getElementById("reminders-interval").addEventListener("input", (e) => {
        state.draft.reminders.intervalMinutes = Number(e.target.value);
        clearDefaultNote();
      });

      document.getElementById("reminders-language").addEventListener("change", (e) => {
        state.draft.reminders.language = e.target.value;
        clearDefaultNote();
      });

      document.getElementById("reminders-instructions").addEventListener("input", (e) => {
        state.draft.reminders.instructions = e.target.value;
        clearDefaultNote();
        updateRemindersCounter();
      });

      document.getElementById("reset-reminders-instructions-btn").addEventListener("click", () => {
        const def = state.config?.reminders?.defaultConfig;
        if (!def) return;
        state.draft.reminders.instructions = def.instructions || "";
        document.getElementById("reminders-instructions").value = state.draft.reminders.instructions;
        updateRemindersCounter();
        setStatus("reminders-status", "Restored default instructions — click Save Settings to apply.", "info");
      });

      document.getElementById("save-reminders-btn").addEventListener("click", saveReminders);

      const sampleBtn = document.getElementById("send-sample-reminder-btn");
      if (sampleBtn) {
        sampleBtn.addEventListener("click", sendSampleReminder);
      }

      document.getElementById("reminders-master-switch").addEventListener("change", async (e) => {
        const switchEl = e.target;
        const desired = switchEl.checked;
        switchEl.disabled = true;
        try {
          await toggleFeature("reminders", desired, false);
        } finally {
          renderFeatureSwitches();
        }
      });

      document.getElementById("reminders-raw-apply").addEventListener("click", () => {
        try {
          const parsed = JSON.parse(document.getElementById("reminders-raw-text").value);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw new Error("JSON must be an object.");
          }
          state.draft.reminders = remindersConfigToDraft(parsed, state.config?.reminders?.defaultConfig);
          renderReminders();
          setStatus("reminders-status", "Loaded repaired JSON — click Save Settings.", "ok");
        } catch (err) {
          setStatus("reminders-status", err.message, "err");
        }
      });
    }
`;
