/**
 * The smoke script uses a small slice of jsdom; @types/jsdom is not a dependency, so this
 * declares only what the script touches.
 */
declare module 'jsdom' {
  export class JSDOM {
    constructor(html?: string, options?: { url?: string; pretendToBeVisual?: boolean });
    readonly window: Window & typeof globalThis;
  }
}
