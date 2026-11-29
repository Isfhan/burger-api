/**
 * Type-level inference from `schema.ts` method exports to `ctx.validated`.
 *
 * Pattern: in `route.ts`, type the handler parameter with the route's schema
 * export and `ctx.validated` becomes fully inferred:
 *
 * ```ts
 * // schema.ts
 * export const GET = { query: z.object({ q: z.string().optional() }) };
 *
 * // route.ts
 * import type { GET as RouteSchema } from './schema';
 * export async function GET(ctx: BurgerContext<typeof RouteSchema>) {
 *     ctx.validated.query; // { q?: string } | undefined
 * }
 * ```
 *
 * Types only — no runtime logic.
 */

import type { z } from 'zod';
import type { SchemaInput, StandardSchemaV1 } from '../validation/types.js';

/**
 * The shape of a per-method `schema.ts` export: one optional schema per
 * request slot.
 */
export interface RouteMethodSchema {
    params?: SchemaInput;
    query?: SchemaInput;
    headers?: SchemaInput;
    cookies?: SchemaInput;
    body?: SchemaInput;
    form?: SchemaInput;
}

/**
 * The validated output shape of a single schema. Zod infers the output type;
 * Standard Schema v1 validators use their `~standard.types.output` when
 * declared; anything else is `unknown`.
 */
export type InferSchemaOutput<T> = T extends z.ZodTypeAny
    ? z.infer<T>
    : T extends StandardSchemaV1
      ? NonNullable<T['~standard']['types']> extends { output: infer O }
          ? O
          : unknown
      : unknown;

/**
 * The fallback validated shape used when no inference applies. Matches the
 * `BurgerValidated` augmentation slots, which remain the escape hatch for
 * anything inference cannot express.
 */
export interface DefaultValidated {
    params?: unknown;
    query?: unknown;
    headers?: unknown;
    cookies?: unknown;
    body?: unknown;
    form?: unknown;
}

/**
 * The validated output of one schema slot value: an inline schema is
 * inferred; anything else is `unknown`.
 */
type SlotOutput<T> = T extends SchemaInput ? InferSchemaOutput<T> : unknown;

/**
 * A slot that is ALWAYS populated after validation when the route declares
 * it: `query`/`headers`/`cookies` validate on every request, `params`
 * whenever the route has `[param]` segments, and `body` / `form` whenever
 * the handler runs (a wrong media type or missing body is rejected with
 * 415/422 first). Declared
 * slots are therefore non-optional; undeclared slots stay optional `unknown`
 * and are never set at runtime.
 */
type AlwaysSlot<TRoute, K extends keyof RouteMethodSchema> = K extends keyof TRoute
    ? { [P in K]: SlotOutput<TRoute[K]> }
    : { [P in K]?: unknown };

/**
 * Map a `RouteMethodSchema` to its inferred `ctx.validated` shape.
 *
 * Declared slots are non-optional (always populated after validation);
 * undeclared slots are optional `unknown`.
 */
export type InferValidated<TRoute> = TRoute extends object
    ? TRoute extends RouteMethodSchema
        ? AlwaysSlot<TRoute, 'params'> &
              AlwaysSlot<TRoute, 'query'> &
              AlwaysSlot<TRoute, 'headers'> &
              AlwaysSlot<TRoute, 'cookies'> &
              AlwaysSlot<TRoute, 'body'> &
              AlwaysSlot<TRoute, 'form'>
        : DefaultValidated
    : DefaultValidated;
