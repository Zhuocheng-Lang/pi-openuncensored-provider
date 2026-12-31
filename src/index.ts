/*
 * Copyright (c) 2026 Zhuocheng-Lang
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Credential } from "@earendil-works/pi-ai";
import {
	fetchOpenUncensoredModels,
	type OpenUncensoredEnvironment,
	type OpenUncensoredModel,
	OPENUNCENSORED_PROVIDER_ID,
	OPENUNCENSORED_REQUEST_TIMEOUT_MS,
	isOpenUncensoredOffline,
	resolveInitialCredential,
	resolveOpenUncensoredBaseUrl,
	resolveOpenUncensoredDefaultMaxTokens,
} from "./openuncensored.ts";
import { createOpenUncensoredProvider, type OpenUncensoredProviderOptions } from "./provider.ts";

export {
	createOpenUncensoredProvider,
} from "./provider.ts";
export type { OpenUncensoredProviderOptions } from "./provider.ts";
export {
	fetchOpenUncensoredModels,
	isOpenUncensoredOffline,
	parseModelDisplayNames,
	resolveInitialCredential,
	resolveOpenUncensoredDefaultMaxTokens,
	resolveOpenUncensoredThinkingLevelMap,
	validateOpenUncensoredApiKey,
	OPENUNCENSORED_BASE_URL,
	OPENUNCENSORED_DEFAULT_MAX_TOKENS,
	OPENUNCENSORED_PROVIDER_ID,
	OPENUNCENSORED_REQUEST_TIMEOUT_MS,
} from "./openuncensored.ts";
export type { FetchImplementation, OpenUncensoredEnvironment, OpenUncensoredModel } from "./openuncensored.ts";

export type StoredCredentialReader = (
	providerId: string,
) => Credential | undefined | Promise<Credential | undefined>;

export interface OpenUncensoredExtensionOptions extends OpenUncensoredProviderOptions {
	/** Credential reader for load-time discovery; defaults to the host auth store. */
	readStoredCredential?: StoredCredentialReader;
}

async function readHostStoredCredential(providerId: string): Promise<Credential | undefined> {
	try {
		const host = await import("@earendil-works/pi-coding-agent");
		const read = (host as { readStoredCredential?: StoredCredentialReader }).readStoredCredential;
		return typeof read === "function" ? await read(providerId) : undefined;
	} catch {
		return undefined;
	}
}

async function storedCredential(read: StoredCredentialReader): Promise<Credential | undefined> {
	try {
		return (await read(OPENUNCENSORED_PROVIDER_ID)) ?? undefined;
	} catch {
		return undefined;
	}
}

export default async function openUncensoredExtension(
	pi: ExtensionAPI,
	options: OpenUncensoredExtensionOptions = {},
): Promise<void> {
	const { readStoredCredential, ...providerOptions } = options;
	const environment: OpenUncensoredEnvironment = options.environment ?? process.env;
	let initialModels: OpenUncensoredModel[] = [...(options.initialModels ?? [])];

	if (options.initialModels === undefined && !isOpenUncensoredOffline(environment)) {
		const stored = await storedCredential(readStoredCredential ?? readHostStoredCredential);
		try {
			initialModels = await fetchOpenUncensoredModels({
				credential: resolveInitialCredential(environment, stored),
				baseUrl: resolveOpenUncensoredBaseUrl(options.baseUrl, environment),
				signal: AbortSignal.timeout(options.timeoutMs ?? OPENUNCENSORED_REQUEST_TIMEOUT_MS),
				fetch: options.fetch,
				timeoutMs: options.timeoutMs,
				defaultMaxTokens: resolveOpenUncensoredDefaultMaxTokens(options.defaultMaxTokens, environment),
				namesUrl: options.namesUrl,
			});
		} catch {
			// Offline starts and temporary catalog failures stay non-fatal; Pi restores the stored catalog.
		}
	}

	pi.registerProvider(createOpenUncensoredProvider({ ...providerOptions, environment, initialModels }));
}

