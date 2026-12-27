# Step 4: Customize in `/admin` & Test in Twitch Chat (`michanbot-twitch`)

> **Estimated time:** ~10–15 minutes · **Tools needed:** Twitch chat + your browser.

Your bot is connected! Now give it moderator permissions in your channel, customize any optional features in `/admin`, and test a live chat reply.

## 1. Make your bot a Moderator in your Twitch channel

In your own Twitch channel chat (signed in as your **Main Streamer Account**), send:

```text
/mod <your_bot_username>
```

This prevents Twitch chat rate limits from dropping replies, and is required by Twitch if you turn on **Follower Greetings**.

## 2. Customize features in `/admin`

Open **`https://<your-worker-url>/admin`** in your browser and unlock it with the `ADMIN_TOKEN` you created in Step 3.

From the sidebar you can configure everything visually—changes take effect within ~1 minute with no redeploy needed:

- **Core (ON by default):** Master kill switch for all Twitch features (turning it OFF hides the Features group and pauses all features while keeping Core and Developer accessible), Streamer & Bot account setup/reconnects, and shared Twitch Platform Instructions.
- **Features** *(shown when Core is ON)*:
  - **Mention Replies (ON by default):** Toggle replies to incoming `@mentions` and native Twitch replies on or off, and check or set up Chat EventSub (`channel.chat.message`).
  - **Emotes (ON by default):** Automatically shows all emotes from your Twitch channel so you can add meanings for the bot to understand and use them in replies (verified via `user:read:emotes`, without assuming the bot follows your channel). *(If you want the bot to use your channel's follower emotes, have your Bot Account follow your channel on Twitch and refresh `/admin`.)*
  - **Break Reminder (ON by default):** Posts gentle periodic reminders while your stream is live, and lets you customize the interval (5–240 min, default 30), output language (`English`, `Thai`, or `Japanese`, default `English`), and custom instructions — or toggle it off anytime.
  - **Point Redemption (OFF by default):** Flip the switch ON to automatically list your Twitch channel's custom Channel Points rewards (with icons, point costs, and rename-proof Reward ID matching) and add custom prompts or percentage weights for variety.
  - **Follower Greeting (OFF by default):** Flip the switch ON to welcome new followers automatically. *(If prompted, click the button to grant follower permission using your Bot account.)*
- **Developer:** Combines **Debug** (a single **Diagnostic Reply** toggle, OFF by default, which posts why a reply failed in Twitch chat when enabled) and **Experimental** (reserved for upcoming preview features).

## 3. Test your bot live

Go to your Twitch channel chat and send:

```text
@<your_bot_username> hello!
```

Within a few seconds, your bot should reply in character!

---

## If it doesn't reply

Check these three things in your browser (no terminal needed):

1. **Check live logs:** In **[Cloudflare Dashboard → Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages)**, open both your **Twitch Worker** and **Brain Worker** and click **Observability → Logs** to see clear error messages if a setting is missing.
2. **Double-check Twitch bindings:** In your Twitch Worker's `wrangler.jsonc`, confirm `services[0].service` (`BRAIN_SERVICE`) matches your deployed **Brain Worker name**, and that both `queues.producers[0].queue` (`REPLY_QUEUE`) and `queues.consumers[0].queue` use the exact same Queue name.
3. **Check secrets & personality:** Confirm `GEMINI_API_KEY` is saved as a Secret on Brain, `gemini:persona:core` exists in Brain's `BRAIN_CONFIG` KV, and `/setup` finished authorizing both Twitch accounts.

*(Prefer the command line or need manual `curl` steps? See the [Developer / CLI Setup Guide](../SETUP_GUIDE.md).)*
