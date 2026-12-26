import type { TwitchEnvironment } from "./types.ts";
import type { DeliveryRequest, DeliveryResult } from "./modules/contracts.ts";
import {
  deliverDiagnosticFailure,
  type DiagnosticFailureRequest,
  type DiagnosticFailureResult
} from "./delivery/diagnostic.ts";

import { WorkerEntrypoint } from "cloudflare:workers";

import { getTwitchIdentity, resolveEffectiveEnv } from "./config/identity.ts";
import { getTwitchInstructions } from "./platform-instructions.ts";
import { getTwitchChatInstructions, getTwitchChatContextEntries } from "./stream-context.ts";
import type { ContextEntry } from "./context-provider.ts";
import {
  lookupViewerBroadcastLanguage,
  type ViewerBroadcastLanguageRequest,
  type ViewerBroadcastLanguageResult
} from "./viewer-language.ts";

import {
  jsonResponse,
  textResponse,
  errorMessage
} from "./utils.ts";

import {
  startOAuth,
  startBroadcasterOAuth,
  finishOAuth
} from "./oauth.ts";

import {
  handleTwitchWebhook
} from "./eventsub.ts";

import { handleSetupRequest } from "./setup.ts";
import { handleAdminRequest } from "./admin.ts";

import { createTwitchModules } from "./modules/runtime.ts";
import { describeTwitchModuleConfiguration } from "./modules/status.ts";

// ============================================================
// MICHANBOT TWITCH ADAPTER
//
// HTTP:
//   /
//   /twitch
//   /oauth/start
//   /oauth/broadcaster/start
//   /oauth/callback
//   /setup (armed only when SETUP_TOKEN is set and not locked in D1)
//   /admin (armed only when ADMIN_TOKEN is set; ongoing KV config UI)
//
// Private RPC:
//   deliverReply(input)
//   deliverDiagnosticFailure(input)
//   getBrainInstructions()
//   getContextEntries()
//   getViewerBroadcastLanguage(input)
//
// All AI processing belongs to michanbot-brain.
// ============================================================

export default class MiChanBotTwitch
  extends WorkerEntrypoint<TwitchEnvironment> {

  // ----------------------------------------------------------
  // PRIVATE RPC — CALLED BY BRAIN
  // ----------------------------------------------------------

  async deliverReply(input: DeliveryRequest): Promise<DeliveryResult> {
    const effectiveEnv = await resolveEffectiveEnv(this.env);
    return createTwitchModules(effectiveEnv).delivery.deliver(input);
  }

  /** Private Brain-only RPC: sends a failure reason in Twitch chat only when Developer → Diagnostic Reply is ON. */
  async deliverDiagnosticFailure(input: DiagnosticFailureRequest): Promise<DiagnosticFailureResult> {
    const effectiveEnv = await resolveEffectiveEnv(this.env);
    return deliverDiagnosticFailure(effectiveEnv, input);
  }

  /** Private Brain-only RPC; not exposed on the public HTTP routes. */
  async getBrainInstructions(): Promise<string> {
    // Verify current status here: Brain and Discord never infer it.
    const effectiveEnv = await resolveEffectiveEnv(this.env);
    return getTwitchChatInstructions(effectiveEnv);
  }

  /** Private Brain-only v1 Context Provider RPC; not exposed on public HTTP routes. */
  async getContextEntries(): Promise<readonly ContextEntry[]> {
    const effectiveEnv = await resolveEffectiveEnv(this.env);
    return getTwitchChatContextEntries(effectiveEnv);
  }

  /** Private Brain-only RPC; reads only public broadcaster_language for cold-start hints. */
  async getViewerBroadcastLanguage(
    input: ViewerBroadcastLanguageRequest
  ): Promise<ViewerBroadcastLanguageResult> {
    const effectiveEnv = await resolveEffectiveEnv(this.env);
    return lookupViewerBroadcastLanguage(effectiveEnv, input);
  }

  // ----------------------------------------------------------
  // HTTP ROUTING
  // ----------------------------------------------------------

  async fetch(request: Request): Promise<Response> {
    const env = this.env;
    const url = new URL(request.url);

    try {
      if (
        url.pathname === "/setup" ||
        url.pathname === "/setup/" ||
        url.pathname.startsWith("/setup/api/")
      ) {
        return handleSetupRequest(request, url, env);
      }

      if (
        url.pathname === "/admin" ||
        url.pathname === "/admin/" ||
        url.pathname.startsWith("/admin/api/")
      ) {
        return handleAdminRequest(request, url, env);
      }

      const effectiveEnv = await resolveEffectiveEnv(env, url);

      if (url.pathname === "/") {
        // Fail readiness if the platform-owned persona is not configured.
        // Never include the instruction content in HTTP responses.
        try {
          await getTwitchInstructions(effectiveEnv);
        } catch (error) {
          // Persona validation already checks identity. Report the correct
          // missing config family, without returning any configured values.
          const message = error instanceof Error ? error.message : "";
          const accountError =
            message.startsWith("TWITCH_BROADCASTER_") ||
            message.startsWith("TWITCH_BOT_") ||
            message.includes("TWITCH_BROADCASTER_* and TWITCH_BOT_*");
          const emotesError =
            message.startsWith("Twitch emotes configuration") ||
            message.startsWith("MODULE_EMOTES") ||
            message.includes("required module emotes");
          return jsonResponse({
            status: "misconfigured",
            service: "michanbot-twitch",
            readiness: "configuration",
            error: accountError
              ? "Twitch account identity is missing or invalid. Set TWITCH_BROADCASTER_ID, TWITCH_BROADCASTER_LOGIN, TWITCH_BOT_ID and TWITCH_BOT_LOGIN in Wrangler vars (or complete /setup)."
              : emotesError
                ? "Twitch emotes configuration is invalid. Check MODULE_EMOTES and KV key \"emotes\" in TWITCH_CONFIG; see docs/PLATFORM_PERSONA.md."
                : "Twitch instructions are missing or invalid. Check the TWITCH_CONFIG KV binding and key \"instructions\"; see docs/PLATFORM_PERSONA.md."
          }, 503);
        }
        const identity = getTwitchIdentity(effectiveEnv);
        const moduleConfiguration = describeTwitchModuleConfiguration(effectiveEnv);
        return jsonResponse({
          status: "online",
          service: "michanbot-twitch",
          readiness: "configuration",
          bot: identity.botLogin,
          channel: identity.broadcasterLogin,
          architecture: "twitch-adapter-v5",
          messageMode: "all-chat",
          modular: true,
          moduleConfigurationValid: moduleConfiguration.configurationValid,
          modules: moduleConfiguration.modules
        });
      }

      if (url.pathname === "/twitch") {
        return handleTwitchWebhook(
          request,
          effectiveEnv
        );
      }

      if (url.pathname === "/oauth/start") {
        return startOAuth(effectiveEnv, url);
      }

      if (url.pathname === "/oauth/broadcaster/start") {
        return startBroadcasterOAuth(effectiveEnv, url);
      }

      if (url.pathname === "/oauth/callback") {
        return finishOAuth(url, effectiveEnv);
      }

      return textResponse(
        "Not found",
        404
      );

    } catch (error) {
      console.error("Twitch Worker request failed", {
        path: url.pathname,
        error: errorMessage(error)
      });

      return jsonResponse({
        error: "Twitch Worker request failed"
      }, 500);
    }
  }
}
