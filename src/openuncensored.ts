/*
 * Copyright (c) 2026 Zhuocheng-Lang
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */
import type { Credential, Model } from "@earendil-works/pi-ai";

export const OPENUNCENSORED_PROVIDER_ID = "openuncensored";
export const OPENUNCENSORED_BASE_URL = "https://api.openuncensored.com/v1";
export const OPENUNCENSORED_NAMES_URL = "https://openuncensored.com/models.md";
export const OPENUNCENSORED_REQUEST_TIMEOUT_MS = 15_000;
export const OPENUNCENSORED_DEFAULT_MAX_TOKENS = 384_000;

export type FetchImplementation = typeof globalThis.fetch;
export type OpenUncensoredModel = Model<"openai-completions">;
export type OpenUncensoredEnvironment = Readonly<Record<string, string | undefined>>;

export type OpenUncensoredModelDescriptor = {
	id?: unknown;
	modality?: unknown;
	input_modalities?: unknown;
	output_modalities?: unknown;
	base_model?: unknown;
	context_length?: unknown;
	max_completion_tokens?: unknown;
	max_output_tokens?: unknown;
	top_provider?: unknown;
	pricing?: unknown;
	tags?: unknown;
	available?: unknown;
};

export interface FetchOpenUncensoredModelsOptions {
	credential?: Credential;
	baseUrl?: string;
	signal: AbortSignal;
	fetch?: FetchImplementation;
	timeoutMs?: number;
	defaultMaxTokens?: number;
	/** Pass null to skip the optional display-name lookup. */
	namesUrl?: string | null;
}

const CREDENTIAL_ENVIRONMENT_NAMES = ["OPENUNCENSORED_API_KEY", "OU_API_KEY"] as const;

const NON_REASONING_ID = /^(?:mythomax|cydonia|magnum|l3[.-]|unslopnemo|venice-uncensored(?:$|-))/i;

const NAME_TOKEN_CASING: Readonly<Record<string, string>> = {
	deepseek: "DeepSeek",
	glm: "GLM",
	qwen: "Qwen",
	mimo: "MiMo",
	kimi: "Kimi",
	ai: "AI",
	rp: "RP",
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function strings(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

export function normalizeOpenUncensoredBaseUrl(baseUrl: string | undefined): string {
	return (baseUrl?.trim() || OPENUNCENSORED_BASE_URL).replace(/\/+$/, "");
}

export function resolveOpenUncensoredBaseUrl(
	explicitBaseUrl?: string,
	environment: OpenUncensoredEnvironment = process.env,
): string {
	return normalizeOpenUncensoredBaseUrl(explicitBaseUrl ?? environment.OPENUNCENSORED_BASE_URL);
}

export function isOpenUncensoredOffline(environment: OpenUncensoredEnvironment = process.env): boolean {
	const value = environment.PI_OFFLINE;
	return value === "1" || value?.toLowerCase() === "true" || value?.toLowerCase() === "yes";
}

function credentialSecret(credential: Credential | undefined): string | undefined {
	if (!credential) return undefined;
	const secret = credential.type === "oauth" ? credential.access : credential.key;
	return typeof secret === "string" && secret.trim() ? secret.trim() : undefined;
}

export function resolveInitialCredential(
	environment: OpenUncensoredEnvironment,
	stored?: Credential,
): Credential | undefined {
	const storedKey = credentialSecret(stored);
	if (storedKey) return { type: "api_key", key: storedKey };
	for (const name of CREDENTIAL_ENVIRONMENT_NAMES) {
		const key = environment[name]?.trim();
		if (key) return { type: "api_key", key };
	}
	return undefined;
}

function positiveNumber(...values: unknown[]): number | undefined {
	for (const value of values) {
		if (value === null || value === undefined || value === "" || typeof value === "boolean") continue;
		const parsed = Number(value);
		if (Number.isFinite(parsed) && parsed > 0) return parsed;
	}
	return undefined;
}

export function resolveOpenUncensoredDefaultMaxTokens(
	explicit?: number,
	environment: OpenUncensoredEnvironment = process.env,
): number {
	return Math.floor(positiveNumber(explicit, environment.OPENUNCENSORED_MAX_TOKENS) ?? OPENUNCENSORED_DEFAULT_MAX_TOKENS);
}

function perMillionPrice(value: unknown): number {
	if (value === null || value === undefined || value === "" || typeof value === "boolean") return 0;
	const parsed = Number(value);
	if (!Number.isFinite(parsed) || parsed < 0) return 0;
	return Math.round(parsed * 1_000_000 * 1_000_000) / 1_000_000;
}

function modelId(descriptor: OpenUncensoredModelDescriptor): string | undefined {
	if (typeof descriptor.id !== "string") return undefined;
	const id = descriptor.id.trim();
	return id && !/\s/.test(id) ? id : undefined;
}

function isChatDescriptor(descriptor: OpenUncensoredModelDescriptor): boolean {
	if (descriptor.available === false || !modelId(descriptor)) return false;
	if (typeof descriptor.modality === "string" && descriptor.modality.trim().toLowerCase() !== "text") return false;
	const outputModalities = descriptor.output_modalities;
	if (Array.isArray(outputModalities) && outputModalities.length > 0 && !outputModalities.includes("text")) return false;
	return true;
}

function humanizeModelId(id: string): string {
	return id
		.split("-")
		.filter(Boolean)
		.map((token) => {
			const lower = token.toLowerCase();
			if (NAME_TOKEN_CASING[lower]) return NAME_TOKEN_CASING[lower];
			if (/^\d+b$/i.test(token)) return token.toUpperCase();
			if (/^v\d/i.test(token)) return lower;
			return token.charAt(0).toUpperCase() + token.slice(1);
		})
		.join(" ");
}

export function parseModelDisplayNames(markdown: string): Map<string, string> {
	const names = new Map<string, string>();
	for (const line of markdown.split(/\r?\n/)) {
		const match = /^\|\s*`([^`|\s]+)`\s*\|\s*([^|]+?)\s*\|/.exec(line);
		if (!match) continue;
		const [, id, name] = match;
		if (id && name && !names.has(id)) names.set(id, name);
	}
	return names;
}

type ThinkingLevelMap = NonNullable<OpenUncensoredModel["thinkingLevelMap"]>;

function lowHighMaxThinkingMap(offValue: "none" | null): ThinkingLevelMap {
	return {
		off: offValue,
		minimal: null,
		low: "low",
		medium: null,
		high: "high",
		xhigh: null,
		max: "max",
	};
}

export function resolveOpenUncensoredThinkingLevelMap(
	id: string,
	baseModel?: unknown,
	reasoning = true,
): ThinkingLevelMap | undefined {
	if (!reasoning || NON_REASONING_ID.test(id)) return undefined;
	const normalizedId = id.trim().toLowerCase();
	const base = typeof baseModel === "string" ? baseModel.toLowerCase() : "";
	const inFamily = (idPattern: RegExp, baseToken: string): boolean =>
		idPattern.test(normalizedId) || base.includes(baseToken);

	// DeepSeek V4.1 Flash / RSI template levels: low (50), high (75, default), max (100).
	if (inFamily(/^(?:deepseek-rsi|deepseek-v4\.1-flash)(?:$|-)/, "deepseek-v4.1-flash")) {
		return lowHighMaxThinkingMap("none");
	}
	// Kimi K3.1 Pro upstream levels: low, high, max (default max).
	if (inFamily(/^kimi-k3\.1-pro(?:$|-)/, "kimi-k3.1-pro")) {
		return lowHighMaxThinkingMap("none");
	}
	// Qwen4 upstream levels: low, high, xhigh.
	if (inFamily(/^qwen4(?:$|-)/, "qwen4-")) {
		return {
			off: "none",
			minimal: null,
			low: "low",
			medium: null,
			high: "high",
			xhigh: "xhigh",
			max: null,
		};
	}
	// Qwen3.8 27B upstream levels: low, medium, xhigh (default xhigh).
	if (inFamily(/^qwen3\.8-27b(?:$|-)/, "qwen3.8-27b")) {
		return {
			off: "none",
			minimal: null,
			low: "low",
			medium: "medium",
			high: null,
			xhigh: "xhigh",
			max: null,
		};
	}
	// Muse Glimmer upstream levels: low, medium, high, xhigh; reasoning cannot be disabled.
	if (inFamily(/^muse-glimmer(?:$|-)/, "muse-glimmer")) {
		return {
			off: null,
			minimal: null,
			low: "low",
			medium: "medium",
			high: "high",
			xhigh: "xhigh",
			max: null,
		};
	}
	// GLM 5.3 Flash accepts low, high, max on OpenUncensored, which also normalizes "none".
	if (inFamily(/^glm-5\.3-flash(?:$|-)/, "glm-5.3-flash")) {
		return lowHighMaxThinkingMap("none");
	}
	// GLM 5.3 (full) / 5.4 and NemoChonk accept low, high, max and always reason.
	if (
		inFamily(/^glm-5\.[34](?:$|-)/, "glm-5.3") ||
		base.includes("glm-5.4") ||
		inFamily(/^nemochonk(?:$|-)/, "nemochonk")
	) {
		return lowHighMaxThinkingMap(null);
	}
	return { off: "none" };
}

function toPiModel(
	descriptor: OpenUncensoredModelDescriptor,
	baseUrl: string,
	names: ReadonlyMap<string, string>,
	defaultMaxTokens: number,
): OpenUncensoredModel | undefined {
	if (!isChatDescriptor(descriptor)) return undefined;
	const id = modelId(descriptor) as string;
	const contextWindow = Math.floor(positiveNumber(descriptor.context_length) ?? 128_000);
	const topProvider = isRecord(descriptor.top_provider) ? descriptor.top_provider : {};
	const catalogOutputLimit = positiveNumber(
		topProvider.max_completion_tokens,
		descriptor.max_completion_tokens,
		descriptor.max_output_tokens,
	);
	const outputLimit = Math.floor(catalogOutputLimit ?? positiveNumber(defaultMaxTokens) ?? OPENUNCENSORED_DEFAULT_MAX_TOKENS);
	const inputModalities = strings(descriptor.input_modalities);
	const hasVision = inputModalities.includes("image") || strings(descriptor.tags).includes("vision");
	const input: ("text" | "image")[] = hasVision ? ["text", "image"] : ["text"];
	const pricing = isRecord(descriptor.pricing) ? descriptor.pricing : {};
	const inputCost = perMillionPrice(pricing.prompt);
	const outputCost = perMillionPrice(pricing.completion);
	const reasoning = !NON_REASONING_ID.test(id);
	const thinkingLevelMap = resolveOpenUncensoredThinkingLevelMap(id, descriptor.base_model, reasoning);

	return {
		type: "chat",
		id,
		name: names.get(id) ?? humanizeModelId(id),
		api: "openai-completions",
		provider: OPENUNCENSORED_PROVIDER_ID,
		baseUrl,
		reasoning,
		...(thinkingLevelMap ? { thinkingLevelMap } : {}),
		input,
		// List endpoint omits cache rates; live responses replace total with the billed usage.cost.
		cost: { input: inputCost, output: outputCost, cacheRead: inputCost, cacheWrite: 0 },
		contextWindow,
		maxTokens: Math.max(1, Math.min(contextWindow, outputLimit)),
		compat: {
			supportsStore: false,
			supportsDeveloperRole: false,
			supportsReasoningEffort: true,
			supportsUsageInStreaming: true,
			maxTokensField: "max_tokens",
			thinkingFormat: "openai",
			supportsLongCacheRetention: false,
		},
	};
}

function requestSignal(signal: AbortSignal, timeoutMs: number): AbortSignal {
	return AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
}

async function readJson(response: Response): Promise<unknown> {
	try {
		return await response.json();
	} catch {
		return undefined;
	}
}

function responseError(label: string, body: unknown, status: number): Error {
	const message = isRecord(body) && isRecord(body.error) && typeof body.error.message === "string"
		? body.error.message.replace(/[\r\n]+/g, " ").trim().slice(0, 300)
		: "";
	const suffix = message ? `: ${message}` : "";
	return new Error(`${label} failed (${status})${suffix}`);
}

async function fetchDisplayNames(
	namesUrl: string,
	signal: AbortSignal,
	timeoutMs: number,
	fetchImplementation: FetchImplementation,
): Promise<Map<string, string>> {
	try {
		const response = await fetchImplementation(namesUrl, {
			headers: { Accept: "text/markdown, text/plain;q=0.9" },
			signal: requestSignal(signal, timeoutMs),
		});
		if (!response.ok) return new Map();
		return parseModelDisplayNames(await response.text());
	} catch (error) {
		if (signal.aborted) signal.throwIfAborted();
		return new Map();
	}
}

export async function fetchOpenUncensoredModels(
	options: FetchOpenUncensoredModelsOptions,
): Promise<OpenUncensoredModel[]> {
	const fetchImplementation = options.fetch ?? globalThis.fetch;
	const timeoutMs = options.timeoutMs ?? OPENUNCENSORED_REQUEST_TIMEOUT_MS;
	const defaultMaxTokens = options.defaultMaxTokens ?? OPENUNCENSORED_DEFAULT_MAX_TOKENS;
	const baseUrl = normalizeOpenUncensoredBaseUrl(options.baseUrl);
	const key = credentialSecret(options.credential);
	const namesUrl = options.namesUrl === undefined ? OPENUNCENSORED_NAMES_URL : options.namesUrl;

	const modelsUrl = new URL(`${baseUrl}/models`);
	modelsUrl.searchParams.set("available", "true");

	const catalogPromise = (async (): Promise<OpenUncensoredModelDescriptor[]> => {
		const response = await fetchImplementation(modelsUrl.toString(), {
			headers: {
				Accept: "application/json",
				...(key ? { Authorization: `Bearer ${key}` } : {}),
			},
			signal: requestSignal(options.signal, timeoutMs),
		});
		const body = await readJson(response);
		if (!response.ok) throw responseError("OpenUncensored model catalog request", body, response.status);
		if (!isRecord(body) || !Array.isArray(body.data)) {
			throw new Error("OpenUncensored model catalog response was invalid");
		}
		return body.data.filter(isRecord);
	})();

	const namesPromise = namesUrl
		? fetchDisplayNames(namesUrl, options.signal, timeoutMs, fetchImplementation)
		: Promise.resolve(new Map<string, string>());

	const [descriptors, names] = await Promise.all([catalogPromise, namesPromise]);
	options.signal.throwIfAborted();

	const models = new Map<string, OpenUncensoredModel>();
	for (const descriptor of descriptors) {
		const model = toPiModel(descriptor, baseUrl, names, defaultMaxTokens);
		if (model && !models.has(model.id)) models.set(model.id, model);
	}
	return [...models.values()];
}

export async function validateOpenUncensoredApiKey(
	key: string,
	signal: AbortSignal,
	fetchImplementation: FetchImplementation = globalThis.fetch,
	baseUrl: string = OPENUNCENSORED_BASE_URL,
	timeoutMs: number = OPENUNCENSORED_REQUEST_TIMEOUT_MS,
): Promise<void> {
	const trimmed = key.trim();
	if (!trimmed) throw new Error("OpenUncensored API key must not be empty");
	const url = `${normalizeOpenUncensoredBaseUrl(baseUrl)}/credits`;
	const response = await fetchImplementation(url, {
		headers: {
			Accept: "application/json",
			Authorization: `Bearer ${trimmed}`,
		},
		signal: requestSignal(signal, timeoutMs),
	});
	const body = await readJson(response);
	if (response.status === 401 || response.status === 403) {
		throw new Error(`OpenUncensored rejected the API key (HTTP ${response.status})`);
	}
	if (!response.ok) throw responseError("OpenUncensored API key validation", body, response.status);
}
