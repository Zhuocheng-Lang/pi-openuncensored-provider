# Changelog

## [0.1.3] - 2026-12-31

- Fix reasoning-effort mappings to match each model family's actual upstream levels via `thinkingLevelMap` (using `null` to hide unsupported Pi levels and mapping `xhigh`/`max` where supported) instead of offering `minimal`–`high` for every reasoning model. For example, `deepseek-rsi-thinking` now offers `off / low / high / max` and sends `reasoning_effort` `none` / `low` / `high` / `max`.
- Refresh `thinkingLevelMap` when restoring cached models offline so previously persisted catalogs pick up the corrected mappings.

## [0.1.2] - 2026-12-30

- Default model `maxTokens` raised from 32,768 to 384,000 (capped by `contextWindow`), because OpenUncensored model cards do not publish a per-model output limit and bill per actual generated tokens.
- Prefer `top_provider.max_completion_tokens`, `max_completion_tokens`, or `max_output_tokens` from the catalog when present.
- Add `OPENUNCENSORED_MAX_TOKENS` environment variable override for the fallback default `maxTokens`.

## [0.1.1] - 2026-12-30

- Publish through GitHub Actions OIDC trusted publishing with SLSA provenance attestations.
- Document npm 12 staged-publishing first-publish behavior and the `0.0.0-stage` placeholder.

## [0.1.0] - 2026-12-30

- Initial release: native `openuncensored` provider with OpenAI Chat Completions.
- Live model discovery from `GET /v1/models?available=true` with cached offline catalog and optional display names from `models.md`.
- `/login openuncensored` with key validation via `GET /v1/credits`; `OPENUNCENSORED_API_KEY` and `OU_API_KEY` support.
- Thinking-level mapping with `off` mapped to `reasoning_effort: "none"` and image-input capability detection.
- Exact billed `usage.cost` totals on streamed responses and `X-OU-Strategy` / `X-OU-Compliance` routing headers.
- Licensed under MPL-2.0; published under `pi-openuncensored-provider` on npm and `Zhuocheng-Lang/pi-openuncensored-provider` on GitHub.
