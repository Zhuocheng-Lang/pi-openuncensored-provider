# Changelog

## [0.1.0] - 2026-12-30

- Initial release: native `openuncensored` provider with OpenAI Chat Completions.
- Live model discovery from `GET /v1/models?available=true` with cached offline catalog and optional display names from `models.md`.
- `/login openuncensored` with key validation via `GET /v1/credits`; `OPENUNCENSORED_API_KEY` and `OU_API_KEY` support.
- Thinking-level mapping with `off` mapped to `reasoning_effort: "none"` and image-input capability detection.
- Exact billed `usage.cost` totals on streamed responses and `X-OU-Strategy` / `X-OU-Compliance` routing headers.
- Licensed under MPL-2.0; published under `pi-openuncensored-provider` on npm and `Zhuocheng-Lang/pi-openuncensored-provider` on GitHub.
