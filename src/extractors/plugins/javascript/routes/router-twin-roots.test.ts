import { describe, it, expect } from "vitest";
import { scanFiles } from "../../../../core/scan-testkit.js";

/**
 * Two Hono register functions handed the application state one full path (E-634): neither is placed by a call
 * (the app is built through a chain), both stay at the root and both stay linkable.
 */
const FILES: Record<string, string> = {
  "package.json": JSON.stringify({ name: "league-api", dependencies: { hono: "4.0.0" } }),
  "src/clubs.ts": `import type { Hono } from 'hono';
export function registerClubRoutes(app: Hono): Hono {
  return app.post('/api/v1/club/transfer', (c) => c.json({ ok: true }));
}
`,
  "src/players.ts": `import type { Hono } from 'hono';
export function registerPlayerRoutes(app: Hono): Hono {
  return app.post('/api/v1/club/transfer', (c) => c.json({ ok: false }));
}
`,
  "src/app.ts": `import { Hono } from 'hono';
import { registerClubRoutes } from './clubs';
import { registerPlayerRoutes } from './players';
export const createApp = () => registerPlayerRoutes(registerClubRoutes(new Hono().use('*', (c, next) => next())));
`,
  "src/league.test.ts": `import { test } from 'vitest';
test('transfer', async () => {
  await fetch('http://localhost/api/v1/club/transfer', { method: 'POST' });
});
`,
};

describe("router functions handed the application: twin rows at the root (E-634)", () => {
  it("keeps both rows at the full path, apart by registrar, and links a test call, AMBIGUOUS", async () => {
    const scan = await scanFiles(FILES);
    try {
      const rows = Object.values(scan.summary.routeMap ?? {}).flat().filter((r) => r.path === "/api/v1/club/transfer");
      expect(rows.map((r) => [r.registrar, r.prefixUnresolved]).sort()).toEqual([
        ["registerClubRoutes", undefined],
        ["registerPlayerRoutes", undefined],
      ]);
      const links = (scan.summary.apiRouteLinks ?? []).filter((l) => l.source === "src/league.test.ts");
      // Two registrar twins tie: one AMBIGUOUS link per twin, the first named first (E-648).
      expect(links.map((l) => [l.target, l.confidence, l.variant])).toEqual([
        ["src/clubs.ts", "AMBIGUOUS", true],
        ["src/players.ts", "AMBIGUOUS", true],
      ]);
    } finally {
      await scan.done();
    }
  });
});
