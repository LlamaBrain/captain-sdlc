import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { relative, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("repository guidance routes to the packaged skill and its captured proof profile", () => {
  const repository = new URL("../../../", import.meta.url);
  const plugin = new URL("../", import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL(".codex-plugin/plugin.json", plugin), "utf8"));
  const skillUrl = new URL("captain-sdlc-enforce/SKILL.md", new URL(manifest.skills, plugin));
  const skillPath = relative(fileURLToPath(repository), fileURLToPath(skillUrl)).split(sep).join("/");
  const rootGuidance = readFileSync(new URL("CLAUDE.md", repository), "utf8");
  const rootLinks = Array.from(rootGuidance.matchAll(/\]\(([^)\n]+)\)/g), link => link[1]);
  const skill = readFileSync(skillUrl, "utf8");

  assert.deepEqual(
    {
      routesToPackagedSkill: rootLinks.includes(skillPath),
      usesCapturedProofProfile: /captured profile\s+requires/i.test(skill),
      avoidsUnconditionalSmoke: !/Build a new deterministic feature smoke/i.test(skill),
    },
    {
      routesToPackagedSkill: true,
      usesCapturedProofProfile: true,
      avoidsUnconditionalSmoke: true,
    },
  );
});
