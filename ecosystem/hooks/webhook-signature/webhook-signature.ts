import { HTTPError } from 'burger-api';
import type { BurgerContext, ForwardHookResult } from 'burger-api';

/** Built-in webhook providers with published signature schemes. */
export type BuiltInWebhookProvider = 'stripe' | 'github' | 'slack' | 'standard';

/**
 * Custom verifier for a provider without a built-in scheme. Receive the exact
 * raw request body bytes; return true only when the request is authentic.
 */
export type WebhookVerifier = (
    ctx: BurgerContext,
    rawBody: Uint8Array
) => boolean | Promise<boolean>;

/** Provider object form for custom verification. */
export interface WebhookVerifyProvider {
    verify: WebhookVerifier;
}

/** A built-in provider name or a custom verifier provider. */
export type WebhookSignatureProvider = BuiltInWebhookProvider | WebhookVerifyProvider;

/**
 * Configuration options for the webhook signature hook.
 */
export interface WebhookSignatureOptions {
    /** Built-in provider name or `{ verify }` custom provider. */
    provider?: WebhookSignatureProvider;

    /**
     * Signing secret. A string or an array for secret rotation. Required for
     * the built-in providers.
     */
    secret?: string | string[];

    /**
     * Maximum allowed distance in seconds between the request timestamp and
     * now, for providers that sign a timestamp.
     * @default 300
     */
    tolerance?: number;

    /** Custom verifier shorthand, equivalent to `provider: { verify }`. */
    verify?: WebhookVerifier;
}

const encoder = new TextEncoder();

/**
 * Creates a `beforeRoute` hook that verifies webhook signatures in the
 * `Stripe-Signature`, `X-Hub-Signature-256`, Slack, or Standard Webhooks
 * format. Missing, expired, or invalid signatures are rejected with `401`.
 * Custom schemes use `{ verify }`.
 *
 * @param options - Provider, secret and timestamp tolerance
 * @returns A hook function that verifies webhook signatures
 *
 * @example
 * ```typescript
 * import { webhookSignature } from '../ecosystem/hooks/webhook-signature/webhook-signature';
 *
 * export const beforeRoute = [
 *     webhookSignature({
 *         provider: 'stripe',
 *         secret: process.env.STRIPE_WEBHOOK_SECRET!,
 *     }),
 * ];
 * ```
 */
export function webhookSignature(
    options: WebhookSignatureOptions = {}
): (ctx: BurgerContext) => Promise<ForwardHookResult> {
    const { tolerance = 300 } = options;

    if (
        typeof tolerance !== 'number' ||
        !Number.isFinite(tolerance) ||
        tolerance < 0
    ) {
        throw new Error(
            '[burger-api] webhookSignature() tolerance must be a non-negative finite number of seconds.'
        );
    }

    let provider: BuiltInWebhookProvider | undefined;
    let customVerifier: WebhookVerifier | undefined;

    if (options.verify !== undefined) {
        if (typeof options.verify !== 'function') {
            throw new Error(
                '[burger-api] webhookSignature() verify must be a function (ctx, rawBody) => boolean.'
            );
        }
        customVerifier = options.verify;
    } else if (
        typeof options.provider === 'object' &&
        options.provider !== null
    ) {
        if (typeof options.provider.verify !== 'function') {
            throw new Error(
                '[burger-api] webhookSignature() provider.verify must be a function (ctx, rawBody) => boolean.'
            );
        }
        customVerifier = options.provider.verify;
    } else if (typeof options.provider === 'string') {
        if (
            options.provider !== 'stripe' &&
            options.provider !== 'github' &&
            options.provider !== 'slack' &&
            options.provider !== 'standard'
        ) {
            throw new Error(
                `[burger-api] webhookSignature() unknown provider ${JSON.stringify(options.provider)}. ` +
                    'Use "stripe", "github", "slack", "standard", or a verify function.'
            );
        }
        provider = options.provider;
    } else {
        throw new Error(
            '[burger-api] webhookSignature() needs a provider name ("stripe", "github", "slack", "standard") or a verify function.'
        );
    }

    let keysPromise: Promise<CryptoKey[]> | undefined;

    if (provider !== undefined) {
        const secrets = normalizeSecrets(options.secret);
        if (
            typeof crypto === 'undefined' ||
            !crypto.subtle ||
            typeof crypto.subtle.importKey !== 'function'
        ) {
            throw new Error(
                '[burger-api] webhookSignature() requires WebCrypto (crypto.subtle).'
            );
        }

        const keyBytes = secrets.map((secret) =>
            provider === 'standard'
                ? decodeStandardSecret(secret)
                : encoder.encode(secret)
        );
        keysPromise = Promise.all(
            keyBytes.map((bytes) =>
                crypto.subtle.importKey(
                    'raw',
                    asBufferSource(bytes),
                    { name: 'HMAC', hash: 'SHA-256' },
                    false,
                    ['verify']
                )
            )
        );
    }

    const verifyWithKeys = async (
        data: Uint8Array,
        signatures: Uint8Array[]
    ): Promise<boolean> => {
        if (signatures.length === 0) return false;
        const keys = await keysPromise!;
        for (const signature of signatures) {
            for (const key of keys) {
                const valid = await crypto.subtle.verify(
                    'HMAC',
                    key,
                    asBufferSource(signature),
                    asBufferSource(data)
                );
                if (valid) return true;
            }
        }
        return false;
    };

    const verifyRequest = async (
        ctx: BurgerContext,
        rawBody: Uint8Array
    ): Promise<boolean> => {
        if (customVerifier) {
            return (await customVerifier(ctx, rawBody)) === true;
        }

        switch (provider) {
            case 'stripe':
                return verifyStripe(ctx, rawBody, tolerance, verifyWithKeys);
            case 'github':
                return verifyGitHub(ctx, rawBody, verifyWithKeys);
            case 'slack':
                return verifySlack(ctx, rawBody, tolerance, verifyWithKeys);
            case 'standard':
                return verifyStandard(ctx, rawBody, tolerance, verifyWithKeys);
            default:
                return false;
        }
    };

    return async (ctx: BurgerContext): Promise<ForwardHookResult> => {
        let valid = false;
        try {
            const rawBody = new Uint8Array(await ctx.arrayBuffer());
            valid = await verifyRequest(ctx, rawBody);
        } catch (error) {
            // The caller only sees the 401, so say here what went wrong.
            console.error('[burger-api/webhook-signature]', error);
        }

        if (!valid) {
            // One generic message, so a caller cannot tell which check failed.
            throw new HTTPError(401, 'Webhook signature verification failed');
        }
        return undefined;
    };
}

type VerifySignatures = (
    data: Uint8Array,
    signatures: Uint8Array[]
) => Promise<boolean>;

/** WebCrypto accepts these bytes; the cast only satisfies lib DOM generics. */
function asBufferSource(bytes: Uint8Array): BufferSource {
    return bytes as unknown as BufferSource;
}

function normalizeSecrets(secret: string | string[] | undefined): string[] {
    if (typeof secret === 'string') {
        if (secret.trim().length === 0) {
            throw new Error(
                '[burger-api] webhookSignature() secret must not be empty. Set it from an environment variable.'
            );
        }
        return [secret];
    }
    if (Array.isArray(secret)) {
        if (secret.length === 0) {
            throw new Error(
                '[burger-api] webhookSignature() secret array must contain at least one secret.'
            );
        }
        const secrets: string[] = [];
        for (const entry of secret) {
            if (typeof entry !== 'string' || entry.trim().length === 0) {
                throw new Error(
                    '[burger-api] webhookSignature() every secret in the array must be a non-empty string.'
                );
            }
            secrets.push(entry);
        }
        return secrets;
    }
    throw new Error(
        '[burger-api] webhookSignature() requires a secret string or an array of secrets for built-in providers.'
    );
}

/**
 * Standard Webhooks secrets are base64 after a `whsec_` prefix. Without the
 * prefix, treat the string as raw UTF-8 bytes as a convenience.
 */
function decodeStandardSecret(secret: string): Uint8Array {
    if (!secret.startsWith('whsec_')) {
        return encoder.encode(secret);
    }
    const encoded = secret.slice('whsec_'.length);
    if (!encoded) {
        throw new Error(
            '[burger-api] webhookSignature() standard secret has no base64 data after the whsec_ prefix.'
        );
    }
    try {
        return base64ToBytes(encoded);
    } catch {
        throw new Error(
            '[burger-api] webhookSignature() standard secret must be base64 encoded after the whsec_ prefix.'
        );
    }
}

function base64ToBytes(value: string): Uint8Array {
    const trimmed = value.trim();
    if (
        !trimmed ||
        trimmed.length % 4 === 1 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)
    ) {
        throw new Error('invalid base64');
    }
    const padded = trimmed + '='.repeat((4 - (trimmed.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

function hexToBytes(value: string): Uint8Array | null {
    if (value.length === 0 || value.length % 2 !== 0) return null;
    if (!/^[0-9a-fA-F]+$/.test(value)) return null;
    const bytes = new Uint8Array(value.length / 2);
    for (let i = 0; i < bytes.length; i++) {
        bytes[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
    }
    return bytes;
}

function parseTimestamp(value: string | null): number | null {
    if (value === null) return null;
    const trimmed = value.trim();
    if (!/^\d{1,16}$/.test(trimmed)) return null;
    const timestamp = Number(trimmed);
    return Number.isSafeInteger(timestamp) ? timestamp : null;
}

function withinTolerance(timestamp: number, tolerance: number): boolean {
    const now = Math.floor(Date.now() / 1000);
    return Math.abs(now - timestamp) <= tolerance;
}

function concatBytes(prefix: string, body: Uint8Array): Uint8Array {
    const prefixBytes = encoder.encode(prefix);
    const data = new Uint8Array(prefixBytes.length + body.length);
    data.set(prefixBytes, 0);
    data.set(body, prefixBytes.length);
    return data;
}

async function verifyStripe(
    ctx: BurgerContext,
    rawBody: Uint8Array,
    tolerance: number,
    verify: VerifySignatures
): Promise<boolean> {
    const header = ctx.headers.get('Stripe-Signature');
    if (!header) return false;

    let timestampText: string | null = null;
    let timestamp: number | null = null;
    const signatures: Uint8Array[] = [];

    for (const part of header.split(',')) {
        const item = part.trim();
        if (!item) continue;
        const equals = item.indexOf('=');
        if (equals <= 0) continue;
        const key = item.slice(0, equals).trim();
        const value = item.slice(equals + 1).trim();

        if (key === 't') {
            const parsed = parseTimestamp(value);
            if (parsed === null) return false;
            if (timestamp !== null && timestamp !== parsed) return false;
            timestamp = parsed;
            timestampText = value;
        } else if (key === 'v1') {
            const decoded = hexToBytes(value);
            if (decoded) signatures.push(decoded);
        }
    }

    if (timestamp === null || timestampText === null) return false;
    if (!withinTolerance(timestamp, tolerance)) return false;

    return verify(concatBytes(`${timestampText}.`, rawBody), signatures);
}

async function verifyGitHub(
    ctx: BurgerContext,
    rawBody: Uint8Array,
    verify: VerifySignatures
): Promise<boolean> {
    const header = ctx.headers.get('X-Hub-Signature-256');
    if (!header) return false;
    if (!header.startsWith('sha256=')) return false;
    const decoded = hexToBytes(header.slice('sha256='.length));
    if (!decoded) return false;
    return verify(rawBody, [decoded]);
}

async function verifySlack(
    ctx: BurgerContext,
    rawBody: Uint8Array,
    tolerance: number,
    verify: VerifySignatures
): Promise<boolean> {
    const signatureHeader = ctx.headers.get('X-Slack-Signature');
    const timestampText = ctx.headers.get('X-Slack-Request-Timestamp');
    if (!signatureHeader || !timestampText) return false;
    if (!signatureHeader.startsWith('v0=')) return false;
    const timestamp = parseTimestamp(timestampText);
    if (timestamp === null) return false;
    if (!withinTolerance(timestamp, tolerance)) return false;

    const decoded = hexToBytes(signatureHeader.slice('v0='.length));
    if (!decoded) return false;

    return verify(
        concatBytes(`v0:${timestampText}:`, rawBody),
        [decoded]
    );
}

async function verifyStandard(
    ctx: BurgerContext,
    rawBody: Uint8Array,
    tolerance: number,
    verify: VerifySignatures
): Promise<boolean> {
    const id = ctx.headers.get('webhook-id');
    const timestampText = ctx.headers.get('webhook-timestamp');
    const signatureHeader = ctx.headers.get('webhook-signature');
    if (!id || !timestampText || !signatureHeader) return false;

    const timestamp = parseTimestamp(timestampText);
    if (timestamp === null) return false;
    if (!withinTolerance(timestamp, tolerance)) return false;

    const signatures: Uint8Array[] = [];
    for (const entry of signatureHeader.split(/\s+/)) {
        if (!entry) continue;
        const comma = entry.indexOf(',');
        if (comma <= 0) continue;
        const version = entry.slice(0, comma);
        if (version !== 'v1') continue;
        try {
            signatures.push(base64ToBytes(entry.slice(comma + 1)));
        } catch {
            // Ignore malformed entries and try the remaining signatures.
        }
    }

    return verify(
        concatBytes(`${id}.${timestampText}.`, rawBody),
        signatures
    );
}
