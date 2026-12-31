/*
 * Copyright (c) 2026 Zhuocheng-Lang
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */
import {
	type ApiKeyAuth,
	type AnyModel,
	type AssistantMessage,
	type AssistantMessageEventStream,
	createAssistantMessageEventStream,
	envApiKeyAuth,
	isModelType,
	type Provider,
	type StreamOptions,
	type Usage,
} from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/compat";
import {
	type FetchImplementation,
	fetchOpenUncensoredModels,
	type OpenUncensoredEnvironment,
	type OpenUncensoredModel,
	OPENUNCENSORED_PROVIDER_ID,
	OPENUNCENSORED_REQUEST_TIMEOUT_MS,
	resolveOpenUncensoredBaseUrl,
	resolveOpenUncensoredDefaultMaxTokens,
	resolveOpenUncensoredThinkingLevelMap,
	validateOpenUncensoredApiKey,
} from "./openuncensored.ts";

export interface OpenUncensoredProviderOptions {
	baseUrl?: string;
	fetch?: FetchImplementation;
	timeoutMs?: number;
	initialModels?: readonly OpenUncensoredModel[];
	defaultMaxTokens?: number;
	/** Pass null to skip the optional display-name lookup during catalog fetches. */
	namesUrl?: string | null;
	/** Default value for the X-OU-Strategy routing header. */
	strategy?: string;
	/** Default value for the X-OU-Compliance routing header. */
	compliance?: string;
	environment?: OpenUncensoredEnvironment;
}

function cleanHeaderValue(value: string | undefined): string | undefined {
	const trimmed = value?.trim();
	if (!trimmed) return undefined;
	if (/[^\x20-\x7e]/.test(trimmed)) {
		throw new Error("OpenUncensored routing header values must be printable ASCII without control characters");
	}
	return trimmed;
}

function hasHeader(headers: Record<string, string | null> | undefined, name: string): boolean {
	if (!headers) return false;
	const target = name.toLowerCase();
	return Object.keys(headers).some((key) => key.toLowerCase() === target);
}

function extractReportedCost(chunk: unknown): number | undefined {
	if (typeof chunk !== "object" || chunk === null || !("usage" in chunk)) return undefined;
	const usage = (chunk as { usage?: unknown }).usage;
	if (typeof usage !== "object" || usage === null || !("cost" in usage)) return undefined;
	const cost = (usage as { cost?: unknown }).cost;
	return typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? cost : undefined;
}

function applyReportedCost(message: AssistantMessage, reportedCost: number | undefined): void {
	if (reportedCost === undefined || !message.usage?.cost) return;
	message.usage.cost.total = reportedCost;
	message.usage.cost.totalFromProvider = true;
}

function terminalFallbackMessage(
	model: OpenUncensoredModel,
	lastPartial: AssistantMessage | undefined,
	error: unknown,
): AssistantMessage {
	const usage: Usage = lastPartial
		? { ...lastPartial.usage, cost: { ...lastPartial.usage.cost } }
		: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		};
	return {
		role: "assistant",
		content: lastPartial ? [...lastPartial.content] : [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage,
		stopReason: "error",
		errorMessage: error instanceof Error ? error.message : String(error),
		timestamp: lastPartial?.timestamp ?? Date.now(),
	};
}

function withReportedCost<TOptions extends StreamOptions>(
	model: OpenUncensoredModel,
	run: (options?: TOptions) => AssistantMessageEventStream,
	options: TOptions | undefined,
): AssistantMessageEventStream {
	let reportedCost: number | undefined;
	let lastPartial: AssistantMessage | undefined;
	const outer = createAssistantMessageEventStream();
	const inner = run({
		...options,
		onProviderStreamEvent: async (data, sourceModel) => {
			const cost = extractReportedCost(data);
			if (cost !== undefined) reportedCost = cost;
			await options?.onProviderStreamEvent?.(data, sourceModel);
		},
	} as TOptions);

	void (async () => {
		try {
			for await (const event of inner) {
				if (event.type === "done") {
					applyReportedCost(event.message, reportedCost);
					outer.push(event);
					outer.end();
					return;
				}
				if (event.type === "error") {
					applyReportedCost(event.error, reportedCost);
					outer.push(event);
					outer.end();
					return;
				}
				if ("partial" in event && event.partial) lastPartial = event.partial;
				outer.push(event);
			}
			outer.end(lastPartial);
		} catch (error) {
			const message = terminalFallbackMessage(model, lastPartial, error);
			outer.push({ type: "error", reason: "error", error: message });
			outer.end();
		}
	})();

	return outer;
}

function restoreStoredModels(stored: readonly AnyModel[]): OpenUncensoredModel[] {
	return stored
		.filter((model): model is OpenUncensoredModel => isModelType(model, "chat")
			&& model.provider === OPENUNCENSORED_PROVIDER_ID
			&& model.api === "openai-completions")
		.map((model) => {
			const restored = { ...model };
			const thinkingLevelMap = resolveOpenUncensoredThinkingLevelMap(restored.id, undefined, restored.reasoning);
			if (thinkingLevelMap) restored.thinkingLevelMap = thinkingLevelMap;
			else delete restored.thinkingLevelMap;
			return restored;
		});
}

export function createOpenUncensoredProvider(
	options: OpenUncensoredProviderOptions = {},
): Provider<"openai-completions"> {
	const environment = options.environment ?? process.env;
	const baseUrl = resolveOpenUncensoredBaseUrl(options.baseUrl, environment);
	const fetchImplementation = options.fetch ?? globalThis.fetch;
	const timeoutMs = options.timeoutMs ?? OPENUNCENSORED_REQUEST_TIMEOUT_MS;
	const defaultMaxTokens = resolveOpenUncensoredDefaultMaxTokens(options.defaultMaxTokens, environment);
	const namesUrl = options.namesUrl;
	const fixedStrategy = cleanHeaderValue(options.strategy);
	const fixedCompliance = cleanHeaderValue(options.compliance);
	const completions = openAICompletionsApi();
	let models: OpenUncensoredModel[] = (options.initialModels ?? []).map((model) => ({ ...model }));

	const requestModel = (
		model: OpenUncensoredModel,
		optionsHeaders: Record<string, string | null> | undefined,
	): OpenUncensoredModel => {
		const strategy = fixedStrategy ?? cleanHeaderValue(environment.OPENUNCENSORED_STRATEGY);
		const compliance = fixedCompliance ?? cleanHeaderValue(environment.OPENUNCENSORED_COMPLIANCE);
		const extra: Record<string, string> = {};
		if (strategy && !hasHeader(model.headers, "X-OU-Strategy") && !hasHeader(optionsHeaders, "X-OU-Strategy")) {
			extra["X-OU-Strategy"] = strategy;
		}
		if (compliance && !hasHeader(model.headers, "X-OU-Compliance") && !hasHeader(optionsHeaders, "X-OU-Compliance")) {
			extra["X-OU-Compliance"] = compliance;
		}
		if (Object.keys(extra).length === 0) return model;
		return { ...model, headers: { ...extra, ...model.headers } };
	};

	const standardAuth = envApiKeyAuth("OpenUncensored API key", ["OPENUNCENSORED_API_KEY", "OU_API_KEY"]);
	const apiKeyAuth: ApiKeyAuth = {
		...standardAuth,
		login: async (interaction) => {
			interaction.signal.throwIfAborted();
			const enteredKey = await interaction.prompt({
				type: "secret",
				message: "OpenUncensored API key (https://openuncensored.com/credits)",
				placeholder: "ou-...",
			});
			interaction.signal.throwIfAborted();
			const key = enteredKey.trim();
			await validateOpenUncensoredApiKey(key, interaction.signal, fetchImplementation, baseUrl, timeoutMs);
			return { type: "api_key", key };
		},
	};

	return {
		id: OPENUNCENSORED_PROVIDER_ID,
		name: "OpenUncensored",
		baseUrl,
		auth: { apiKey: apiKeyAuth },
		getModels: () => models,
		refreshModels: async (context) => {
			if (!context.allowNetwork) {
				if (models.length === 0 && context.stored) {
					const restored = restoreStoredModels(context.stored.models);
					if (restored.length > 0) {
						await context.publish({ update: () => { models = restored; } });
					}
				}
				return;
			}
			if (context.signal.aborted) return;
			const refreshed = await fetchOpenUncensoredModels({
				credential: context.credential,
				baseUrl: context.baseUrl ?? baseUrl,
				signal: context.signal,
				fetch: fetchImplementation,
				timeoutMs,
				defaultMaxTokens,
				namesUrl,
			});
			if (context.signal.aborted) return;
			await context.publish({
				persist: { models: refreshed, checkedAt: Date.now() },
				update: () => { models = refreshed; },
			});
		},
		stream: (model, context, streamOptions) => {
			const prepared = requestModel(model, streamOptions?.headers);
			return withReportedCost(model, (opts) => completions.stream(prepared, context, opts), streamOptions);
		},
		streamSimple: (model, context, streamOptions) => {
			const prepared = requestModel(model, streamOptions?.headers);
			return withReportedCost(model, (opts) => completions.streamSimple(prepared, context, opts), streamOptions);
		},
	};
}
