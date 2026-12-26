/**
 * Reusable Feature Permission & EventSub Setup Dialog for /admin.
 * Driven purely by feature metadata so Core, Point Redemption, Follower
 * Greeting, and future features all ask only for their own required Twitch
 * scope + EventSub (plus an optional per-permission note such as moderator status).
 */
export const ADMIN_MODAL_SCRIPT = `
    let activeModalFeatureId = null;

    function closeFeatureModal() {
      activeModalFeatureId = null;
      document.getElementById("feature-modal-backdrop").classList.add("hidden");
      setStatus("feature-modal-status", "");
    }

    function openFeatureModal(featureId, errorMessage) {
      const feature = getFeature(featureId);
      if (!feature) return;
      activeModalFeatureId = featureId;

      document.getElementById("feature-modal-title").textContent = "Set up " + feature.label;
      document.getElementById("feature-modal-desc").textContent =
        "Grant the Twitch permission needed for " + feature.label + ", then activate its EventSub webhook.";

      const steps = document.getElementById("feature-modal-steps");
      steps.textContent = "";

      if (state.config && state.config.secrets && !state.config.secrets.configured) {
        const warn = document.createElement("div");
        warn.className = "banner banner-warn";
        warn.textContent = "Cloudflare Secrets (TWITCH_CLIENT_ID, TWITCH_CLIENT_SECRET, TWITCH_EVENTSUB_SECRET) must be set first.";
        steps.appendChild(warn);
      }

      const perms = Array.isArray(feature.permissions) ? feature.permissions : [];
      perms.forEach((perm, idx) => {
        const box = document.createElement("div");
        box.className = "modal-step";

        const head = document.createElement("div");
        head.className = "modal-step-title";
        const title = document.createElement("span");
        const accountName = perm.targetAccount === "bot"
          ? ("Bot Account" + (state.config?.accounts?.bot?.login ? " (@" + state.config.accounts.bot.login + ")" : ""))
          : ("Streamer Account" + (state.config?.accounts?.broadcaster?.login ? " (@" + state.config.accounts.broadcaster.login + ")" : ""));
        title.textContent = (idx + 1) + ". " + accountName;

        const badge = document.createElement("span");
        badge.className = "pill " + (perm.granted ? "pill-ok" : "pill-warn");
        badge.textContent = perm.granted ? "Authorized" : "Required";
        head.append(title, badge);

        const scopeLine = document.createElement("div");
        scopeLine.className = "muted";
        scopeLine.style.marginBottom = "10px";
        scopeLine.textContent = perm.label + " — scope: ";
        const codeEl = document.createElement("code");
        codeEl.textContent = perm.scope;
        scopeLine.appendChild(codeEl);

        const actions = document.createElement("div");
        actions.className = "btn-row";
        const authLink = document.createElement("a");
        authLink.className = "btn small" + (perm.granted ? " secondary" : "");
        authLink.href = perm.authorizePath;
        authLink.textContent = perm.granted
          ? ("Re-authorize " + (perm.targetAccount === "bot" ? "Bot" : "Streamer"))
          : ("Authorize " + (perm.targetAccount === "bot" ? "Bot" : "Streamer"));
        actions.appendChild(authLink);

        if (perm.targetAccount === "bot") {
          const copyBtn = document.createElement("button");
          copyBtn.type = "button";
          copyBtn.className = "secondary small";
          copyBtn.textContent = "Copy Login URL";
          copyBtn.title = "Copy the bot login URL to open in an Incognito window signed in as your bot Twitch account";
          copyBtn.addEventListener("click", async () => {
            const fullUrl = window.location.origin + perm.authorizePath;
            try {
              await navigator.clipboard.writeText(fullUrl);
              copyBtn.textContent = "Copied";
              setTimeout(() => { copyBtn.textContent = "Copy Login URL"; }, 1400);
            } catch {
              setStatus("feature-modal-status", fullUrl, "info");
            }
          });
          actions.appendChild(copyBtn);
        }

        const botLogin = state.config?.accounts?.bot?.login;
        if (perm.note) {
          const note = document.createElement("div");
          note.className = "banner banner-warn";
          note.style.marginBottom = "10px";
          note.textContent = botLogin ? perm.note.replace("<bot_name>", botLogin) : perm.note;
          box.append(head, scopeLine, note, actions);
        } else {
          box.append(head, scopeLine, actions);
        }

        if (perm.targetAccount === "bot") {
          const botHint = document.createElement("div");
          botHint.className = "field-hint";
          botHint.style.marginTop = "6px";
          botHint.textContent =
            "Sign in with your bot Twitch account" +
            (botLogin ? (" (@" + botLogin + ")") : "") +
            ". Open the copied URL in an Incognito window so your streamer session stays signed in.";
          box.appendChild(botHint);
        }
        steps.appendChild(box);
      });

      const esBox = document.createElement("div");
      esBox.className = "modal-step";
      const esHead = document.createElement("div");
      esHead.className = "modal-step-title";
      const esTitle = document.createElement("span");
      esTitle.textContent = (perms.length + 1) + ". EventSub Webhook";
      const esPill = document.createElement("span");
      esPill.className = "pill " + (feature.eventSub?.active ? "pill-ok" : "pill-warn");
      esPill.textContent = feature.eventSub?.active ? "Enabled" : (feature.eventSub?.status || "Not registered");
      esHead.append(esTitle, esPill);

      const esDetail = document.createElement("div");
      esDetail.className = "muted";
      esDetail.textContent = "Topic: ";
      const esCode = document.createElement("code");
      esCode.textContent = feature.eventSub?.type || "";
      esDetail.appendChild(esCode);
      esBox.append(esHead, esDetail);
      steps.appendChild(esBox);

      setStatus("feature-modal-status", errorMessage || "", errorMessage ? "err" : "");
      document.getElementById("feature-modal-backdrop").classList.remove("hidden");
    }

    async function toggleFeature(featureId, enabled, fromModal) {
      const feature = getFeature(featureId);
      if (!feature) return false;

      if (fromModal) {
        setStatus("feature-modal-status", "Checking Twitch EventSub...", "info");
      }

      try {
        const res = await fetch("/admin/api/features/toggle", {
          method: "POST",
          headers: API_HEADERS,
          body: JSON.stringify({ featureId, enabled })
        });
        if (res.status === 401) {
          window.location.reload();
          return false;
        }
        const data = await res.json().catch(() => ({}));
        if (res.status === 409 && (data.code === "missing_permission" || data.code === "missing_secrets" || data.code === "missing_identity")) {
          await loadConfig();
          openFeatureModal(featureId, data.error || "Permission is required to enable this feature.");
          return false;
        }
        if (!res.ok) {
          const errText = data.error || ("Request failed (HTTP " + res.status + ")");
          await loadConfig();
          if (fromModal) {
            setStatus("feature-modal-status", errText, "err");
          } else if (feature.eventSub) {
            openFeatureModal(featureId, errText);
          } else {
            const globalErr = document.getElementById("global-error");
            if (globalErr) {
              globalErr.classList.remove("hidden");
              globalErr.textContent = errText;
            }
            setStatus(featureId + "-status", errText, "err");
          }
          return false;
        }

        if (enabled && data.subscription && data.subscription.status === "webhook_callback_verification_pending") {
          if (fromModal) {
            setStatus("feature-modal-status", "Verifying webhook with Twitch...", "info");
          }
          await new Promise((r) => setTimeout(r, 1800));
        }

        await loadConfig();
        if (fromModal) {
          closeFeatureModal();
        }
        return true;
      } catch (err) {
        const msg = err.message || "Network error updating feature.";
        await loadConfig();
        if (fromModal) {
          setStatus("feature-modal-status", msg, "err");
        } else if (!feature.eventSub) {
          const globalErr = document.getElementById("global-error");
          if (globalErr) {
            globalErr.classList.remove("hidden");
            globalErr.textContent = msg;
          }
          setStatus(featureId + "-status", msg, "err");
        }
        return false;
      }
    }

    function bindModalEvents() {
      document.getElementById("feature-modal-close").addEventListener("click", closeFeatureModal);
      document.getElementById("feature-modal-cancel").addEventListener("click", closeFeatureModal);
      document.getElementById("feature-modal-backdrop").addEventListener("click", (e) => {
        if (e.target.id === "feature-modal-backdrop") closeFeatureModal();
      });
      document.getElementById("feature-modal-enable").addEventListener("click", async () => {
        if (!activeModalFeatureId) return;
        const btn = document.getElementById("feature-modal-enable");
        btn.disabled = true;
        try {
          await toggleFeature(activeModalFeatureId, true, true);
        } finally {
          btn.disabled = false;
        }
      });
    }
`;
