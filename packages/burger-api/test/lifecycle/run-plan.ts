import type { BurgerContext } from '../../src/context/context';
import { compileHookPlan } from '../../src/lifecycle/pipeline';
import type { HookPlan } from '../../src/lifecycle/types';
import type { RequestHandler } from '../../src/types/index';

/** Runs a hand-written hook plan the way a compiled route does. */
export async function runPlan(
    ctx: BurgerContext,
    plan: HookPlan,
    handlers: { GET: RequestHandler }
): Promise<Response> {
    return compileHookPlan(plan, handlers.GET)(ctx, ctx.method);
}
