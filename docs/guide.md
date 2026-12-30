# Configuration and verification

## What the plugin owns

DSH runs the host and settings panel, stores credentials, manages the session and decides which tools can run. LM Studio runs inference and enforces loading limits. The plugin maps the local catalog to DSH and sends requests through the pi-ai adapter shipped with DSH.

Only chat-capable entries (`type: llm`) from [LM Studio's catalog](https://lmstudio.ai/docs/developer/rest/list) appear. The key identifies the model. Two different keys can refer to the same weights. Hide one in settings to remove the duplicate from the picker. A model's ability to process images, honor reasoning levels or call tools depends on its engine and template.

## Connection

The default is `http://127.0.0.1:1234/v1`. HTTP loopback is supported on 127.0.0.1, localhost and ::1. The host and LM Studio must run on the same computer. Discovery reads `/api/v1/models`. Generation uses `/v1/chat/completions`.

**Save and connect** probes the new endpoint before changing the profile. A changed origin cannot silently borrow the previous key. If you use authentication, create a local API token in LM Studio and enter it in the DSH settings panel. Without authentication, leave the key blank. The plugin does not send the stored value back to the panel. Disabling the saved key leaves it in DSH's credential store. Revoke tokens you no longer use in LM Studio.

Advanced users can adapt [the example profile patch](../examples/desktop.yml). The credential field holds a reference name. For a headless profile without a credential service use the matching launch environment variable. The built-in provider identifier is `mac-local` for compatibility with earlier sessions. A manually configured provider with that exact route must be removed or renamed before activation.

## Limits and switching

Set the context budget no higher than the actual window in LM Studio. An unloaded model without a preference starts with an 8192-token budget. The advertised architecture maximum is only a ceiling. The active instance can lower the budget. A model's normal output cap is 4096 tokens, reduced when necessary. DSH may reserve additional space for history and images.

Refresh the list after changing a model in LM Studio. Changes to limits do not resize an already loaded instance. If you need a larger window, let the old instance unload or eject it when idle, then refresh. The provider never selects a default model on your behalf.

## Optional scheduling

With scheduling disabled, loading follows [LM Studio's JIT and auto-eviction policy](https://lmstudio.ai/docs/developer/core/ttl-and-auto-evict). Turn on **On-demand scheduling** to let this DSH process coordinate its local model requests. The feature requires the official `lms` CLI under `~/.lmstudio/bin` serving the configured port.

- When a request arrives, check the current catalog and `lms ps --json`. Reuse a matching instance. Concurrent requests for the same cold model share one load.
- Explicit loads use an instance identifier, the requested context, a single inference slot and a 300-second idle timeout. Existing LM Studio preferences are left alone.
- Only a recognized resource refusal from the loading command admits eviction. The plugin checks ownership, local-device identity, activity and queued requests before unloading one exact instance. It confirms removal and retries loading. Inference, including streamed content and tool calls, is never replayed by the scheduler.
- **Automatic** only reclaims idle instances created by the current scheduler. **Protected** prevents plugin-initiated eviction. **Include manual loads** additionally permits reclaiming an idle instance of that model without a TTL. LM Studio may independently expire idle instances. Other apps can start work between the last status check and unload because the API lacks an atomic idle-only operation. Protect shared models.
- The normal busy wait is 60 seconds. The most recent 15 seconds of use receive preference when choosing among eligible combinations. Set `scheduler.waitSeconds` or `scheduler.graceSeconds` to change these intervals.

### Capacity estimates

Default behavior is to free the least recently used eligible instance and re-evaluate. A second strategy is available if you know the budget for your local model pool. Under `scheduler`, set `budgetMiB` and optionally `footprintsMiB`, a mapping of exact model keys to measured MiB for their configured windows. Values must be positive integers. They guide selection only after LM Studio refuses a load.

Missing footprints can come from explicit HIGH-confidence CLI estimates. With incomplete data the plugin falls back to individual LRU eviction. File size is never treated as freeable memory. With reliable inputs the planner minimizes instance count, recent-use disruption, excess capacity and measured reload time. Selection is exhaustive up to 16 eligible instances and bounded for larger sets. The scheduler rechecks after each unload and stops as soon as loading succeeds.

## Troubleshooting

| Symptom | Check |
|---|---|
| Empty list | Start the server, check the port and token, then refresh. Confirm you have a downloaded chat model. |
| Model missing after removal or rename | Select another available model. Renaming the display label keeps the model key intact. |
| CLI unavailable | Install the official CLI or leave scheduling off and use LM Studio's own loading strategy. |
| Resource refusal | Check for protected or busy instances. An individual model that exceeds the guardrails may need a smaller configuration. |
| Authentication error | Verify the token for this particular address. Avoid sharing request logs or a credentials file when reporting an issue. |

## Build and test

The repository ships compiled JavaScript for direct installation. Use Node.js 22.19 or later for development. There are no npm runtime dependencies. DSH supplies host modules.

```sh
npm ci --ignore-scripts
npm test
npm pack --ignore-scripts
```

`npm run check` also checks that the prebuilt files match the TypeScript sources. The following integration tests use disposable DSH profiles and a local simulator. They require macOS and DSH Desktop. The UI test also requires Chrome and Playwright available to Node.

```sh
python3 -IB scripts/acceptance.py "$PWD/dsh-lmstudio-1.3.0.tgz"
python3 -IB scripts/scheduler-acceptance.py "$PWD/dsh-lmstudio-1.3.0.tgz"
python3 -B scripts/tools-acceptance.py "$PWD/dsh-lmstudio-1.3.0.tgz"
python3 -B scripts/verify-ui.py "$PWD/dsh-lmstudio-1.3.0.tgz"
```

To check a downloaded release, place the archive and `SHA256SUMS` together and run `shasum -a 256 -c SHA256SUMS`. For an offline install, quit DSH Desktop and use `dsh plugin --profile desktop add --offline --ignore-scripts "$PWD/dsh-lmstudio-1.3.0.tgz"`. Keep the archive in a stable directory.

## Removal

Select a different provider first. Use DSH's plugin manager or quit Desktop and run `dsh plugin --profile desktop remove --offline --ignore-scripts dsh-lmstudio`. Remove only the `lmstudio` entry from the profile patch if retained. Sessions and weights are owned by their respective applications.


## Checking a DSH upgrade

DSH checks the `engines.dsh` range in the installed archive at startup. If the installed plugin is listed but inactive, check the version warning before editing credentials or downloading models again. A newer build inside a supported range normally needs no plugin release. A new host line should be verified before extending the range.

For 1.0.1, the previous baseline was 0.2.2-rc.5. The new acceptance target was 0.4.0-rc.2. The 0.3 series was not tested. Avoid permanent version exemptions. Use the integration commands above with the new CLI and a clean profile, then check the model picker, switch between unlike windows, and send an image. A passing catalog check alone can miss incompatible compaction or attachment APIs.

## Daily tools

The opt-in `dailyTools` setting targets LM Studio models advertising tool use. A large native menu has at least 40 entries including `bash` and `read`, without `run_code`. Unknown extensions, explicitly deferred definitions and already loaded MCP entries are retained. Each search is limited to five non-deferred matches, with ten recent discoveries retained in memory. Explicit names and essential tools can exceed the soft 12,000-character specialist budget. This heuristic does not estimate model tokens.

On compatible hosts, the plugin listens to `agent/inbox/claimed` and supplies a scoped view through `tools.setHosts`. It preserves the root's ordering and definition identities. The finder returns tool names and never invokes them. Normal DSH step checks and approvals still apply. Switching providers bypasses the local selection. Short follow-ups preserve intent while unrelated user turns reset it. Discovery state is transient. After a restart, name the service again if needed.

If the host lacks this interface or another plugin already owns the registry, the adapter can still filter outgoing local requests. The fallback has no finder and does not change host accounting. Use **all tools** to request the original menu for a task. Use **dailyTools** set to **false** and restart to disable both paths.

Run the large-catalog integration test on macOS with `python3 scripts/tools-acceptance.py dsh-lmstudio-1.3.0.tgz`. It uses mock endpoints, a synthetic tool bundle and disposable DSH profiles.
