/**
 * Emotes tab client module:
 * - Master ON/OFF switch for emote understanding + emote replies
 * - Automatically lists all emotes from the streamer's Twitch channel grouped by tier/type
 *   (Follower, Tier 1 Sub, Tier 2 Sub, Tier 3 Sub, Bits, Custom / Other) with live images,
 *   usability badges, and a clear placeholder for adding meanings
 * - Preserves custom/global emotes and omits blank channel emotes on save
 */
export const ADMIN_EMOTES_SCRIPT = `
    const CHANNEL_EMOTE_PLACEHOLDER = "Add a meaning for this emote to allow the bot to understand and use this emote.";

    const EMOTE_GROUPS = [
      { key: "follower", label: "Follower" },
      { key: "tier1", label: "Tier 1 Sub" },
      { key: "tier2", label: "Tier 2 Sub" },
      { key: "tier3", label: "Tier 3 Sub" },
      { key: "subscriber", label: "Subscriber" },
      { key: "bits", label: "Bits" },
      { key: "custom", label: "Custom / Other" }
    ];

    function getEmoteGroupKey(item) {
      if (!item || !item.isChannel) return "custom";
      const type = String(item.emoteType || "").trim().toLowerCase();
      const tier = String(item.tier || "").trim();
      if (type === "follower") return "follower";
      if (type === "subscriptions") {
        if (tier === "1000") return "tier1";
        if (tier === "2000") return "tier2";
        if (tier === "3000") return "tier3";
        return "subscriber";
      }
      if (type === "bitstier") return "bits";
      return "custom";
    }

    function groupEmoteDraft(list) {
      const buckets = new Map();
      EMOTE_GROUPS.forEach((g) => buckets.set(g.key, []));
      (Array.isArray(list) ? list : []).forEach((item, index) => {
        const key = getEmoteGroupKey(item);
        const bucket = buckets.get(key) || buckets.get("custom");
        bucket.push({ item, index });
      });
      return EMOTE_GROUPS
        .map((g) => ({ key: g.key, label: g.label, entries: buckets.get(g.key) || [] }))
        .filter((g) => g.entries.length > 0);
    }

    function emotesObjectToArray(obj) {
      return Object.entries(obj || {}).map(([code, meaning]) => ({ code, meaning, isChannel: false, emoteType: "", tier: "" }));
    }

    function buildEmoteDraft(savedEntries, channelEmotes) {
      const entries = savedEntries && typeof savedEntries === "object" ? savedEntries : {};
      const channelList = Array.isArray(channelEmotes) ? channelEmotes : [];
      const channelCodeSet = new Set();
      const rows = [];

      for (const ch of channelList) {
        const code = String((ch && ch.code) || "").trim();
        if (!code || channelCodeSet.has(code)) continue;
        channelCodeSet.add(code);
        rows.push({
          code,
          meaning: Object.prototype.hasOwnProperty.call(entries, code) ? String(entries[code] || "") : "",
          isChannel: true,
          emoteType: (ch && ch.emoteType) || "",
          tier: (ch && ch.tier) || ""
        });
      }

      for (const [code, meaning] of Object.entries(entries)) {
        if (channelCodeSet.has(code)) continue;
        rows.push({
          code,
          meaning: String(meaning || ""),
          isChannel: false,
          emoteType: "",
          tier: ""
        });
      }

      return sortEmoteDraft(rows);
    }

    function emotesArrayToObject(list) {
      const out = {};
      for (const item of list) {
        const code = String(item.code || "").trim();
        const meaning = String(item.meaning || "").replace(/\\s+/g, " ").trim();
        if (item.isChannel) {
          if (!meaning) {
            continue;
          }
          if (!EMOTE_CODE_RE.test(code)) {
            throw new Error("Invalid emote code \\"" + (code || "(blank)") + "\\". Use 2-64 letters, numbers, or underscores.");
          }
          if (Object.prototype.hasOwnProperty.call(out, code)) {
            throw new Error("Duplicate emote code \\"" + code + "\\".");
          }
          if (meaning.length > state.limits.maxEmoteMeaning) {
            throw new Error("Meaning for \\"" + code + "\\" exceeds " + state.limits.maxEmoteMeaning + " characters.");
          }
          out[code] = meaning;
          continue;
        }
        if (!code && !meaning) {
          continue;
        }
        if (!EMOTE_CODE_RE.test(code)) {
          throw new Error("Invalid emote code \\"" + (code || "(blank)") + "\\". Use 2-64 letters, numbers, or underscores.");
        }
        if (Object.prototype.hasOwnProperty.call(out, code)) {
          throw new Error("Duplicate emote code \\"" + code + "\\".");
        }
        if (!meaning) {
          throw new Error("Meaning for \\"" + code + "\\" cannot be empty.");
        }
        if (meaning.length > state.limits.maxEmoteMeaning) {
          throw new Error("Meaning for \\"" + code + "\\" exceeds " + state.limits.maxEmoteMeaning + " characters.");
        }
        out[code] = meaning;
      }
      return out;
    }

    function updateEmoteThumb(thumbEl, code) {
      thumbEl.textContent = "";
      const key = String(code || "").trim();
      const imageUrl = key && state.emoteImages ? state.emoteImages[key] : null;
      if (imageUrl) {
        const img = document.createElement("img");
        img.src = imageUrl;
        img.alt = key;
        img.title = key;
        img.loading = "lazy";
        thumbEl.appendChild(img);
      } else {
        const span = document.createElement("span");
        span.className = "emote-thumb-empty";
        span.textContent = "—";
        thumbEl.appendChild(span);
      }
    }

    function updateEmotesCountPill() {
      const pill = document.getElementById("emotes-count-pill");
      if (!pill) return;
      const totalCount = state.draft.emotes.length;
      const filledCount = state.draft.emotes.filter((item) => String(item.meaning || "").trim().length > 0).length;
      pill.textContent = totalCount > 0
        ? (filledCount + " / " + totalCount + " meanings")
        : "0 emotes";
    }

    function renderEmoteRow(item, index, groupKey, showRowBadge) {
      const row = document.createElement("div");
      row.className = "emote-row";

      const thumb = document.createElement("div");
      thumb.className = "emote-thumb";
      updateEmoteThumb(thumb, item.code);

      const codeCol = document.createElement("div");
      if (item.isChannel) {
        const codeLabel = document.createElement("div");
        codeLabel.className = "emote-code-label mono";
        codeLabel.textContent = item.code || "";
        codeCol.appendChild(codeLabel);
      } else {
        const codeInput = document.createElement("input");
        codeInput.type = "text";
        codeInput.className = "mono";
        codeInput.setAttribute("data-emote-index", String(index));
        codeInput.placeholder = "Emote code";
        codeInput.value = item.code || "";
        const codeErr = document.createElement("div");
        codeErr.className = "field-err";

        const checkCode = () => {
          const val = codeInput.value.trim();
          const dup = val && state.draft.emotes.filter(x => String(x.code || "").trim() === val).length > 1;
          if (!val || !EMOTE_CODE_RE.test(val)) {
            codeInput.classList.add("invalid");
            codeErr.textContent = "2-64 letters, numbers, or _";
          } else if (dup) {
            codeInput.classList.add("invalid");
            codeErr.textContent = "Duplicate code";
          } else {
            codeInput.classList.remove("invalid");
            codeErr.textContent = "";
          }
        };
        checkCode();
        codeInput.addEventListener("input", () => {
          state.draft.emotes[index].code = codeInput.value;
          checkCode();
          updateEmoteThumb(thumb, codeInput.value);
        });
        codeCol.append(codeInput, codeErr);
      }
      if (showRowBadge) {
        const usageBadges = emoteUsageBadges(String(item.code || "").trim(), groupKey);
        if (usageBadges) codeCol.appendChild(usageBadges);
      }

      const actionBtn = document.createElement("button");
      actionBtn.type = "button";
      actionBtn.className = "danger-ghost small";
      actionBtn.textContent = "×";
      if (item.isChannel) {
        actionBtn.title = "Clear meaning";
        actionBtn.disabled = !String(item.meaning || "").trim();
        actionBtn.addEventListener("click", () => {
          state.draft.emotes[index].meaning = "";
          renderEmotes();
        });
      } else {
        actionBtn.title = "Remove emote";
        actionBtn.addEventListener("click", () => {
          state.draft.emotes.splice(index, 1);
          renderEmotes();
        });
      }

      const meanCol = document.createElement("div");
      const meanInput = document.createElement("textarea");
      meanInput.className = "emote-meaning";
      meanInput.rows = 2;
      meanInput.placeholder = CHANNEL_EMOTE_PLACEHOLDER;
      meanInput.value = item.meaning || "";
      meanInput.addEventListener("input", () => {
        state.draft.emotes[index].meaning = meanInput.value;
        if (!item.isChannel) {
          meanInput.classList.toggle("invalid", Boolean(String(item.code || "").trim()) && !meanInput.value.trim());
        }
        if (item.isChannel) {
          actionBtn.disabled = !meanInput.value.trim();
        }
        updateEmotesCountPill();
      });
      meanCol.appendChild(meanInput);

      row.append(thumb, codeCol, meanCol, actionBtn);
      return row;
    }

    function renderEmotes() {
      const container = document.getElementById("emotes-list");
      container.textContent = "";
      updateEmotesCountPill();

      if (state.draft.emotes.length === 0) {
        const empty = document.createElement("div");
        empty.className = "empty-state";
        const broadcasterLogin = state.config?.accounts?.broadcaster?.login;
        empty.textContent = broadcasterLogin
          ? ("No channel emotes found on Twitch for @" + broadcasterLogin + ". Click + Add Custom Emote to add global or third-party emotes.")
          : "Configure your Streamer Account in Core to load your channel emotes automatically, or click + Add Custom Emote.";
        container.appendChild(empty);
        return;
      }

      const groups = groupEmoteDraft(state.draft.emotes);
      groups.forEach((group) => {
        const section = document.createElement("div");
        section.className = "emote-group";
        section.setAttribute("data-emote-group", group.key);

        const header = document.createElement("div");
        header.className = "emote-group-header";

        const headerLeft = document.createElement("div");
        headerLeft.className = "emote-group-left";

        const title = document.createElement("span");
        title.className = "emote-group-title";
        title.textContent = group.label;
        headerLeft.appendChild(title);

        const groupBadges = resolveGroupAccessBadges(group);
        if (groupBadges && groupBadges.length > 0) {
          groupBadges.forEach((info) => {
            const badge = document.createElement("span");
            badge.className = "usage-badge emote-group-badge" + (info.ok ? " ok" : "");
            badge.textContent = info.text;
            badge.title = info.title;
            headerLeft.appendChild(badge);
          });
        }

        const count = document.createElement("span");
        count.className = "emote-group-count";
        count.textContent = group.entries.length + " " + (group.entries.length === 1 ? "emote" : "emotes");

        header.append(headerLeft, count);
        section.appendChild(header);

        const showRowBadge = !groupBadges || groupBadges.length === 0;
        group.entries.forEach(({ item, index }) => {
          section.appendChild(renderEmoteRow(item, index, group.key, showRowBadge));
        });

        container.appendChild(section);
      });
    }

    function addNewEmote() {
      state.draft.emotes.unshift({ code: "", meaning: "", isChannel: false, emoteType: "", tier: "" });
      renderEmotes();
      const listEl = document.getElementById("emotes-list");
      const newInput = listEl.querySelector('input[data-emote-index="0"]');
      if (newInput) {
        if (typeof newInput.scrollIntoView === "function") {
          newInput.scrollIntoView({ block: "center" });
        }
        newInput.focus();
      }
    }

    async function saveEmotes() {
      const btn = document.getElementById("save-emotes-btn");
      btn.disabled = true;
      setStatus("emotes-status", "Saving...", "info");
      try {
        const payload = emotesArrayToObject(state.draft.emotes);
        const res = await apiRequest("/admin/api/emotes", "PUT", { emotes: payload });
        if (!res) return;
        const savedCodes = Object.keys(res.emotes || {});
        if (state.emoteUsage && state.emoteUsage.checked) {
          const catalogUsableSet = new Set(state.emoteUsage.catalogUsable || []);
          const catalogLockedSet = new Set(state.emoteUsage.catalogLockedFollower || []);
          state.emoteUsage.usable = savedCodes.filter((c) => catalogUsableSet.has(c));
          state.emoteUsage.notUsable = savedCodes.filter((c) => !catalogUsableSet.has(c));
          state.emoteUsage.lockedFollower = savedCodes.filter((c) => catalogLockedSet.has(c));
        }
        state.draft.emotes = buildEmoteDraft(res.emotes, state.channelEmotes);
        document.getElementById("emotes-kv-error").classList.add("hidden");
        document.getElementById("emotes-raw-repair").classList.add("hidden");
        renderEmoteUsage();
        renderEmotes();
        setStatus("emotes-status", "Saved " + res.count + " emote meaning(s).", "ok");
      } catch (err) {
        setStatus("emotes-status", err.message, "err");
      } finally {
        btn.disabled = false;
      }
    }

    // Usable emotes first (A→Z), then not usable (A→Z). Case-insensitive.
    // Only applied on load/save so rows don't jump while you type.
    function sortEmoteDraft(list) {
      const catalogUsable = state.emoteUsage && Array.isArray(state.emoteUsage.catalogUsable) && state.emoteUsage.catalogUsable.length > 0
        ? state.emoteUsage.catalogUsable
        : (state.emoteUsage && state.emoteUsage.usable) || [];
      const usable = new Set(catalogUsable);
      const rank = (item) => (usable.has(String(item.code || "").trim()) ? 0 : 1);
      return list.slice().sort((a, b) => {
        const byRank = rank(a) - rank(b);
        if (byRank !== 0) return byRank;
        return String(a.code || "").localeCompare(String(b.code || ""), undefined, { sensitivity: "base" });
      });
    }

    function getEmoteUsageState(code) {
      const usage = state.emoteUsage;
      if (!code || !usage || !usage.checked) return null;
      const catalogUsable = Array.isArray(usage.catalogUsable) ? usage.catalogUsable : [];
      const catalogLocked = Array.isArray(usage.catalogLockedFollower) ? usage.catalogLockedFollower : [];
      const catalogRestricted = Array.isArray(usage.catalogRestricted) ? usage.catalogRestricted : [];
      if (catalogUsable.includes(code) || usage.usable.includes(code)) return "usable";
      if (catalogLocked.includes(code) || (Array.isArray(usage.lockedFollower) && usage.lockedFollower.includes(code))) return "locked_follower";
      if (catalogRestricted.includes(code) || usage.notUsable.includes(code)) return "restricted";
      return null;
    }

    function describeEmoteAccessBadges(groupKey, usageState) {
      if (!usageState) return null;
      const usable = usageState === "usable";
      const sendBadge = usable
        ? {
            ok: true,
            text: "Can send",
            title: "The bot can send this emote in replies once a meaning is saved (unlocked for the bot account on Twitch)."
          }
        : {
            ok: false,
            text: "Can't send",
            title: "The bot can understand this emote in chat once a meaning is saved, but Twitch does not allow the bot account to send it."
          };

      if (groupKey === "follower") {
        return [
          usable
            ? { ok: true, text: "Following", title: "The bot account is following this channel on Twitch." }
            : { ok: false, text: "Not following", title: "The bot account is not following this channel on Twitch yet." },
          sendBadge
        ];
      }
      if (groupKey === "tier1") {
        return [
          usable
            ? { ok: true, text: "Subscribed", title: "The bot account has access to Tier 1 Sub emotes on Twitch." }
            : { ok: false, text: "Not Tier 1 Sub", title: "The bot account does not have a Tier 1 subscription to this channel." },
          sendBadge
        ];
      }
      if (groupKey === "tier2") {
        return [
          usable
            ? { ok: true, text: "Subscribed", title: "The bot account has access to Tier 2 Sub emotes on Twitch." }
            : { ok: false, text: "Not Tier 2 Sub", title: "The bot account does not have a Tier 2 subscription to this channel." },
          sendBadge
        ];
      }
      if (groupKey === "tier3") {
        return [
          usable
            ? { ok: true, text: "Subscribed", title: "The bot account has access to Tier 3 Sub emotes on Twitch." }
            : { ok: false, text: "Not Tier 3 Sub", title: "The bot account does not have a Tier 3 subscription to this channel." },
          sendBadge
        ];
      }
      if (groupKey === "subscriber") {
        return [
          usable
            ? { ok: true, text: "Subscribed", title: "The bot account has access to these subscriber emotes on Twitch." }
            : { ok: false, text: "Not subscribed", title: "The bot account is not subscribed to this channel." },
          sendBadge
        ];
      }
      if (groupKey === "bits") {
        return [
          usable
            ? { ok: true, text: "Bits unlocked", title: "The bot account has unlocked this Bits emote on Twitch." }
            : { ok: false, text: "Bits locked", title: "The bot account has not unlocked this Bits emote on Twitch." },
          sendBadge
        ];
      }
      return [sendBadge];
    }

    function resolveGroupAccessBadges(group) {
      if (!group || group.key === "custom") return null;
      const usage = state.emoteUsage;
      if (!usage || !usage.checked || !Array.isArray(group.entries) || group.entries.length === 0) return null;
      let hasUsable = false;
      let hasLocked = false;
      for (const entry of group.entries) {
        const st = getEmoteUsageState(String(entry.item.code || "").trim());
        if (!st) return null;
        if (st === "usable") hasUsable = true;
        else hasLocked = true;
      }
      if (hasUsable && hasLocked) return null;
      return describeEmoteAccessBadges(group.key, hasUsable ? "usable" : "restricted");
    }

    function emoteUsageBadges(code, groupKey) {
      const badges = describeEmoteAccessBadges(groupKey || "custom", getEmoteUsageState(code));
      if (!badges || badges.length === 0) return null;
      const wrap = document.createElement("div");
      wrap.className = "usage-badges";
      badges.forEach((info) => {
        const badge = document.createElement("span");
        badge.className = "usage-badge" + (info.ok ? " ok" : "");
        badge.textContent = info.text;
        badge.title = info.title;
        wrap.appendChild(badge);
      });
      return wrap;
    }

    function renderEmoteUsage() {
      const usage = state.emoteUsage;
      const emotesFeat = getFeature("emotes");
      const on = Boolean(emotesFeat ? emotesFeat.enabled : (usage.enabled && !usage.envDisabled));

      const needsBot = on && !usage.botConnected;
      const needsScope = on && usage.botConnected && !usage.scopeGranted;
      const dotClass = !on ? "" : (needsBot || needsScope || !usage.checked ? "warn" : "on");
      const navDot = document.getElementById("nav-dot-emotes");
      if (navDot) {
        navDot.className = "status-dot " + dotClass;
      }

      let summary;
      if (usage.envDisabled) {
        summary = "Unavailable: MODULE_EMOTES is set to disabled in Wrangler vars.";
      } else if (!on) {
        summary = "Off. Emote understanding and emote replies are paused.";
      } else if (!usage.botConnected) {
        summary = "Connect the bot account in Core to verify which emotes the bot can send in replies (no emotes are used until verified).";
      } else if (!usage.scopeGranted) {
        summary = "Action required: the bot OAuth token is missing the user:read:emotes scope. Re-authorize the bot to let it send emotes in replies.";
      } else if (usage.checked) {
        const usableCount = Array.isArray(usage.usable) ? usage.usable.length : 0;
        const notUsableCount = Array.isArray(usage.notUsable) ? usage.notUsable.length : 0;
        const understoodCount = usableCount + notUsableCount;
        if (understoodCount === 0) {
          summary = "No meanings saved yet. Add meanings below so the bot can understand emotes in chat and use the ones unlocked for the bot account.";
        } else {
          summary = "Understands " + understoodCount + " emote" + (understoodCount === 1 ? "" : "s")
            + " in chat · Can send " + usableCount + " in replies (unlocked for the bot account on Twitch).";
        }
      } else {
        summary = "Couldn't verify usable emotes with Twitch right now (no emotes will be sent in replies until verified).";
      }
      const summaryEl = document.getElementById("emote-usage-summary");
      if (summaryEl) {
        summaryEl.textContent = summary;
      }

      const scopeBox = document.getElementById("emote-usage-scope-box");
      if (scopeBox) {
        scopeBox.classList.toggle("hidden", !needsScope);
        const authLink = document.getElementById("emote-usage-auth-link");
        if (authLink && usage.authorizePath) {
          authLink.href = usage.authorizePath;
        }
        const botLabelEl = document.getElementById("emote-usage-scope-bot");
        if (botLabelEl) {
          const botLogin = state.config?.accounts?.bot?.login;
          botLabelEl.textContent = botLogin ? ("@" + botLogin) : "your_bot";
        }
      }

      const followHint = document.getElementById("emote-usage-follow-hint");
      if (followHint) {
        const lockedList = Array.isArray(usage.catalogLockedFollower) && usage.catalogLockedFollower.length > 0
          ? usage.catalogLockedFollower
          : (Array.isArray(usage.lockedFollower) ? usage.lockedFollower : []);
        const lockedCount = lockedList.length;
        if (on && usage.scopeGranted && usage.checked && lockedCount > 0) {
          const botLogin = state.config?.accounts?.bot?.login;
          const broadcasterLogin = state.config?.accounts?.broadcaster?.login;
          const botName = botLogin ? ("@" + botLogin) : "the bot account";
          const channelName = broadcasterLogin ? ("@" + broadcasterLogin) : "your channel";
          followHint.textContent = "Tip: " + lockedCount + " channel follower emote" + (lockedCount === 1 ? " is" : "s are")
            + " locked because " + botName + " is not following " + channelName + " on Twitch yet. Have " + botName + " follow " + channelName + " if you want it to use follower emotes, then refresh.";
          followHint.classList.remove("hidden");
        } else {
          followHint.classList.add("hidden");
        }
      }
    }

    function bindEmotesEvents() {
      const emotesSwitch = document.getElementById("emotes-master-switch");
      if (emotesSwitch) {
        emotesSwitch.addEventListener("change", async (e) => {
          const switchEl = e.target;
          const desired = Boolean(switchEl.checked);
          switchEl.disabled = true;
          try {
            await toggleFeature("emotes", desired, false);
          } finally {
            renderFeatureSwitches();
          }
        });
      }
      const copyAuthBtn = document.getElementById("emote-usage-copy-btn");
      if (copyAuthBtn) {
        copyAuthBtn.addEventListener("click", async () => {
          const path = state.emoteUsage.authorizePath || "/oauth/start?feature=emotes&return_to=%2Fadmin%23emotes";
          const fullUrl = window.location.origin + path;
          try {
            await navigator.clipboard.writeText(fullUrl);
            copyAuthBtn.textContent = "Copied";
            setTimeout(() => { copyAuthBtn.textContent = "Copy Login URL"; }, 1400);
          } catch {
            setStatus("emotes-status", fullUrl, "info");
          }
        });
      }
      document.getElementById("add-emote-btn").addEventListener("click", addNewEmote);
      document.getElementById("save-emotes-btn").addEventListener("click", saveEmotes);
      document.getElementById("emotes-raw-apply").addEventListener("click", () => {
        try {
          const parsed = JSON.parse(document.getElementById("emotes-raw-text").value);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw new Error("JSON must be an object.");
          }
          state.draft.emotes = buildEmoteDraft(parsed, state.channelEmotes);
          renderEmotes();
          setStatus("emotes-status", "Loaded repaired JSON — click Save Emotes.", "ok");
        } catch (err) {
          setStatus("emotes-status", err.message, "err");
        }
      });
    }
`;
