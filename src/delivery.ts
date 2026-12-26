/** Stable Brain-to-Twitch delivery RPC entrypoint.
 * Validation, KV duplicate protection, Twitch transport and orchestration
 * are implemented in ./delivery/ with unchanged public behavior.
 */
export { deliverReply } from "./delivery/service.ts";
