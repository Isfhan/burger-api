import { HTTPError } from 'burger-api';
import type { BurgerContext, ForwardHookResult } from 'burger-api';

/**
 * Configuration options for the IP filter hook.
 */
export interface IpFilterOptions {
    /**
     * Allowed IPv4/IPv6 addresses or CIDR ranges. When set, every request
     * that does not match is rejected with `403`.
     */
    allow?: string | string[];

    /**
     * Denied IPv4/IPv6 addresses or CIDR ranges. Deny rules win over allow
     * rules.
     */
    deny?: string | string[];

    /**
     * Returns the client IP for a request. Defaults to `ctx.ip`, the socket
     * peer address. `X-Forwarded-For` is never read unless this function reads
     * it.
     */
    getIp?: (ctx: BurgerContext) => string | null | undefined;
}

type IpFamily = 4 | 6;

interface ParsedAddress {
    family: IpFamily;
    value: bigint;
    rawFamily: IpFamily;
    rawValue: bigint;
}

interface IpRule {
    family: IpFamily;
    network: bigint;
    mask: bigint;
}

/**
 * Creates a hook that allows or denies requests by IPv4/IPv6 address or CIDR
 * range, throwing a `403` HTTPError for rejected requests.
 *
 * Rules are validated and parsed once when the hook is created. An unknown
 * client IP is rejected when `allow` is set and when only `deny` is set.
 *
 * @param options - Configuration options for the filter
 * @returns A hook function that enforces the IP rules
 *
 * @example
 * ```typescript
 * export const onRequest = [
 *   ipFilter({ allow: ['10.0.0.0/8', '2001:db8::/32'] }),
 * ];
 * ```
 */
export function ipFilter(
    options: IpFilterOptions = {}
): (ctx: BurgerContext) => ForwardHookResult {
    const { allow, deny, getIp } = options;

    const allowConfigured = allow !== undefined;
    const denyConfigured = deny !== undefined;

    // Validate and parse every rule at startup, never per request.
    const allowRules = compileRules('allow', allow);
    const denyRules = compileRules('deny', deny);

    return (ctx: BurgerContext): ForwardHookResult => {
        if (!allowConfigured && !denyConfigured) {
            return undefined;
        }

        const rawIp = getIp ? getIp(ctx) : ctx.ip;
        const address =
            typeof rawIp === 'string' ? parseAddress(rawIp) : null;

        if (address === null) {
            // Fail closed when any rule set is configured.
            throw forbidden();
        }

        for (let i = 0; i < denyRules.length; i++) {
            if (matchesRule(denyRules[i]!, address)) {
                throw forbidden();
            }
        }

        if (allowConfigured) {
            let allowed = false;
            for (let i = 0; i < allowRules.length; i++) {
                if (matchesRule(allowRules[i]!, address)) {
                    allowed = true;
                    break;
                }
            }
            if (!allowed) {
                throw forbidden();
            }
        }

        return undefined;
    };
}

function forbidden(): HTTPError {
    return new HTTPError(403, 'IP address is not allowed');
}

function compileRules(
    option: 'allow' | 'deny',
    value: string | string[] | undefined
): IpRule[] {
    if (value === undefined) {
        return [];
    }

    const entries = typeof value === 'string' ? [value] : value;
    if (!Array.isArray(entries)) {
        throw new Error(
            `[burger-api] ipFilter() ${option} must be a string or an array of IPv4/IPv6 addresses or CIDR ranges.`
        );
    }

    const rules: IpRule[] = [];
    for (const entry of entries) {
        rules.push(parseRule(entry, option));
    }
    return rules;
}

function parseRule(raw: unknown, option: 'allow' | 'deny'): IpRule {
    const fail = (reason: string): never => {
        const label =
            typeof raw === 'string' ? JSON.stringify(raw) : String(raw);
        throw new Error(
            `[burger-api] ipFilter() invalid ${option} rule ${label}: ${reason} ` +
                'Use a single IPv4 or IPv6 address or CIDR range, for example "10.0.0.0/8" or "2001:db8::/32".'
        );
    };

    if (typeof raw !== 'string') {
        return fail('rules must be strings.');
    }

    const text = raw.trim();
    if (!text) {
        return fail('the rule is empty.');
    }

    const slash = text.indexOf('/');
    if (slash !== -1 && text.indexOf('/', slash + 1) !== -1) {
        return fail('only one prefix length is allowed.');
    }

    const addressText = slash === -1 ? text : text.slice(0, slash);
    const prefixText = slash === -1 ? null : text.slice(slash + 1);

    if (!addressText || /\s/.test(addressText)) {
        return fail('the address is not valid.');
    }

    const parsed = parseAddress(addressText);
    if (parsed === null) {
        return fail('the address is not a valid IPv4 or IPv6 address.');
    }

    let prefix: number;
    if (prefixText === null) {
        prefix = parsed.rawFamily === 4 ? 32 : 128;
    } else {
        if (!/^\d{1,3}$/.test(prefixText)) {
            return fail('the prefix length must be an integer.');
        }
        prefix = Number(prefixText);
        const max = parsed.rawFamily === 4 ? 32 : 128;
        if (prefix < 0 || prefix > max) {
            return fail(
                `the prefix length must be between 0 and ${max} for IPv${parsed.rawFamily}.`
            );
        }
    }

    let family: IpFamily = parsed.family;
    let rulePrefix = prefix;
    let base = parsed.value;

    if (parsed.rawFamily === 6 && parsed.family === 4) {
        if (prefix >= 96) {
            // ::ffff:a.b.c.d/96+n is the IPv4 range a.b.c.d/n.
            family = 4;
            rulePrefix = prefix - 96;
            base = parsed.value;
        } else {
            family = 6;
            rulePrefix = prefix;
            base = parsed.rawValue;
        }
    }

    const bits = family === 4 ? 32 : 128;
    const hostBits = bits - rulePrefix;
    const full = (1n << BigInt(bits)) - 1n;
    const mask = full ^ ((1n << BigInt(hostBits)) - 1n);
    const network = base & mask;

    return { family, network, mask };
}

function matchesRule(rule: IpRule, address: ParsedAddress): boolean {
    if (rule.family !== address.family) {
        return false;
    }
    return (address.value & rule.mask) === rule.network;
}

function parseAddress(raw: string): ParsedAddress | null {
    // Link-local addresses may carry a zone (`fe80::1%eth0`).
    const text = raw.trim().split('%', 1)[0]!;
    if (!text) {
        return null;
    }

    if (text.includes(':')) {
        const value = parseIpv6(text);
        if (value === null) {
            return null;
        }

        // IPv4-mapped IPv6 (::ffff:a.b.c.d) is the same address as a.b.c.d.
        if ((value >> 32n) === 0xffffn) {
            return {
                family: 4,
                value: value & 0xffffffffn,
                rawFamily: 6,
                rawValue: value,
            };
        }

        return {
            family: 6,
            value,
            rawFamily: 6,
            rawValue: value,
        };
    }

    const value = parseIpv4(text);
    if (value === null) {
        return null;
    }

    return {
        family: 4,
        value,
        rawFamily: 4,
        rawValue: value,
    };
}

function parseIpv4(raw: string): bigint | null {
    const parts = raw.split('.');
    if (parts.length !== 4) {
        return null;
    }

    let value = 0n;
    for (const part of parts) {
        if (!/^(0|[1-9]\d{0,2})$/.test(part)) {
            return null;
        }
        const octet = Number(part);
        if (octet > 255) {
            return null;
        }
        value = (value << 8n) | BigInt(octet);
    }
    return value;
}

function parseIpv6(raw: string): bigint | null {
    let text = raw;

    if (text.includes('.')) {
        const lastColon = text.lastIndexOf(':');
        if (lastColon === -1) {
            return null;
        }
        const v4 = parseIpv4(text.slice(lastColon + 1));
        if (v4 === null) {
            return null;
        }
        const high = (v4 >> 16n).toString(16);
        const low = (v4 & 0xffffn).toString(16);
        text = `${text.slice(0, lastColon + 1)}${high}:${low}`;
    }

    const doubleColon = text.indexOf('::');
    if (
        doubleColon !== -1 &&
        text.indexOf('::', doubleColon + 2) !== -1
    ) {
        return null;
    }

    let left: string[];
    let right: string[];

    if (doubleColon === -1) {
        left = text.split(':');
        right = [];
        if (left.length !== 8) {
            return null;
        }
    } else {
        const leftRaw = text.slice(0, doubleColon);
        const rightRaw = text.slice(doubleColon + 2);
        left = leftRaw === '' ? [] : leftRaw.split(':');
        right = rightRaw === '' ? [] : rightRaw.split(':');
        if (left.length + right.length >= 8) {
            return null;
        }
    }

    const groups: number[] = [];
    for (const rawGroup of left) {
        if (!/^[0-9a-fA-F]{1,4}$/.test(rawGroup)) {
            return null;
        }
        groups.push(parseInt(rawGroup, 16));
    }
    for (const rawGroup of right) {
        if (!/^[0-9a-fA-F]{1,4}$/.test(rawGroup)) {
            return null;
        }
        groups.push(parseInt(rawGroup, 16));
    }

    if (doubleColon !== -1) {
        const missing = 8 - groups.length;
        if (missing <= 0) {
            return null;
        }
        const zeros = new Array<number>(missing).fill(0);
        groups.splice(left.length, 0, ...zeros);
    }

    if (groups.length !== 8) {
        return null;
    }

    let value = 0n;
    for (const group of groups) {
        value = (value << 16n) | BigInt(group);
    }
    return value;
}
