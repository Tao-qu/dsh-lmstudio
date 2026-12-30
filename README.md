# dsh-lmstudio

[简体中文](README.zh-CN.md) · [Download v1.0.1](https://github.com/Tao-qu/dsh-lmstudio/releases/tag/v1.0.1) · [Configuration and testing](docs/guide.md)

Choose a local **LM Studio** model in the [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) model picker. Keep the conversation, file attachments, permissions and tools in DSH. The plugin runs inside DSH and connects directly to LM Studio on the same computer.

![Two local models in the DeepSeek Harness model picker](docs/picker.png)

**Upgrading from v1.0.0?** If DSH lists the plugin as inactive after an update, use the offline command below to install v1.0.1. Keep your profile and model files. No version exemption is required.

## Everyday tools in 1.3

Build this version with `npm ci && npm run build && npm pack`. The download links below point to the earlier public release. Add `dailyTools: true` under the existing LM Studio plugin's `config` in the active profile, then restart DSH. It is off by default.

Use Standard mode. Ask in ordinary language or mention the service and action. On compatible DSH 0.4 hosts the plugin narrows large native menus before DSH budgets a step. It keeps common file tools, matches names and intent, and ranks specialist descriptions locally. If a tool is missing, the model can use `lmstudio_find_tools` to make matches available on the next step. A follow-up like “continue” retains the selection. A new topic clears discovery results. Ask for **all tools** to use the full menu allowed by the preset.

Selection is heuristic and does not grant permissions. Small menus, PTC and other providers retain their native catalogs. Older hosts or an occupied execution-host registry use request-only filtering, so DSH can still count the full menu. See [how it works](docs/guide.md#daily-tools).

## Get started

1. In LM Studio, download a chat model and start the local server in **Developer**. Enable just-in-time loading or load the model yourself.
2. [Download the plugin archive](https://github.com/Tao-qu/dsh-lmstudio/releases/download/v1.0.1/dsh-lmstudio-1.0.1.tgz) to a stable directory. Leave it compressed. In DSH Desktop, open **Plugins → Install third-party plugin**, enter the full path to the local file and restart if prompted.
3. Open **Settings → LM Studio**. Start with `http://127.0.0.1:1234/v1`. If your server requires a token, enter it in **Connection settings**. Save and test the connection.
4. Open a new chat and choose **LM Studio → your model**. The first message may take longer while the weights load.

You can also paste the [archive URL](https://github.com/Tao-qu/dsh-lmstudio/releases/download/v1.0.1/dsh-lmstudio-1.0.1.tgz) into DSH. If that download times out, use the local file as above. For CLI installation, quit Desktop, save [SHA256SUMS](https://github.com/Tao-qu/dsh-lmstudio/releases/download/v1.0.1/SHA256SUMS) beside the package and run these commands in that directory.

```sh
shasum -a 256 -c SHA256SUMS
dsh plugin --profile desktop add --offline --ignore-scripts "$PWD/dsh-lmstudio-1.0.1.tgz"
```

## Everyday use

- **Refresh models** after adding a model. Search the list, hide duplicate entries or set shorter display names. Checking the connection and browsing the list leave the weights unloaded.
- **Set limits per model.** Adjust context length, output cap and supported reasoning levels. Image and tool support follow LM Studio’s model metadata.
- **Switch between local models.** Optional on-demand scheduling reuses a loaded instance, merges simultaneous loads and can reclaim idle instances after LM Studio reports insufficient resources. It never replays a generation.
- **Keep control.** Scheduling starts off. When enabled, the plugin protects manually loaded instances by default. A per-model setting can protect a model or opt its manual instances into eviction.

<details>
<summary>Preview the settings panel</summary>

![Per-model settings and scheduling in DeepSeek Harness](docs/settings-en.png)

Screenshots use a test catalog. Your model names, limits and port may differ.
</details>

## Compatibility and privacy

We tested v1.0.1 on Apple Silicon with DSH Desktop 0.4.0-rc.2 and LM Studio 0.4.32+3. The existing 0.2 compatibility range is retained. The 0.3 series is untested. The plugin uses DSH's bundled pi-ai adapter. Check compatibility after DSH updates. Other operating systems have not been validated.

The provider connects only to loopback HTTP endpoints. DSH stores the credential. The plugin does not open a port, download weights, collect telemetry or fall back to cloud providers. DSH tools, integrations and other providers have their own permissions and network behavior.

See the [guide](docs/guide.md) for installation checks, scheduler behavior, limitations, offline verification and removal. This is an independent community project.
