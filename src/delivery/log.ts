/** Preserve original MiChanBot delivery diagnostics and event names. */
export function deliveryLog(event: string, fields: Record<string, unknown> = {}, error = false): void {
  const entry = {
    component: "michanbot-twitch",
    event,
    timestamp: new Date().toISOString(),
    ...fields
  };

  const output = JSON.stringify(entry);

  if (error) {
    console.error(output);
  } else {
    console.log(output);
  }
}
