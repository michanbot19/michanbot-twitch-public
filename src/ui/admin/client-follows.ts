/**
 * Follower Greeting editor. Reuses the Point Redemption prompt helpers
 * (weightsToPercentages, computeRemainingPct, formatPctLabel,
 * summarizeRulePrompts) so both features share one prompt-list UI:
 * one prompt by default, "+ Add Prompt" for N weighted variants with an
 * automatic "Remaining" percentage on the last prompt.
 */
export const ADMIN_FOLLOWS_SCRIPT = `
    function followsConfigToDraft(config, defaultPrompt) {
      if (!config) {
        return { prompts: [{ prompt: defaultPrompt || "", pct: 100 }], isDefault: true };
      }
      const prompts = Array.isArray(config.prompts) && config.prompts.length > 0
        ? weightsToPercentages(config.prompts)
        : [{ prompt: config.prompt || "", pct: 100 }];
      return { prompts, isDefault: false };
    }

    function followsDraftToConfig(draft) {
      const prompts = draft.prompts;
      if (!Array.isArray(prompts) || prompts.length === 0) {
        throw new Error("Add at least 1 greeting prompt.");
      }
      const max = state.limits.maxFollowPromptLength;
      if (prompts.length === 1) {
        const text = String(prompts[0].prompt || "").replace(/\\s+/g, " ").trim();
        if (!text || text.length > max) {
          throw new Error("Greeting prompt must be 1-" + max + " chars.");
        }
        return { prompt: text };
      }
      const remaining = computeRemainingPct(prompts);
      if (!Number.isFinite(remaining) || remaining <= 0) {
        throw new Error("Percentages must leave > 0% remaining for the last prompt.");
      }
      return {
        prompts: prompts.map((v, idx) => {
          const text = String(v.prompt || "").replace(/\\s+/g, " ").trim();
          if (!text || text.length > max) {
            throw new Error("Greeting prompt #" + (idx + 1) + " must be 1-" + max + " chars.");
          }
          const pct = idx === prompts.length - 1 ? remaining : Number(v.pct);
          if (!Number.isFinite(pct) || pct <= 0 || pct >= 100) {
            throw new Error("Greeting prompt #" + (idx + 1) + " percentage must be between 1% and 99%.");
          }
          return { weight: Number((pct / 100).toFixed(4)), prompt: text };
        })
      };
    }

    function renderFollows() {
      const container = document.getElementById("follows-prompts");
      container.textContent = "";
      const draft = state.draft.follows;
      const prompts = draft.prompts;
      const isMulti = prompts.length > 1;

      document.getElementById("follows-default-note").classList.toggle("hidden", !draft.isDefault);
      document.getElementById("follows-summary").textContent = summarizeRulePrompts(prompts);

      let remainingBox = null;
      let remainingValEl = null;
      const refreshRemaining = () => {
        document.getElementById("follows-summary").textContent = summarizeRulePrompts(prompts);
        if (!remainingBox || !remainingValEl) return;
        const rem = computeRemainingPct(prompts);
        const valid = Number.isFinite(rem) && rem > 0;
        remainingBox.classList.toggle("invalid", !valid);
        remainingValEl.textContent = valid ? formatPctLabel(rem) : "Invalid";
      };

      prompts.forEach((variant, vIdx) => {
        const isLast = vIdx === prompts.length - 1;
        const pRow = document.createElement("div");
        pRow.className = "prompt-row" + (isMulti ? " weighted" : "");

        if (isMulti) {
          if (isLast) {
            remainingBox = document.createElement("div");
            remainingBox.className = "remaining-box";
            const lbl = document.createElement("span");
            lbl.textContent = "Remaining";
            remainingValEl = document.createElement("strong");
            remainingBox.append(lbl, remainingValEl);
            pRow.appendChild(remainingBox);
          } else {
            const pctWrap = document.createElement("div");
            pctWrap.className = "pct-input-wrap";
            const pctInput = document.createElement("input");
            pctInput.type = "number";
            pctInput.min = "1";
            pctInput.max = "99";
            pctInput.step = "1";
            pctInput.value = String(variant.pct);
            pctInput.setAttribute("aria-label", "Prompt percentage");
            const suffix = document.createElement("span");
            suffix.className = "pct-suffix";
            suffix.textContent = "%";
            pctInput.addEventListener("input", () => {
              const val = Number(pctInput.value);
              variant.pct = val;
              pctWrap.classList.toggle("invalid", !Number.isFinite(val) || val <= 0 || val >= 100);
              refreshRemaining();
            });
            pctWrap.append(pctInput, suffix);
            pRow.appendChild(pctWrap);
          }
        }

        const area = document.createElement("textarea");
        area.style.minHeight = "64px";
        area.placeholder = isMulti
          ? ("Greeting #" + (vIdx + 1) + " directive...")
          : "How should the bot greet a new follower?";
        area.value = variant.prompt || "";
        area.addEventListener("input", () => {
          variant.prompt = area.value;
          if (draft.isDefault) {
            draft.isDefault = false;
            document.getElementById("follows-default-note").classList.add("hidden");
          }
        });

        const rmBtn = document.createElement("button");
        rmBtn.type = "button";
        rmBtn.className = "danger-ghost small";
        rmBtn.textContent = "×";
        rmBtn.title = "Remove prompt";
        rmBtn.disabled = prompts.length <= 1;
        rmBtn.addEventListener("click", () => {
          prompts.splice(vIdx, 1);
          if (prompts.length === 1) {
            prompts[0].pct = 100;
          }
          renderFollows();
        });

        pRow.append(area, rmBtn);
        container.appendChild(pRow);
      });

      refreshRemaining();
      document.getElementById("add-follow-prompt-btn").disabled = prompts.length >= state.limits.maxFollowPrompts;
    }

    function addFollowPrompt() {
      const prompts = state.draft.follows.prompts;
      if (prompts.length === 1) {
        prompts[0].pct = 50;
        prompts.push({ prompt: "", pct: 50 });
      } else {
        const rem = computeRemainingPct(prompts);
        const split = Number.isFinite(rem) && rem >= 2 ? Math.floor(rem / 2) : 10;
        prompts[prompts.length - 1].pct = split;
        prompts.push({ prompt: "", pct: Math.max(1, rem - split) });
      }
      renderFollows();
    }

    async function saveFollows() {
      const btn = document.getElementById("save-follows-btn");
      btn.disabled = true;
      setStatus("follows-status", "Saving...", "info");
      try {
        const payload = followsDraftToConfig(state.draft.follows);
        const res = await apiRequest("/admin/api/follows", "PUT", { config: payload });
        if (!res) return;
        state.draft.follows = followsConfigToDraft(res.config, state.config?.follows?.defaultPrompt);
        document.getElementById("follows-kv-error").classList.add("hidden");
        document.getElementById("follows-raw-repair").classList.add("hidden");
        renderFollows();
        setStatus("follows-status", "Saved greeting.", "ok");
      } catch (err) {
        setStatus("follows-status", err.message, "err");
      } finally {
        btn.disabled = false;
      }
    }

    function bindFollowsEvents() {
      document.getElementById("add-follow-prompt-btn").addEventListener("click", addFollowPrompt);
      document.getElementById("save-follows-btn").addEventListener("click", saveFollows);
      document.getElementById("follows-permissions-btn").addEventListener("click", () => {
        openFeatureModal("follows");
      });
      document.getElementById("follows-master-switch").addEventListener("change", async (e) => {
        const switchEl = e.target;
        const desired = switchEl.checked;
        switchEl.disabled = true;
        try {
          await toggleFeature("follows", desired, false);
        } finally {
          renderFeatureSwitches();
        }
      });
      document.getElementById("follows-raw-apply").addEventListener("click", () => {
        try {
          const parsed = JSON.parse(document.getElementById("follows-raw-text").value);
          const normalized = typeof parsed === "string" ? { prompt: parsed } : parsed;
          if (!normalized || typeof normalized !== "object" || Array.isArray(normalized)) {
            throw new Error("JSON must be an object.");
          }
          state.draft.follows = followsConfigToDraft(normalized, state.config?.follows?.defaultPrompt);
          renderFollows();
          setStatus("follows-status", "Loaded repaired JSON — click Save Greeting.", "ok");
        } catch (err) {
          setStatus("follows-status", err.message, "err");
        }
      });
    }
`;
