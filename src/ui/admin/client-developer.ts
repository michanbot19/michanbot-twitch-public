/**
 * Browser client module for the /admin Developer tab:
 * - Debug: Diagnostic Reply ON/OFF toggle (posts why a reply failed in Twitch chat)
 * - Experimental: Empty state placeholder for upcoming features
 */
export const ADMIN_DEVELOPER_SCRIPT = `
    function renderDeveloper() {
      const core = getFeature("core");
      const coreOn = Boolean(!core || core.enabled);
      const diag = state.developer.diagnosticReply || { enabled: false, effectiveEnabled: false };
      const enabled = Boolean(diag.enabled);
      diag.effectiveEnabled = Boolean(coreOn && enabled);

      const sw = document.getElementById("diagnostic-reply-switch");
      if (sw) {
        sw.checked = enabled;
      }

      const label = document.getElementById("diagnostic-reply-label");
      if (label) {
        label.textContent = enabled ? (coreOn ? "Enabled" : "Enabled (Core off)") : "Disabled";
      }

      const coreNote = document.getElementById("developer-core-off-note");
      if (coreNote) {
        coreNote.classList.toggle("hidden", coreOn || !enabled);
      }

      const navDot = document.getElementById("nav-dot-developer");
      if (navDot) {
        navDot.className = "status-dot " + (enabled ? (coreOn ? "on" : "warn") : "");
      }
    }

    async function saveDiagnosticReply(enabled) {
      const sw = document.getElementById("diagnostic-reply-switch");
      if (sw) sw.disabled = true;
      setStatus("developer-status", "Saving...", "info");

      try {
        const res = await apiRequest("/admin/api/developer/diagnostic-reply", "PUT", { enabled: Boolean(enabled) });
        if (!res) return;
        const nextEnabled = Boolean(res.enabled);
        const core = getFeature("core");
        const coreOn = Boolean(!core || core.enabled);
        state.developer.diagnosticReply = {
          enabled: nextEnabled,
          effectiveEnabled: Boolean(coreOn && nextEnabled)
        };
        renderDeveloper();
        setStatus(
          "developer-status",
          nextEnabled
            ? "Diagnostic Reply enabled. Failed replies will report why they failed in Twitch chat."
            : "Diagnostic Reply disabled.",
          "ok"
        );
      } catch (err) {
        renderDeveloper();
        setStatus("developer-status", err.message || "Failed to update Diagnostic Reply.", "err");
      } finally {
        if (sw) sw.disabled = false;
      }
    }

    function bindDeveloperEvents() {
      const sw = document.getElementById("diagnostic-reply-switch");
      if (sw) {
        sw.addEventListener("change", (e) => {
          saveDiagnosticReply(Boolean(e.target.checked));
        });
      }
    }
`;
