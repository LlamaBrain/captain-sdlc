import { createHash } from "node:crypto";
import path from "node:path";

export function safeTaskTitle(title: unknown): string | undefined {
  if (typeof title !== "string") return;
  const normalized = title.trim().replace(/ +/g, " ");
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._'#-]{0,71}$/u.test(normalized)) return;
  if (/\b(?:secret|password|credentials?|token|private[ -]key)\b|\b(?:gh[pousr]_|github_pat_|sk-live-|xox[bprs]-)|\b[a-z0-9_]{24,}\b/i.test(normalized)) return;
  return normalized;
}

export function formatIntentDisplay(input: {
  intentId: string;
  projectRoot: string;
  taskId?: string;
  taskTitle?: string;
  milestone?: string;
}) {
  const project = safeTaskTitle(path.basename(input.projectRoot)) ?? "Repository";
  const title = safeTaskTitle(input.taskTitle) ?? safeTaskTitle(input.taskId) ?? "Unknown task";
  const milestone = safeTaskTitle(input.milestone);
  const short_id = input.intentId.replace(/^(?:intent|merge)-(?=[a-f0-9]{8}-)/i, "").slice(0, 8);
  return { intent_id: input.intentId, short_id, project, title, milestone,
    label: [project, milestone, `${title} [${short_id}]`].filter(Boolean).join(" / ") };
}

export function namedIntentBranch(intentId: string, title: string) {
  const slug = safeTaskTitle(title)?.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 36).replace(/^-|-$/g, "");
  return `captain/${slug || "task"}-${intentBranchDisambiguator(intentId)}`;
}

export const intentBranchDisambiguator = (intentId: string) => createHash("sha256").update(intentId).digest("hex").slice(0, 12);

export const isNamedIntentBranch = (branch: string, reserved: string) =>
  branch === reserved || branch.startsWith(reserved) && /^-(?:[2-9]|[1-9][0-9])$/.test(branch.slice(reserved.length));

export function newIntentDisplay(intentId: string, taskId?: string, explicitTitle?: string, milestone?: string) {
  const taskTitle = safeTaskTitle(explicitTitle) ?? safeTaskTitle(taskId) ?? "Implementation task";
  const safeMilestone = safeTaskTitle(milestone);
  return { taskTitle, generatedBranch: namedIntentBranch(intentId, safeTaskTitle(explicitTitle) ?? safeTaskTitle(taskId) ?? "task"),
    ...(safeMilestone ? { milestone: safeMilestone } : {}) };
}
