declare const __BUILD_ID__: string | undefined;
/** browser.storage.local key: the build a restart was tried for. A second try would not help either. */
export const RESTART_TRIED = 'restartTried';
/** Another one with every build, also of the same version, and the same in all parts of one build (wxt.config.ts). Empty in unit tests. */
export const BUILD_ID: string = typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : '';
