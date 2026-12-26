/**
 * Expandable, unified Point Redemption editor:
 * - Automatically lists custom Channel Points rewards from the streamer's Twitch channel
 *   grouped into Active Channel Rewards, Disabled on Twitch, and Custom / Other
 * - Matches existing saved rules by exact Twitch Reward ID first, then case-insensitive title,
 *   and keys channel rewards by stable Reward ID on save (omitting unconfigured channel rewards)
 * - Single shared prompt list UI with percentage inputs and automatic "Remaining" on the last prompt
 * - Language & enabled flags hidden from the card UI while preserved in KV on save
 */
export const ADMIN_REDEMPTIONS_SCRIPT = `
    const CHANNEL_REWARD_PLACEHOLDER = "Add a prompt for this reward to let the bot reply when viewers redeem it.";
    const REWARD_HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

    const REWARD_GROUPS = [
      { key: "active", label: "Active Channel Rewards" },
      { key: "disabled", label: "Disabled on Twitch" },
      { key: "custom", label: "Custom / Other" }
    ];

    function weightsToPercentages(rawPrompts) {
      if (!Array.isArray(rawPrompts) || rawPrompts.length === 0) {
        return [{ prompt: "", pct: 100 }];
      }
      if (rawPrompts.length === 1) {
        const item = rawPrompts[0];
        return [{ prompt: typeof item === "string" ? item : (item.prompt || ""), pct: 100 }];
      }
      const items = rawPrompts.map((p) => ({
        prompt: typeof p === "string" ? p : (p.prompt || ""),
        weight: typeof p === "string" ? 1 : (Number(p.weight) > 0 ? Number(p.weight) : 1)
      }));
      const total = items.reduce((sum, item) => sum + item.weight, 0);
      let used = 0;
      return items.map((item, idx) => {
        if (idx === items.length - 1) {
          return { prompt: item.prompt, pct: Math.max(1, Number((100 - used).toFixed(1))) };
        }
        const pct = Math.max(1, Math.min(99, Math.round((item.weight / total) * 100)));
        used += pct;
        return { prompt: item.prompt, pct };
      });
    }

    function computeRemainingPct(prompts) {
      if (!Array.isArray(prompts) || prompts.length <= 1) return 100;
      let used = 0;
      for (let i = 0; i < prompts.length - 1; i++) {
        const n = Number(prompts[i].pct);
        if (!Number.isFinite(n) || n <= 0) return NaN;
        used += n;
      }
      return Number((100 - used).toFixed(1));
    }

    function formatPctLabel(value) {
      if (!Number.isFinite(value)) return "—";
      return (Number.isInteger(value) ? String(value) : value.toFixed(1)) + "%";
    }

    function hasConfiguredPrompts(rule) {
      return Array.isArray(rule && rule.prompts) &&
        rule.prompts.some((p) => String((p && p.prompt) || "").trim().length > 0);
    }

    function summarizeRulePrompts(prompts) {
      if (!Array.isArray(prompts) || prompts.length <= 1) {
        return "1 prompt";
      }
      const rem = computeRemainingPct(prompts);
      const parts = prompts.map((p, idx) =>
        idx === prompts.length - 1 ? formatPctLabel(rem) : formatPctLabel(Number(p.pct))
      );
      return prompts.length + " prompts · " + parts.join(" / ");
    }

    function summarizeRedemptionReplies(prompts) {
      if (!Array.isArray(prompts) || !prompts.some((p) => String((p && p.prompt) || "").trim().length > 0)) {
        return "No reply";
      }
      if (prompts.length <= 1) {
        return "1 reply";
      }
      const rem = computeRemainingPct(prompts);
      const parts = prompts.map((p, idx) =>
        idx === prompts.length - 1 ? formatPctLabel(rem) : formatPctLabel(Number(p.pct))
      );
      return prompts.length + " replies · " + parts.join(" / ");
    }

    function getRewardGroupKey(rule) {
      if (!rule || !rule.isChannel) return "custom";
      return rule.isEnabled !== false ? "active" : "disabled";
    }

    // Configured rewards first, then cost ascending (channel rewards), then A→Z by title/key.
    // Only applied on load/save so cards don't jump while you edit.
    function sortRedemptionDraft(list) {
      const rank = (item) => (hasConfiguredPrompts(item) ? 0 : 1);
      return list.slice().sort((a, b) => {
        const byRank = rank(a) - rank(b);
        if (byRank !== 0) return byRank;
        if (a.isChannel && b.isChannel) {
          const costA = Number.isFinite(Number(a.cost)) ? Number(a.cost) : 0;
          const costB = Number.isFinite(Number(b.cost)) ? Number(b.cost) : 0;
          if (costA !== costB) return costA - costB;
        }
        const labelA = String((a.isChannel ? a.title : a.key) || "");
        const labelB = String((b.isChannel ? b.title : b.key) || "");
        return labelA.localeCompare(labelB, undefined, { sensitivity: "base" });
      });
    }

    function groupRedemptionDraft(list) {
      const buckets = new Map();
      REWARD_GROUPS.forEach((g) => buckets.set(g.key, []));
      (Array.isArray(list) ? list : []).forEach((item, index) => {
        const key = getRewardGroupKey(item);
        const bucket = buckets.get(key) || buckets.get("custom");
        bucket.push({ item, index });
      });
      return REWARD_GROUPS
        .map((g) => ({ key: g.key, label: g.label, entries: buckets.get(g.key) || [] }))
        .filter((g) => g.entries.length > 0);
    }

    function savedRuleToPrompts(rule) {
      const hasVariants = rule && Array.isArray(rule.prompts) && rule.prompts.length > 0;
      return hasVariants
        ? weightsToPercentages(rule.prompts)
        : [{ prompt: (rule && rule.prompt) || "", pct: 100 }];
    }

    function rulesObjectToArray(obj) {
      return Object.entries(obj || {}).map(([key, rule]) => ({
        key,
        isChannel: false,
        title: "",
        cost: 0,
        imageUrl: null,
        backgroundColor: null,
        isEnabled: true,
        isPaused: false,
        language: (rule && rule.language) || "auto",
        enabled: !rule || rule.enabled !== false,
        prompts: savedRuleToPrompts(rule),
        expanded: false
      }));
    }

    function buildRedemptionDraft(savedObj, channelRewards) {
      const saved = savedObj && typeof savedObj === "object" ? savedObj : {};
      const savedEntries = Object.entries(saved);
      const channelList = Array.isArray(channelRewards) ? channelRewards : [];
      const matchedSavedKeys = new Set();
      const seenRewardIds = new Set();

      // First pass: claim exact Reward ID matches so title matching never steals an ID-keyed rule.
      const uniqueChannel = [];
      for (const ch of channelList) {
        const id = String((ch && ch.id) || "").trim();
        const title = String((ch && ch.title) || "").trim();
        if (!id || !title || seenRewardIds.has(id)) continue;
        seenRewardIds.add(id);
        uniqueChannel.push(ch);
        if (Object.prototype.hasOwnProperty.call(saved, id)) {
          matchedSavedKeys.add(id);
        }
      }

      const rows = [];
      for (const ch of uniqueChannel) {
        const id = String(ch.id).trim();
        const title = String(ch.title).trim();
        let matchedRule = null;

        if (Object.prototype.hasOwnProperty.call(saved, id)) {
          matchedRule = saved[id];
        } else {
          const normalizedTitle = title.toLowerCase();
          for (const [savedKey, savedRule] of savedEntries) {
            if (matchedSavedKeys.has(savedKey)) continue;
            if (savedKey.trim().toLowerCase() === normalizedTitle) {
              matchedSavedKeys.add(savedKey);
              matchedRule = savedRule;
              break;
            }
          }
        }

        rows.push({
          key: id,
          isChannel: true,
          title,
          cost: Number.isFinite(Number(ch.cost)) ? Math.max(0, Math.floor(Number(ch.cost))) : 0,
          imageUrl: typeof ch.imageUrl === "string" && ch.imageUrl ? ch.imageUrl : null,
          backgroundColor: typeof ch.backgroundColor === "string" && REWARD_HEX_COLOR_RE.test(ch.backgroundColor)
            ? ch.backgroundColor
            : null,
          isEnabled: ch.isEnabled !== false,
          isPaused: Boolean(ch.isPaused),
          language: (matchedRule && matchedRule.language) || "auto",
          enabled: !matchedRule || matchedRule.enabled !== false,
          prompts: matchedRule ? savedRuleToPrompts(matchedRule) : [{ prompt: "", pct: 100 }],
          expanded: false
        });
      }

      for (const [savedKey, savedRule] of savedEntries) {
        if (matchedSavedKeys.has(savedKey)) continue;
        rows.push({
          key: savedKey,
          isChannel: false,
          title: "",
          cost: 0,
          imageUrl: null,
          backgroundColor: null,
          isEnabled: true,
          isPaused: false,
          language: (savedRule && savedRule.language) || "auto",
          enabled: !savedRule || savedRule.enabled !== false,
          prompts: savedRuleToPrompts(savedRule),
          expanded: false
        });
      }

      return sortRedemptionDraft(rows);
    }

    function rulesArrayToObject(list) {
      const out = {};
      for (const rule of list) {
        const key = String(rule.key || "").trim();
        const displayName = String((rule.isChannel ? rule.title : key) || key || "Untitled");
        if (rule.isChannel && !hasConfiguredPrompts(rule)) {
          continue;
        }
        if (!key) throw new Error("Every reward needs a title or UUID.");
        if (Object.prototype.hasOwnProperty.call(out, key)) throw new Error("Duplicate reward \\"" + displayName + "\\".");
        const language = rule.language || "auto";
        const enabled = rule.enabled !== false;

        if (!Array.isArray(rule.prompts) || rule.prompts.length === 0) {
          throw new Error("Reward \\"" + displayName + "\\" needs at least 1 prompt.");
        }

        if (rule.prompts.length === 1) {
          const text = String(rule.prompts[0].prompt || "").replace(/\\s+/g, " ").trim();
          if (!text || text.length > state.limits.maxPromptLength) {
            throw new Error("Reward \\"" + displayName + "\\" prompt must be 1-" + state.limits.maxPromptLength + " chars.");
          }
          out[key] = { prompt: text, language, enabled };
        } else {
          const remaining = computeRemainingPct(rule.prompts);
          if (!Number.isFinite(remaining) || remaining <= 0) {
            throw new Error("Reward \\"" + displayName + "\\" percentages must leave > 0% remaining for the last prompt.");
          }
          const variants = rule.prompts.map((v, idx) => {
            const text = String(v.prompt || "").replace(/\\s+/g, " ").trim();
            if (!text || text.length > state.limits.maxPromptLength) {
              throw new Error("Reward \\"" + displayName + "\\" prompt #" + (idx + 1) + " must be 1-" + state.limits.maxPromptLength + " chars.");
            }
            const pct = idx === rule.prompts.length - 1 ? remaining : Number(v.pct);
            if (!Number.isFinite(pct) || pct <= 0 || pct >= 100) {
              throw new Error("Reward \\"" + displayName + "\\" prompt #" + (idx + 1) + " percentage must be between 1% and 99%.");
            }
            return { weight: Number((pct / 100).toFixed(4)), prompt: text };
          });
          out[key] = { prompts: variants, language, enabled };
        }
      }
      return out;
    }

    function updateRedemptionsCountPill() {
      const pill = document.getElementById("redemptions-count-pill");
      if (!pill) return;
      const totalCount = state.draft.redemptions.length;
      const configuredCount = state.draft.redemptions.filter((item) => hasConfiguredPrompts(item)).length;
      if (Array.isArray(state.channelRewards) && state.channelRewards.length > 0) {
        pill.textContent = configuredCount + " / " + totalCount + " configured";
      } else {
        pill.textContent = totalCount + " " + (totalCount === 1 ? "reward" : "rewards");
      }
    }

    function renderRedemptionsChannelStatus() {
      const meta = state.channelRewardsMeta || {};
      const summaryEl = document.getElementById("redemptions-channel-summary");
      const authBox = document.getElementById("redemptions-auth-box");
      const authText = document.getElementById("redemptions-auth-text");
      const authLink = document.getElementById("redemptions-auth-link");
      const broadcasterLogin = state.config?.accounts?.broadcaster?.login;
      const broadcasterName = broadcasterLogin ? ("@" + broadcasterLogin) : "your_channel";

      if (authLink && meta.authorizePath) {
        authLink.href = meta.authorizePath;
      }

      const needsAuth = meta.status === "needs_auth";
      if (authBox) {
        authBox.classList.toggle("hidden", !needsAuth);
      }
      if (authText && needsAuth) {
        authText.textContent = "";
        if (meta.error) {
          authText.textContent = meta.error;
        } else {
          authText.append("Authorize your Streamer Account (");
          const bCode = document.createElement("code");
          bCode.id = "redemptions-auth-broadcaster";
          bCode.textContent = broadcasterName;
          authText.append(bCode, ") with ");
          const sCode = document.createElement("code");
          sCode.textContent = "channel:read:redemptions";
          authText.append(sCode, " so MiChanBot can read your channel's custom Channel Points rewards automatically.");
        }
      }

      if (!summaryEl) return;
      const chCount = Array.isArray(state.channelRewards) ? state.channelRewards.length : 0;
      const configuredChannelCount = state.draft.redemptions.filter((item) => item.isChannel && hasConfiguredPrompts(item)).length;
      const configuredCustomCount = state.draft.redemptions.filter((item) => !item.isChannel && hasConfiguredPrompts(item)).length;
      if (meta.status === "ok") {
        if (chCount === 0) {
          summaryEl.textContent = "No custom Channel Points rewards found on Twitch for " + broadcasterName + ". Create rewards in your Twitch Creator Dashboard or click + Add Custom Reward.";
        } else {
          summaryEl.textContent = "Loaded " + chCount + " custom reward" + (chCount === 1 ? "" : "s")
            + " from " + broadcasterName + " · " + configuredChannelCount + " configured for bot replies"
            + (configuredCustomCount > 0 ? (" (+ " + configuredCustomCount + " custom).") : ".");
        }
      } else if (meta.status === "not_affiliate") {
        summaryEl.textContent = meta.error || "Channel Points are only available on Twitch Affiliate and Partner channels.";
      } else if (meta.status === "needs_auth") {
        summaryEl.textContent = "Authorize your Streamer Account below to list your channel's custom rewards from Twitch automatically.";
      } else if (meta.status === "error") {
        summaryEl.textContent = meta.error || "Couldn't load Channel Points rewards from Twitch right now. Existing saved rules below are still editable.";
      } else {
        summaryEl.textContent = "Configure your Streamer Account in Core to load your channel's custom Channel Points rewards automatically.";
      }
    }

    function createRewardThumb(rule) {
      const thumb = document.createElement("div");
      thumb.className = "reward-thumb";
      if (rule.backgroundColor && REWARD_HEX_COLOR_RE.test(rule.backgroundColor)) {
        thumb.style.backgroundColor = rule.backgroundColor;
        thumb.style.borderColor = rule.backgroundColor;
      }
      if (rule.imageUrl) {
        const img = document.createElement("img");
        img.src = rule.imageUrl;
        img.alt = rule.title || "";
        img.title = rule.title || "";
        img.loading = "lazy";
        thumb.appendChild(img);
      } else {
        const span = document.createElement("span");
        span.className = "reward-thumb-empty";
        span.textContent = "★";
        thumb.appendChild(span);
      }
      return thumb;
    }

    function renderRedemptionCard(rule, index) {
      const card = document.createElement("div");
      card.className = "rule-card";

      // Expandable header row
      const summary = document.createElement("div");
      summary.className = "rule-summary";

      const left = document.createElement("div");
      left.className = "rule-summary-left";

      const chevron = document.createElement("span");
      chevron.className = "rule-chevron";
      chevron.textContent = rule.expanded ? "▾" : "▸";
      left.appendChild(chevron);

      if (rule.isChannel) {
        left.appendChild(createRewardThumb(rule));
      }

      const titleText = document.createElement("span");
      const displayTitle = rule.isChannel
        ? String(rule.title || "").trim()
        : String(rule.key || "").trim();
      titleText.className = "rule-title-text" + (displayTitle ? "" : " unnamed");
      titleText.textContent = displayTitle || "Untitled reward";
      left.appendChild(titleText);

      if (rule.isChannel) {
        const costPill = document.createElement("span");
        costPill.className = "reward-cost-pill";
        const costNum = Number.isFinite(Number(rule.cost)) ? Number(rule.cost) : 0;
        costPill.textContent = costNum.toLocaleString() + " pts";
        left.appendChild(costPill);

        if (rule.isPaused) {
          const pausedBadge = document.createElement("span");
          pausedBadge.className = "reward-status-badge warn";
          pausedBadge.textContent = "Paused";
          left.appendChild(pausedBadge);
        }
      }

      const meta = document.createElement("span");
      const updateMetaDisplay = () => {
        const configured = hasConfiguredPrompts(rule);
        if (rule.isChannel && configured) {
          meta.className = "reward-status-badge ok";
        } else {
          meta.className = "rule-meta";
        }
        meta.textContent = summarizeRedemptionReplies(rule.prompts);
      };
      updateMetaDisplay();
      left.appendChild(meta);

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "danger-ghost small";
      delBtn.textContent = "×";
      if (rule.isChannel) {
        delBtn.title = "Clear prompts";
        delBtn.disabled = !hasConfiguredPrompts(rule);
        delBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          rule.prompts = [{ prompt: "", pct: 100 }];
          renderRedemptionsChannelStatus();
          renderRedemptions();
        });
      } else {
        delBtn.title = "Remove reward";
        delBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          state.draft.redemptions.splice(index, 1);
          renderRedemptionsChannelStatus();
          renderRedemptions();
        });
      }

      summary.addEventListener("click", () => {
        rule.expanded = !rule.expanded;
        renderRedemptions();
      });

      summary.append(left, delBtn);
      card.appendChild(summary);

      if (!rule.expanded) {
        return card;
      }

      // Expanded editor body
      const body = document.createElement("div");
      body.className = "rule-body";

      if (!rule.isChannel) {
        const keyInput = document.createElement("input");
        keyInput.type = "text";
        keyInput.setAttribute("data-redemption-index", String(index));
        keyInput.placeholder = "Reward title or UUID (e.g. hihi)";
        keyInput.value = rule.key || "";
        keyInput.style.marginBottom = "10px";
        keyInput.addEventListener("input", () => {
          state.draft.redemptions[index].key = keyInput.value;
          const nextTitle = keyInput.value.trim();
          titleText.textContent = nextTitle || "Untitled reward";
          titleText.className = "rule-title-text" + (nextTitle ? "" : " unnamed");
          keyInput.classList.toggle("invalid", !nextTitle);
        });
        body.appendChild(keyInput);
      }

      const isMulti = rule.prompts.length > 1;
      let remainingBox = null;
      let remainingValEl = null;

      const refreshRemaining = () => {
        updateMetaDisplay();
        if (rule.isChannel) {
          delBtn.disabled = !hasConfiguredPrompts(rule);
        }
        updateRedemptionsCountPill();
        renderRedemptionsChannelStatus();
        if (!remainingBox || !remainingValEl) return;
        const rem = computeRemainingPct(rule.prompts);
        const valid = Number.isFinite(rem) && rem > 0;
        remainingBox.classList.toggle("invalid", !valid);
        remainingValEl.textContent = valid ? formatPctLabel(rem) : "Invalid";
      };

      rule.prompts.forEach((variant, vIdx) => {
        const isLast = vIdx === rule.prompts.length - 1;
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
          ? ("Prompt #" + (vIdx + 1) + " directive...")
          : (rule.isChannel ? CHANNEL_REWARD_PLACEHOLDER : "How should the bot reply when redeemed?");
        area.value = variant.prompt || "";
        area.addEventListener("input", () => {
          variant.prompt = area.value;
          refreshRemaining();
        });

        const rmBtn = document.createElement("button");
        rmBtn.type = "button";
        rmBtn.className = "danger-ghost small";
        rmBtn.textContent = "×";
        rmBtn.title = "Remove prompt";
        rmBtn.disabled = rule.prompts.length <= 1;
        rmBtn.addEventListener("click", () => {
          rule.prompts.splice(vIdx, 1);
          if (rule.prompts.length === 1) {
            rule.prompts[0].pct = 100;
          }
          renderRedemptionsChannelStatus();
          renderRedemptions();
        });

        pRow.append(area, rmBtn);
        body.appendChild(pRow);
      });

      refreshRemaining();

      const addPromptBtn = document.createElement("button");
      addPromptBtn.type = "button";
      addPromptBtn.className = "secondary small";
      addPromptBtn.textContent = "+ Add Prompt";
      addPromptBtn.disabled = rule.prompts.length >= state.limits.maxWeightedPrompts;
      addPromptBtn.addEventListener("click", () => {
        if (rule.prompts.length === 1) {
          rule.prompts[0].pct = 50;
          rule.prompts.push({ prompt: "", pct: 50 });
        } else {
          const rem = computeRemainingPct(rule.prompts);
          const split = Number.isFinite(rem) && rem >= 2 ? Math.floor(rem / 2) : 10;
          rule.prompts[rule.prompts.length - 1].pct = split;
          rule.prompts.push({ prompt: "", pct: Math.max(1, rem - split) });
        }
        renderRedemptions();
      });
      body.appendChild(addPromptBtn);

      card.appendChild(body);
      return card;
    }

    function renderRedemptions() {
      const container = document.getElementById("redemptions-list");
      container.textContent = "";
      updateRedemptionsCountPill();

      if (state.draft.redemptions.length === 0) {
        const empty = document.createElement("div");
        empty.className = "empty-state";
        const status = state.channelRewardsMeta && state.channelRewardsMeta.status;
        const broadcasterLogin = state.config?.accounts?.broadcaster?.login;
        if (status === "ok" && broadcasterLogin) {
          empty.textContent = "No custom Channel Points rewards found on Twitch for @" + broadcasterLogin + ". Create rewards in your Twitch Creator Dashboard or click + Add Custom Reward.";
        } else if (status === "not_affiliate") {
          empty.textContent = "Channel Points are only available on Twitch Affiliate and Partner channels.";
        } else {
          empty.textContent = "No rewards yet. Authorize your Streamer Account above to load channel rewards from Twitch, or click + Add Custom Reward.";
        }
        container.appendChild(empty);
        return;
      }

      const hasChannelRewards = state.draft.redemptions.some((item) => item.isChannel);
      if (!hasChannelRewards) {
        state.draft.redemptions.forEach((rule, index) => {
          container.appendChild(renderRedemptionCard(rule, index));
        });
        return;
      }

      const groups = groupRedemptionDraft(state.draft.redemptions);
      groups.forEach((group) => {
        const section = document.createElement("div");
        section.className = "reward-group";
        section.setAttribute("data-reward-group", group.key);

        const header = document.createElement("div");
        header.className = "reward-group-header";

        const title = document.createElement("span");
        title.className = "reward-group-title";
        title.textContent = group.label;

        const count = document.createElement("span");
        count.className = "reward-group-count";
        count.textContent = group.entries.length + " " + (group.entries.length === 1 ? "reward" : "rewards");

        header.append(title, count);
        section.appendChild(header);

        group.entries.forEach(({ item, index }) => {
          section.appendChild(renderRedemptionCard(item, index));
        });

        container.appendChild(section);
      });
    }

    function addNewRedemption() {
      state.draft.redemptions.unshift({
        key: "",
        isChannel: false,
        title: "",
        cost: 0,
        imageUrl: null,
        backgroundColor: null,
        isEnabled: true,
        isPaused: false,
        language: "auto",
        enabled: true,
        prompts: [{ prompt: "", pct: 100 }],
        expanded: true
      });
      renderRedemptions();
      const newInput = document.querySelector('#redemptions-list input[data-redemption-index="0"]');
      if (newInput) {
        if (typeof newInput.scrollIntoView === "function") {
          newInput.scrollIntoView({ block: "center" });
        }
        newInput.focus();
      }
    }

    async function saveRedemptions() {
      const btn = document.getElementById("save-redemptions-btn");
      btn.disabled = true;
      setStatus("redemptions-status", "Saving...", "info");
      try {
        const expandedKeys = new Set(
          state.draft.redemptions.filter((r) => r.expanded).map((r) => String(r.key || "").trim())
        );
        const payload = rulesArrayToObject(state.draft.redemptions);
        const res = await apiRequest("/admin/api/redemptions", "PUT", { rules: payload });
        if (!res) return;
        state.draft.redemptions = buildRedemptionDraft(res.rules, state.channelRewards).map((r) => ({
          ...r,
          expanded: expandedKeys.has(r.key)
        }));
        document.getElementById("redemptions-kv-error").classList.add("hidden");
        document.getElementById("redemptions-raw-repair").classList.add("hidden");
        renderRedemptionsChannelStatus();
        renderRedemptions();
        setStatus("redemptions-status", "Saved " + res.count + " reward(s).", "ok");
      } catch (err) {
        setStatus("redemptions-status", err.message, "err");
      } finally {
        btn.disabled = false;
      }
    }

    function bindRedemptionsEvents() {
      document.getElementById("add-redemption-btn").addEventListener("click", addNewRedemption);
      document.getElementById("save-redemptions-btn").addEventListener("click", saveRedemptions);
      document.getElementById("redemptions-permissions-btn").addEventListener("click", () => {
        openFeatureModal("redemptions");
      });
      document.getElementById("redemptions-master-switch").addEventListener("change", async (e) => {
        const switchEl = e.target;
        const desired = switchEl.checked;
        switchEl.disabled = true;
        try {
          await toggleFeature("redemptions", desired, false);
        } finally {
          renderFeatureSwitches();
        }
      });
      document.getElementById("redemptions-raw-apply").addEventListener("click", () => {
        try {
          const parsed = JSON.parse(document.getElementById("redemptions-raw-text").value);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw new Error("JSON must be an object.");
          }
          const norm = {};
          for (const [k, v] of Object.entries(parsed)) {
            norm[k] = typeof v === "string" ? { prompt: v, language: "auto", enabled: true } : v;
          }
          state.draft.redemptions = buildRedemptionDraft(norm, state.channelRewards);
          renderRedemptionsChannelStatus();
          renderRedemptions();
          setStatus("redemptions-status", "Loaded repaired JSON — click Save Rewards.", "ok");
        } catch (err) {
          setStatus("redemptions-status", err.message, "err");
        }
      });
    }
`;
