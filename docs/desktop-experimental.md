# Experimental Codex Desktop adapter

The Desktop adapter is an optional, version-sensitive integration. It uses the
user's separately installed Codex Desktop and App Tools component. This
repository does **not** bundle the Desktop helper, plugin, or other Codex
Desktop binaries, and it does not claim a stable public API for that local
component.

## Prepare and start

1. Install and authenticate Codex Desktop on the same Windows account that
   will run this project.
2. From the project directory, prepare the pinned adapter and create a
   dedicated Feishu/Lark bridge profile. Choose an absolute local workspace
   path and use the app ID from your own bot application:

   ```powershell
   node .\src\cli.mjs desktop prepare
   $workspace = Join-Path $env:USERPROFILE 'FeishuCodexDesktopWorkspace'
   node .\src\cli.mjs desktop profile create --agent codex --workspace $workspace --app-id 'cli_REPLACE_WITH_YOUR_APP_ID' desktop
   ```

The profile command prompts for the app secret interactively. Do not pass it
with `--app-secret` or place it in a command line, config file, or issue. The
profile and its credential live in the dedicated private store under
`<data-root>\desktop\bridge`; this is separate from the office assistant
profiles and the user's global Lark CLI config. The sample config sets
`desktop.profile` to `desktop`, matching the final profile argument above. If
you choose another profile name, set `desktop.profile` to the same value in
the private project config.

3. In the private project `config.json`, set `desktop.chatId` and
   `desktop.threadId` to the intended destination and explicitly set
   `desktop.enabled` to `true`. Keep `desktop.relayCommentary` set to `false`
   unless you have reviewed and intentionally enabled that optional forwarding
   behavior.
4. Start the adapter in the foreground:

   ```powershell
   node .\src\cli.mjs desktop start
   ```

`desktop prepare` validates the pinned upstream adapter and generates a local
copy under the private data root. `desktop profile` manages upstream profiles
inside the dedicated private bridge store. `desktop start` runs the generated
adapter with that store's private config and profile; it does not use the
office profile or the global Lark CLI profile. Arguments after `desktop start`
are passed as upstream `run` options. Config overrides and command-line app
secrets are rejected. It does not install or configure the separate Codex
Desktop application.

When App Tools exposes model and thinking controls, the relay supplies
`gpt-6.2-sol` with `high` reasoning effort by default. Set `model` and
`reasoningEffort` under `desktop` or `group` for the corresponding route.

Use `doctor` to inspect local prerequisites. A successful check does not prove
that the desktop component is compatible or that a message will be delivered.

## Automatically connect a group when the owner adds the bot

Enable the Feishu bot event `im.chat.member.bot.added_v1` in the same application
that runs the Desktop bridge. The event uses the bot scope
`im:chat.members:bot_access`. Publish the change in Feishu and keep the existing
message-receive and bot-send permissions. The bridge also needs its existing
group read access to verify the group and current bot membership.

Set `FEISHU_CODEX_AUTO_GROUP_ONBOARDING=1` in the Desktop bridge's launch
environment. The feature is off by default. It uses the existing WebSocket and
the verified local Codex App Tools connection. The local account needs an
existing linked Desktop chat as the trusted anchor and an App Tools version
that exposes `create_thread`. Codex Desktop must be running.

When the verified application owner adds this bot to an internal group, the
bridge creates a local Codex chat with a distinct workspace, registers the new
group, verifies the chat can be read, then sends one group message saying it is
ready. By default, any human member of a newly connected group can start a
task by mentioning the bot. Management commands require the verified owner.
History queries start at activation time. Existing bindings retain their saved
authorization. Workspaces separate stored group content and routing;
the desktop chat retains its host and tool permissions.

The private `onboarded-groups/<chat-id>/onboarding.json` records creation and
message receipts. When an API call has an uncertain outcome, check that record,
the Codex sidebar, and the group before manually retrying. Automatic processing
stops at an uncertain submission to avoid duplicate chats or messages. A new
invite to an already connected group does not send another readiness message.

## Recovery after Desktop updates

After updating this project's source, run `node .\src\cli.mjs desktop prepare`
again and restart the Desktop adapter. Preparation updates its generated private
runtime; it does not recreate the bot profile or its credentials.

On Windows, a missing Codex executable previously discovered under
`%LOCALAPPDATA%\OpenAI\Codex\bin\<version>\codex.exe` can be resolved again
from that installation's direct version directories. Recovery requires one
valid executable, stays inside the installation's real directory, and rejects
linked candidate directories or files. Existing executables and explicit
`tools.codex` choices are preserved. No profile or credential is rewritten.
If no unique executable can be established, inspect the installation and
configure the intended tool/profile path explicitly; recovery fails instead
of guessing which version to execute. This applies to the Desktop adapter;
Office assistants retain their separate verified executable bindings.

If an App Tools update removes a saved `server.mjs`, the Desktop adapter can
resolve a replacement only when that missing path names a stable version under
the user's `.codex` cache or an absolute `CODEX_HOME` cache. It chooses the
highest available stable version in the same cache, compares version numbers
numerically, and rejects linked candidate version directories or scripts and
paths that escape the cache's real directory. Missing custom script paths still
fail. Resolution runs again before starting the MCP subprocess, so an update
between client creation and connection is also covered. Saved chat bindings and
credentials are preserved; endpoint ownership and exact thread checks remain
required.

When its saved App Tools endpoint disappears, discovery can order a valid
`CODEX_APP_TOOLS_PIPE_PATH` hint from the process environment within the same
pipe namespace. The pipe must still be enumerated and pass the existing
process-owner and anchor-thread checks. An existing preferred endpoint retains
the six-candidate fast path. If it is absent or fails its anchor check, recovery
within its saved namespace examines the complete candidate set, up to 32
pipes. Every ownership record must be present and unique, every candidate must
be verified, and all candidates must belong to one trusted Desktop process.
The exact local Codex thread ID is then checked with `read_thread`, using at
most eight concurrent probes within the existing 20-second deadline and
shutdown reserve. An environment hint only affects candidate ordering.

An oversized, unverifiable, ambiguous or slow candidate set remains blocked.
Without a saved namespace, the existing cross-namespace unique-endpoint
discovery policy still applies. This is bounded recovery for the supported
Desktop component, not a stable public transport contract.

## Data and limits

### Optional group member images

Group member image generation/editing is disabled by default. After the group
owner explicitly approves it, set `memberImagesEnabled: true` in the private
group control configuration (or private project `group` settings). The existing
group must already be enabled and bound to its intended bot app, owner and
workspace; member participation also requires `respondToOwnerOnly: false`.
The image gate accepts only the control loaded with the running bot's matching
app binding. A real user must actually mention that bot in the configured group;
quoted mention text, group history and slash commands cannot grant capabilities.

Members still use ephemeral Codex runs, a read-only sandbox, no session resume,
ignored local rules and disabled shell/code execution, apps, plugins, MCP,
browser, private history and administrative tools. Only native image generation
is enabled for this opt-in path. The image profile enables the required local
registered-tool host while general code mode remains disabled. The child receives
a bounded environment
allowlist for OS/runtime, provider and transport settings, without Feishu or
Desktop App Tools credentials. This option does not grant group management or
general external write permissions.

The host reads back the triggering message and verifies the sender, group and
actual mention. Accepted image references come from that message or verified
images in this group's supplied recorder context. It stages them into a unique
`input/<request-id>` directory and passes them as image inputs; arbitrary files
and other groups' references are excluded. A manifest tracks input hashes and
generated artifacts under this group's workspace.

Completed native image events with a real `saved_path` register output first.
Some CLI versions omit those events from `exec --json`; after a successful,
uninterrupted run, compatibility collection uses only that ephemeral run's raw
`thread.started` UUID to inspect the first level of its own
`generated_images/<thread-id>` directory for `exec-<UUID>` images. Conflicting
thread IDs block this path. It never searches the whole cache, selects the latest
file or reads an image path from final prose. Collection considers at most 64
matching candidates, with a shared limit of 8 images / 128 MiB total and 64 MiB
per image across both event and compatibility paths.

The host checks native image roots, symlinks, creation time, byte limits, image
signatures and content hashes, then copies validated output into
`output/<request-id>`. Final prose cannot nominate a path for upload. Return uses
the existing group media outbox and the original triggering message; stopped,
failed or timed-out runs do not enter the image return branch. Uncertain sends
retain the existing no-automatic-duplicate behavior.

Run `desktop prepare` and restart after updating the source so the generated
adapter includes the integration. Native event formats and tool availability
depend on the installed Codex version and provider. Static source review does
not prove image generation or delivery: verify a real authorized request and
its returned image separately. If no validated artifact is produced, the bridge
reports that the image task remains incomplete.

Historical thread pagination uses a 20,000-character per-item read limit to
match the Codex Desktop App Tools API limit.

### Long-task topic replies

Set `taskReplyMode` to `long_tasks_in_thread` for the existing connection:

- Linked direct message: private project `desktop` settings or
  `<data-root>/desktop/desktop-control.json`.
- Configured group: private project `group` settings or its group-control file.
- Office native direct message: the assistant's existing
  `<assistant-bridge-home>/native-desktop-control.json`.

A control-file value overrides its project setting. Missing or unknown values
use `inline`. This routes clear work requests from the main timeline into a
new Feishu topic while retaining the same bound native Codex Desktop thread.

Routing uses only the current message text. It opens a topic for a clear action
paired with a named deliverable, or an explicit request such as “开个话题”.
Routine chat, vague requests, questions about how to do something, quoted text,
attachments, group history and run duration do not qualify. “别开话题” and
“群里直接回” opt out for a new main-timeline request. A message that already
has a thread stays in that topic, even if its text asks for an inline reply.

This setting affects newly accepted requests and does not move existing cards
or change the saved reply route of work already in progress. After updating the
source, run `desktop prepare` and restart the adapter to use the new policy.
For Office native execution, use the normal per-assistant stop/start lifecycle.

A linked private topic follow-up first passes the existing access policy and
strict bot app, owner and root catalog binding checks. Its execution uses the
original private root scope; the Feishu topic IDs are retained only as reply
metadata. Binding mismatches stop that intake. Commands in this bound scope
are handled by the same native thread: `/stop` requests stopping unfinished
work, `/status` reports its actual state, and session-changing commands cannot
alter the fixed binding. Legacy buttons for that private chat are ignored;
configured group controls retain their existing rules.

The selected reply route is saved before the first progress card. New threaded
private requests suppress the extra completion notification, including after an
inline downgrade. The final green completion card is retained. Only an explicit
numeric Feishu rejection `230071` or `230072`, with no message receipt and no
previous card, can permit one inline reply after persisting the new route.
Timeouts, unknown failures and missing receipts cannot trigger a second create.
After a restart, a saved card-create intent without a receipt remains uncertain;
no replacement card, final text or media is sent for that request. Existing
saved requests retain their prior routing policy.

These changes have source and syntax review only. Generator execution and real
Feishu topic delivery still need separately authorized acceptance evidence.

### Completion notifications (v0.1.1)

Set `desktop.notifyCompletion` to `true` in your private project config to
receive a separate short text message after a linked direct-chat request has
its final card confirmed and its final-media handler completed. The message
includes a documented link to open the same chat. This creates a new chat
message rather than only editing the existing card; notification banners and
sounds still follow your Feishu and operating-system notification settings.

The option is explicit in the new example config and disabled when absent.
It applies to newly accepted inline direct-chat requests; it does not notify groups
or replay old completed requests. Sending intent and receipts are persisted.
An ambiguous send result is marked uncertain and is not automatically sent
again. This avoids duplicate reminders at the cost of a possible missed
reminder if the network outcome is unknown. A notice failure does not rerun
the model or replace its successful final answer.

Large-image resizing is optional and requires an installed `sharp` module.
Install it locally without changing the release lockfile with
`npm install --no-save --package-lock=false sharp`, or set `tools.sharp` to the
absolute path of an existing module entry. Text routing and ordinary file
handling do not require this optional image-resizing dependency.

The adapter targets the chat and thread IDs in the private project config.
Keep those identifiers and any local adapter state out of source control.
Enabling the integration can send Feishu message content to the configured
Codex Desktop thread. Optional commentary forwarding is off in the sample
config; review the destination and content before opting in.

Feishu office-record mirroring is prompt-based: each mirrored record is sent
to the configured thread as an instruction to display it. It is not a
read-only transcript or a UI-only copy, and the prompt wording cannot guarantee
that the assistant will take no action.

The external App Tools component and its local communication path can change
between desktop releases. The adapter may require a compatible installed
version and may need an update after a Desktop or App Tools change. There is no
compatibility matrix, uptime commitment, exactly-once delivery promise, or
long-term support guarantee for this experimental integration.


## Explicit supplemental group bindings

The experimental Desktop adapter can route additional Feishu groups to distinct
existing native Codex chats while keeping the configured private chat and the
original `group` integration. This feature is opt-in through
`<data-root>/desktop/supplemental-groups.json`; a missing registry enables no
additional group. Keep the registry, control documents, history, outboxes and
request state in private storage outside this source checkout. Do not commit
real group IDs, owner IDs, app IDs, thread IDs, names or machine paths.

The registry is a schema-version-1 object with `enabled: true`, `appId`,
`ownerOpenId`, a nonempty `reservedThreadIds` array, and a nonempty `groups`
array. App and owner must equal the running bot's verified identity. Reserved
threads must include every unrelated native chat that must remain unavailable
to these bindings. The adapter also reserves the configured private and legacy
group chat/thread IDs. At least one configured reserved chat and thread is
required. Each group entry uses the following fields:

| Field | Meaning |
| --- | --- |
| `groupId`, `groupName` | Explicit Feishu group identity; IDs and names must be unique in the registry. |
| `appId`, `ownerOpenId` | The same verified app and owner as the registry. |
| `threadId`, `anchorThreadId` | Existing native execution chat and trusted endpoint discovery anchor, expressed as UUIDs. Execution chats must be distinct from all reserved and other bound chats. |
| `approvedAt`, `effectiveFrom` | Canonical UTC ISO timestamps, already effective, with effective time at or after approval. |
| `groupWorkspace`, `dataDir` | Distinct absolute paths for shared inputs/outputs and private recorded history. Content roots cannot overlap one another across bindings. |
| `recorderControlPath`, `controlPath`, `statePath`, `mediaStatePath` | Distinct absolute private file paths; none may be inside a content root. |
| `nativeTargetWorkspace` | Optional absolute native destination used only as routing context; it does not grant permissions or change the existing native chat. |

The recorder control document must use `schemaVersion: 1`, `enabled: true`,
matching `groupId`, `groupName`, `ownerOpenId`, `botAppId`, `groupWorkspace` and
`dataDir`, plus `historyIdentity: "user"`, `requireMention: true`,
`groupModel: "gpt-6.2-sol"`, `groupReasoningEffort: "high"` and
`taskReplyMode: "long_tasks_in_thread"`. Its `trustedMemberTasks` object must
contain `enabled: true`, `allowedSenderMode: "all_group_members"`, an empty
`allowedSenderOpenIds` array, and the matching `groupId`, `appId`,
`desktopThreadId`, `approvedAt` and `effectiveFrom`. The native Desktop control
at `controlPath` must contain the exact `threadId`, a valid installed Codex App
Tools `pipePath`, `taskReplyMode: "long_tasks_in_thread"` and completion
notifications disabled (`notifyCompletion` must not be true). Registry and
control documents must be regular files, not symbolic links, and each is
limited to 4 MiB. Paths are intentionally supplied only in private files;
no binding is created from a group message or discovered automatically.

Create the authorized workspace, history directory and private control/state
parent directories before starting the adapter. Each binding keeps its own
history database, dispatcher state, media outbox and command receipts. New
state requires matching group/app/native-chat/owner/anchor and source
sender/mention/time/activation evidence. Invalid supplemental state blocks
that binding rather than replaying uncertain work or using a CLI fallback.
Pending command receipts are in memory; uncertain sends are never retried
automatically. A malformed registry fails group routing closed while preserving
the reserved legacy/private paths.

A real human member must actually mention the bot, and the message must be at
or after the recorded approval and effective times. Every accepted request
continues the existing native chat with its actual tools and permissions. The
shared group workspace governs staged attachments and returnable files; it
is not a sandbox around the native chat. Only the verified owner can use
`/help`, `/status` and `/stop`; `/stop` requests cooperative stopping in that
same chat and does not prove forced interruption. Other slash commands cannot
reset, switch, restore or create chats. Cards in this scope do not execute
callback commands.

The standard progress card and long-task topic policy apply per request. Only
content inside that request's exact `feishu-reply` markers is eligible for
forwarding; unrelated Desktop progress and tool activity are not relayed.
Images and ZIP deliverables must resolve inside the bound group workspace,
and the media outbox rechecks source group and sender evidence before sending.
Attachments are staged under `input/feishu-attachments`; model instructions
request deliverable copies under `output`. History remains untrusted reference
material and incomplete synchronization is disclosed to the model.

This change has only static validation in its authoring session. A syntax check
or successful preparation does not establish native endpoint availability,
real mention routing, topic behavior, final delivery or attachment readback.
Those require separately authorized live validation with the intended bot,
group and native chat.

### Updating rich-text replies

A group Desktop control can opt new requests into `presentationMode:
"streaming-body"`. Each new request creates one headerless Card 2.0 reply in
the source message's topic. It shows only Markdown body content, updates that
same message as public progress arrives, and replaces its content with the
final answer. There is no task-card header, colored status panel or second
final-answer message. Its underlying message type remains `interactive`.
Updates follow the monitor's roughly five-second interval; this is not a
token-by-token stream. Existing completion mentions stay enabled and, for
this mode, are sent inside the same topic.

The request stores its presentation mode and message receipt. Existing card
requests retain their original presentation after a configuration change.
An uncertain initial create is never repeated. Resume verifies the saved
message's sender, group, source, card type and body marker before updating it; safe retries
replace only that same message. Topic rejection does not fall back to a group
timeline message. Generated images and files retain the existing media outbox.

The earlier `streaming-post` approach uses the ordinary message editing API,
which is limited to 20 edits and a tenant-admin-defined editing window. It is
not suitable for long tasks. A pending legacy post can move to one new body
card only after the platform explicitly returns `230072` or `230075`. The
migration intent is persisted before creating the replacement in the same
topic; its new receipt becomes canonical in the same state write. Unknown
creates are never repeated. The old message remains as history and the task
itself is not replayed. Existing card requests keep their original format.

### Oversized native turns

An image-heavy native turn can exceed the official `read_thread` size limit
even with one turn per page. After that explicit size error, group dispatchers
can read exact pending-request reply/progress envelopes from the bound local
Desktop rollout. The normal API remains the primary source and the existing
monitor, card transport and media outbox remain the only delivery path.

The compatibility reader verifies the session ID and regular local path,
rejects symbolic links and ambiguous files, and accepts only public assistant
messages with complete request-specific markers. It never returns reasoning,
tool output, user messages or text outside those envelopes. Reads are bounded,
streamed and cached by file identity and offset. A large cold file is read
across bounded calls; no candidate is returned before catching up with its
current snapshot. It does not edit sessions or recover terminal/uncertain
requests. If the local format changes or the file is unavailable, delivery
remains unconfirmed.

For multiple complete envelopes belonging to the same request, the latest
public message in the newest turn takes precedence. This lets a correction replace
an earlier result before delivery, including a truthful acknowledgement that
the user already delivered an artifact manually.
