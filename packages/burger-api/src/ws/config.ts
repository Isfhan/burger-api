/**
 * Shared WebSocket route config helpers (programmatic and file-based routes).
 */
import type { WebSocketConfig } from './types.js';

/**
 * Connection-level options (`maxPayloadLength`, `idleTimeout`,
 * `compression`, …) are Bun.serve-wide: a route-level value cannot override
 * what Bun enforces for the whole server, so warn loud instead of ignoring it.
 */
const WS_TRANSPORT_KEYS = [
    'maxPayloadLength',
    'idleTimeout',
    'backpressureLimit',
    'closeOnBackpressureLimit',
    'compression',
] as const;

/** Warns once per connection-level key set on a single route. */
export function warnTransportLevelWsConfig(
    path: string,
    config?: Record<string, unknown>
): void {
    if (!config) return;
    for (const key of WS_TRANSPORT_KEYS) {
        if (config[key] !== undefined) {
            console.warn(
                `[burger-api] WebSocket route "${path}": config.${key} is ` +
                    'connection-level and can only be set globally via ' +
                    'burger.wsConfig(). The per-route value is ignored.'
            );
        }
    }
}

/**
 * Merges global and per-route config. `auth` is merged deeply so a route-level
 * `auth.roles` keeps a global `auth.required`; either side `false` disables it.
 */
export function mergeWsConfig(
    globalConfig: WebSocketConfig | undefined,
    routeConfig: WebSocketConfig | undefined
): WebSocketConfig {
    const merged: WebSocketConfig = {
        ...globalConfig,
        ...routeConfig,
    };
    const globalAuth = globalConfig?.auth;
    const routeAuth = routeConfig?.auth;
    if (globalAuth !== undefined || routeAuth !== undefined) {
        merged.auth =
            globalAuth === false || routeAuth === false
                ? false
                : {
                      ...(globalAuth === true
                          ? { required: true }
                          : typeof globalAuth === 'object'
                            ? globalAuth
                            : {}),
                      ...(routeAuth === true
                          ? { required: true }
                          : typeof routeAuth === 'object'
                            ? routeAuth
                            : {}),
                  };
    }
    return merged;
}
