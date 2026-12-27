const escapeRegex = text => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

export function selectTests(names, sources) {
  if (!names.length || new Set(names).size !== names.length) throw new Error("Expected distinct benchmark case names");
  const files = new Set();
  for (const name of names) {
    const declaration = new RegExp("\\btest\\s*\\(\\s*(['\"])" + escapeRegex(name) + "\\1");
    const matches = sources.filter(source => declaration.test(source.source));
    if (matches.length !== 1) throw new Error("Expected exactly one test declaration for " + name);
    files.add(matches[0].file);
  }
  return { files: [...files].sort(), pattern: "^(?:" + names.map(escapeRegex).join("|") + ")$" };
}
