/**
 * Minimal typing for `robots-parser` (v3, CJS default-function export, ships no
 * `.d.ts` and has no `@types` package). Covers only the surface M16 uses.
 */
declare module 'robots-parser' {
  interface Robots {
    isAllowed(url: string, userAgent?: string): boolean | undefined;
    isDisallowed(url: string, userAgent?: string): boolean | undefined;
    getCrawlDelay(userAgent?: string): number | undefined;
    getSitemaps(): string[];
  }
  export default function robotsParser(url: string, contents: string): Robots;
}
