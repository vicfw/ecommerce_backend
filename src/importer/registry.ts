import type { SourceProvider } from "./types";

const providers = new Map<string, SourceProvider>();

export const registerProvider = (provider: SourceProvider) => {
  providers.set(provider.key, provider);
};

export const getProvider = (sourceKey: string): SourceProvider => {
  const provider = providers.get(sourceKey);
  if (!provider) {
    throw new Error(`No importer provider registered for source "${sourceKey}"`);
  }
  return provider;
};

export const listRegisteredProviders = (): string[] => [...providers.keys()];
