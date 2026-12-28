/**
 * Browser client module for Core accounts (Streamer & Bot login + avatars) and Core setup state.
 */
export const ADMIN_ACCOUNTS_SCRIPT = `
    function renderAccountCard(container, roleLabel, account, isBot) {
      const card = document.createElement("div");
      card.className = "account-card";

      const top = document.createElement("div");
      top.className = "account-top";

      if (account.connected && account.avatarUrl) {
        const img = document.createElement("img");
        img.className = "avatar";
        img.src = account.avatarUrl;
        img.alt = account.login || roleLabel;
        top.appendChild(img);
      } else {
        const fallback = document.createElement("div");
        fallback.className = "avatar-fallback";
        const initial = (account.login || roleLabel).slice(0, 1).toUpperCase();
        fallback.textContent = initial;
        top.appendChild(fallback);
      }

      const meta = document.createElement("div");
      meta.className = "account-meta";

      const role = document.createElement("div");
      role.className = "account-role";
      role.textContent = roleLabel;

      const name = document.createElement("div");
      name.className = "account-name";
      name.textContent = account.login ? ("@" + account.login) : "Not configured";

      const status = document.createElement("div");
      status.className = "account-status";
      const tokenVal = account.tokenValidation || null;
      const isRevoked = !account.connected && tokenVal && tokenVal.status === "revoked";
      const isPendingCheck = account.connected && tokenVal && tokenVal.status === "unverifiable";
      const redemptionsRevoked = !isBot && account.redemptionsTokenStatus === "revoked";
      const dot = document.createElement("span");
      dot.className = "status-dot " + (
        isRevoked
          ? "err"
          : (account.connected
            ? ((isPendingCheck || redemptionsRevoked) ? "warn" : "on")
            : (account.configured ? "warn" : ""))
      );
      const label = document.createElement("span");
      label.textContent = isRevoked
        ? "Authorization revoked"
        : (account.connected
          ? (isPendingCheck ? "Connected (validation pending)" : "Connected")
          : (account.configured ? "Not authorized" : "Set username first"));
      status.append(dot, label);

      meta.append(role, name, status);
      top.appendChild(meta);
      card.appendChild(top);

      if (isRevoked) {
        const note = document.createElement("div");
        note.className = "hint";
        note.style.marginTop = "8px";
        note.textContent = account.statusMessage || (
          isBot
            ? "Bot OAuth authorization was revoked on Twitch. Reconnect your bot account to resume chat replies."
            : "Streamer OAuth authorization was revoked on Twitch. Reconnect your streamer account."
        );
        card.appendChild(note);
      } else if (isPendingCheck) {
        const note = document.createElement("div");
        note.className = "hint";
        note.style.marginTop = "8px";
        note.textContent = account.validationWarning || "Temporary error validating token with Twitch; will retry automatically.";
        card.appendChild(note);
      } else if (redemptionsRevoked) {
        const note = document.createElement("div");
        note.className = "hint";
        note.style.marginTop = "8px";
        note.textContent = "Channel Points authorization was revoked on Twitch — re-authorize in Point Redemption.";
        card.appendChild(note);
      }

      const actionsWrap = document.createElement("div");
      actionsWrap.className = "account-actions";

      const actions = document.createElement("div");
      actions.className = "btn-row";

      if (account.configured) {
        const authLink = document.createElement("a");
        authLink.className = "btn small" + (account.connected ? " secondary" : "");
        authLink.href = account.authorizePath;
        authLink.textContent = isRevoked
          ? ("Reconnect " + (isBot ? "Bot" : "Streamer"))
          : (account.connected ? "Reconnect" : ("Login " + (isBot ? "Bot" : "Streamer")));
        actions.appendChild(authLink);

        if (isBot) {
          const copyBtn = document.createElement("button");
          copyBtn.type = "button";
          copyBtn.className = "secondary small";
          copyBtn.textContent = "Copy Login URL";
          copyBtn.title = "Copy the bot login URL to open in an Incognito window signed in as your bot Twitch account";
          copyBtn.addEventListener("click", async () => {
            const fullUrl = window.location.origin + account.authorizePath;
            try {
              await navigator.clipboard.writeText(fullUrl);
              copyBtn.textContent = "Copied";
              setTimeout(() => { copyBtn.textContent = "Copy Login URL"; }, 1400);
            } catch {
              setStatus("accounts-status", fullUrl, "info");
            }
          });
          actions.appendChild(copyBtn);
        }
      }

      actionsWrap.appendChild(actions);
      if (account.configured && isBot) {
        const botHint = document.createElement("div");
        botHint.className = "account-hint";
        botHint.textContent =
          "Sign in with your bot Twitch account" +
          (account.login ? (" (@" + account.login + ")") : "") +
          ". Open the copied URL in an Incognito window so your streamer session stays signed in.";
        actionsWrap.appendChild(botHint);
      }

      card.appendChild(actionsWrap);
      container.appendChild(card);
    }

    function renderCoreAccounts() {
      const cfg = state.config;
      if (!cfg) return;

      const botBrand = (cfg.accounts && cfg.accounts.bot && (cfg.accounts.bot.displayName || cfg.accounts.bot.login))
        || (cfg.identity && cfg.identity.botLogin)
        || "Twitch Bot";
      const brandTitleEl = document.getElementById("sidebar-brand-title");
      if (brandTitleEl) {
        brandTitleEl.textContent = botBrand;
      }
      document.title = botBrand === "Twitch Bot" ? "Twitch Bot Admin" : (botBrand + " — Twitch Admin");

      const grid = document.getElementById("accounts-grid");
      grid.textContent = "";
      renderAccountCard(grid, "Streamer Account", cfg.accounts.broadcaster, false);
      renderAccountCard(grid, "Bot Account", cfg.accounts.bot, true);

      const editor = document.getElementById("identity-editor");
      const editToggle = document.getElementById("toggle-identity-btn");
      const controlledByEnv = cfg.identity.source === "env";

      if (controlledByEnv) {
        editor.classList.add("hidden");
        editToggle.classList.add("hidden");
      } else if (!cfg.identity.configured) {
        editor.classList.remove("hidden");
        editToggle.classList.add("hidden");
      } else {
        editToggle.classList.remove("hidden");
      }
      if (cfg.identity.broadcasterLogin && !document.getElementById("id-broadcaster-login").value) {
        document.getElementById("id-broadcaster-login").value = cfg.identity.broadcasterLogin;
      }
      if (cfg.identity.botLogin && !document.getElementById("id-bot-login").value) {
        document.getElementById("id-bot-login").value = cfg.identity.botLogin;
      }
    }

    function bindAccountEvents() {
      document.getElementById("core-master-switch").addEventListener("change", async (e) => {
        const switchEl = e.target;
        const desired = switchEl.checked;
        switchEl.disabled = true;
        try {
          await toggleFeature("core", desired, false);
        } finally {
          renderFeatureSwitches();
        }
      });

      document.getElementById("toggle-identity-btn").addEventListener("click", () => {
        document.getElementById("identity-editor").classList.toggle("hidden");
      });

      document.getElementById("save-identity-btn").addEventListener("click", async () => {
        const btn = document.getElementById("save-identity-btn");
        btn.disabled = true;
        setStatus("accounts-status", "Verifying Twitch accounts...", "info");
        try {
          await apiRequest("/admin/api/identity", "POST", {
            broadcasterLogin: document.getElementById("id-broadcaster-login").value,
            botLogin: document.getElementById("id-bot-login").value
          });
          document.getElementById("identity-editor").classList.add("hidden");
          setStatus("accounts-status", "Accounts saved.", "ok");
          await loadConfig();
        } catch (err) {
          setStatus("accounts-status", err.message, "err");
        } finally {
          btn.disabled = false;
        }
      });
    }
`;
