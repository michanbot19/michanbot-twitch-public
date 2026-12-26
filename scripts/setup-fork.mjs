import { copyFileSync, constants, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const TEMPLATE = fileURLToPath(new URL("../wrangler.example.jsonc", import.meta.url));
export const DESTINATION = fileURLToPath(new URL("../wrangler.fork.jsonc", import.meta.url));

/** Never overwrite another user's existing configuration. */
export function copyForkTemplate(source = TEMPLATE, destination = DESTINATION) {
  if (existsSync(destination)) {
    throw new Error(
      "wrangler.fork.jsonc already exists. Edit that file instead; the setup command never overwrites it."
    );
  }
  copyFileSync(source, destination, constants.COPYFILE_EXCL);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    copyForkTemplate();
    const prodExists = existsSync(new URL("../wrangler.jsonc", import.meta.url));
    console.log(
      "Created wrangler.fork.jsonc (git-ignored).\n" +
      "Fill in your own Worker name, Brain service, Queue name, KV and D1 IDs, and either your Twitch IDs/logins + callback URL (or omit them to configure via /setup).\n" +
      "Use 'npm run check:fork' before any fork command. See docs/FORK_SETUP.md." +
      (prodExists ? "\nYour existing wrangler.jsonc was NOT changed." : "")
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Cannot create fork config.");
    process.exitCode = 1;
  }
}
