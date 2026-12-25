# BurgerAPI Ecosystem

Official extensions for BurgerAPI. Structure:

```
ecosystem/
├── hooks/      # Reusable request lifecycle hooks
├── plugins/    # Application extensions (auth, env, …)
└── skills/     # AI agent skills
```

| Folder | Role |
|--------|------|
| **hooks/** | Small factories for the request lifecycle (CORS, CSRF, IP filter, logger, rate-limit, compression, webhook signatures, server timing, …). Compose in `src/hooks.ts` or route `hooks.ts`. |
| **plugins/** | Larger integrations (JWT, session, API key, OIDC, idempotency, env validation, …). Register via `src/plugins.ts` + `burger.usePlugin()`. A plugin contributes hooks only; shared services go in `src/providers.ts`. |
| **skills/** | AI agent skills for BurgerAPI projects. |

**Hooks** control request execution. **Plugins** extend the application. They are separate concepts.

Some packages ship optional extra files next to the main file. For example
`rate-limiter` and `session` include `redis-store.ts` and `sqlite-store.ts`.
`burger-api add` copies every top-level file in the package folder; the main
file never imports the stores, so import `redis-store` or `sqlite-store` only
when you need that store.

---

## Recommended app structure

```
my-app/
├── burger.build.ts
├── src/
│   ├── index.ts
│   ├── plugins.ts
│   ├── providers.ts
│   ├── hooks.ts
│   ├── openapi.config.ts
│   ├── types.ts
│   └── api/
│       └── users/
│           ├── route.ts
│           ├── schema.ts
│           ├── hooks.ts
│           ├── openapi.ts
│           └── config.ts
├── ecosystem/
│   ├── hooks/
│   └── plugins/
└── .agents/skills/burger-api/
```

Route directories are self-contained (no group inheritance). Convention files: `route.ts`, `schema.ts`, `hooks.ts`, `openapi.ts`, `config.ts`.

---

## Install via CLI

```bash
burger-api add cors      # → ecosystem/hooks/cors/
burger-api add jwt-auth  # → ecosystem/plugins/jwt-auth/
burger-api list
burger-api skills install
```

---

## Hooks example

```ts
// src/hooks.ts
import { cors } from '../ecosystem/hooks/cors/cors';
import { logger } from '../ecosystem/hooks/logger/logger';

export const onRequest = [logger(), cors({ origin: '*' })];
```

Hook names: `onRequest`, `transform`, `beforeRoute`, `afterRoute`, `mapResponse`, `onError`.

---

## Plugins example (auth)

Authentication is implemented through official ecosystem **plugins** that integrate with BurgerAPI’s hook system (`transform` + `beforeRoute`) and route `config.ts`. The framework core is auth-agnostic.

```ts
// src/plugins.ts
import type { PluginRegistrar } from 'burger-api';
import { jwtAuth } from '../ecosystem/plugins/jwt-auth/jwt-auth';

export default (burger: PluginRegistrar) => {
    burger.usePlugin(jwtAuth({ secret: process.env.JWT_SECRET }));
};

// src/api/health/config.ts (a public route)
export default { auth: false };
```

---

## See also

- Individual packages under `hooks/*` and `plugins/*`
- Skills: `skills/burger-api/`
