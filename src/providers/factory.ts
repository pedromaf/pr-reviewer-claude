import { BitbucketProvider } from "./bitbucket.ts";
import type { Provider, ProviderKind } from "./types.ts";

export type ProviderDescriptor = {
  provider: ProviderKind;
  host: string;
  workspace: string;
  identityRef: string;
};

export function createProvider(descriptor: ProviderDescriptor, token: string): Provider {
  switch (descriptor.provider) {
    case "bitbucket":
      return new BitbucketProvider({
        host: descriptor.host,
        workspace: descriptor.workspace,
        token,
      });
    case "github":
      throw new Error("The GitHub provider is not implemented yet.");
    default:
      throw new Error(`Unknown provider: ${String(descriptor.provider)}`);
  }
}
