import { activeRunForSession } from "./authoritative-state.mjs";
// Evaluate the actual working directory and project entry point separately from
// parsing command text. Never invoke a user command to infer its effects.
import path from "node:path";
import { lstat, readFile, realpath } from "node:fs/promises";
import { git, withReadOnlyGit } from "../dist/workspace.js";

const same = (a,b) => path.relative(a,b)==="";
const inside = (a,b) => {
  const relative = path.relative(a,b);
  return !path.isAbsolute(relative) && relative!==".." && !relative.startsWith(".."+path.sep);
};
const gitRoot = cwd => git(["--no-optional-locks","rev-parse","--show-toplevel"],cwd);
export function protectedPath(file, data, plugin) {
  return [data,plugin,process.env.CODEX_HOME && path.join(process.env.CODEX_HOME,"plugins")].some(root=>root && inside(root,file)) ||
    /(?:^|[\\/])(?:\.git[ .]*|\.captain-proof|captain-sdlc-personal|\.codex[\\/]plugins|CaptainSDLC[\\/](?:releases|evidence))(?:[\\/:]|$)/i.test(file);
}

export async function checkDevelopment(effect, request, plugin) {
  const cwd=request.cwd;
  const deny=reason=>({allow:false,reason:"Captain SDLC: "+reason});
  return withReadOnlyGit(async()=>{
    try {
      const actual=await realpath(cwd);
      if(!same(actual,cwd)||protectedPath(actual,request.dataRoot,undefined))
        return deny("Build target is redirected or protected installation/authority storage.");
      const root=await gitRoot(actual);
      const originRoot=await gitRoot(request.origin);
      const active=request.dataRoot && request.sessionId &&
        await activeRunForSession(request.dataRoot,request.sessionId);
      if (active ? !same(root,active.worktreePath) ||
        !same(await git(["rev-parse","--path-format=absolute","--git-common-dir"],originRoot),
              await git(["rev-parse","--path-format=absolute","--git-common-dir"],root)) :
        !same(root,originRoot))
        return deny("Build targets a different checkout. Run it from that workspace or its authorized Captain check.");
      if(effect.command==="npm"||effect.command==="npm.cmd"||effect.command==="yarn"||effect.command==="pnpm"){
        // Build scripts are project code. Trust only the selected checkout's
        // committed entry points, including npm's implicit pre/post scripts.
        let dir=actual;
        for(;;) {
          const manifest=path.join(dir,"package.json");
          let info;
          try{info=await lstat(manifest);}catch(e){if(e.code!=="ENOENT")throw e;}
          if(info) {
            if(!info.isFile() || !same(await realpath(manifest),manifest))return deny("Build manifest must be a regular workspace file.");
            const rel=path.relative(root,manifest).split(path.sep).join("/");
            const committed=JSON.parse(await git(["show","HEAD:"+rel],root));
            const current=JSON.parse(await readFile(manifest,"utf8"));
            const task=effect.args.at(-1);
            if(!committed.scripts?.[task] || [task,"pre"+task,"post"+task].some(name=>current.scripts?.[name]!==committed.scripts?.[name]))
              return deny("Build entry point differs from the committed workspace. Use a governed check for changed scripts.");
            for(const name of [task,"pre"+task,"post"+task]) {
              if (/(?:^|[\s&|;])(?:git|gh|powershell|pwsh|cmd|bash|sh)(?:\.exe)?(?:\s|$)/i.test(current.scripts[name]??""))
                return deny("Build entry point delegates to a shell or repository command. Use a governed check.");
            }
            break;
          }
          if(same(dir,root)||!inside(root,dir))return deny("Cannot bind build to a committed project in this checkout.");
          dir=path.dirname(dir);
        }
      }
      return {allow:true};
    } catch {
      return deny("Cannot verify this build workspace. Inspect the checkout and use a governed check for changed entry points.");
    }
  });
}
