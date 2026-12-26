#!/usr/bin/env node
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";


export async function hooksEnabled(data) {
  try { return JSON.parse(await readFile(path.join(data, "hook-control.json"), "utf8")).enabled !== false; }
  catch { return true; }
}

const action = process.argv[2];
if (action) {
  if (!["on", "off", "status"].includes(action)) throw new Error("usage: hook-control.mjs <on|off|status>");
  const dataRoot = action === "status" ? (await import("./release-activation.mjs")).authorityRoot()
    : process.env.PLUGIN_DATA || process.env.CAPTAIN_PLUGIN_DATA;
  if (!dataRoot) throw new Error("Select the authorized PLUGIN_DATA directory before changing hook state");
  const statePath = path.join(dataRoot, "hook-control.json");
  const enabled = action === "status" ? await hooksEnabled(dataRoot) : action === "on";
  if (action !== "status") { await mkdir(dataRoot, { recursive: true }); await writeFile(statePath, JSON.stringify({ schemaVersion: 1, enabled, updatedAt: new Date().toISOString() })); }
  process.stdout.write(JSON.stringify({ enabled }) + "\n");
}
