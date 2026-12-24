# Repository-native tasks

Captain keeps task ownership, approved scope, verification, and integration in its signed lifecycle records. A GitHub issue supplies a shared task reference. Its status, title, description, and discussion remain under human control.

## Choose a mode

An absent `repositoryNative` setting preserves the local and Markdown-first workflow. To opt in, commit a policy entry at `.captain-sdlc/codex-policy.json` on the trusted base.

```json
{
  "repositoryNative": {
    "schema_version": 1,
    "mode": "github",
    "repository": { "id": 41001, "fullName": "example-org/example-repo" },
    "visibility": "private",
    "target_ref": "refs/heads/dev"
  }
}
```

Use the repository ID, canonical owner and name, actual visibility, and intended integration ref. The example ID is synthetic. GitHub reads and writes use the existing authenticated GitHub CLI. Local-only operation has no GitHub dependency. Set `"repositoryNative": { "schema_version": 1, "mode": "local-only" }` to make that decision explicit for new tasks.

## Start or resume work

- For an existing issue, pass `external_task_ref: { provider: "github", key: "example-org/example-repo#12" }` to `captain_issue_intent`. Supply the approved scope in the usual request. Captain can derive a stable task ID from a configured issue when there is no supplied task ID. Use the existing signed task ID or `resume_of` for a task that was already assigned a separate ID.
- For a direct request, use ordinary Captain intake and create a meaningful verified checkpoint. The task can remain local. Issue and draft PR authority are separate and bind the exact approved disclosure.
- For an approved Markdown plan, pass its `plan_reference` with the label and approved SHA-256. Continue with the existing Begin plan selection and its approved Git source. Use the selected child task's existing stable ID when handing it to Flay. Preserve existing historical keys and plan relationships.

Begin and Resume report an issue observation when the opted-in repository, issue number, and visibility match. A closed issue stays closed. An unavailable or conflicting observation leaves the signed task, its checkout, and any prior draft available through the existing lifecycle.

## Recover Taskout and Flay keys

Commit `.captain-sdlc/task-lineage.json` with its schema version, canonical repository ID, target ref, approved plan path and digest, and selected task entries. Each entry carries a stable task ID, exact issue ID and number, and historical keys marked current or retired. Use `parentTaskId` and `splitFromTaskId` for approved relationships, and include each referenced task in the same document.

In the trusted policy, set `lineage.manifest_sha256` to the manifest's raw hash and `lineage.approved_plan` to the committed plan path and normalized SHA-256. Supply the original key through `external_task_ref` and use the returned `plan_paths` for Begin. Captain verifies the observed issue node and preserves the signed task and historical keys on Resume.

## Observe a Project

To include a GitHub Project observation, add a `project` object to the opt-in policy. Set `owner_type` to `user` or `organization`, and provide `owner_login`, `number`, `node_id`, and the Project's own `visibility`. Optionally configure a `status_field` with its exact `node_id`, `name`, and the explicit `allowed_option_ids` list.

Captain verifies the issue's membership and reports the configured status value when GitHub provides complete evidence. Archived items remain associated. If membership or the field can't be verified, the task still carries its issue reference and a separate Project status. Keep Project field edits in GitHub so humans remain in control of those values.

Use `captain_link_task_project` in preview mode to select an owned task's verified checkpoint, exact issue, configured Project and authenticated actor. Review the selection, then authorize it through the installed hook with `Approve project membership <digest>`. Repeat with `preview: false` and the preview's `actor_id`. Captain records one add attempt and independently checks the item. A lost response stays recoverable. A private repository requires a private Project for this action.

## Publish a new issue

1. Run `captain_publish_task_issue` with `preview: true`, the owned `intent_id` and `session_id`, the verified checkpoint's `head`, `tree`, and `command_sha256`, and the proposed `public_text` containing `title` and `body`.
2. Review the exact title, body, repository visibility, actor, checkpoint, and approval digest. In the active Codex session, send `Approve issue publication <digest>` so the installed hook can capture the exact authorization. Keep private paths, logs, notes, prompts, and user data out of any public selection.
3. Repeat the selection with `preview: false` and the preview's `actor_id`. Captain records the attempt before creating the issue and verifies the observed identity. A delayed or lost response is reconciled by task scope, including during a later Begin or Resume. An uncertain attempt stays pending until its effect is verifiable. Repeating the operation cannot create another issue for that scope.

Use the ordinary draft publication and qualification workflow for the PR. Integration and acceptance continue to follow their existing signed gates. Keep outstanding QA with its owner and reproducible instructions even when the code has landed.

## Publish a checkpoint update

Use `captain_publish_issue_progress` with the current intent, owning session, and an explicitly selected progress summary. Preview shows the exact issue, acting account, signed lifecycle revision, and complete comment. Include any remaining QA, its owner, and the next action when they belong in the issue. The preview's `Approve issue progress <digest>` instruction grants only that comment and checkpoint. Repeat with `preview: false` and the preview's `actor_id`.

Captain appends the comment once and records the provider identity after readback. Begin or Resume can reconcile pending progress from the same signed task. If the reply was lost, Captain checks the discussion for the original comment before it reports an outcome. A closed or locked issue blocks new comments. Existing issue fields, comments, and closures remain under human control. Local-only tasks keep progress in their signed checkpoints and handoffs.

## Read an exact proof attempt

Use `captain_project_task_evidence` with a retained `checkout` from the same Git repository, the original `intent_id`, and the selected `receipt_index` from the signed run. The projection carries the task, producer attempt, tested revision and tree, captured base, outcome, receipt digest, and outstanding human checks. It works independently of the task checkout. Older receipts lacking exact revision or timing evidence require a separately verified source for those fields.

The projection version identifies the portable format. Keep the original signed record in Captain custody to verify its authority. Review the selected projection before including it in a shared record.

## Stage and transfer evidence

For repository-native Git custody, add an `evidence` object to the opt-in policy. Set `source_roots` to the repository-relative directories containing selected generated proof. Specify `max_selected_bytes` for a bundle and `max_retained_bytes` for the task's retained staging. The limits include manifest and task-record bytes. Each blob must fit the 9,000,000-byte reader limit. Choose compact reports, metrics, and short representative captures.

1. Call `captain_stage_task_evidence` with the owned task and exact `receipt_index`. Each optional capture specifies its registered `source_path`, logical artifact `path`, `sha256`, `byte_length`, `media_type`, `encoding`, `visibility`, and whether the artifact is `required`. Captain reads only the exact selected bytes and retains the bounded candidate outside the disposable checkout. The source remains available.
2. Preview `captain_publish_task_evidence` using its `stage_id`. Check the actor, immutable manifest digest, selected artifacts, repository visibility, and dedicated evidence ref against the repository's existing workflow triggers. The authorized destination is the configured repository. Public destinations require each selected capture to be public-safe. Local-only captures stay in local custody.
3. Authorize the exact selection through `Approve evidence publication <digest>`. Repeat with `preview: false` and the exact `actor_id`. The signed request keeps its original candidate through an offline overlap or lost response. Begin and Resume report pending work and reconcile eligible prior requests. Retain originals where the provider refuses access, returns different bytes, or fails to prove the evidence ref.
4. From a retained checkout of the configured repository, call `captain_read_task_evidence` with the returned `manifest_reference` as `reference` and the exact evidence `ref`. It verifies every selected artifact by independent retrieval and reconstructs the portable attempt record. Keep the reference and its digest with the surviving task.

Select a compact `scope_summary` and its visibility when the capsule should include a human-readable scope. For a separate integration capsule, supply the exact signed Merge Back `merge.id` and approved `merge.target_base` during staging. Captain verifies the recorded hosted integration against the selected tested revision and projects the PR, landed commit, and retirement disposition. Human acceptance remains tied to the reviewed revision.

An evidence transfer can satisfy custody for the verified selected material. Worktree and artifact retirement still require CAP-001's exact identity, ownership, dependency, and preservation records. For local-only or unavailable hosted custody, use `captain_archive_task_evidence` with the exact registered source paths, lengths, and SHA-256 values. It uses `CAPTAIN_REFERENCE_ARCHIVE_ROOT` and the captured reference policy, then verifies the stored bytes even when the worktree contains authored changes. Staged bytes and signed operational receipts have independent retention.
