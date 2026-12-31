/*
 * Copyright (c) 2026 Zhuocheng-Lang
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */
import assert from "node:assert/strict";
import { getSupportedThinkingLevels, isContextOverflow } from "@earendil-works/pi-ai";
import test from "node:test";

import openUncensoredExtension, {
	createOpenUncensoredProvider,
	fetchOpenUncensoredModels,
	isOpenUncensoredOffline,
	parseModelDisplayNames,
	resolveInitialCredential,
	resolveOpenUncensoredDefaultMaxTokens,
	validateOpenUncensoredApiKey,
} from "../src/index.ts";

const KEY = "ou-test_secret_key_value";
const MODEL_ID = "deepseek-v4.1-flash-1214-uncensored";
const BASE_URL = "https://api.openuncensored.com/v1";
const NAMES_URL = "https://openuncensored.com/models.md";

function jsonResponse(body, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}

function sseResponse(chunks, status = 200, headers = {}) {
	const body = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n";
	return new Response(body, {
		status,
		headers: { "content-type": "text/event-stream", ...headers },
	});
}

function catalogEntry(overrides = {}) {
	return {
		id: MODEL_ID,
		object: "model",
		modality: "text",
		input_modalities: ["text", "image"],
		context_length: 1_000_000,
		pricing: { prompt: "0.00000033", completion: "0.00000132" },
		tags: ["vision"],
		available: true,
		...overrides,
	};
}

function namesMarkdown() {
	return [
		"# OpenUncensored models",
		"",
		"| id | name | input $/M | output $/M | context |",
		"|---|---|---|---|---|",
		`| \`${MODEL_ID}\` | DeepSeek V4.1 Flash 1214 Uncensored | $0.330 | $1.32 | 1049K |`,
		"| not-backticked-id | Ignored | $1 | $2 | 1K |",
		"",
		"## Image models",
	].join("\n");
}

function catalogFetch({ entries, namesText = namesMarkdown(), modelsStatus = 200, namesStatus = 200 } = {}) {
	const calls = [];
	const list = entries ?? [
		catalogEntry(),
		catalogEntry({ id: "offline-model", available: false }),
		catalogEntry({ id: "image-only-model", modality: "image" }),
		catalogEntry({ id: "mythomax-l2-13b", input_modalities: ["text"], tags: [], context_length: 8192, pricing: { prompt: "0.00000008", completion: "0.00000011" } }),
		catalogEntry({ id: MODEL_ID, context_length: 1234 }),
	];
	const fetchImplementation = async (input, init = {}) => {
		const url = new URL(String(input));
		const headers = new Headers(init.headers);
		calls.push({ url, headers, init });
		if (url.pathname === "/v1/models") {
			if (modelsStatus !== 200) return jsonResponse({ error: { message: "catalog down" } }, modelsStatus);
			return jsonResponse({ object: "list", data: list });
		}
		if (String(input) === namesUrlForFetch(url)) {
			if (namesStatus !== 200) return new Response("not found", { status: namesStatus });
			return new Response(namesText, { status: 200, headers: { "content-type": "text/markdown" } });
		}
		throw new Error(`Unexpected fetch URL in test: ${url}`);
	};
	return { calls, fetchImplementation };
}

function namesUrlForFetch(url) {
	if (url.hostname === "openuncensored.com") return `${url.origin}${url.pathname}`;
	return "";
}

function refreshContext(overrides = {}) {
	return {
		allowNetwork: true,
		signal: new AbortController().signal,
		publish: async (publication) => {
			publication.update?.();
			return true;
		},
		...overrides,
	};
}

function userContext(text = "Say OK") {
	return { messages: [{ role: "user", content: text, timestamp: Date.now() }] };
}

test("catalog fetch maps pricing, limits, vision, reasoning and verified compat flags", async () => {
	const { calls, fetchImplementation } = catalogFetch();
	const models = await fetchOpenUncensoredModels({
		credential: { type: "api_key", key: KEY },
		signal: new AbortController().signal,
		fetch: fetchImplementation,
	});

	assert.deepEqual(models.map((model) => model.id), [MODEL_ID, "mythomax-l2-13b"]);
	const [model, nonReasoning] = models;
	assert.equal(model.name, "DeepSeek V4.1 Flash 1214 Uncensored");
	assert.equal(model.type, "chat");
	assert.equal(model.api, "openai-completions");
	assert.equal(model.provider, "openuncensored");
	assert.equal(model.baseUrl, BASE_URL);
	assert.equal(model.contextWindow, 1_000_000);
	assert.equal(model.maxTokens, 384_000);
	assert.deepEqual(model.input, ["text", "image"]);
	assert.deepEqual(model.cost, { input: 0.33, output: 1.32, cacheRead: 0.33, cacheWrite: 0 });
	assert.equal(model.reasoning, true);
	assert.deepEqual(model.thinkingLevelMap, {
		off: "none",
		minimal: null,
		low: "low",
		medium: null,
		high: "high",
		xhigh: null,
		max: "max",
	});
	assert.deepEqual(getSupportedThinkingLevels(model), ["off", "low", "high", "max"]);
	assert.equal(model.compat.supportsStore, false);
	assert.equal(model.compat.supportsDeveloperRole, false);
	assert.equal(model.compat.supportsReasoningEffort, true);
	assert.equal(model.compat.supportsUsageInStreaming, true);
	assert.equal(model.compat.maxTokensField, "max_tokens");
	assert.equal(model.compat.thinkingFormat, "openai");
	assert.equal(model.compat.supportsLongCacheRetention, false);

	assert.equal(nonReasoning.reasoning, false);
	assert.equal(nonReasoning.thinkingLevelMap, undefined);
	assert.equal(nonReasoning.contextWindow, 8192);
	assert.equal(nonReasoning.maxTokens, 8192);

	const modelsCall = calls.find((call) => call.url.pathname === "/v1/models");
	assert.equal(modelsCall.url.searchParams.get("available"), "true");
	assert.equal(modelsCall.headers.get("authorization"), `Bearer ${KEY}`);

	const namesCall = calls.find((call) => call.url.toString() === NAMES_URL);
	assert.ok(namesCall, "display names fetched from models.md");
	assert.equal(namesCall.headers.get("authorization"), null, "API key must never be sent to the website host");
});

test("thinkingLevelMap exposes upstream-supported levels per model family", async () => {
	const cases = [
		[{ id: "deepseek-rsi-thinking" }, ["off", "low", "high", "max"]],
		[{ id: "deepseek-rsi" }, ["off", "low", "high", "max"]],
		[{ id: "deepseek-v4.1-flash-1017-uncensored-thinking" }, ["off", "low", "high", "max"]],
		[{ id: "custom-ds-alias", base_model: "deepseek-ai/DeepSeek-V4.1-Flash-1017" }, ["off", "low", "high", "max"]],
		[{ id: "kimi-k3.1-pro-uncensored" }, ["off", "low", "high", "max"]],
		[{ id: "glm-5.3-flash-uncensored" }, ["off", "low", "high", "max"]],
		[{ id: "glm-5.3-uncensored" }, ["low", "high", "max"]],
		[{ id: "glm-5.4-uncensored" }, ["low", "high", "max"]],
		[{ id: "qwen4-35b-a3b-uncensored-thinking" }, ["off", "low", "high", "xhigh"]],
		[{ id: "qwen3.8-27b-uncensored" }, ["off", "low", "medium", "xhigh"]],
		[{ id: "muse-glimmer-1.5-30b-uncensored" }, ["low", "medium", "high", "xhigh"]],
		[{ id: "nemochonk-nano-95b-a7b-uncensored-thinking" }, ["low", "high", "max"]],
		[{ id: "deepseek-v4-pro-qwen3.5-9b-uncensored-heretic" }, ["off", "minimal", "low", "medium", "high"]],
		[{ id: "custom-reasoning-model" }, ["off", "minimal", "low", "medium", "high"]],
		[{ id: "mythomax-l2-13b" }, ["off"]],
	];
	const { fetchImplementation } = catalogFetch({
		entries: cases.map(([overrides]) => catalogEntry(overrides)),
		namesStatus: 404,
	});
	const models = await fetchOpenUncensoredModels({
		signal: new AbortController().signal,
		fetch: fetchImplementation,
		namesUrl: null,
	});
	const byId = new Map(models.map((model) => [model.id, model]));
	for (const [overrides, levels] of cases) {
		const model = byId.get(overrides.id);
		assert.deepEqual(getSupportedThinkingLevels(model), levels, overrides.id);
	}
});

test("maxTokens prefers catalog limits, defaults to 384000, and honors env override", async () => {
	const entries = [
		catalogEntry({ id: "top-provider-limit", top_provider: { max_completion_tokens: 65536 }, max_completion_tokens: 32768, max_output_tokens: 16384 }),
		catalogEntry({ id: "max-completion-limit", max_completion_tokens: 131072 }),
		catalogEntry({ id: "max-output-limit", max_output_tokens: 49152 }),
		catalogEntry({ id: "ctx-capped-limit", context_length: 100000, top_provider: { max_completion_tokens: 2000000 } }),
		catalogEntry({ id: "default-limit" }),
	];
	const { fetchImplementation } = catalogFetch({ entries, namesStatus: 404 });
	const models = await fetchOpenUncensoredModels({ signal: new AbortController().signal, fetch: fetchImplementation });
	const byId = new Map(models.map((m) => [m.id, m]));
	assert.equal(byId.get("top-provider-limit").maxTokens, 65536);
	assert.equal(byId.get("max-completion-limit").maxTokens, 131072);
	assert.equal(byId.get("max-output-limit").maxTokens, 49152);
	assert.equal(byId.get("ctx-capped-limit").maxTokens, 100000);
	assert.equal(byId.get("default-limit").maxTokens, 384000);

	const customFallback = await fetchOpenUncensoredModels({
		signal: new AbortController().signal,
		fetch: fetchImplementation,
		defaultMaxTokens: 100000,
	});
	assert.equal(customFallback.find((m) => m.id === "default-limit").maxTokens, 100000);
	assert.equal(customFallback.find((m) => m.id === "top-provider-limit").maxTokens, 65536);

	assert.equal(resolveOpenUncensoredDefaultMaxTokens(undefined, {}), 384000);
	assert.equal(resolveOpenUncensoredDefaultMaxTokens(undefined, { OPENUNCENSORED_MAX_TOKENS: "96000" }), 96000);
	assert.equal(resolveOpenUncensoredDefaultMaxTokens(50000, { OPENUNCENSORED_MAX_TOKENS: "96000" }), 50000);
	for (const invalid of ["abc", "0", "-5", ""]) {
		assert.equal(resolveOpenUncensoredDefaultMaxTokens(undefined, { OPENUNCENSORED_MAX_TOKENS: invalid }), 384000);
	}

	const provider = createOpenUncensoredProvider({
		fetch: fetchImplementation,
		environment: { OPENUNCENSORED_MAX_TOKENS: "96000" },
	});
	await provider.refreshModels(refreshContext());
	assert.equal(provider.getModels().find((m) => m.id === "default-limit").maxTokens, 96000);
	assert.equal(provider.getModels().find((m) => m.id === "top-provider-limit").maxTokens, 65536);

	let registered;
	await openUncensoredExtension(
		{ registerProvider: (p) => { registered = p; } },
		{
			environment: { OPENUNCENSORED_MAX_TOKENS: "77777" },
			fetch: fetchImplementation,
			readStoredCredential: () => undefined,
		},
	);
	assert.equal(registered.getModels().find((m) => m.id === "default-limit").maxTokens, 77777);
	assert.equal(registered.getModels().find((m) => m.id === "max-completion-limit").maxTokens, 131072);
});

test("catalog fetch keeps working without a key and when display names fail", async () => {
	const { calls, fetchImplementation } = catalogFetch({
		entries: [catalogEntry({ id: "deepseek-qwen-custom-14b" })],
		namesStatus: 503,
	});
	const models = await fetchOpenUncensoredModels({
		signal: new AbortController().signal,
		fetch: fetchImplementation,
	});
	assert.equal(models.length, 1);
	assert.equal(models[0].name, "DeepSeek Qwen Custom 14B");
	const modelsCall = calls.find((call) => call.url.pathname === "/v1/models");
	assert.equal(modelsCall.headers.get("authorization"), null);
});

test("catalog errors surface status without leaking credentials or aborting silently", async () => {
	const { fetchImplementation } = catalogFetch({ modelsStatus: 503 });
	await assert.rejects(
		fetchOpenUncensoredModels({
			credential: { type: "api_key", key: KEY },
			signal: new AbortController().signal,
			fetch: fetchImplementation,
		}),
		(error) => {
			assert.match(error.message, /503/);
			assert.equal(error.message.includes(KEY), false);
			return true;
		},
	);

	await assert.rejects(
		fetchOpenUncensoredModels({
			signal: new AbortController().signal,
			fetch: async () => jsonResponse({ data: "not-an-array" }),
		}),
		/model catalog response was invalid/,
	);
});

test("parseModelDisplayNames reads backticked table rows only", () => {
	const names = parseModelDisplayNames(namesMarkdown());
	assert.equal(names.get(MODEL_ID), "DeepSeek V4.1 Flash 1214 Uncensored");
	assert.equal(names.size, 1);
});

test("credential resolution and offline flag match Pi semantics", () => {
	const stored = { type: "api_key", key: "ou-stored" };
	assert.deepEqual(resolveInitialCredential({ OPENUNCENSORED_API_KEY: "ou-env", OU_API_KEY: "ou-alt" }, stored), stored);
	assert.deepEqual(resolveInitialCredential({ OPENUNCENSORED_API_KEY: "  ", OU_API_KEY: " ou-alt " }, { type: "api_key", key: "  " }), {
		type: "api_key",
		key: "ou-alt",
	});
	assert.equal(resolveInitialCredential({}), undefined);

	assert.equal(isOpenUncensoredOffline({ PI_OFFLINE: "1" }), true);
	assert.equal(isOpenUncensoredOffline({ PI_OFFLINE: "TRUE" }), true);
	assert.equal(isOpenUncensoredOffline({ PI_OFFLINE: "yes" }), true);
	assert.equal(isOpenUncensoredOffline({ PI_OFFLINE: "0" }), false);
	assert.equal(isOpenUncensoredOffline({}), false);
});

test("validateOpenUncensoredApiKey checks /credits and handles zero balance, bad keys and aborts", async () => {
	const requests = [];
	const okFetch = async (url, init) => {
		requests.push({ url: String(url), auth: new Headers(init.headers).get("authorization"), signal: init.signal });
		return jsonResponse({ object: "credits", data: { remaining_usd: 0 } });
	};
	await validateOpenUncensoredApiKey(`  ${KEY}  `, new AbortController().signal, okFetch, BASE_URL);
	assert.equal(requests.length, 1);
	assert.equal(requests[0].url, `${BASE_URL}/credits`);
	assert.equal(requests[0].auth, `Bearer ${KEY}`);
	assert.ok(requests[0].signal instanceof AbortSignal);

	await assert.rejects(
		validateOpenUncensoredApiKey(KEY, new AbortController().signal, async () => jsonResponse({ error: { message: `bad ${KEY}` } }, 401), BASE_URL),
		(error) => {
			assert.match(error.message, /401/);
			assert.equal(error.message.includes(KEY), false);
			return true;
		},
	);

	let called = false;
	await assert.rejects(
		validateOpenUncensoredApiKey("   ", new AbortController().signal, async () => { called = true; return jsonResponse({}); }),
		/must not be empty/,
	);
	assert.equal(called, false);

	const controller = new AbortController();
	controller.abort();
	await assert.rejects(
		validateOpenUncensoredApiKey(KEY, controller.signal, async (_url, init) => {
			init.signal.throwIfAborted();
			return jsonResponse({});
		}, BASE_URL),
		(error) => error.name === "AbortError",
	);
});

test("login trims and validates the key through /credits, and env resolution follows priority", async () => {
	const calls = [];
	const fetchImplementation = async (url, init) => {
		calls.push({ url: String(url), auth: new Headers(init.headers).get("authorization") });
		return jsonResponse({ data: { remaining_usd: 4.18 } });
	};
	const provider = createOpenUncensoredProvider({ fetch: fetchImplementation });
	const interaction = {
		signal: new AbortController().signal,
		prompt: async (prompt) => {
			assert.equal(prompt.type, "secret");
			return `  ${KEY}\n`;
		},
		notify: () => {},
	};
	const credential = await provider.auth.apiKey.login(interaction);
	assert.deepEqual(credential, { type: "api_key", key: KEY });
	assert.equal(calls[0].url, `${BASE_URL}/credits`);
	assert.equal(calls[0].auth, `Bearer ${KEY}`);

	await assert.rejects(
		provider.auth.apiKey.login({
			...interaction,
			prompt: async () => "",
		}),
		/must not be empty/,
	);

	const ctx = { env: async (name) => ({ OPENUNCENSORED_API_KEY: "ou-primary", OU_API_KEY: "ou-secondary" })[name] };
	const fromEnv = await provider.auth.apiKey.resolve({ ctx, credential: undefined, signal: new AbortController().signal });
	assert.equal(fromEnv.auth.apiKey, "ou-primary");
	const fromStored = await provider.auth.apiKey.resolve({ ctx, credential: { type: "api_key", key: KEY }, signal: new AbortController().signal });
	assert.equal(fromStored.auth.apiKey, KEY);
});

test("refreshModels handles offline restore, non-clobbering of fresh initial models, and failure retention", async () => {
	const mockFetch = catalogFetch().fetchImplementation;
	const initial = await fetchOpenUncensoredModels({ signal: new AbortController().signal, fetch: mockFetch });
	const provider = createOpenUncensoredProvider({ initialModels: initial, fetch: mockFetch });

	let persisted;
	await provider.refreshModels(refreshContext({
		publish: async (publication) => {
			persisted = publication.persist;
			publication.update?.();
			return true;
		},
	}));
	assert.equal(persisted.models.length, 2);
	assert.equal(typeof persisted.checkedAt, "number");
	assert.equal(provider.getModels().length, 2);

	const staleStored = {
		models: [{ ...initial[1], id: "stale-model" }],
		checkedAt: 1,
	};

	const emptyProvider = createOpenUncensoredProvider({ fetch: mockFetch });
	await emptyProvider.refreshModels(refreshContext({
		allowNetwork: false,
		stored: staleStored,
	}));
	assert.equal(provider.getModels().length, 2, "non-empty fresh models stay intact");
	assert.deepEqual(provider.getModels().map((m) => m.id), [MODEL_ID, "mythomax-l2-13b"]);

	await provider.refreshModels(refreshContext({ allowNetwork: false, stored: staleStored }));
	assert.deepEqual(provider.getModels().map((m) => m.id), [MODEL_ID, "mythomax-l2-13b"], "offline refresh must not overwrite fresh initial models");

	await emptyProvider.refreshModels(refreshContext({
		allowNetwork: false,
		stored: { models: [...staleStored.models, { ...initial[0], id: "foreign", provider: "other" }], checkedAt: 1 },
	}));
	assert.deepEqual(emptyProvider.getModels().map((m) => m.id), ["stale-model"]);

	let failingFetchCalled = false;
	const failingProvider = createOpenUncensoredProvider({
		initialModels: initial,
		fetch: async () => {
			failingFetchCalled = true;
			throw new Error("network unreachable");
		},
		namesUrl: null,
	});
	await assert.rejects(
		failingProvider.refreshModels(refreshContext({ allowNetwork: true })),
		/network unreachable/,
	);
	assert.equal(failingFetchCalled, true);
	assert.deepEqual(failingProvider.getModels().map((m) => m.id), [MODEL_ID, "mythomax-l2-13b"]);
	assert.deepEqual(provider.getModels().map((m) => m.id), [MODEL_ID, "mythomax-l2-13b"], "previous models stay intact");
});

test("offline restore refreshes stale stored thinkingLevelMap metadata", async () => {
	const provider = createOpenUncensoredProvider({ environment: {} });
	await provider.refreshModels(refreshContext({
		allowNetwork: false,
		stored: {
			checkedAt: 1,
			models: [
				{ ...catalogEntry(), type: "chat", id: "deepseek-rsi-thinking", provider: "openuncensored", api: "openai-completions", baseUrl: BASE_URL, reasoning: true, thinkingLevelMap: { off: "none" }, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 4096 },
			],
		},
	}));
	const restored = provider.getModels()[0];
	assert.deepEqual(getSupportedThinkingLevels(restored), ["off", "low", "high", "max"]);

	const offlineNonReasoning = createOpenUncensoredProvider({ environment: {} });
	await offlineNonReasoning.refreshModels(refreshContext({
		allowNetwork: false,
		stored: {
			checkedAt: 1,
			models: [
				{ ...provider.getModels()[0], id: "mythomax-l2-13b", reasoning: false, thinkingLevelMap: { off: "none" } },
			],
		},
	}));
	assert.equal(offlineNonReasoning.getModels()[0].thinkingLevelMap, undefined);
	assert.deepEqual(getSupportedThinkingLevels(offlineNonReasoning.getModels()[0]), ["off"]);
});

test("refreshModels with namesUrl null skips website fetch and restores empty provider from stored", async () => {
	const requested = [];
	const fetchImplementation = async (url) => {
		requested.push(String(url));
		return jsonResponse({ data: [catalogEntry({ id: "custom-only-model" })] });
	};
	const provider = createOpenUncensoredProvider({ fetch: fetchImplementation, namesUrl: null });
	await provider.refreshModels(refreshContext());
	assert.deepEqual(requested, ["https://api.openuncensored.com/v1/models?available=true"]);
	assert.deepEqual(provider.getModels().map((m) => m.id), ["custom-only-model"]);
});

test("streamSimple reports exact billed usage.cost, deduplicates thinking and computes cache tokens", async () => {
	const provider = createOpenUncensoredProvider({ initialModels: [await firstModel()] });
	const model = provider.getModels()[0];
	const chunks = [
		{ id: "chatcmpl-1", object: "chat.completion.chunk", created: 1, model: MODEL_ID, choices: [{ index: 0, delta: { role: "assistant", reasoning_content: "Think ", reasoning: "Think " }, finish_reason: null }] },
		{ id: "chatcmpl-1", object: "chat.completion.chunk", created: 1, model: MODEL_ID, choices: [{ index: 0, delta: { reasoning_content: "briefly", reasoning: "briefly" }, finish_reason: null }] },
		{ id: "chatcmpl-1", object: "chat.completion.chunk", created: 1, model: MODEL_ID, choices: [{ index: 0, delta: { content: "Hello" }, finish_reason: null }] },
		{ id: "chatcmpl-1", object: "chat.completion.chunk", created: 1, model: MODEL_ID, choices: [{ index: 0, delta: { content: " world" }, finish_reason: "stop" }], usage: { prompt_tokens: 1028, completion_tokens: 12, total_tokens: 1040, prompt_tokens_details: { cached_tokens: 1024, created_cache_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 8 }, cost: 0.00001932 } },
	];
	let request;
	const events = [];
	const stream = provider.streamSimple(model, {
		messages: [
			{ role: "system", content: "System instructions", timestamp: 1 },
			{ role: "user", content: "Say hello", timestamp: 2 },
		],
	}, {
		apiKey: KEY,
		maxTokens: 128,
		reasoning: "off",
		fetch: async (url, init) => {
			request = { url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) };
			return sseResponse(chunks);
		},
	});
	for await (const event of stream) events.push(event);
	const result = await stream.result();

	assert.equal(request.url, `${BASE_URL}/chat/completions`);
	assert.equal(request.headers.get("authorization"), `Bearer ${KEY}`);
	assert.equal(request.body.model, MODEL_ID);
	assert.equal(request.body.max_tokens, 128);
	assert.equal(request.body.max_completion_tokens, undefined);
	assert.equal(request.body.store, undefined);
	assert.equal(request.body.reasoning_effort, "none");
	assert.equal(request.body.stream_options.include_usage, true);
	assert.equal(request.body.messages[0].role, "system");

	const thinkingBlocks = result.content.filter((block) => block.type === "thinking");
	const textBlocks = result.content.filter((block) => block.type === "text");
	assert.equal(thinkingBlocks.length, 1);
	assert.equal(thinkingBlocks[0].thinking, "Think briefly");
	assert.equal(textBlocks.map((block) => block.text).join(""), "Hello world");
	assert.equal(result.usage.input, 4);
	assert.equal(result.usage.cacheRead, 1024);
	assert.equal(result.usage.output, 12);
	assert.equal(result.usage.totalTokens, 1040);
	assert.equal(result.usage.cost.total, 0.00001932);
	assert.equal(result.usage.cost.totalFromProvider, true);
	assert.equal(events[0].type, "start");
	assert.equal(events.at(-1).type, "done");
	assert.equal(events.at(-1).message.usage.cost.total, 0.00001932);
	assert.equal(typeof result.durationMs, "number");
});

async function firstModel() {
	const models = await fetchOpenUncensoredModels({
		signal: new AbortController().signal,
		fetch: catalogFetch({ entries: [catalogEntry()], namesUrl: null }).fetchImplementation,
		namesUrl: null,
	});
	return models[0];
}

test("thinking levels and routing headers map onto verified request fields", async () => {
	const model = await firstModel();
	const provider = createOpenUncensoredProvider({
		initialModels: [model],
		strategy: "cost",
		compliance: "zdr",
		environment: {},
	});

	const seen = [];
	const captureFetch = async (_url, init) => {
		seen.push({ headers: new Headers(init.headers), body: JSON.parse(init.body) });
		return sseResponse([
			{ id: "c", object: "chat.completion.chunk", created: 1, model: MODEL_ID, choices: [{ index: 0, delta: { content: "OK" }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6, cost: 0.00001 } },
		]);
	};

	for (const reasoning of ["off", "low", "high", "max"]) {
		await provider.streamSimple(model, userContext(), {
			apiKey: KEY,
			maxTokens: 32,
			reasoning,
			fetch: captureFetch,
		}).result();
	}
	assert.deepEqual(seen.map((entry) => entry.body.reasoning_effort), ["none", "low", "high", "max"]);
	for (const entry of seen) {
		assert.equal(entry.headers.get("x-ou-strategy"), "cost");
		assert.equal(entry.headers.get("x-ou-compliance"), "zdr");
		assert.equal(entry.body.prompt_cache_key, undefined);
		assert.equal(entry.body.prompt_cache_retention, undefined);
	}

	const envProvider = createOpenUncensoredProvider({
		initialModels: [model],
		environment: { OPENUNCENSORED_STRATEGY: "throughput", OPENUNCENSORED_COMPLIANCE: "gdpr" },
	});
	await envProvider.streamSimple(model, userContext(), {
		apiKey: KEY,
		headers: { "X-OU-Strategy": "random" },
		fetch: captureFetch,
	}).result();
	const last = seen.at(-1);
	assert.equal(last.headers.get("x-ou-strategy"), "random", "explicit request header wins over env strategy");
	assert.equal(last.headers.get("x-ou-compliance"), "gdpr");

	const overrideModel = { ...model, headers: { "x-ou-strategy": "latency" } };
	await provider.streamSimple(overrideModel, userContext(), { apiKey: KEY, fetch: captureFetch }).result();
	assert.equal(seen.at(-1).headers.get("x-ou-strategy"), "latency", "per-model header wins over provider strategy option");

	assert.throws(() => createOpenUncensoredProvider({ strategy: "cost\r\ninjected: yes" }), /printable ASCII/);
});

test("streamSimple maps and clamps Pi levels onto upstream reasoning_effort values", async () => {
	const models = await fetchOpenUncensoredModels({
		signal: new AbortController().signal,
		fetch: catalogFetch({
			entries: [
				catalogEntry({ id: "deepseek-rsi-thinking" }),
				catalogEntry({ id: "glm-5.4-uncensored" }),
				catalogEntry({ id: "qwen4-35b-a3b-uncensored" }),
			],
			namesStatus: 404,
		}).fetchImplementation,
		namesUrl: null,
	});
	const byId = new Map(models.map((model) => [model.id, model]));
	const provider = createOpenUncensoredProvider({ initialModels: models });

	const wireEfforts = async (model, levels) => {
		const sent = [];
		for (const reasoning of levels) {
			await provider.streamSimple(model, userContext(), {
				apiKey: KEY,
				maxTokens: 32,
				...(reasoning !== undefined ? { reasoning } : {}),
				fetch: async (_url, init) => {
					sent.push(JSON.parse(init.body).reasoning_effort);
					return sseResponse([
						{ id: "c", object: "chat.completion.chunk", created: 1, model: model.id, choices: [{ index: 0, delta: { content: "OK" }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6, cost: 0.00001 } },
					]);
				},
			}).result();
		}
		return sent;
	};

	assert.deepEqual(
		await wireEfforts(byId.get("deepseek-rsi-thinking"), ["off", "minimal", "low", "medium", "high", "xhigh", "max"]),
		["none", "low", "low", "high", "high", "max", "max"],
	);
	assert.deepEqual(
		await wireEfforts(byId.get("glm-5.4-uncensored"), [undefined, "off", "minimal", "low", "medium", "high", "xhigh", "max"]),
		[undefined, "low", "low", "low", "high", "high", "max", "max"],
	);
	assert.deepEqual(
		await wireEfforts(byId.get("qwen4-35b-a3b-uncensored"), ["off", "low", "medium", "high", "xhigh", "max"]),
		["none", "low", "high", "high", "xhigh", "xhigh"],
	);
});

test("developer role converts to system and stream() also applies reported cost", async () => {
	const model = await firstModel();
	const provider = createOpenUncensoredProvider({ initialModels: [model] });
	let body;
	const result = await provider.stream(model, {
		messages: [
			{ role: "system", content: "Instructions", timestamp: 1 },
			{ role: "user", content: "Hi", timestamp: 2 },
		],
	}, {
		apiKey: KEY,
		maxTokens: 16,
		reasoningEffort: "high",
		fetch: async (_url, init) => {
			body = JSON.parse(init.body);
			return sseResponse([
				{ id: "s1", object: "chat.completion.chunk", created: 1, model: MODEL_ID, choices: [{ index: 0, delta: { role: "assistant", content: "Hi!" }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7, cost: 0.0000123 } },
			]);
		},
	}).result();

	assert.equal(result.stopReason, "stop");
	assert.equal(body.reasoning_effort, "high");
	assert.ok(body.messages.every((message) => message.role !== "developer"));
	assert.equal(result.usage.cost.total, 0.0000123);
	assert.equal(result.usage.cost.totalFromProvider, true);
});

test("streamed tool calls, hooks and absent reported cost behave like built-in Chat Completions", async () => {
	const model = await firstModel();
	const provider = createOpenUncensoredProvider({ initialModels: [model] });
	const toolChunks = [
		{ id: "t1", object: "chat.completion.chunk", created: 1, model: MODEL_ID, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "read", arguments: "{\"path\":" } }] }, finish_reason: null }] },
		{ id: "t1", object: "chat.completion.chunk", created: 1, model: MODEL_ID, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: "\"README.md\"}" } }] }, finish_reason: "tool_calls" }], usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 } },
	];
	let observedEvents = 0;
	let responseSeen = false;
	let payloadSeen;
	const result = await provider.streamSimple(model, userContext("Read README"), {
		apiKey: KEY,
		fetch: async () => sseResponse(toolChunks, 200, { "x-ou-provider": "test-host" }),
		onPayload: (payload) => {
			payloadSeen = payload;
			return payload;
		},
		onResponse: (response) => {
			responseSeen = response.status === 200 && response.headers["x-ou-provider"] === "test-host";
		},
		onProviderStreamEvent: () => {
			observedEvents += 1;
		},
	}).result();

	assert.ok(payloadSeen && payloadSeen.stream === true);
	assert.equal(responseSeen, true);
	assert.equal(observedEvents, 2, "caller onProviderStreamEvent still runs for each raw chunk");
	assert.equal(result.stopReason, "toolUse");
	const toolCall = result.content.find((block) => block.type === "toolCall");
	assert.equal(toolCall.name, "read");
	assert.deepEqual(toolCall.arguments, { path: "README.md" });
	assert.equal(result.usage.cost.totalFromProvider, false);
	assert.ok(result.usage.cost.total > 0);
});

test("malformed streams and context overflow errors resolve cleanly without hanging", async () => {
	const model = await firstModel();
	const provider = createOpenUncensoredProvider({ initialModels: [model] });

	const partialStream = provider.streamSimple(model, userContext(), {
		apiKey: KEY,
		fetch: async () => sseResponse([
			{ id: "p1", object: "chat.completion.chunk", created: 1, model: MODEL_ID, choices: [{ index: 0, delta: { content: "unfinished" }, finish_reason: null }] },
		]),
	});
	let sawErrorEvent = false;
	for await (const event of partialStream) {
		if (event.type === "error") sawErrorEvent = true;
	}
	const partialResult = await partialStream.result();
	assert.equal(sawErrorEvent, true);
	assert.equal(partialResult.stopReason, "error");
	assert.ok(partialResult.errorMessage);

	const overflowResult = await provider.streamSimple(model, userContext("long prompt"), {
		apiKey: KEY,
		fetch: async () => jsonResponse({
			error: {
				message: "The prompt is too long for the model: 28,507 tokens against a maximum context length of 8,192 tokens.",
				type: "invalid_request_error",
				code: "context_length_exceeded",
			},
		}, 400),
	}).result();
	assert.equal(overflowResult.stopReason, "error");
	assert.equal(isContextOverflow(overflowResult, model.contextWindow), true);
});

test("aborting mid-stream produces an aborted terminal result", async () => {
	const model = await firstModel();
	const provider = createOpenUncensoredProvider({ initialModels: [model] });
	const controller = new AbortController();
	const result = await provider.streamSimple(model, userContext(), {
		apiKey: KEY,
		signal: controller.signal,
		fetch: async (_url, init) => {
			const encoder = new TextEncoder();
			const body = new ReadableStream({
				start(streamController) {
					streamController.enqueue(encoder.encode(`data: ${JSON.stringify({ id: "a1", object: "chat.completion.chunk", created: 1, model: MODEL_ID, choices: [{ index: 0, delta: { content: "chunk" }, finish_reason: null }] })}\n\n`));
				},
			});
			return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
		},
		onProviderStreamEvent: () => {
			controller.abort();
		},
	}).result();
	assert.equal(result.stopReason, "aborted");
	assert.ok(result.errorMessage);
});

test("extension performs initial discovery with stored-first credentials and handles offline/error starts", async () => {
	const onlineCalls = [];
	const { fetchImplementation } = catalogFetch();
	const trackingFetch = async (url, init) => {
		onlineCalls.push({ url: String(url), auth: new Headers(init.headers).get("authorization") });
		return fetchImplementation(url, init);
	};

	let registered;
	await openUncensoredExtension(
		{ registerProvider: (provider) => { registered = provider; } },
		{
			environment: {},
			fetch: trackingFetch,
			readStoredCredential: (id) => {
				assert.equal(id, "openuncensored");
				return { type: "api_key", key: "ou-stored-discovery" };
			},
		},
	);
	assert.equal(registered.id, "openuncensored");
	assert.equal(registered.name, "OpenUncensored");
	assert.equal(registered.baseUrl, BASE_URL);
	assert.deepEqual(registered.getModels().map((m) => m.id), [MODEL_ID, "mythomax-l2-13b"]);
	const catalogRequest = onlineCalls.find((call) => call.url.startsWith(`${BASE_URL}/models`));
	assert.equal(catalogRequest.auth, "Bearer ou-stored-discovery");

	registered = undefined;
	let offlineFetchCalled = false;
	await openUncensoredExtension(
		{ registerProvider: (provider) => { registered = provider; } },
		{
			environment: { PI_OFFLINE: "1" },
			fetch: async () => { offlineFetchCalled = true; return jsonResponse({}); },
			readStoredCredential: () => { throw new Error("should not read stored credential offline"); },
		},
	);
	assert.equal(offlineFetchCalled, false);
	assert.deepEqual(registered.getModels(), []);

	registered = undefined;
	await openUncensoredExtension(
		{ registerProvider: (provider) => { registered = provider; } },
		{
			environment: { PI_OFFLINE: "0" },
			fetch: fetchImplementation,
			readStoredCredential: () => undefined,
		},
	);
	assert.equal(registered.getModels().length, 2, "PI_OFFLINE=0 still performs initial discovery");

	registered = undefined;
	await openUncensoredExtension(
		{ registerProvider: (provider) => { registered = provider; } },
		{
			environment: {},
			fetch: async () => { throw new Error("DNS failure"); },
			readStoredCredential: () => undefined,
		},
	);
	assert.ok(registered, "initial discovery failure is non-fatal");
	assert.deepEqual(registered.getModels(), []);
});
