/**
 * Strict, allowlisted module selection. No dynamic imports or user-supplied
 * paths. Required modules must resolve; optional modules may be disabled.
 */
export function selectRequired<T>(
  name: string,
  selection: string,
  implementations: Readonly<Record<string, T>>
): T {
  if (selection === "disabled") {
    throw new Error(`Required module ${name} cannot be disabled`);
  }
  const implementation = Object.hasOwn(implementations, selection)
    ? implementations[selection]
    : undefined;
  if (!implementation) {
    throw new Error(`Unknown implementation for required module ${name}`);
  }
  return implementation;
}

export function selectOptional<T>(
  name: string,
  selection: string,
  implementations: Readonly<Record<string, T>>
): T | null {
  if (selection === "disabled") return null;
  return selectRequired(name, selection, implementations);
}
