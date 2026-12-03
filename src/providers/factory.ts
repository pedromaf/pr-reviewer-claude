import { BitbucketProvider } from "./bitbucket.ts";
import { GitHubProvider } from "./github.ts";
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
      return new GitHubProvider({
        host: descriptor.host,
        workspace: descriptor.workspace,
        token,
      });
    default:
      throw new Error(`Unknown provider: ${String(descriptor.provider)}`);
  }
}
