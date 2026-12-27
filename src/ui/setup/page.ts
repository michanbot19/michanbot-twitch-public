import { UI_BASE_STYLES } from "../styles.ts";
import { renderUnlockPage } from "../unlock.ts";

const SETUP_PAGE_STYLES = `
  .step-num {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    border-radius: 50%;
    background: var(--accent);
    color: #fff;
    font-weight: 700;
    font-size: 0.85rem;
    flex-shrink: 0;
  }
  .grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 14px; margin-top: 12px; }
  .copy-row { display: flex; gap: 8px; align-items: center; margin-top: 8px; }
  .copy-row input { flex: 1; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.85rem; }
  .checklist { list-style: none; padding: 0; margin: 10px 0 0; }
  .checklist li { padding: 6px 0; display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid var(--border); gap: 10px; }
  .checklist li:last-child { border-bottom: none; }
  .note { background: var(--accent-soft); border: 1px solid var(--border-strong); border-radius: 10px; padding: 10px 12px; font-size: 0.88rem; color: var(--accent-ink); margin: 10px 0; }
  .warn-box { background: var(--warn-soft); border: 1px solid var(--warn-border); border-radius: 10px; padding: 10px 12px; font-size: 0.88rem; color: var(--warn-ink); margin: 10px 0; }
  ol.plain { padding-left: 20px; color: var(--muted); }
  ol.plain li { margin: 5px 0; }
`;

export function renderSetupUnlockHtml(): string {
  return renderUnlockPage({
    title: "Twitch Bot Setup — Unlock",
    heading: "Twitch Bot Setup",
    descriptionHtml:
      "Enter the one-time <code>SETUP_TOKEN</code> passphrase you configured in Cloudflare Dashboard (<strong>Workers &amp; Pages &rarr; your Worker &rarr; Settings &rarr; Variables and Secrets</strong>).",
    secondaryHtml: "Once you finish setup, this page permanently self-destructs and returns HTTP 404.",
    tokenLabelHtml: "Setup Passphrase (<code>SETUP_TOKEN</code>)",
    tokenPlaceholder: "Paste your SETUP_TOKEN",
    buttonText: "Unlock Setup Wizard",
    unlockEndpoint: "/setup/api/unlock",
    csrfHeaderValue: "michanbot-setup",
    invalidFallbackMessage: "Invalid SETUP_TOKEN.",
    networkErrorMessage: "Network error while unlocking setup.",
    autocomplete: "off"
  });
}

export function renderSetupWizardHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Twitch Bot Setup Wizard</title>
  <style>${UI_BASE_STYLES}${SETUP_PAGE_STYLES}</style>
</head>
<body>
  <div class="wrap-setup" id="wizard-root">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
      <div>
        <h1>Twitch Bot Setup Wizard</h1>
        <p>Follow steps 1 through 6 in order. No terminal commands required — click <strong>Finish &amp; Self-Destruct</strong> when done.</p>
      </div>
      <div class="btn-row" style="margin-top:0;">
        <button type="button" class="secondary" id="refresh-all-btn">Refresh Status</button>
        <button type="button" class="secondary" id="logout-btn">Lock Session</button>
      </div>
    </div>

    <!-- Step 1: Twitch App & Cloudflare Secrets -->
    <div class="card">
      <h2><span class="step-num">1</span> Twitch Developer App &amp; Cloudflare Secrets <span class="pill pill-warn" id="badge-secrets">Checking...</span></h2>
      <p>Create your Twitch app at <strong>dev.twitch.tv/console/apps</strong> (signed in as your <strong>Main Streamer Account</strong> with 2FA enabled):</p>
      <ol class="plain">
        <li>Click <strong>Register Your Application</strong>, choose a unique Name, Category: <strong>Chat Bot</strong>, and Client Type: <strong>Confidential</strong> (required!).</li>
        <li>Paste this exact <strong>OAuth Redirect URL</strong> into Twitch and click <strong>Add</strong>:</li>
      </ol>
      <div class="copy-row">
        <input type="text" id="callback-url" readonly value="" />
        <button type="button" class="secondary" data-copy="callback-url">Copy URL</button>
      </div>
      <ol class="plain" start="3">
        <li>Click <strong>Manage</strong> on your app, copy <strong>Client ID</strong>, click <strong>New Secret</strong> to copy <strong>Client Secret</strong>, and invent a 10–100 character random password for <strong>EventSub Secret</strong>.</li>
        <li>In <strong>Cloudflare Dashboard &rarr; Workers &amp; Pages &rarr; your Worker &rarr; Settings &rarr; Variables and Secrets</strong>, add these three Secrets (then click <strong>Refresh Status</strong>):</li>
      </ol>
      <ul class="checklist" id="secrets-list">
        <li><span><code>TWITCH_CLIENT_ID</code></span><span class="pill pill-warn" id="s-client-id">...</span></li>
        <li><span><code>TWITCH_CLIENT_SECRET</code></span><span class="pill pill-warn" id="s-client-secret">...</span></li>
        <li><span><code>TWITCH_EVENTSUB_SECRET</code> (10–100 ASCII chars)</span><span class="pill pill-warn" id="s-eventsub-secret">...</span></li>
      </ul>
    </div>

    <!-- Step 2: Twitch Accounts -->
    <div class="card">
      <h2><span class="step-num">2</span> Main Streamer &amp; Bot Twitch Usernames <span class="pill pill-warn" id="badge-identity">Checking...</span></h2>
      <p>Enter both Twitch usernames (no numeric ID lookup needed — this wizard resolves exact Twitch user IDs automatically).</p>
      <div id="identity-env-note" class="note hidden"></div>
      <div class="grid2">
        <div>
          <label for="broadcaster-login"><span class="pill pill-streamer">Main Streamer Account</span> Channel Username</label>
          <input type="text" id="broadcaster-login" placeholder="e.g. your_channel_name" autocomplete="off" />
        </div>
        <div>
          <label for="bot-login"><span class="pill pill-bot">Bot Account</span> Bot Username</label>
          <input type="text" id="bot-login" placeholder="e.g. your_bot_name" autocomplete="off" />
        </div>
      </div>
      <div class="btn-row" style="margin-top:12px;">
        <button type="button" id="save-identity-btn">Verify &amp; Save Accounts</button>
      </div>
      <div class="msg" id="identity-msg"></div>
    </div>

    <!-- Step 3: Bot Instructions -->
    <div class="card">
      <h2><span class="step-num">3</span> Twitch Chat Instructions <span class="pill pill-warn" id="badge-instructions">Checking...</span></h2>
      <p>Describe how your bot should behave in Twitch chat. Saved directly to <code>TWITCH_CONFIG</code> KV under key <code>instructions</code>.</p>
      <textarea id="instructions-input" style="min-height:120px;" placeholder="Write your Twitch chat instructions here..."></textarea>
      <div class="btn-row" style="margin-top:12px;">
        <button type="button" id="save-instructions-btn">Save Instructions</button>
        <button type="button" class="secondary" id="load-starter-btn">Load Starter Template</button>
      </div>
      <div class="msg" id="instructions-msg"></div>
    </div>

    <!-- Step 4: Guided Two-Account OAuth -->
    <div class="card">
      <h2><span class="step-num">4</span> Connect Both Twitch Accounts (Built-In OAuth) <span class="pill pill-warn" id="badge-oauth">Checking...</span></h2>
      <p>Use the correct Twitch account for each button. Wrong accounts are safely rejected.</p>
      <div class="grid2">
        <div class="subcard" style="margin:0;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <span class="pill pill-bot">Target: Bot Account</span>
            <span class="pill pill-warn" id="bot-oauth-status">Not connected</span>
          </div>
          <p style="margin-top:10px;"><strong>4A. Authorize Bot Account (<code id="label-bot-login">your_bot</code>)</strong></p>
          <p>Copy this link and open it in an <strong>Incognito / Private browser window</strong> signed into Twitch as your <strong>Bot Account</strong>. Grants chat permissions and <code>user:read:emotes</code> so Twitch can verify which emotes the bot can send.</p>
          <div class="copy-row">
            <input type="text" id="bot-oauth-url" readonly value="" />
            <button type="button" class="secondary" data-copy="bot-oauth-url">Copy</button>
          </div>
          <div class="btn-row" style="margin-top:12px;">
            <a class="btn secondary" id="bot-oauth-link" href="/oauth/start" target="_blank" rel="noopener">Open Bot OAuth</a>
          </div>
        </div>

        <div class="subcard" style="margin:0;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <span class="pill pill-streamer">Target: Main Streamer Account</span>
            <span class="pill pill-warn" id="broadcaster-oauth-status">Not authorized</span>
          </div>
          <p style="margin-top:10px;"><strong>4B. Authorize Main Streamer (<code id="label-broadcaster-login">your_channel</code>)</strong></p>
          <p>Open while signed into Twitch as your <strong>Main Streamer Account</strong>. Grants <code>channel:bot</code> + <code>channel:read:redemptions</code> and stores only a read-only token so <code>/admin</code> can list your channel's Channel Points rewards.</p>
          <div class="btn-row" style="margin-top:12px;">
            <a class="btn" id="broadcaster-oauth-link" href="/oauth/broadcaster/start" target="_blank" rel="noopener">Authorize Main Streamer</a>
          </div>
          <p style="font-size:0.82rem;">Optional: run <code>/mod &lt;bot_name&gt;</code> in your channel chat so slow/follower-only mode never drops replies.</p>
        </div>
      </div>
      <div class="btn-row" style="margin-top:14px;align-items:center;">
        <button type="button" class="secondary" id="refresh-oauth-btn">Refresh OAuth Status</button>
        <span style="font-size:0.84rem;color:var(--muted);">Status also refreshes automatically when you return to this tab.</span>
      </div>
      <div class="msg" id="oauth-msg"></div>
    </div>

    <!-- Step 5: 1-Click EventSub -->
    <div class="card">
      <h2><span class="step-num">5</span> Enable Twitch Chat Listening (EventSub) <span class="pill pill-warn" id="badge-eventsub">Checking...</span></h2>
      <p>After completing Steps 1–4, click the button below to register Twitch EventSub webhooks automatically (no <code>curl</code> needed).</p>
      <label style="display:flex;align-items:center;gap:8px;font-weight:500;cursor:pointer;">
        <input type="checkbox" id="include-redemptions" style="width:auto;" />
        Also subscribe to Channel Points custom reward redemptions (Affiliate/Partner channels)
      </label>
      <ul class="checklist" id="eventsub-list">
        <li><span><code>channel.chat.message</code> (required)</span><span class="pill pill-warn" id="es-chat">Not registered</span></li>
        <li><span><code>channel.channel_points_custom_reward_redemption.add</code> (optional)</span><span class="pill pill-warn" id="es-redemptions">Not registered</span></li>
      </ul>
      <div class="btn-row" style="margin-top:12px;">
        <button type="button" id="register-eventsub-btn">Register EventSub Webhooks</button>
      </div>
      <div class="msg" id="eventsub-msg"></div>
    </div>

    <!-- Step 6: Self-Destruct -->
    <div class="card">
      <h2><span class="step-num">6</span> Finish &amp; Self-Destruct Setup Page</h2>
      <div class="warn-box">
        Once you click <strong>Complete Setup &amp; Destroy This Page</strong>, <code>/setup</code> is permanently locked in D1 and will immediately return <strong>HTTP 404 Not Found</strong> globally. For ongoing changes later, use <code>/admin</code> (with <code>ADMIN_TOKEN</code>), or reset <code>setup_completed</code> in D1 if you intentionally need to reopen <code>/setup</code>. For extra hygiene, you can delete <code>SETUP_TOKEN</code> in Cloudflare Dashboard afterward.
      </div>
      <div class="btn-row" style="margin-top:12px;">
        <button type="button" class="danger" id="complete-btn">Complete Setup &amp; Destroy This Page</button>
      </div>
      <div class="msg" id="complete-msg"></div>
    </div>
  </div>

  <div class="wrap-setup hidden" id="destroyed-root">
    <div class="card">
      <h1>Setup Complete — This Page Has Self-Destructed</h1>
      <p><code>/setup</code> is now permanently locked in D1 and returns <strong>HTTP 404 Not Found</strong> for everyone on the internet.</p>
      <ol class="plain">
        <li>(Optional, recommended) Remove <code>SETUP_TOKEN</code> in Cloudflare Dashboard &rarr; Workers &amp; Pages &rarr; your Worker &rarr; Settings &rarr; Variables and Secrets.</li>
        <li>Open your Twitch chat and send <code>@<span id="final-bot-name">your_bot</span> hello!</code> to test your bot!</li>
      </ol>
    </div>
  </div>

  <script>
    const STARTER_INSTRUCTIONS = [
      "You are replying in Twitch chat. Only mention that the stream is live when adapter context confirms it.",
      "Keep replies concise (1-2 short sentences, under 250 characters).",
      "Be friendly, playful, and helpful. Never invent stream events you were not told about.",
      "Match the viewer's language naturally."
    ].join("\\n");

    const headers = { "Content-Type": "application/json", "X-Requested-With": "michanbot-setup" };
    const AUTO_REFRESH_DEBOUNCE_MS = 1500;
    let lastStatus = null;
    let statusLoadInFlight = null;
    let statusRequestSeq = 0;
    let minStatusSeq = 0;
    let lastStatusRefreshAt = 0;
    let formHydrated = false;
    const editedFields = {
      "broadcaster-login": false,
      "bot-login": false,
      "instructions-input": false
    };

    Object.keys(editedFields).forEach((id) => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener("input", () => {
          editedFields[id] = true;
        });
      }
    });

    function setPill(id, ok, okText, failText, warnMode) {
      const el = document.getElementById(id);
      if (!el) return;
      el.className = "pill " + (ok ? "pill-ok" : (warnMode ? "pill-warn" : "pill-err"));
      el.textContent = ok ? okText : failText;
    }

    function setMsg(id, text, isError) {
      const el = document.getElementById(id);
      if (!el) return;
      el.className = "msg " + (isError ? "msg-err" : "msg-ok");
      el.textContent = text;
    }

    async function api(path, method, body) {
      const res = await fetch(path, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined
      });
      if (res.status === 401) {
        window.location.reload();
        return null;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || ("Request failed (HTTP " + res.status + ")"));
      }
      return data;
    }

    function loadStatus(options) {
      const forceFresh = Boolean(options && options.fresh);
      if (!forceFresh && statusLoadInFlight) {
        return statusLoadInFlight;
      }
      const seq = ++statusRequestSeq;
      if (forceFresh) {
        minStatusSeq = seq;
      }
      const promise = loadStatusOnce(seq).finally(() => {
        if (statusLoadInFlight === promise) {
          lastStatusRefreshAt = Date.now();
          statusLoadInFlight = null;
        }
      });
      statusLoadInFlight = promise;
      return promise;
    }

    async function loadStatusOnce(seq) {
      const s = await api("/setup/api/status", "GET");
      if (!s) return null;
      if (seq < minStatusSeq) {
        return lastStatus;
      }
      minStatusSeq = seq;
      lastStatus = s;

      const shouldHydrateForm = !formHydrated;
      if (shouldHydrateForm) {
        formHydrated = true;
      }
      const hydrateField = (id, value) => {
        if (!shouldHydrateForm || editedFields[id] || !value) return;
        const el = document.getElementById(id);
        if (el) el.value = value;
      };

      document.getElementById("callback-url").value = s.callbackUrl;
      document.getElementById("bot-oauth-url").value = s.workerOrigin + "/oauth/start";

      setPill("s-client-id", s.secrets.clientId, "Configured", "Missing");
      setPill("s-client-secret", s.secrets.clientSecret, "Configured", "Missing");
      setPill(
        "s-eventsub-secret",
        s.secrets.eventSubSecret && s.secrets.eventSubSecretValidFormat,
        "Configured (valid length)",
        s.secrets.eventSubSecret ? "Invalid length (need 10-100 ASCII chars)" : "Missing"
      );
      const secretsReady = s.secrets.clientId && s.secrets.clientSecret && s.secrets.eventSubSecret && s.secrets.eventSubSecretValidFormat;
      setPill("badge-secrets", secretsReady, "Ready", "Action needed");

      const idReady = s.identity.configured;
      const envControlled = s.identity.source === "env";
      setPill("badge-identity", idReady, envControlled ? "Configured (Wrangler env)" : "Configured (KV)", "Not configured");
      hydrateField("broadcaster-login", s.identity.broadcasterLogin);
      hydrateField("bot-login", s.identity.botLogin);
      document.getElementById("broadcaster-login").disabled = envControlled;
      document.getElementById("bot-login").disabled = envControlled;
      document.getElementById("save-identity-btn").disabled = envControlled;
      document.getElementById("label-broadcaster-login").textContent = s.identity.broadcasterLogin || "your_channel";
      document.getElementById("label-bot-login").textContent = s.identity.botLogin || "your_bot";
      document.getElementById("final-bot-name").textContent = s.identity.botLogin || "your_bot";

      const envNote = document.getElementById("identity-env-note");
      if (envControlled) {
        envNote.classList.remove("hidden");
        envNote.textContent = "Channel and bot identity are controlled by Wrangler environment variables (vars). Edit your Wrangler config to change them, or remove those vars to manage accounts in KV via /setup.";
      } else {
        envNote.classList.add("hidden");
      }

      setPill("badge-instructions", s.instructions.configured, "Saved (" + s.instructions.length + " chars)", "Missing");
      if (s.instructions.configured) {
        hydrateField("instructions-input", s.instructions.text || "");
      }

      const broadcasterAuthorized = Boolean(s.broadcasterOAuth && s.broadcasterOAuth.authorized);
      setPill("bot-oauth-status", s.botOAuth.connected, "Connected", "Not connected");
      setPill("broadcaster-oauth-status", broadcasterAuthorized, "Authorized", "Not authorized", true);
      setPill(
        "badge-oauth",
        s.botOAuth.connected && broadcasterAuthorized,
        "Both connected",
        s.botOAuth.connected
          ? "Broadcaster needed"
          : (broadcasterAuthorized ? "Bot needed" : "Action needed"),
        true
      );
      const oauthMsgEl = document.getElementById("oauth-msg");
      if (oauthMsgEl && oauthMsgEl.textContent && s.botOAuth.connected && broadcasterAuthorized) {
        setMsg("oauth-msg", "Both Twitch accounts are connected!", false);
      }

      const chatSub = s.eventsub.chatMessage;
      const redSub = s.eventsub.redemptions;
      setPill("es-chat", Boolean(chatSub && chatSub.status === "enabled"), "Enabled", chatSub ? chatSub.status : "Not registered", Boolean(chatSub));
      setPill("es-redemptions", Boolean(redSub && redSub.status === "enabled"), "Enabled", redSub ? redSub.status : "Not registered", true);
      setPill("badge-eventsub", Boolean(chatSub && chatSub.status === "enabled"), "Enabled", s.eventsub.error ? "Check error" : "Not registered", !s.eventsub.error);
      if (s.eventsub.error) {
        setMsg("eventsub-msg", s.eventsub.error, true);
      }
      return s;
    }

    document.querySelectorAll("[data-copy]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const target = document.getElementById(btn.getAttribute("data-copy"));
        if (!target) return;
        try {
          await navigator.clipboard.writeText(target.value);
          const orig = btn.textContent;
          btn.textContent = "Copied!";
          setTimeout(() => { btn.textContent = orig; }, 1500);
        } catch {
          target.select();
        }
      });
    });

    document.getElementById("refresh-all-btn").addEventListener("click", () => {
      loadStatus().catch((err) => setMsg("complete-msg", err.message, true));
    });

    document.getElementById("refresh-oauth-btn").addEventListener("click", async () => {
      const btn = document.getElementById("refresh-oauth-btn");
      btn.disabled = true;
      setMsg("oauth-msg", "Checking Twitch OAuth status...", false);
      try {
        const s = await loadStatus();
        if (!s) return;
        const botConnected = Boolean(s.botOAuth && s.botOAuth.connected);
        const broadcasterAuthorized = Boolean(s.broadcasterOAuth && s.broadcasterOAuth.authorized);
        if (botConnected && broadcasterAuthorized) {
          setMsg("oauth-msg", "Both Twitch accounts are connected!", false);
        } else if (botConnected) {
          setMsg("oauth-msg", "Bot Account connected. Still waiting for Main Streamer authorization.", true);
        } else if (broadcasterAuthorized) {
          setMsg("oauth-msg", "Main Streamer authorized. Still waiting for Bot Account OAuth.", true);
        } else {
          setMsg("oauth-msg", "Neither Twitch account is connected yet.", true);
        }
      } catch (err) {
        setMsg("oauth-msg", err.message, true);
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById("logout-btn").addEventListener("click", async () => {
      await fetch("/setup/api/logout", { method: "POST", headers });
      window.location.reload();
    });

    document.getElementById("load-starter-btn").addEventListener("click", () => {
      editedFields["instructions-input"] = true;
      document.getElementById("instructions-input").value = STARTER_INSTRUCTIONS;
    });

    document.getElementById("save-identity-btn").addEventListener("click", async () => {
      const btn = document.getElementById("save-identity-btn");
      btn.disabled = true;
      try {
        const res = await api("/setup/api/identity", "POST", {
          broadcasterLogin: document.getElementById("broadcaster-login").value,
          botLogin: document.getElementById("bot-login").value
        });
        setMsg("identity-msg", "Verified & saved! Streamer ID: " + res.identity.broadcasterId + ", Bot ID: " + res.identity.botId + ".", false);
        await loadStatus({ fresh: true });
      } catch (err) {
        setMsg("identity-msg", err.message, true);
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById("save-instructions-btn").addEventListener("click", async () => {
      const btn = document.getElementById("save-instructions-btn");
      btn.disabled = true;
      try {
        await api("/setup/api/instructions", "POST", {
          instructions: document.getElementById("instructions-input").value
        });
        setMsg("instructions-msg", "Instructions saved to TWITCH_CONFIG KV.", false);
        await loadStatus({ fresh: true });
      } catch (err) {
        setMsg("instructions-msg", err.message, true);
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById("register-eventsub-btn").addEventListener("click", async () => {
      const btn = document.getElementById("register-eventsub-btn");
      btn.disabled = true;
      setMsg("eventsub-msg", "Registering Twitch EventSub webhooks...", false);
      try {
        const res = await api("/setup/api/eventsub", "POST", {
          includeRedemptions: document.getElementById("include-redemptions").checked
        });
        setMsg("eventsub-msg", "Registered " + res.subscriptions.length + " subscription(s). Waiting 2s to verify status...", false);
        await new Promise((r) => setTimeout(r, 2000));
        await loadStatus({ fresh: true });
      } catch (err) {
        setMsg("eventsub-msg", err.message, true);
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById("complete-btn").addEventListener("click", async () => {
      if (!confirm("Lock and permanently destroy /setup? After this, /setup returns 404 Not Found.")) {
        return;
      }
      const btn = document.getElementById("complete-btn");
      btn.disabled = true;
      try {
        await api("/setup/api/complete", "POST", { force: false });
        document.getElementById("wizard-root").classList.add("hidden");
        document.getElementById("destroyed-root").classList.remove("hidden");
      } catch (err) {
        if (err.message && err.message.includes("incomplete")) {
          if (confirm(err.message + "\\n\\nDestroy /setup anyway?")) {
            try {
              await api("/setup/api/complete", "POST", { force: true });
              document.getElementById("wizard-root").classList.add("hidden");
              document.getElementById("destroyed-root").classList.remove("hidden");
              return;
            } catch (err2) {
              setMsg("complete-msg", err2.message, true);
            }
          }
        } else {
          setMsg("complete-msg", err.message, true);
        }
        btn.disabled = false;
      }
    });

    function maybeAutoRefreshStatus() {
      if (document.visibilityState === "hidden") return;
      const wizardRoot = document.getElementById("wizard-root");
      if (!wizardRoot || wizardRoot.classList.contains("hidden")) return;
      if (Date.now() - lastStatusRefreshAt < AUTO_REFRESH_DEBOUNCE_MS) return;
      loadStatus().catch(() => {});
    }

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        maybeAutoRefreshStatus();
      }
    });
    window.addEventListener("focus", maybeAutoRefreshStatus);

    loadStatus().catch((err) => setMsg("complete-msg", err.message, true));
  </script>
</body>
</html>`;
}
