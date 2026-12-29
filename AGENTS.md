# dsh-lmstudio

- Keep the integration scoped to LM Studio on loopback and the current DSH profile.
- Use the host credential service, attachment handling, tool execution and session storage.
- Never commit credentials, generated templates, logs, user sessions or model weights.
- Keep unit tests offline. Run integration tests only in disposable DSH profiles.
- Preserve unrelated providers, default selections, model identifiers and per-model capabilities.
- Do not edit application bundles or global preferences.
