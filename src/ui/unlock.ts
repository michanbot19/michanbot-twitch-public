import { UI_BASE_STYLES } from "./styles.ts";

export interface UnlockPageOptions {
  readonly title: string;
  readonly heading: string;
  readonly descriptionHtml: string;
  readonly secondaryHtml?: string;
  readonly tokenLabelHtml: string;
  readonly tokenPlaceholder: string;
  readonly buttonText: string;
  readonly unlockEndpoint: string;
  readonly csrfHeaderValue: string;
  readonly invalidFallbackMessage: string;
  readonly networkErrorMessage: string;
  readonly autocomplete?: "off" | "current-password";
}

/**
 * Shared passphrase unlock screen used by both /setup and /admin.
 * All option strings are trusted developer-owned constants (never user input).
 */
export function renderUnlockPage(options: UnlockPageOptions): string {
  const secondaryBlock = options.secondaryHtml
    ? `\n      <p class="muted">${options.secondaryHtml}</p>`
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${options.title}</title>
  <style>${UI_BASE_STYLES}</style>
</head>
<body>
  <div class="wrap-narrow">
    <div class="card">
      <div class="brand-row" style="margin-bottom:8px;">
        <span class="brand-dot"></span>
        <h1>${options.heading}</h1>
      </div>
      <p>${options.descriptionHtml}</p>${secondaryBlock}
      <form id="unlock-form" style="margin-top:14px;">
        <label for="token">${options.tokenLabelHtml}</label>
        <input id="token" name="token" type="password" autocomplete="${options.autocomplete || "off"}" required placeholder="${options.tokenPlaceholder}" />
        <div class="btn-row" style="margin-top:14px;">
          <button type="submit" id="unlock-btn">${options.buttonText}</button>
        </div>
        <div class="status-msg" id="unlock-msg" style="margin-top:10px;"></div>
      </form>
    </div>
  </div>
  <script>
    const form = document.getElementById("unlock-form");
    const msg = document.getElementById("unlock-msg");
    const btn = document.getElementById("unlock-btn");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      btn.disabled = true;
      msg.className = "status-msg status-info";
      msg.textContent = "Verifying...";
      try {
        const res = await fetch(${JSON.stringify(options.unlockEndpoint)}, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Requested-With": ${JSON.stringify(options.csrfHeaderValue)} },
          body: JSON.stringify({ token: document.getElementById("token").value })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          msg.className = "status-msg status-err";
          msg.textContent = data.error || ${JSON.stringify(options.invalidFallbackMessage)};
          btn.disabled = false;
          return;
        }
        window.location.reload();
      } catch {
        msg.className = "status-msg status-err";
        msg.textContent = ${JSON.stringify(options.networkErrorMessage)};
        btn.disabled = false;
      }
    });
  </script>
</body>
</html>`;
}
