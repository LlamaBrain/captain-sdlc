# ADR-0026. Authorize repository effects and retain each instruction

## Decision

Captain governs changes to enrolled repositories and release custody. Classify the requested effect before reading implementation authority. A missing permit can explain a denied governed edit. It cannot explain a rejected inspection, unsupported command, failed checkout check or publication request.

Permit ordinary literal inspections, client-authorized coordination, disposable output and workspace development independently. Resolve the active signed session when crossing from a primary checkout to an owned build. Check the project entry point against the committed manifest. Retain the client's filesystem, executable, communication and network restrictions. Treat every stage in a command as a separate effect. Send ambiguous execution through a reviewed project check. Use the dedicated Git operations for indexing, committing, merging and publishing. Keep the server responsible for exact object, revision, lease and human authority checks.

The hook cannot contain arbitrary program execution. Repository tests, compilers, Git configuration, executables and checked-in build scripts are trusted project inputs and can themselves run code. Execute untrusted projects in an isolated environment with separate credentials and a restricted writable filesystem. Never use a permissive shell fallback to simulate isolation.

UserPromptSubmit authenticates each instruction. A turn groups messages for transport. The original source and subsequent signed records retain separate identities. Replaying a delivery must preserve its order and cannot restore revoked authority. Resume the applicable task under its current lease. Surface eligible queued work through the connected client. Stop still verifies proof and handoffs. Independent maintenance of one hook leaves the other two operational.

## Qualification

Run focused regressions while editing. One Windows release ticket covers the built distribution, launcher, full package suite and both smoke chains. Record outstanding work after 25 minutes. Fail at 30 minutes including setup and any retained gate time. Never accept incomplete coverage or reuse success across a change to the inputs. A connected installation requires a separate observation of all three hooks, service identity and CLI identity. Record partial states explicitly.
