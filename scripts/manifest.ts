// What scripts/to-bun.ts and its --check mode both read from a package.json.

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

export interface Manifest {
  [field: string]: Json | undefined;
  name?: string;
  private?: boolean;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  overrides?: Record<string, string>;
  patchedDependencies?: Record<string, string>;
  imports?: Record<string, string | { [condition: string]: Json }>;
  workspaces?:
    | string[]
    | {
        packages?: string[];
        catalog?: Record<string, string>;
        catalogs?: Record<string, Record<string, string>>;
      };
  trustedDependencies?: string[];
  engines?: Record<string, string>;
}

export const dependencyFields = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

// Test fixtures, examples and vendored checkouts are not the repository's own packages.
export const notOwn = /(^|\/)(\.repos|fixtures|examples?)\//;

export const has = (manifest: Manifest, dependency: string) =>
  manifest.dependencies?.[dependency] !== undefined ||
  manifest.devDependencies?.[dependency] !== undefined;

export const isExpoApp = (manifest: Manifest) => has(manifest, "expo");

export const isPublished = (manifest: Manifest) =>
  manifest.name !== undefined && manifest.private !== true;

// Expo CLI and Electron run on Node, and a package on npm is tested on the Node its users run.
export const needsNode = (manifest: Manifest) =>
  isExpoApp(manifest) || has(manifest, "electron") || isPublished(manifest);
