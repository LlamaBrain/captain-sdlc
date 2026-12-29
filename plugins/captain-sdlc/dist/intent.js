import { directInstructionLines } from "./user-authorization.js";
export function shortImplementationScope(prompt) {
    const text = prompt.trim();
    if (text.length > 180 || /[\x00-\x1f?/\\]/.test(text) || /\b(?:for discussion|without (?:editing|making changes)|do not|don['’]t|no changes)\b/i.test(text))
        return undefined;
    return /^let['’]s\s+((?:work on|tweak|adjust|improve|fix|build|implement)\s+[^.!?]+)[.!]?$/i.exec(text)?.[1].replace(/\s+/g, " ").trim();
}
export function classifyImplementationIntent(prompt) {
    if (extractCaptainPlanTask(prompt) || extractCaptainResumeIntent(prompt) || shortImplementationScope(prompt))
        return true;
    return directInstructionLines(prompt).some(raw => {
        const line = raw.trim().replace(/^(?:[-*+]\s+|\d+[.)]\s+|\/goal\s+)/i, "");
        if (/\b(?:for discussion|hypothetically|without (?:editing|making changes)|do not implement|no changes|example only)\b|\?$/i.test(line))
            return false;
        return /^(?:(?:please|now|also|then|finally)\s+|go ahead and\s+|i (?:want|need) you to\s+)*(?:implement|fix|repair|refactor|update|rename|add|remove|wire|migrate|correct)\s+\S/i.test(line);
    });
}
export function extractCaptainPlanTask(prompt) {
    const directives = directInstructionLines(prompt).filter(line => /^\s*\[Captain plan:/i.test(line));
    if (directives.length > 1)
        throw new Error("Captain plan directive is ambiguous");
    if (!directives.length)
        return undefined;
    const match = /^\s*\[Captain plan:\s*([A-Za-z0-9][A-Za-z0-9._#-]*)\]\s*$/i.exec(directives[0]);
    if (!match || match[1].includes(".."))
        throw new Error("Captain plan directive is invalid");
    return match[1];
}
export function extractCaptainResumeIntent(prompt) {
    const directives = directInstructionLines(prompt).filter(line => /^\s*\[Captain resume:/i.test(line));
    if (directives.length > 1)
        throw new Error("Captain resume directive is ambiguous");
    if (!directives.length)
        return undefined;
    const match = /^\s*\[Captain resume:\s*(intent-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]\s*$/i.exec(directives[0]);
    if (!match)
        throw new Error("Captain resume directive is invalid");
    return match[1];
}
export function extractAuthorizedTargetBranch(prompt) {
    const directives = directInstructionLines(prompt).filter(line => /^\s*\[Captain target:/i.test(line));
    if (directives.length > 1)
        throw new Error("Captain target directive is ambiguous");
    if (!directives.length)
        return undefined;
    const match = /^\s*\[Captain target:\s*([A-Za-z0-9][A-Za-z0-9._/-]*)\]\s*$/i.exec(directives[0]);
    if (!match)
        throw new Error("Captain target directive is invalid");
    const branch = match[1];
    if (branch.includes("..") || branch.includes("//") || branch.includes("@{") || branch.endsWith("/") || branch.endsWith(".") || branch.toLowerCase().endsWith(".lock"))
        throw new Error("Captain target directive is invalid");
    return branch;
}
