import type {
    OpenAPIObject,
    DocsProvider,
    DocsProviderOptions,
} from '../types/openapi-config.js';

/** Escapes text for safe interpolation into HTML content and attributes. */
function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function pageTitle(spec: OpenAPIObject): string {
    const title = spec.info?.title;
    return escapeHtml(typeof title === 'string' && title ? title : 'API Documentation');
}

/** A JS string literal safe to embed inside an inline <script>. */
function jsString(value: string): string {
    return JSON.stringify(value).replace(/</g, '\\u003c');
}

/** The shared HTML shell of a docs page. */
function docsPage(spec: OpenAPIObject, head: string, body: string): string {
    return `<!DOCTYPE html>
<html lang="en">
 <head>
 <meta charset="UTF-8">
 <title>${pageTitle(spec)}</title>
${head}
 </head>
 <body>
${body}
 </body>
</html>`;
}

/**
 * Scalar API Reference docs UI, loaded from a CDN.
 */
export function scalarDocs(): DocsProvider {
    return (spec: OpenAPIObject, { specUrl }: DocsProviderOptions) =>
        docsPage(
            spec,
            ` <meta name="viewport" content="width=device-width, initial-scale=1.0">`,
            ` <script id="api-reference" data-url="${escapeHtml(specUrl)}"></script>
 <script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference"></script>`
        );
}

/**
 * Swagger UI (default docs UI), loaded from a CDN.
 */
export function swaggerDocs(): DocsProvider {
    return (spec: OpenAPIObject, { specUrl }: DocsProviderOptions) =>
        docsPage(
            spec,
            ` <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist/swagger-ui.css" />
 <style>
 body { margin: 0; padding: 0; }
 </style>`,
            ` <div id="swagger-ui"></div>
 <script src="https://unpkg.com/swagger-ui-dist/swagger-ui-bundle.js"></script>
 <script>
 window.onload = function() {
 SwaggerUIBundle({
 url: ${jsString(specUrl)},
 dom_id: '#swagger-ui',
 presets: [
 SwaggerUIBundle.presets.apis,
 SwaggerUIBundle.SwaggerUIStandalonePreset
 ],
 layout: "BaseLayout",
 docExpansion: "none",
 filter: true,
 });
 };
 </script>`
        );
}

/**
 * ReDoc docs UI, loaded from a CDN.
 */
export function redocDocs(): DocsProvider {
    return (spec: OpenAPIObject, { specUrl }: DocsProviderOptions) =>
        docsPage(
            spec,
            ` <meta name="viewport" content="width=device-width, initial-scale=1.0">`,
            ` <div id="redoc"></div>
 <script src="https://cdn.jsdelivr.net/npm/redoc/bundles/redoc.standalone.js"></script>
 <script>
 Redoc.init(${jsString(specUrl)}, {}, document.getElementById('redoc'));
 </script>`
        );
}
