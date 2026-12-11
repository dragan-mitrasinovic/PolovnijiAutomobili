// Injected at build time from package.json (esbuild `define`); "dev" when running from source.
declare const __APP_VERSION__: string | undefined;

export const VERSION: string = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev';
