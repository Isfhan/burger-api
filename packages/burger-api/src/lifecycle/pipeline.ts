import type { BurgerContext } from '../context/context.js';
import type { RequestHandler } from '../types/index.js';
import type { HookPlan } from './types.js';
import { applyTransform } from './transform.js';
import {
    dispatchOnError,
    globalErrorFinisher,
    checkPlanResponse,
} from './executor.js';
import { resolveDebug } from '../utils/env.js';
import { isThenable } from '../utils/thenable.js';

type Mapper = (response: Response) => Response | Promise<Response>;

/** Runs one route's hooks and handler for a request. */
export type PlanRunner = (
    ctx: BurgerContext,
    method: string
) => Response | Promise<Response>;

// The stages of a request, in order.
const PREPARE = 0;
const BEFORE = 1;
const HANDLER = 2;
const MAPPERS = 3;
const CHECK = 4;
const AFTER = 5;

/**
 * Turns a route's frozen hook plan into one function:
 *
 *   transform → validation → beforeRoute → handler → mappers
 *   → response validation → afterRoute → mapResponse
 *   any throw → onError, nearest first
 *
 * A `beforeRoute` hook may return a `Response` (skips the remaining hooks and
 * the handler) or a function (maps the response later, last one first). An
 * `afterRoute` / `mapResponse` hook may return a `Response` (replaces) or a
 * function (maps).
 *
 * `run` works through the stages without creating a promise. When a step
 * returns one, `wait` calls `run` again with its value, at the same step.
 */
export function compileHookPlan(
    plan: HookPlan,
    handler: RequestHandler
): PlanRunner {
    const debug = resolveDebug(plan.debug);
    const prepare: ((ctx: BurgerContext) => unknown)[] = [];
    if (plan.transform) {
        const transform = plan.transform;
        prepare.push((ctx) => applyTransform(ctx, transform, debug));
    }
    if (plan.validation) prepare.push(plan.validation);
    const before = plan.beforeRoute;
    // Both stages follow the same rules and run back to back.
    const after = plan.afterRoute.concat(plan.mapResponse);
    const checksResponse = plan.validators?.response !== undefined;
    const finishError = globalErrorFinisher(plan.globalResponse);

    const fail = (ctx: BurgerContext, error: unknown): Promise<Response> =>
        finishError(
            dispatchOnError(
                error,
                plan.onError,
                ctx,
                debug,
                plan.validatorConfig
            ),
            ctx
        );

    const wait = (
        pending: PromiseLike<unknown>,
        ctx: BurgerContext,
        method: string,
        stage: number,
        index: number,
        response: Response | undefined,
        mappers: Mapper[] | undefined
    ): Promise<Response> =>
        pending.then(
            (value) =>
                run(ctx, method, stage, index, true, value, response, mappers),
            (error) => fail(ctx, error)
        ) as Promise<Response>;

    /**
     * Runs from step `index` of `stage`. When `resumed`, that step already ran
     * and `value` is its result.
     */
    const run = (
        ctx: BurgerContext,
        method: string,
        stage: number,
        index: number,
        resumed: boolean,
        value: unknown,
        response: Response | undefined,
        mappers: Mapper[] | undefined
    ): Response | Promise<Response> => {
        let res = response;
        let i = index;
        try {
            if (stage === PREPARE) {
                // Results are ignored: these steps write to `ctx` or throw.
                if (resumed) i++;
                for (; i < prepare.length; i++) {
                    const result = prepare[i]!(ctx);
                    if (isThenable(result)) {
                        return wait(result, ctx, method, PREPARE, i, res, mappers);
                    }
                }
                stage = BEFORE;
                resumed = false;
                i = 0;
            }

            if (stage === BEFORE) {
                for (; i < before.length; i++) {
                    let result: unknown;
                    if (resumed) {
                        result = value;
                        resumed = false;
                    } else {
                        result = before[i]!(ctx);
                        if (isThenable(result)) {
                            return wait(result, ctx, method, BEFORE, i, res, mappers);
                        }
                    }
                    if (result instanceof Response) {
                        res = result;
                        break;
                    }
                    if (typeof result === 'function') {
                        (mappers ??= []).push(result as Mapper);
                    }
                }
                stage = res === undefined ? HANDLER : MAPPERS;
                i = mappers === undefined ? -1 : mappers.length - 1;
            }

            if (stage === HANDLER) {
                if (resumed) {
                    res = value as Response;
                    resumed = false;
                } else {
                    const result = handler(ctx);
                    if (isThenable(result)) {
                        return wait(result, ctx, method, HANDLER, i, res, mappers);
                    }
                    res = result as Response;
                }
                stage = MAPPERS;
            }

            if (stage === MAPPERS) {
                for (; i >= 0; i--) {
                    if (resumed) {
                        res = value as Response;
                        resumed = false;
                        continue;
                    }
                    const mapped = mappers![i]!(res!);
                    if (isThenable(mapped)) {
                        return wait(mapped, ctx, method, MAPPERS, i, res, mappers);
                    }
                    res = mapped as Response;
                }
                stage = CHECK;
            }

            if (stage === CHECK) {
                if (resumed) {
                    res = value as Response;
                    resumed = false;
                } else if (checksResponse) {
                    return wait(
                        checkPlanResponse(plan, method, res!, debug),
                        ctx,
                        method,
                        CHECK,
                        0,
                        res,
                        mappers
                    );
                }
                i = 0;
            }

            for (; i < after.length; i++) {
                let result: unknown;
                if (resumed) {
                    result = value;
                    resumed = false;
                } else {
                    result = after[i]!(ctx);
                    if (isThenable(result)) {
                        return wait(result, ctx, method, AFTER, i, res, mappers);
                    }
                }
                if (typeof result === 'function') {
                    result = (result as Mapper)(res!);
                    // Resumes at this step with the mapped response as its result.
                    if (isThenable(result)) {
                        return wait(result, ctx, method, AFTER, i, res, mappers);
                    }
                    res = result as Response;
                } else if (result instanceof Response) {
                    res = result;
                }
            }
            return res!;
        } catch (error) {
            return fail(ctx, error);
        }
    };

    return (ctx, method) =>
        run(ctx, method, PREPARE, 0, false, undefined, undefined, undefined);
}
