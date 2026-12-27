import path from "node:path";
export async function readGitPaths(root, git, selectors) {
    const command = ["rev-parse", "--path-format=absolute"];
    if (process.platform !== "win32") {
        // Git prints one unescaped path per line. Other platforms allow newlines
        // in path names and need each answer as a separate result.
        const paths = [];
        for (const selector of selectors)
            paths.push(path.resolve(await git([...command, ...selector], root)));
        return paths;
    }
    const paths = (await git([...command, ...selectors.flat()], root)).split(/\r?\n/);
    if (paths.length !== selectors.length || !paths.every(value => path.isAbsolute(value))) {
        throw new Error("invalid Git metadata paths");
    }
    return paths.map(value => path.resolve(value));
}
