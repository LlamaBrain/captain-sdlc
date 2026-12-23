# CAP-001 worktree retirement

CAP-001 keeps project history in Git and supports historical reference archives outside the checkout. The Operator's approved Phase A decisions retired six old checkouts and two hosted source refs. The original and current checkout identities, evidence provenance, and outstanding approved groups are recorded in the CAP-001 reconciliation index.

## Workflow

Merge Prep pins the candidate and retains its verification receipts. Merge Back writes the retirement obligation into the existing signed operation before attempting integration. A later Begin independently verifies interrupted integration and resumes the original cleanup in the same repository. Git binding, retained compact proof, active reservations, nested worktrees, and exact branch identity guard each removal. Successful integration remains visible when retirement is blocked.

An ordinary project creates work with the installed worktree-storage script and explicitly completes an authorized merge by invoking its existing `cleanup` command against the retained checkout. The terminal completion names the source activity generation and destination. A subsequent `create` in that repository can continue an interrupted eligible cleanup. Newer active task reservations preserve the source.

```text
node <installed-plugin>/scripts/worktree-storage.mjs create --project <retained-checkout> --task <new-task>
node <installed-plugin>/scripts/worktree-storage.mjs cleanup --source <completed-source> --target <retained-checkout> --evidence <compact-report>
```

Add `--prune-local-topic` to that explicit ordinary cleanup to authorize its exact local topic ref after successful worktree retirement. A configured remote, tracking ref, dependent checkout, active reservation, or changed source tip can retain that ref. Cleanup and the next ordinary `create` expose the corresponding result.

An enrolled project uses the installed Begin, Merge Prep and Merge Back tools. The trusted destination merge policy can opt into a GitHub repository by stable numeric ID and canonical name. The exact PR, source OID and destination are required. Shared repositories retain their protected review and merge process. Captain's direct hosted attempt requires an explicit solo setting and exact merge authorization. Its recovery reads the host and Git result even if the original response was lost.

Keep the default ref retention unless the trusted destination policy explicitly enables the routine local or remote source deletion. The current live source tip, dependent open pull requests, approved source revision and registered ownership must agree before deletion. Main and dev remain permanent.

The committed destination `.captain-sdlc/merge-policy.json` selects hosted automation and verification. Substitute the destination repository ID, canonical name, and its required hosted check identities. The example leaves both topic refs retained.

```json
{
  "schema_version": 1,
  "strictness": "standard",
  "hosted_squash": {
    "id": 1234,
    "fullName": "owner/project",
    "automation_mode": "solo",
    "allow_captain_merge": true,
    "required_checks": [{ "name": "project-ci", "appId": 5678 }],
    "prune_local_ref": false,
    "prune_remote_ref": false
  }
}
```

For configured hosted Back, pass the same signed merge and session IDs with `hosted.pull_request`, `hosted.title`, and `hosted.message`. The installed authentication must resolve that exact repository and its hosted checks. Captain reuses the exact signed source-to-destination approval. An ambiguous provider response leaves the obligation pending for read-only result verification.

For an externally merged shared repository, commit `hosted_squash.automation_mode` as `shared` and opt into `hosted_squash.allow_external_retirement`. After exact Prep and approval, call Merge Back with `hosted.mode` set to `prepare-external` and the exact `hosted.pull_request`. Captain signs the obligation and returns `hosted_handoff.append_to_squash_body` to the authorized session. Add that single trailer to the squash commit body when using the existing GitHub review and merge workflow. A fresh Begin reports the open handoff until the authorized PR lands and verifies the landed commit before retiring the eligible checkout. Shared handoffs retain both topic refs.

## Evidence

The existing compact signed operational proof remains available in the Captain authority store. An optional reference archive can use the operator's absolute `CAPTAIN_REFERENCE_ARCHIVE_ROOT`. Set it outside every registered checkout and control directory. A committed archive selection names individual relative files and whether verified publication is required. Future recovery verifies the exact manifest and hashes. A required archive failure keeps the source available with the retirement pending.

In the same destination merge policy, a selection such as `"retirement_reference": { "files": [".captain-proof/summary.json"], "required": true }` binds the archive obligation to that approved integration. The machine environment selects the external archive root. The source repository records lasting development decisions and acceptance evidence in Git.

## Legacy worktrees

Run the operator audit from the retained checkout with the full destination ref. Verify the live registration, Git directory, branch tip, and original ownership for each proposed disposition.

```text
node <installed-plugin>/scripts/repository-diagnostics.mjs audit --checkout <retained-checkout> --target-ref refs/heads/<target>
```

Use the approved lineage record to account for unique commits, staged and unstaged edits, authored untracked and ignored paths, related stashes, and dependent PRs. Verify the exact landed destination for a historical squash. Preserve sources with missing required proof, active ownership, locks, changed checkout identities, or advanced refs. Use the authenticated lease diagnosis to investigate an exact historical reservation.

If the runtime cannot authorize worktree removal, the operator can authorize safe ordinary Git removal of the exact reconciled legacy checkout. Preserve any required reference manifests and verify their hashes and recovery locations before removal. Use ordinary `git worktree remove` from the retained checkout, verify its registration and path afterward, and use compare-and-swap deletion for an independently eligible local topic. A hosted topic also needs a fresh dependency check and the exact approved hosted head. Record verification in the same disposition.

Startup recovery follows signed retirement obligations bound to their merge or ordinary completion. A historical approval carries its operator disposition. Missing signed creation or cleanup records require the exact next action recorded in the reconciliation index.

### Externally reconciled retirement

Run reconciliation from the retained repository. In an enrolled project, ask the local operator to capture an explicit `Approve external worktree retirement` instruction followed by a single JSON object. Supply absolute `source_worktree` and `target_worktree` paths, full `source_head` and `integrated_head` commit IDs, the exact `target_branch`, and any required relative `evidence_paths`. Resolve its signed approval through `captain_user_authorization_status`, then pass the same selectors and `authorization_id` to `captain_record_external_retirement` on the local operator transport. In an ordinary project the operator uses `worktree-storage record-external-retirement` with the equivalent exact flags and original authorization.

The record binds the existing registered source and independently verified Git integration. The next enrolled Begin or ordinary create in the same repository inspects outstanding signed obligations before allocating a checkout. If the source was already retired, Captain can close the operation using an exact authenticated cleanup receipt and its verified archive. An absent checkout requires positive proof of disposition. Previously unregistered legacy work requires a separate authenticated disposition tied to the exact source, destination, approval, and required evidence. Include the relevant retained LFS payload evidence for an LFS source.

### Superseded standalone Merge Prep

Capture an exact current operator instruction of the form `Approve supersede merge prep <merge-id> revision <revision> with <full-commit> on <branch>`. When verifying a hosted result, append `for PR #<number> of <owner/repository>`. Invoke `captain_supersede_merge_prep` with the historical merge, session and expected revision, the current operator session and authorization ID, the retained checkout, branch, exact integrated commit, and reason. For a hosted result, include its canonical repository identity and PR number.

Captain checks the released stopped-owner lease and exact prepared Git scope against the surviving integration. The signed terminal supersession is separate from a Merge Back result. Replaying the same request returns that receipt. The tool requires the original physical identities when the historical checkouts still exist and can also verify a retired source from the retained repository.

An explicitly archived replacement uses a separate signed approval. Capture the instruction `Supersede Merge Prep <merge-id> revision <revision> with <landed> on <branch> for PR #<number> of <owner/repository> retaining <old-head> at refs/heads/archive/<name> and replacing it with <replacement> from "<historical-common-git-dir>" in repository <repository-id>` in the retained repository context. Pass the same selectors via the tool's `archived_replacement` object. Captain verifies the exact active hosted archive ref, the replacement PR and tree, and the live destination against the existing tracking ref. When the common Git directory differs, the old checkouts and their administrative paths must already be absent. Each supersession receipt authorizes the administrative status change only.

## Qualification

Run the plugin checks from the checked-in implementation before publishing. Use the repository's supported candidate and installed qualification workflow after the existing approvals and checks are satisfied.

```text
npm ci
npm run typecheck
npm test
npm run smoke
npm run smoke:merge
npm run test:windows
```

Required release evidence includes a real hosted squash with response loss, restart from an unrelated task, interruption after each cleanup mutation, concurrent startup, an idle subsequent startup, and existing signed state readability. Qualify both the ordinary helper and the enrolled installed plugin. Preserve each gate's actual source and destination OIDs.

G04 prepared-commit and G05 Git LFS changes qualify in separate scopes. Existing signed archival records and live legacy tasks remain governed by their original authority. Git consumers may adopt the verified package and configure their own archive roots in a separate rollout.
