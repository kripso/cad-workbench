# FORM/CAD

An agent-driven CAD viewer for Python models built with build123d and Open Cascade. The browser is for inspecting models and sending selected geometry plus a change note to a CLI session.

## Docker deployment

The Compose stack lives in `../deployments/cad-workbench`. It builds the app and serves it privately over Tailscale HTTPS:

```sh
docker compose -f deployments/cad-workbench/compose.prod.yaml \
  -f deployments/cad-workbench/compose.tailscale.yaml \
  --env-file deployments/cad-workbench/.env.prod up -d --build
```

Open `https://cad-workbench.bee-justice.ts.net` from a device on the tailnet. The app container publishes no host port. The container's workspace bind mount is the project directory, so CLI model edits and rendered previews appear in the viewer.

## Modeling with Codex

Tap **Sign in with ChatGPT** in the message field. Copy the device code and complete
sign-in on OpenAI’s page. Return to the app to see the connected account.
Use the account icon to sign out. This is a shared, single-user deployment.
Keep access restricted to trusted devices. Anyone who can reach the workbench
can use the connected account, read conversations and change files.

The picker under the message field shows the newest visible release of each GPT
family from the signed-in account. **Automatic** follows the family marked
as default by Codex. Choosing a family saves that choice on this device.
The next message uses its latest release and preserves the conversation.
Beside it, the thinking picker lists the reasoning levels that model offers.
**Default** uses the model's own default. A level you choose is saved on this
device for that model family and applies from the next message; a level the
model no longer offers falls back to its default.
The model catalog and Codex client share one daily check. It runs on the
first idle status request after 24 hours. Live CAD previews stay independent.
The title at the top switches CAD designs.

Open **Models** to create, import or switch projects. Tap **•••** beside a
model or draft to rename or delete it on all devices. A new name stays in
the library and on downloads across renders. Source filenames and model
IDs stay the same so references and conversations keep working.

**Delete** moves the project to **Trash**. Stop any running turn on that
project first. Files stay on the server until you choose **Trash → ••• →
Delete forever**. You can also choose **Restore** there. Permanent deletion
removes the project's CAD source, imports, appearance, generated files,
workbench chat and attached photos. Separate Codex thread history and
previously downloaded files are unaffected.

Tap a body
or face to include it in your message. Clear the selection to ask about the
whole model. On wide screens, Codex opens beside the model. Drag the divider to
resize it. Your device remembers the split. Use the arrow keys to adjust
the focused divider and Enter or a double-click to reset it. Hide the
sidebar with the top-right button or tap **Codex** to reopen it. On a
narrow screen, use the back arrow to return to the viewer. Suggested
prompts fill the composer for review before you send.
Each model has its own conversation. **Sending…** means the phone is still
waiting for confirmation. Once **Saved** appears, the server has the prompt,
selection, preferences and photos. You can close the app or switch designs
while it works. Stop interrupts a turn and leaves existing edits in place.
A new conversation preserves model geometry.

While sending, the app keeps a temporary copy on the device when storage is
available. If the connection drops, it checks the request ID against the
server when you reopen the project. **Send again** reuses the same ID.
After a server restart, queued requests start automatically for the same
account. If work might already have begun, check the model before choosing
**Retry request**. This resubmits the saved input and can repeat earlier edits.

Tap the floating eye beside a selected part to hide it. In **Parts and
dimensions**, the eye beside each body toggles its visibility. Hold or right-click a body or face to hide the body or isolate it.
**Fit** frames the visible geometry. **Show all** restores the assembly.
Visibility stays with each design for this session and leaves exports intact.
Pins on hidden bodies are excluded from chat until you show those bodies again.

Choose **Move** beside Body and Face, then drag a part to separate it in
the preview. Drag empty space to orbit, or change camera views to move
along a different plane. **Done** keeps the arrangement for inspection.
**Reset parts** restores the assembly. Offsets clear when you switch projects
or load a new revision. They never change the CAD source, measurements,
exports or geometry sent to Codex.

### Personal skills and attachments

Open **Skills** beside Chat and enter a preference in one sentence, or
edit an example. Skills are saved for the connected ChatGPT account.
Use **Only for this design** to restrict a preference. Tap a skill to
edit or delete it, or use its switch to pause it. Changes take effect
on the next message. Skills are not sent with every message: Codex looks
them up when they could affect a request, applies relevant ones, and gives
your direct request priority. A message only notes that skills exist or
changed since Codex last read them. Expand the skill count under a reply
to see what Codex reported using.

When you state a lasting preference or correct Codex in a way that will
likely recur, it may suggest a new skill or an update to an existing one.
The suggestion appears in the chat; nothing is saved until you tap Save.

Use the photo button or paste an image to attach up to four pictures.
The browser converts each to JPEG, up to 1800 pixels on its longest side.
Codex receives the photos with your request. Selections, pinned dimensions
and photos move to the message after a successful send. Photos are kept in
the shared workbench's mounted home with chat history. Clearing the chat
removes its local photo copies. Existing Codex threads have separate history.
Skills and messages are visible to other users of this shared workbench.

### Codex runtime

The image bundles the stable Codex client. While the app is in use, it checks
the official npm registry daily and stages newer stable clients under
`~/.form-cad/releases`. Clients switch only while idle. The app uses a separate
Landlock sandbox helper for the network-disabled `cad_python` tool because
this Docker environment disallows nested user namespaces. The helper does
not select models or handle account sign-in. Codex stores credentials in its home.
Chat summaries and thread IDs persist under the mounted home in `.form-cad/`.
Keep the workspace private. Advanced desktop users can still open the shared
shell from **Models → Advanced**.

The viewer automatically refreshes the project you have open. A render in
another project never switches your view. Open **Models** to move between
drafts and rendered designs or see where Codex is working. Different projects
can run simultaneously. Each has one active turn at a time, and Stop affects
only the open project. The current tab remembers its project on reload.

Use **Import** in the deployed app to pick a solid STEP/STP or STL file up to
32 MB. Originals stay in `imports/` with unique IDs. STEP imports create
`models/<id>.py` with one feature per solid. Keep the original with that source.
STL imports assume millimetres and display a reference mesh. To replace it with
editable geometry, create `models/<id>.py` using the same ID and render it.
The Python model takes precedence and the original mesh stays intact.

Use the share button to export the current model or its printable parts.

### Versions and rollback

Tap the history button beside Share to see earlier versions of the open
model. A version is saved each time the model renders with changed source
and just before each Codex request, so every edit has a state to return to.
Rendered versions show a thumbnail. Choose a version and tap **Restore** to
replace the model source with it and render again. The model you had stays
in the list, so a rollback can itself be undone. Stop a running Codex turn
on that model first. Each version also remembers the body and face colours
last used with it, and restoring brings those back. The conversation is
unaffected, and Codex is told to read the source again on your next message.
A restore from the viewer renders in the same offline sandbox as Codex. If it
fails or runs past three minutes, the source and colours are put back.

Versions hold the Python source and its colours in `versions/<model-id>/`. The newest
50 are kept per model, and **Delete forever** removes them with the project.
STL reference meshes have no versions. From a shell:

```sh
uv run cad versions <model-id>
uv run cad restore <model-id> <version-id>
```

## CLI modeling workflow

Each model lives in `models/<model-id>.py`. Its `build_model()` returns a `CADModel` containing named `CADFeature` BREP shapes. Models and imported files in `imports/` belong to your installation: git ignores them, and a new checkout starts with none.

A feature can set `opacity` for a see-through part, `finish` (`smooth`, `pebbled` or `cork`) for its look in the viewer, and `printable=False` to keep a purchased part out of the parts ZIP and print exports. A model can set `preview_angular_tolerance` for smoother curves in the viewer.

```sh
uv run cad models
uv run cad validate <model-id>
uv run cad render <model-id>
```

The viewer refreshes from `public/generated/` after each render. Exports include STEP, BREP, STL, glTF, selectable body/face meshes, and a print-oriented `parts.zip`.

### Visual checks in Codex

Each render saves orthographic `front.png`, `top.png` and `iso.png` under
`public/generated/models/<model-id>/`. The PNGs are drawn on the CPU from
the assembled meshes in millimetres. They use model colours, independent of
viewer overrides, hidden parts and temporary offsets.

The workbench sends these views to the selected image-capable Codex model
after a successful render in its conversation. A local CLI render makes
no model request by itself. The next message in that design includes the
latest views if Codex hasn't seen that revision yet. Images use model
context. They help check appearance and alignment, while exact dimensions,
interference and internal geometry still require CAD checks.

### Reopening a draft and looking up references

Once the server accepts a message, the turn runs there even when the app
closes. Open **Models** to find saved drafts and read replies that arrived
before the first render. The last project is remembered on the device.
Closing the app does not send another message or resume a finished turn.

Codex can search the live web and use public product links for specifications
and drawings. It can also view a public HTTPS product preview or direct
photo. Sites that require a login or block automated requests may still
need an uploaded image. CAD scripts stay offline.

## Local UI development

```sh
uv sync
uv run cad render-all
npm ci
npm run dev -- --host 0.0.0.0 --port 5175
```

The local Vite preview does not include the Codex, import, project management or terminal services. Use the Docker deployment for the complete workbench.
