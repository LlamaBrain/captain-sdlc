import path from "node:path";

// A fixture owns its MCP child's authority. Remove alternate casing first:
// Windows passes only the first case-insensitive match to the child process.
export function smokeEnvironment(directory, plugin, parent = process.env) {
  const data = path.resolve(directory);
  const overrides = {
    CAPTAIN_PLUGIN_DATA: data,
    CODEX_PLUGIN_DATA: data,
    PLUGIN_DATA: data,
    CODEX_HOME: data + ".codex-home",
    CODEX_PLUGIN_ROOT: plugin,
    PLUGIN_ROOT: plugin,
  };
  const inherited = Object.entries(parent).filter(([key]) => !Object.hasOwn(overrides, key.toUpperCase()));
  return { ...Object.fromEntries(inherited), ...overrides };
}
