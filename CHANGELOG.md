# Changelog

## 1.0.0

First public release for DeepSeek Harness.

- Connect to a local LM Studio server from DSH settings in English or Simplified Chinese.
- Discover chat models, filter the picker and configure model-specific limits and reasoning levels.
- Stream conversations and forward supported images and tool calls through the host adapter.
- Optionally schedule explicit loads, merge concurrent cold starts and reclaim idle local instances after a resource refusal.
- Test connections without loading a model, validate edits before saving and reset one model at a time.

Validated on macOS with DSH Desktop 0.2.2-rc.5 and LM Studio 0.4.32+3. See the [guide](docs/guide.md) for prerequisites and limitations.
