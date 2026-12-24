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

## Observe a Project

To include a GitHub Project observation, add a `project` object to the opt-in policy. Set `owner_type` to `user` or `organization`, and provide `owner_login`, `number`, `node_id`, and the Project's own `visibility`. Optionally configure a `status_field` with its exact `node_id`, `name`, and the explicit `allowed_option_ids` list.

Captain verifies the issue's membership and reports the configured status value when GitHub provides complete evidence. Archived items remain associated. If membership or the field can't be verified, the task still carries its issue reference and a separate Project status. Keep Project field edits in GitHub so humans remain in control of those values.

## Publish a new issue

1. Run `captain_publish_task_issue` with `preview: true`, the owned `intent_id` and `session_id`, the verified checkpoint's `head`, `tree`, and `command_sha256`, and the proposed `public_text` containing `title` and `body`.
2. Review the exact title, body, repository visibility, actor, checkpoint, and approval digest. In the active Codex session, send `Approve issue publication <digest>` so the installed hook can capture the exact authorization. Keep private paths, logs, notes, prompts, and user data out of any public selection.
3. Repeat the selection with `preview: false` and the preview's `actor_id`. Captain records the attempt before creating the issue and verifies the observed identity. A delayed or lost response is reconciled by task scope, including during a later Begin or Resume. An uncertain attempt stays pending until its effect is verifiable. Repeating the operation cannot create another issue for that scope.

Use the ordinary draft publication and qualification workflow for the PR. Integration and acceptance continue to follow their existing signed gates. Keep outstanding QA with its owner and reproducible instructions even when the code has landed.

## Read an exact proof attempt

Use `captain_project_task_evidence` with a retained `checkout` from the same Git repository, the original `intent_id`, and the selected `receipt_index` from the signed run. The projection carries the task, producer attempt, tested revision and tree, captured base, outcome, receipt digest, and outstanding human checks. It works independently of the task checkout. Older receipts lacking exact revision or timing evidence require a separately verified source for those fields.

The projection version identifies the portable format. Keep the original signed record in Captain custody to verify its authority. Review the selected projection before including it in a shared record.
