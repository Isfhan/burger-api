/**
 * Applies collected response mappers in onion order: the last registered
 * runs first, so the first hook's mapper wraps outermost.
 */
export async function applyMappers(
    response: Response,
    mappers: ((res: Response) => Response | Promise<Response>)[]
): Promise<Response> {
    let res = response;
    for (let i = mappers.length - 1; i >= 0; i--) {
        res = await mappers[i]!(res);
    }
    return res;
}
