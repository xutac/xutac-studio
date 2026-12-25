declare module "js-yaml" {
  export const JSON_SCHEMA: object;
  export function load(text: string, options?: { schema: object }): unknown;
  export function dump(value: unknown): string;
}
