/**
 * Simplified browser client module for Platform Instructions inside the Core tab.
 */
export const ADMIN_INSTRUCTIONS_SCRIPT = `
    function updateInstructionsCounter() {
      const textarea = document.getElementById("instructions-textarea");
      const total = textarea.value.trim().length + state.limits.adapterOverhead;
      const max = state.limits.maxInstructions;
      const pill = document.getElementById("instructions-count-pill");
      pill.textContent = total.toLocaleString() + " / " + max.toLocaleString();
      pill.className = "pill " + (total > max ? "pill-err" : total >= max * 0.85 ? "pill-warn" : "");
    }

    async function saveInstructions() {
      const btn = document.getElementById("save-instructions-btn");
      btn.disabled = true;
      setStatus("instructions-status", "Saving...", "info");
      try {
        const text = document.getElementById("instructions-textarea").value;
        const res = await apiRequest("/admin/api/instructions", "PUT", { instructions: text });
        if (!res) return;
        document.getElementById("instructions-textarea").value = text.trim();
        updateInstructionsCounter();
        setStatus("instructions-status", "Saved.", "ok");
      } catch (err) {
        setStatus("instructions-status", err.message, "err");
      } finally {
        btn.disabled = false;
      }
    }

    function bindInstructionsEvents() {
      document.getElementById("instructions-textarea").addEventListener("input", updateInstructionsCounter);
      document.getElementById("save-instructions-btn").addEventListener("click", saveInstructions);
    }
`;
