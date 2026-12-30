# Changelog

## 1.3.0

- Select tools for eligible local agents before step capture with DSH 0.4 host APIs. Keep request-side fallback for other supported hosts.
- Rank candidates locally with Chinese bigrams and BM25. Bound discovery state to one agent and task.
- Add a read-only tool finder. DSH validates and executes the original tool on a subsequent step.
- Exercise discovery, denied undeclared calls, topic changes and cloud catalog isolation in a disposable profile.

## 1.1.0

- Add opt-in local tool selection for large DSH menus. Keep file tools, ongoing calls and explicit full-tool requests available.
- Skip standalone catalogs for inactive specialist tools on local requests.

## 1.0.1

- Support DSH 0.4 starting with 0.4.0-rc.2 and retain the existing 0.2 compatibility range.
- Reserve enough summary space for local model switches under the new compaction policy.
- Supply both the new and legacy image budgets to the bundled adapter.
- Wait for the workspace to finish restoring before opening settings in the Web smoke test.

## 1.0.0

First public release for DeepSeek Harness.

- Connect to a local LM Studio server from DSH settings in English or Simplified Chinese.
- Discover chat models, filter the picker and configure model-specific limits and reasoning levels.
- Stream conversations and forward supported images and tool calls through the host adapter.
- Optionally schedule explicit loads, merge concurrent cold starts and reclaim idle local instances after a resource refusal.
- Test connections without loading a model, validate edits before saving and reset one model at a time.

Validated on macOS with DSH Desktop 0.2.2-rc.5 and LM Studio 0.4.32+3. See the [guide](docs/guide.md) for prerequisites and limitations.
