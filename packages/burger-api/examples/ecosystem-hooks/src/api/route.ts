export async function GET() {
    return Response.json({
        message: 'All ecosystem hooks are active',
        hooks: [
            'cors',
            'csrf',
            'server-timing',
            'ip-filter',
            'logger',
            'rate-limiter',
            'compression',
            'security-headers',
            'timeout',
            'body-size-limiter',
            'cache (no-cache)',
            'health-check',
        ],
    });
}
