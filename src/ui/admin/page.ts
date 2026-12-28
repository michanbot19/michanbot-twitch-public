import { UI_BASE_STYLES } from "../styles.ts";
import { renderUnlockPage } from "../unlock.ts";
import { ADMIN_PAGE_STYLES } from "./styles.ts";
import { ADMIN_MODAL_SCRIPT } from "./client-modal.ts";
import { ADMIN_ACCOUNTS_SCRIPT } from "./client-accounts.ts";
import { ADMIN_MENTIONS_SCRIPT } from "./client-mentions.ts";
import { ADMIN_EMOTES_SCRIPT } from "./client-emotes.ts";
import { ADMIN_INSTRUCTIONS_SCRIPT } from "./client-instructions.ts";
import { ADMIN_REDEMPTIONS_SCRIPT } from "./client-redemptions.ts";
import { ADMIN_FOLLOWS_SCRIPT } from "./client-follows.ts";
import { ADMIN_REMINDERS_SCRIPT } from "./client-reminders.ts";
import { ADMIN_DEVELOPER_SCRIPT } from "./client-developer.ts";

export function renderAdminUnlockHtml(): string {
  return renderUnlockPage({
    title: "Twitch Bot Admin — Unlock",
    heading: "Twitch Bot Admin",
    descriptionHtml:
      "Sign in with your <code>ADMIN_TOKEN</code> secret configured in Cloudflare Dashboard (<strong>Workers &amp; Pages &rarr; your Worker &rarr; Settings &rarr; Variables and Secrets</strong>).",
    tokenLabelHtml: "Admin Passphrase (<code>ADMIN_TOKEN</code>)",
    tokenPlaceholder: "Paste your ADMIN_TOKEN",
    buttonText: "Unlock Admin Panel",
    unlockEndpoint: "/admin/api/unlock",
    csrfHeaderValue: "michanbot-admin",
    invalidFallbackMessage: "Invalid ADMIN_TOKEN.",
    networkErrorMessage: "Network error while unlocking admin panel.",
    autocomplete: "current-password"
  });
}

export function renderAdminDashboardHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Twitch Bot Admin</title>
  <style>${UI_BASE_STYLES}${ADMIN_PAGE_STYLES}</style>
</head>
<body>
  <div class="shell">
    <!-- Left Sidebar Navigation -->
    <aside class="sidebar">
      <div class="sidebar-brand">
        <span class="brand-dot"></span>
        <div>
          <div class="sidebar-brand-title" id="sidebar-brand-title">Twitch Bot</div>
          <div class="sidebar-brand-sub">Twitch Admin</div>
        </div>
      </div>

      <nav class="nav-list" role="tablist" aria-label="Admin sections">
        <button type="button" class="nav-item active" data-tab="core" role="tab" aria-selected="true">
          <span class="nav-left">
            <span class="status-dot" id="nav-dot-core"></span>
            <span>Core</span>
          </span>
        </button>

        <div id="nav-features-group" class="nav-group">
          <div class="nav-group-label">Features</div>
          <button type="button" class="nav-item" data-tab="mentions" role="tab" aria-selected="false">
            <span class="nav-left">
              <span class="status-dot" id="nav-dot-mentions"></span>
              <span>Mention Replies</span>
            </span>
          </button>
          <button type="button" class="nav-item" data-tab="emotes" role="tab" aria-selected="false">
            <span class="nav-left">
              <span class="status-dot" id="nav-dot-emotes"></span>
              <span>Emotes</span>
            </span>
          </button>
          <button type="button" class="nav-item" data-tab="reminders" role="tab" aria-selected="false">
            <span class="nav-left">
              <span class="status-dot" id="nav-dot-reminders"></span>
              <span>Break Reminder</span>
            </span>
          </button>
          <button type="button" class="nav-item" data-tab="redemptions" role="tab" aria-selected="false">
            <span class="nav-left">
              <span class="status-dot" id="nav-dot-redemptions"></span>
              <span>Point Redemption</span>
            </span>
          </button>
          <button type="button" class="nav-item" data-tab="follows" role="tab" aria-selected="false">
            <span class="nav-left">
              <span class="status-dot" id="nav-dot-follows"></span>
              <span>Follower Greeting</span>
            </span>
          </button>
        </div>

        <div class="nav-divider" role="separator"></div>

        <button type="button" class="nav-item" data-tab="developer" role="tab" aria-selected="false">
          <span class="nav-left">
            <span class="status-dot" id="nav-dot-developer"></span>
            <span>Developer</span>
          </span>
        </button>
      </nav>
    </aside>

    <!-- Main Panel -->
    <main class="main">
      <div id="global-error" class="banner banner-err hidden"></div>

      <!-- TAB: CORE -->
      <section id="panel-core">
        <div class="page-header">
          <div>
            <h1>Core</h1>
            <p>Master kill switch for all features, Streamer &amp; Bot accounts, and platform instructions.</p>
          </div>
          <div class="master-switch-wrap">
            <span class="switch-state-label" id="core-switch-label">Enabled</span>
            <label class="toggle" title="Master kill switch for all bot features">
              <input type="checkbox" id="core-master-switch" checked />
              <span class="toggle-track"></span>
              <span class="toggle-thumb"></span>
            </label>
          </div>
        </div>

        <div id="core-off-banner" class="banner banner-warn hidden">
          Core master switch is turned off. All bot features (Mention Replies, Emotes, Break Reminder, Point Redemption, and Follower Greeting) are paused and hidden until you switch Core back on.
        </div>
        <div class="status-msg" id="core-status" style="margin-bottom:10px;"></div>

        <!-- Accounts -->
        <div class="card">
          <div class="section-head">
            <h2>Twitch Accounts</h2>
            <button type="button" class="secondary small" id="toggle-identity-btn">Change Usernames</button>
          </div>

          <div class="accounts-grid" id="accounts-grid"></div>

          <div id="identity-editor" class="identity-editor hidden">
            <div class="grid2">
              <div>
                <label for="id-broadcaster-login" style="margin-top:0;">Streamer Username</label>
                <input type="text" id="id-broadcaster-login" placeholder="e.g. your_channel" autocomplete="off" />
              </div>
              <div>
                <label for="id-bot-login" style="margin-top:0;">Bot Username</label>
                <input type="text" id="id-bot-login" placeholder="e.g. your_bot" autocomplete="off" />
              </div>
            </div>
            <div class="btn-row" style="margin-top:10px;">
              <button type="button" class="small" id="save-identity-btn">Save Accounts</button>
              <span class="status-msg" id="accounts-status"></span>
            </div>
          </div>
        </div>

        <!-- Platform Instructions -->
        <div class="card">
          <div class="section-head">
            <h2>Platform Instructions</h2>
            <span class="pill" id="instructions-count-pill">0 / 12,000</span>
          </div>
          <div id="instructions-kv-error" class="banner banner-err hidden"></div>
          <textarea id="instructions-textarea" style="min-height:220px;" placeholder="Describe how the bot should behave in Twitch chat..."></textarea>
          <div class="card-footer">
            <span class="status-msg" id="instructions-status"></span>
            <button type="button" id="save-instructions-btn">Save Instructions</button>
          </div>
        </div>
      </section>

      <!-- TAB: MENTION REPLIES -->
      <section id="panel-mentions" class="hidden">
        <div class="page-header">
          <div>
            <h1>Mention Replies</h1>
            <p>Reply in Twitch chat when viewers @mention your bot or reply directly to its messages.</p>
          </div>
          <div class="master-switch-wrap">
            <span class="switch-state-label" id="mentions-switch-label">Enabled</span>
            <label class="toggle" title="Enable or disable Mention Replies">
              <input type="checkbox" id="mentions-master-switch" checked />
              <span class="toggle-track"></span>
              <span class="toggle-thumb"></span>
            </label>
          </div>
        </div>

        <div class="banner banner-warn core-paused-banner hidden" data-core-paused="mentions">
          <span>Core master switch is turned off — Mention Replies is paused.</span>
          <button type="button" class="secondary small" data-goto-core>Go to Core</button>
        </div>

        <div class="card feature-off-note hidden" data-feature-off="mentions">
          <p class="muted" style="margin:0;">Mention Replies is turned off. Switch it on to reply when viewers @mention your bot in chat.</p>
        </div>

        <div class="hidden" data-feature-content="mentions">
        <div class="card">
          <div class="section-head">
            <h2>Twitch Chat Connection</h2>
            <button type="button" class="secondary small" id="mentions-eventsub-btn">Manage Connection</button>
          </div>
          <div class="eventsub-bar" style="margin-top:0;padding-top:0;border-top:none;">
            <span style="display:inline-flex;align-items:center;gap:8px;">
              <span class="status-dot" id="mentions-eventsub-dot"></span>
              <span id="mentions-eventsub-text">Checking Twitch chat connection...</span>
            </span>
          </div>
          <ul class="info-list">
            <li>Replies when a viewer mentions <code id="mentions-bot-handle">@your_bot</code> in chat or uses Twitch's native Reply button on a message mentioning the bot.</li>
            <li>Ignores chat commands starting with <code>!</code> (such as <code>!so</code> or <code>!lurk</code>) and messages sent by the bot itself.</li>
            <li>Personality and Twitch chat rules are edited under <strong>Core &rarr; Platform Instructions</strong>.</li>
          </ul>
          <div class="status-msg" id="mentions-status" style="margin-top:10px;"></div>
        </div>
        </div>
      </section>

      <!-- TAB: EMOTES -->
      <section id="panel-emotes" class="hidden">
        <div class="page-header">
          <div>
            <h1>Emotes</h1>
            <p>Understand your channel's custom emotes and let the bot use Twitch-verified emotes in replies.</p>
          </div>
          <div class="master-switch-wrap">
            <span class="switch-state-label" id="emotes-switch-label">Enabled</span>
            <label class="toggle" title="Enable or disable Emotes">
              <input type="checkbox" id="emotes-master-switch" checked />
              <span class="toggle-track"></span>
              <span class="toggle-thumb"></span>
            </label>
          </div>
        </div>

        <div id="emotes-env-disabled" class="banner banner-warn hidden">
          <code>MODULE_EMOTES</code> is set to <code>disabled</code> in Wrangler vars. Emotes are disabled until <code>MODULE_EMOTES</code> is enabled or unset.
        </div>

        <div class="banner banner-warn core-paused-banner hidden" data-core-paused="emotes">
          <span>Core master switch is turned off — Emotes is paused.</span>
          <button type="button" class="secondary small" data-goto-core>Go to Core</button>
        </div>

        <div class="card feature-off-note hidden" data-feature-off="emotes">
          <p class="muted" style="margin:0;">Emotes is turned off. Switch it on to let the bot understand your channel emotes and use verified emotes in replies.</p>
        </div>

        <div class="hidden" data-feature-content="emotes">
        <div class="card">
          <div class="section-head">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <h2>Channel Emotes &amp; Meanings</h2>
              <span class="pill" id="emotes-count-pill">0 emotes</span>
            </div>
            <button type="button" class="secondary small" id="add-emote-btn">+ Add Custom Emote</button>
          </div>
          <div class="flag-status muted" id="emote-usage-summary" style="margin-top:0;margin-bottom:10px;"></div>
          <div id="emote-usage-scope-box" class="banner banner-warn hidden" style="margin-bottom:10px;">
            <div style="margin-bottom:8px;">Re-authorize your Bot Account (<code id="emote-usage-scope-bot">your_bot</code>) with <code>user:read:emotes</code> so Twitch can verify which emotes the bot can send. No emotes are used in replies until verified.</div>
            <div class="btn-row">
              <a class="btn small" id="emote-usage-auth-link" href="/oauth/start?feature=emotes&amp;return_to=%2Fadmin%23emotes">Authorize Bot</a>
              <button type="button" class="secondary small" id="emote-usage-copy-btn" title="Copy the bot login URL to open in an Incognito window signed in as your bot Twitch account">Copy Login URL</button>
            </div>
            <div class="field-hint" style="margin-top:6px;color:inherit;opacity:0.85;">Sign in with your bot Twitch account — open the copied URL in an Incognito window so your streamer session stays signed in.</div>
          </div>
          <div id="emote-usage-follow-hint" class="field-hint hidden" style="margin-bottom:10px;"></div>
          <div id="emotes-kv-error" class="banner banner-err hidden"></div>
          <div id="emotes-raw-repair" class="raw-repair hidden">
            <label for="emotes-raw-text" style="margin-top:0;">Repair broken KV JSON</label>
            <textarea id="emotes-raw-text" spellcheck="false"></textarea>
            <div class="btn-row" style="margin-top:8px;">
              <button type="button" class="small" id="emotes-raw-apply">Load Fixed JSON</button>
            </div>
          </div>
          <div id="emotes-list"></div>
          <div class="card-footer">
            <span class="status-msg" id="emotes-status"></span>
            <button type="button" id="save-emotes-btn">Save Emotes</button>
          </div>
        </div>
        </div>
      </section>

      <!-- TAB: BREAK REMINDER -->
      <section id="panel-reminders" class="hidden">
        <div class="page-header">
          <div>
            <h1>Break Reminder</h1>
            <p>Post periodic, gentle break reminders in chat while your stream is live.</p>
          </div>
          <div class="master-switch-wrap">
            <span class="switch-state-label" id="reminders-switch-label">Enabled</span>
            <label class="toggle" title="Enable or disable Break Reminder">
              <input type="checkbox" id="reminders-master-switch" checked />
              <span class="toggle-track"></span>
              <span class="toggle-thumb"></span>
            </label>
          </div>
        </div>

        <div id="reminders-env-disabled" class="banner banner-warn hidden">
          <code>MODULE_REMINDERS</code> is set to <code>disabled</code> in Wrangler vars.
        </div>

        <div class="banner banner-warn core-paused-banner hidden" data-core-paused="reminders">
          <span>Core master switch is turned off — Break Reminder is paused.</span>
          <button type="button" class="secondary small" data-goto-core>Go to Core</button>
        </div>

        <div class="card feature-off-note hidden" data-feature-off="reminders">
          <p class="muted" style="margin:0;">Break Reminder is turned off. Switch it on to configure and enable periodic reminders.</p>
        </div>

        <div class="hidden" data-feature-content="reminders">
        <div class="card">
          <div class="section-head">
            <h2>Reminder Settings</h2>
            <span class="pill" id="reminders-count-pill">0 / 2,000</span>
          </div>
          <p class="muted hidden" id="reminders-default-note" style="margin-top:0;">Using the default break reminder settings. Edit them and click Save Settings to customize.</p>
          <div id="reminders-kv-error" class="banner banner-err hidden"></div>
          <div id="reminders-raw-repair" class="raw-repair hidden">
            <label for="reminders-raw-text" style="margin-top:0;">Repair broken KV JSON</label>
            <textarea id="reminders-raw-text" spellcheck="false"></textarea>
            <div class="btn-row" style="margin-top:8px;">
              <button type="button" class="small" id="reminders-raw-apply">Load Fixed JSON</button>
            </div>
          </div>

          <div class="grid2">
            <div>
              <label for="reminders-interval" style="margin-top:0;">Interval (minutes)</label>
              <input type="number" id="reminders-interval" min="5" max="240" step="1" value="30" />
              <div class="field-hint">Whole minutes between reminders while live (5–240, default 30).</div>
            </div>
            <div>
              <label for="reminders-language" style="margin-top:0;">Language</label>
              <select id="reminders-language">
                <option value="English" selected>English</option>
                <option value="Thai">Thai</option>
                <option value="Japanese">Japanese</option>
              </select>
              <div class="field-hint">Output language for generated break reminders.</div>
            </div>
          </div>

          <div class="section-head" style="margin-top:14px;margin-bottom:6px;">
            <label for="reminders-instructions" style="margin:0;">Custom Instructions</label>
            <button type="button" class="secondary small" id="reset-reminders-instructions-btn">Reset to Default</button>
          </div>
          <textarea id="reminders-instructions" style="min-height:130px;" placeholder="Describe the tone, topics, and style for break reminders..."></textarea>
          <div class="field-hint">Using the default instructions rotates built-in wellness themes (eyes, water, stretching, posture). Editing them replaces those built-in themes with your own guidance.</div>

          <div class="card-footer">
            <span class="status-msg" id="reminders-status"></span>
            <div class="btn-row">
              <button type="button" class="secondary" id="send-sample-reminder-btn">Send Sample Now</button>
              <button type="button" id="save-reminders-btn">Save Settings</button>
            </div>
          </div>
        </div>
        </div>
      </section>

      <!-- TAB: POINT REDEMPTION -->
      <section id="panel-redemptions" class="hidden">
        <div class="page-header">
          <div>
            <h1>Point Redemption</h1>
            <p>Reply automatically to Channel Points custom rewards.</p>
          </div>
          <div class="master-switch-wrap">
            <span class="switch-state-label" id="redemptions-switch-label">Disabled</span>
            <label class="toggle" title="Enable or disable Point Redemption">
              <input type="checkbox" id="redemptions-master-switch" />
              <span class="toggle-track"></span>
              <span class="toggle-thumb"></span>
            </label>
          </div>
        </div>

        <div id="redemptions-env-disabled" class="banner banner-warn hidden">
          <code>MODULE_REDEMPTIONS</code> is set to <code>disabled</code> in Wrangler vars.
        </div>

        <div class="banner banner-warn core-paused-banner hidden" data-core-paused="redemptions">
          <span>Core master switch is turned off — Point Redemption is paused.</span>
          <button type="button" class="secondary small" data-goto-core>Go to Core</button>
        </div>

        <div class="card feature-off-note hidden" data-feature-off="redemptions">
          <p class="muted" style="margin:0;">Point Redemption is turned off. Switch it on to set it up.</p>
        </div>

        <div class="hidden" data-feature-content="redemptions">
        <div class="card">
          <div class="section-head">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <h2>Channel Rewards &amp; Prompts</h2>
              <span class="pill" id="redemptions-count-pill">0 rewards</span>
            </div>
            <div class="btn-row">
              <button type="button" class="secondary small" id="redemptions-permissions-btn">Permissions</button>
              <button type="button" class="secondary small" id="add-redemption-btn">+ Add Custom Reward</button>
            </div>
          </div>
          <div class="flag-status muted" id="redemptions-channel-summary" style="margin-top:0;margin-bottom:10px;"></div>
          <div id="redemptions-auth-box" class="banner banner-warn hidden" style="margin-bottom:10px;">
            <div id="redemptions-auth-text" style="margin-bottom:8px;">Authorize your Streamer Account (<code id="redemptions-auth-broadcaster">your_channel</code>) with <code>channel:read:redemptions</code> so your bot can read your channel's custom Channel Points rewards automatically.</div>
            <div class="btn-row">
              <a class="btn small" id="redemptions-auth-link" href="/oauth/broadcaster/start?feature=redemptions&amp;return_to=%2Fadmin%3Foauth%3Dok%26feature%3Dredemptions%23redemptions">Authorize Streamer</a>
            </div>
          </div>
          <div id="redemptions-kv-error" class="banner banner-err hidden"></div>
          <div id="redemptions-raw-repair" class="raw-repair hidden">
            <label for="redemptions-raw-text" style="margin-top:0;">Repair broken KV JSON</label>
            <textarea id="redemptions-raw-text" spellcheck="false"></textarea>
            <div class="btn-row" style="margin-top:8px;">
              <button type="button" class="small" id="redemptions-raw-apply">Load Fixed JSON</button>
            </div>
          </div>
          <div id="redemptions-list"></div>
          <div class="card-footer">
            <span class="status-msg" id="redemptions-status"></span>
            <button type="button" id="save-redemptions-btn">Save Rewards</button>
          </div>
        </div>
        </div>
      </section>

      <!-- TAB: FOLLOWER GREETING -->
      <section id="panel-follows" class="hidden">
        <div class="page-header">
          <div>
            <h1>Follower Greeting</h1>
            <p>Greet viewers in chat as soon as they follow the channel.</p>
          </div>
          <div class="master-switch-wrap">
            <span class="switch-state-label" id="follows-switch-label">Disabled</span>
            <label class="toggle" title="Enable or disable Follower Greeting">
              <input type="checkbox" id="follows-master-switch" />
              <span class="toggle-track"></span>
              <span class="toggle-thumb"></span>
            </label>
          </div>
        </div>

        <div class="banner banner-warn core-paused-banner hidden" data-core-paused="follows">
          <span>Core master switch is turned off — Follower Greeting is paused.</span>
          <button type="button" class="secondary small" data-goto-core>Go to Core</button>
        </div>

        <div class="card feature-off-note hidden" data-feature-off="follows">
          <p class="muted" style="margin:0;">Follower Greeting is turned off. Switch it on to set it up.</p>
        </div>

        <div class="hidden" data-feature-content="follows">
        <div class="card">
          <div class="section-head">
            <h2>Greeting Prompts</h2>
            <div class="btn-row">
              <span class="rule-meta" id="follows-summary"></span>
              <button type="button" class="secondary small" id="follows-permissions-btn">Permissions</button>
              <button type="button" class="small" id="add-follow-prompt-btn">+ Add Prompt</button>
            </div>
          </div>
          <p class="muted hidden" id="follows-default-note" style="margin-top:0;">Using the default greeting. Edit it and click Save Greeting to make it your own.</p>
          <div id="follows-kv-error" class="banner banner-err hidden"></div>
          <div id="follows-raw-repair" class="raw-repair hidden">
            <label for="follows-raw-text" style="margin-top:0;">Repair broken KV JSON</label>
            <textarea id="follows-raw-text" spellcheck="false"></textarea>
            <div class="btn-row" style="margin-top:8px;">
              <button type="button" class="small" id="follows-raw-apply">Load Fixed JSON</button>
            </div>
          </div>
          <div id="follows-prompts"></div>
          <div class="card-footer">
            <span class="status-msg" id="follows-status"></span>
            <button type="button" id="save-follows-btn">Save Greeting</button>
          </div>
        </div>
        </div>
      </section>

      <!-- TAB: DEVELOPER -->
      <section id="panel-developer" class="hidden">
        <div class="page-header">
          <div>
            <h1>Developer</h1>
            <p>Diagnostics and experimental features.</p>
          </div>
        </div>

        <!-- Debug -->
        <div class="card">
          <div class="section-head">
            <h2>Debug</h2>
          </div>
          <div class="flag-row">
            <div class="flag-text">
              <div class="flag-title">Diagnostic Reply</div>
              <p class="muted flag-desc">
                When enabled, if the bot fails to generate or send a reply, it posts a short diagnostic message in Twitch chat explaining why it failed. Normal successful replies are unaffected.
              </p>
              <div id="developer-core-off-note" class="field-hint hidden">
                Core master switch is currently off — diagnostic replies will remain paused until Core is switched back on.
              </div>
            </div>
            <div class="master-switch-wrap">
              <span class="switch-state-label" id="diagnostic-reply-label">Disabled</span>
              <label class="toggle" title="Enable or disable diagnostic failure replies in Twitch chat">
                <input type="checkbox" id="diagnostic-reply-switch" />
                <span class="toggle-track"></span>
                <span class="toggle-thumb"></span>
              </label>
            </div>
          </div>
          <div class="status-msg" id="developer-status" style="margin-top:10px;"></div>
        </div>

        <!-- Experimental -->
        <div class="card">
          <div class="section-head">
            <h2>Experimental</h2>
          </div>
          <div class="empty-state">There are currently no experimental features available.</div>
        </div>
      </section>
    </main>
  </div>

  <!-- Feature Permission & EventSub Setup Dialog -->
  <div id="feature-modal-backdrop" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="feature-modal-title">
    <div class="modal">
      <div class="modal-head">
        <h2 id="feature-modal-title">Set up Feature</h2>
        <button type="button" class="secondary small" id="feature-modal-close" aria-label="Close">×</button>
      </div>
      <p id="feature-modal-desc" class="muted"></p>
      <div id="feature-modal-steps"></div>
      <div class="status-msg" id="feature-modal-status" style="margin-top:10px;"></div>
      <div class="modal-actions">
        <button type="button" class="secondary" id="feature-modal-cancel">Close</button>
        <button type="button" id="feature-modal-enable">Enable EventSub</button>
      </div>
    </div>
  </div>

  <script>
    const API_HEADERS = {
      "Content-Type": "application/json",
      "X-Requested-With": "michanbot-admin"
    };
    const EMOTE_CODE_RE = /^[A-Za-z0-9_]{2,64}$/;

    const state = {
      activeTab: "core",
      config: null,
      emoteImages: {},
      channelEmotes: [],
      emoteUsage: {
        enabled: true,
        envDisabled: false,
        botConnected: false,
        scopeGranted: false,
        authorizePath: "/oauth/start?feature=emotes&return_to=%2Fadmin%23emotes",
        checked: false,
        usable: [],
        notUsable: [],
        lockedFollower: [],
        catalogUsable: [],
        catalogRestricted: [],
        catalogLockedFollower: []
      },
      channelRewards: [],
      channelRewardsMeta: {
        status: "unconfigured",
        checked: false,
        tokenStored: false,
        error: null,
        authorizePath: "/oauth/broadcaster/start?feature=redemptions&return_to=%2Fadmin%3Foauth%3Dok%26feature%3Dredemptions%23redemptions"
      },
      developer: {
        diagnosticReply: { enabled: false, effectiveEnabled: false }
      },
      limits: {
        maxInstructions: 12000,
        adapterOverhead: 220,
        maxEmoteMeaning: 500,
        maxPromptLength: 1000,
        maxWeightedPrompts: 20,
        allowedLanguages: ["auto", "Thai", "Japanese", "English"],
        maxFollowPromptLength: 1000,
        maxFollowPrompts: 20,
        minReminderInterval: 5,
        maxReminderInterval: 240,
        maxReminderInstructions: 2000,
        allowedReminderLanguages: ["English", "Thai", "Japanese"]
      },
      draft: {
        emotes: [],
        redemptions: [],
        follows: { prompts: [{ prompt: "", pct: 100 }], isDefault: true },
        reminders: { intervalMinutes: 30, language: "English", instructions: "", isDefault: true }
      }
    };

    function setStatus(id, text, kind) {
      const el = document.getElementById(id);
      if (!el) return;
      el.className = "status-msg" + (kind ? " status-" + kind : "");
      el.textContent = text || "";
    }

    function getFeature(id) {
      if (!state.config || !Array.isArray(state.config.features)) return null;
      return state.config.features.find((f) => f.id === id) || null;
    }

    async function apiRequest(path, method, body) {
      const res = await fetch(path, {
        method,
        headers: API_HEADERS,
        body: body !== undefined ? JSON.stringify(body) : undefined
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

    const FEATURE_TABS = ["mentions", "emotes", "reminders", "redemptions", "follows"];
    const TABS = ["core", "mentions", "emotes", "reminders", "redemptions", "follows", "developer"];

    function normalizeTab(tab) {
      if (tab === "debug" || tab === "experimental") return "developer";
      return TABS.includes(tab) ? tab : "core";
    }

    function switchTab(tab) {
      let target = normalizeTab(tab);
      const core = getFeature("core");
      const coreOn = Boolean(!core || core.enabled);
      if (state.config && !coreOn && FEATURE_TABS.includes(target)) {
        target = "core";
      }
      state.activeTab = target;
      document.querySelectorAll(".nav-item").forEach((btn) => {
        const active = btn.getAttribute("data-tab") === target;
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-selected", active ? "true" : "false");
      });
      TABS.forEach((id) => {
        document.getElementById("panel-" + id).classList.toggle("hidden", target !== id);
      });
      if (window.location.hash !== "#" + target) {
        history.replaceState(null, "", "#" + target);
      }
    }

    // Hide a feature's settings while Core or that feature's switch is OFF.
    function renderFeatureContentVisibility() {
      const features = (state.config && Array.isArray(state.config.features)) ? state.config.features : [];
      const core = getFeature("core");
      const coreOn = Boolean(!core || core.enabled);

      features.forEach((feature) => {
        if (feature.id === "core") return;
        const on = Boolean(coreOn && feature.enabled);
        document.querySelectorAll('[data-core-paused="' + feature.id + '"]').forEach((el) => {
          el.classList.toggle("hidden", coreOn);
        });
        document.querySelectorAll('[data-feature-content="' + feature.id + '"]').forEach((el) => {
          el.classList.toggle("hidden", !on);
        });
        document.querySelectorAll('[data-feature-off="' + feature.id + '"]').forEach((el) => {
          el.classList.toggle("hidden", !coreOn || on);
        });
      });
    }

    function renderFeatureSwitches() {
      renderFeatureContentVisibility();
      const core = getFeature("core");
      const coreOn = Boolean(!core || core.enabled);
      if (core) {
        const coreSwitch = document.getElementById("core-master-switch");
        coreSwitch.checked = coreOn;
        coreSwitch.disabled = false;
        document.getElementById("core-switch-label").textContent = coreOn ? "Enabled" : "Disabled";
        document.getElementById("core-off-banner").classList.toggle("hidden", coreOn);
        document.getElementById("nav-dot-core").className = "status-dot " + (!coreOn ? "" : (core.setupComplete ? "on" : "warn"));
      }

      const featuresGroup = document.getElementById("nav-features-group");
      if (featuresGroup) {
        featuresGroup.classList.toggle("hidden", !coreOn);
      }
      if (!coreOn && FEATURE_TABS.includes(state.activeTab)) {
        switchTab("core");
      }

      const applyFeatureSwitch = (id, dotClassFn) => {
        const feat = getFeature(id);
        if (!feat) return;
        const sw = document.getElementById(id + "-master-switch");
        const label = document.getElementById(id + "-switch-label");
        const envBanner = document.getElementById(id + "-env-disabled");
        const navDot = document.getElementById("nav-dot-" + id);
        const envDisabled = Boolean(feat.envDisabled);
        const effectiveOn = Boolean(coreOn && feat.enabled);

        if (sw) {
          sw.checked = effectiveOn;
          sw.disabled = !coreOn || envDisabled;
        }
        if (label) {
          label.textContent = !coreOn
            ? (feat.flagEnabled ? "Paused (Core off)" : "Disabled")
            : (effectiveOn ? "Enabled" : "Disabled");
        }
        if (envBanner) {
          envBanner.classList.toggle("hidden", !envDisabled);
        }
        if (navDot) {
          navDot.className = "status-dot " + dotClassFn(feat, effectiveOn);
        }
      };

      applyFeatureSwitch("mentions", (feat, on) => (!on ? "" : (feat.eventSub?.active ? "on" : "warn")));
      applyFeatureSwitch("emotes", (_feat, on) => {
        if (!on) return "";
        const u = state.emoteUsage;
        return (!u.botConnected || !u.scopeGranted || !u.checked) ? "warn" : "on";
      });
      applyFeatureSwitch("reminders", (_feat, on) => (on ? "on" : ""));
      applyFeatureSwitch("redemptions", (_feat, on) => (on ? "on" : ""));
      applyFeatureSwitch("follows", (_feat, on) => (on ? "on" : ""));

      renderDeveloper();
    }
${ADMIN_MODAL_SCRIPT}
${ADMIN_ACCOUNTS_SCRIPT}
${ADMIN_MENTIONS_SCRIPT}
${ADMIN_EMOTES_SCRIPT}
${ADMIN_INSTRUCTIONS_SCRIPT}
${ADMIN_REDEMPTIONS_SCRIPT}
${ADMIN_FOLLOWS_SCRIPT}
${ADMIN_REMINDERS_SCRIPT}
${ADMIN_DEVELOPER_SCRIPT}

    async function loadConfig() {
      const globalErr = document.getElementById("global-error");
      globalErr.classList.add("hidden");
      try {
        const data = await apiRequest("/admin/api/config", "GET");
        if (!data) return;
        state.config = data;

        state.limits.maxInstructions = data.instructions.maxLength || 12000;
        state.limits.adapterOverhead = data.instructions.adapterContextOverhead || 0;
        state.limits.maxEmoteMeaning = data.emotes.maxMeaningLength || 500;
        state.limits.maxPromptLength = data.redemptions.maxPromptLength || 1000;
        state.limits.maxWeightedPrompts = data.redemptions.maxWeightedPrompts || 20;
        state.limits.allowedLanguages = data.redemptions.allowedLanguages || ["auto", "Thai", "Japanese", "English"];

        state.emoteImages = data.emotes.images || {};
        state.channelEmotes = Array.isArray(data.emotes.channelEmotes) ? data.emotes.channelEmotes : [];
        const usage = data.emotes.usage || {};
        state.emoteUsage = {
          enabled: usage.enabled !== false,
          envDisabled: Boolean(usage.envDisabled),
          botConnected: Boolean(usage.botConnected),
          scopeGranted: Boolean(usage.scopeGranted),
          authorizePath: usage.authorizePath || "/oauth/start?feature=emotes&return_to=%2Fadmin%23emotes",
          checked: Boolean(usage.catalogChecked),
          usable: Array.isArray(usage.usable) ? usage.usable : [],
          notUsable: Array.isArray(usage.notUsable) ? usage.notUsable : [],
          lockedFollower: Array.isArray(usage.lockedFollower) ? usage.lockedFollower : [],
          catalogUsable: Array.isArray(usage.catalogUsable) ? usage.catalogUsable : [],
          catalogRestricted: Array.isArray(usage.catalogRestricted) ? usage.catalogRestricted : [],
          catalogLockedFollower: Array.isArray(usage.catalogLockedFollower) ? usage.catalogLockedFollower : []
        };

        const diag = data.developer && data.developer.diagnosticReply ? data.developer.diagnosticReply : {};
        state.developer = {
          diagnosticReply: {
            enabled: Boolean(diag.enabled),
            effectiveEnabled: Boolean(diag.effectiveEnabled)
          }
        };

        renderFeatureSwitches();
        renderCoreAccounts();
        renderMentions();

        const instErr = document.getElementById("instructions-kv-error");
        if (data.instructions.error) {
          instErr.classList.remove("hidden");
          instErr.textContent = data.instructions.error;
        } else {
          instErr.classList.add("hidden");
        }
        document.getElementById("instructions-textarea").value = data.instructions.text || "";
        updateInstructionsCounter();

        const emotesErr = document.getElementById("emotes-kv-error");
        const emotesRepair = document.getElementById("emotes-raw-repair");
        if (data.emotes.error) {
          emotesErr.classList.remove("hidden");
          emotesErr.textContent = "Existing KV JSON could not be parsed: " + data.emotes.error;
          emotesRepair.classList.remove("hidden");
          document.getElementById("emotes-raw-text").value = data.emotes.raw || "";
        } else {
          emotesErr.classList.add("hidden");
          emotesRepair.classList.add("hidden");
        }
        renderEmoteUsage();
        state.draft.emotes = buildEmoteDraft(data.emotes.entries, state.channelEmotes);
        renderEmotes();

        state.channelRewards = Array.isArray(data.redemptions.channelRewards) ? data.redemptions.channelRewards : [];
        state.channelRewardsMeta = {
          status: data.redemptions.channelRewardsStatus || "unconfigured",
          checked: Boolean(data.redemptions.channelRewardsChecked),
          tokenStored: Boolean(data.redemptions.broadcasterTokenStored),
          error: data.redemptions.channelRewardsError || null,
          authorizePath: data.redemptions.authorizePath || "/oauth/broadcaster/start?feature=redemptions&return_to=%2Fadmin%3Foauth%3Dok%26feature%3Dredemptions%23redemptions"
        };
        const redErr = document.getElementById("redemptions-kv-error");
        const redRepair = document.getElementById("redemptions-raw-repair");
        if (data.redemptions.error) {
          redErr.classList.remove("hidden");
          redErr.textContent = "Existing KV JSON could not be parsed: " + data.redemptions.error;
          redRepair.classList.remove("hidden");
          document.getElementById("redemptions-raw-text").value = data.redemptions.raw || "";
        } else {
          redErr.classList.add("hidden");
          redRepair.classList.add("hidden");
        }
        state.draft.redemptions = buildRedemptionDraft(data.redemptions.rules, state.channelRewards);
        renderRedemptionsChannelStatus();
        renderRedemptions();

        if (data.follows) {
          state.limits.maxFollowPromptLength = data.follows.maxPromptLength || 1000;
          state.limits.maxFollowPrompts = data.follows.maxPrompts || 20;
          const folErr = document.getElementById("follows-kv-error");
          const folRepair = document.getElementById("follows-raw-repair");
          if (data.follows.error) {
            folErr.classList.remove("hidden");
            folErr.textContent = "Existing KV JSON could not be parsed: " + data.follows.error;
            folRepair.classList.remove("hidden");
            document.getElementById("follows-raw-text").value = data.follows.raw || "";
          } else {
            folErr.classList.add("hidden");
            folRepair.classList.add("hidden");
          }
          state.draft.follows = followsConfigToDraft(data.follows.config, data.follows.defaultPrompt);
          renderFollows();
        }

        if (data.reminders) {
          state.limits.minReminderInterval = data.reminders.minIntervalMinutes || 5;
          state.limits.maxReminderInterval = data.reminders.maxIntervalMinutes || 240;
          state.limits.maxReminderInstructions = data.reminders.maxInstructionsLength || 2000;
          state.limits.allowedReminderLanguages = data.reminders.allowedLanguages || ["English", "Thai", "Japanese"];
          const remErr = document.getElementById("reminders-kv-error");
          const remRepair = document.getElementById("reminders-raw-repair");
          if (data.reminders.error) {
            remErr.classList.remove("hidden");
            remErr.textContent = data.reminders.raw
              ? ("Existing KV JSON could not be parsed: " + data.reminders.error)
              : data.reminders.error;
            if (data.reminders.raw) {
              remRepair.classList.remove("hidden");
              document.getElementById("reminders-raw-text").value = data.reminders.raw;
            } else {
              remRepair.classList.add("hidden");
            }
          } else {
            remErr.classList.add("hidden");
            remRepair.classList.add("hidden");
          }
          state.draft.reminders = remindersConfigToDraft(data.reminders.config, data.reminders.defaultConfig);
          renderReminders();
        }
      } catch (err) {
        globalErr.classList.remove("hidden");
        globalErr.textContent = err.message || "Failed to load configuration.";
      }
    }

    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.getAttribute("data-tab")));
    });
    document.querySelectorAll("[data-goto-core]").forEach((btn) => {
      btn.addEventListener("click", () => switchTab("core"));
    });

    bindModalEvents();
    bindAccountEvents();
    bindMentionsEvents();
    bindEmotesEvents();
    bindInstructionsEvents();
    bindRedemptionsEvents();
    bindFollowsEvents();
    bindRemindersEvents();
    bindDeveloperEvents();

    const initialHash = window.location.hash.replace(/^#/, "");
    const params = new URLSearchParams(window.location.search);
    const oauthReturnedFeature = params.get("oauth") === "ok" ? params.get("feature") : null;
    switchTab(initialHash || oauthReturnedFeature || "core");

    loadConfig().then(async () => {
      if (oauthReturnedFeature) {
        history.replaceState(null, "", window.location.pathname + "#" + state.activeTab);
        const feat = getFeature(oauthReturnedFeature);
        if (feat && feat.eventSub && !feat.eventSub.active) {
          await toggleFeature(oauthReturnedFeature, true, false);
        }
      }
    });
  </script>
</body>
</html>`;
}
