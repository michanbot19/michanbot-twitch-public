/**
 * Browser client module for the Mention Replies tab (switch, chat EventSub status, permissions modal).
 */
export const ADMIN_MENTIONS_SCRIPT = `
    function renderMentions() {
      const cfg = state.config;
      if (!cfg) return;

      const mentionsFeature = getFeature("mentions");
      const esActive = Boolean(mentionsFeature?.eventSub?.active);
      const esDot = document.getElementById("mentions-eventsub-dot");
      if (esDot) {
        esDot.className = "status-dot " + (esActive ? "on" : "warn");
      }
      const esText = document.getElementById("mentions-eventsub-text");
      if (esText) {
        esText.textContent = esActive
          ? "Listening to Twitch chat"
          : "Not listening to Twitch chat";
      }
      const setupBtn = document.getElementById("mentions-eventsub-btn");
      if (setupBtn) {
        setupBtn.textContent = esActive ? "Manage Connection" : "Connect Chat";
        setupBtn.className = esActive ? "secondary small" : "small";
      }
      const botHandle = document.getElementById("mentions-bot-handle");
      if (botHandle) {
        const botLogin = cfg.accounts?.bot?.login || cfg.identity?.botLogin;
        botHandle.textContent = botLogin ? ("@" + botLogin) : "@your_bot";
      }
    }

    function bindMentionsEvents() {
      const setupBtn = document.getElementById("mentions-eventsub-btn");
      if (setupBtn) {
        setupBtn.addEventListener("click", () => {
          openFeatureModal("mentions");
        });
      }
      const sw = document.getElementById("mentions-master-switch");
      if (sw) {
        sw.addEventListener("change", async (e) => {
          const switchEl = e.target;
          const desired = switchEl.checked;
          switchEl.disabled = true;
          try {
            await toggleFeature("mentions", desired, false);
          } finally {
            renderFeatureSwitches();
          }
        });
      }
    }
`;
