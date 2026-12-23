import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/**
 * Real-repo FP: two test callbacks each declare `class WithNote extends Club`, and `Club.like` in production code
 * became the request of `WithNote`, twice, instead of its own.
 */
const FILES: Record<string, string> = {
  "package.json": JSON.stringify({ name: "league-ui", dependencies: { axios: "1.0.0", express: "4.18.0" } }),
  "src/server.js": `const express = require("express");
const app = express();
app.post("/clubs/:id/like", (req, res) => res.json({}));
app.get("/clubs/:id", (req, res) => res.json({}));
app.get("/players/:id", (req, res) => res.json({}));
app.post("/referees/:id/warn", (req, res) => res.json({}));
app.post("/linesmen/:id/warn", (req, res) => res.json({}));
app.get("/garages", (req, res) => res.json({}));
app.get("/bays", (req, res) => res.json({}));
app.get("/stands/:id/fans", (req, res) => res.json({}));
app.get("/fakes/:id/fans", (req, res) => res.json({}));
app.get("/away/:id", (req, res) => res.json({}));
app.get("/home/:id", (req, res) => res.json({}));
app.get("/scarves/:id", (req, res) => res.json({}));
app.get("/blocks/:id/fans", (req, res) => res.json({}));
app.get("/api", (req, res) => res.json({}));
app.get("/api/lanes", (req, res) => res.json({}));
app.listen(3000);
`,
  "src/rest.js": `import axios from "axios";

export class Rest {
  find(id) {
    return axios.get(this.path(id));
  }
  path(id) {
    if (!id) {
      id = this.getId();
    }
    return this.constructor.resource() + "/" + id;
  }
  static resource() {
    return "";
  }
}
`,
  "src/club.js": `import axios from "axios";
import { Rest } from "./rest";

export class Club extends Rest {
  like() {
    return axios.post(this.path() + "/like");
  }
  static resource() {
    return "/clubs";
  }
}
`,
  "src/player.js": `import { Rest } from "./rest";

export class Player extends Rest {
  static resource() {
    return "/players";
  }
}
`,
  "src/referee.js": `import axios from "axios";
import { Rest } from "./rest";

export class Referee extends Rest {
  warn() {
    return axios.post(this.path() + "/warn");
  }
  static resource() {
    return "/referees";
  }
}
export class Linesman extends Referee {
  static resource() {
    return "/linesmen";
  }
}
export class CupReferee extends Referee {}
`,
  "src/car-api.js": `import axios from "axios";

export class CarApi {
  constructor(resource) {
    this.resource = resource;
  }
  list() {
    return axios.get(\`/\${this.resource}\`);
  }
}
export function garageApi() {
  class PlaceApi extends CarApi {
    constructor() {
      super("garages");
    }
  }
  return new PlaceApi();
}
export function bayApi() {
  class PlaceApi extends CarApi {
    constructor() {
      super("bays");
    }
  }
  return new PlaceApi();
}
`,
  "src/stand.js": `import axios from "axios";

export class StandApi {
  base = "/stands";
  note = "";
  fans() {
    return axios.get(\`\${this.base}/\${this.standId}/fans\`);
  }
}
`,
  "src/shift.js": `import axios from "axios";

export class ShiftApi {
  name = "";
  list() {
    return axios.get(\`/shifts/\${this.name}\`);
  }
}
export class DayShiftApi extends ShiftApi {
  name = "day";
}
export class NightShiftApi extends ShiftApi {
  name = "night";
}
`,
  "src/kit.js": `import axios from "axios";

export class KitApi {
  get url() {
    return "/kits";
  }
  kit(id) {
    return axios.get(\`\${this.url}/\${id}\`);
  }
}
export class AwayApi extends KitApi {
  get url() {
    return "/away";
  }
}
`,
  "src/bundle.js": `import axios from "axios";

export function makeApis() {
  class SeatApi {
    url = "/seats";
    all() {
      return axios.get(this.url);
    }
  }
  class HomeSeatApi extends SeatApi {}
  class BoxSeatApi extends SeatApi {
    url = "/boxes";
  }
  return [new HomeSeatApi(), new BoxSeatApi()];
}
`,
  "src/gate.js": `import axios from "axios";

export class GateApi {
  base = "/gates";
  constructor(side) {
    this.side = side;
  }
  count() {
    return axios.get(\`\${this.base}/count\`);
  }
}
export const north = new GateApi("north");
`,
  "src/ticket.ts": `import axios from "axios";

export abstract class TicketApi {
  base = "/tickets";
  $list() {
    return axios.get(\`\${this.base}/all\`);
  }
}
export class SeasonTicketApi extends TicketApi {
  base = "/season-tickets";
  $list() {
    return super.$list();
  }
}
export class DayTicketApi extends TicketApi {}
`,
  "src/scarf.ts": `import axios from "axios";

export abstract class ScarfApi {
  get url() {
    return "/scarves";
  }
  scarf(id: string) {
    return axios.get(\`\${this.url}/\${id}\`);
  }
}
export class HomeScarfApi extends ScarfApi {}
`,
  "src/block.js": `import axios from "axios";

export class BlockApi {
  open(id) {
    this.blockId = id;
  }
  fans() {
    return axios.get(\`/blocks/\${this.blockId}/fans\`);
  }
}
export class NorthBlockApi extends BlockApi {}
`,
  "src/lane.js": `import axios from "axios";

export class LaneApi {
  resource = "";
  url = \`/api/\${this.resource}\`;
  list() {
    return axios.get(this.url);
  }
}
export function laneApi() {
  class PitLaneApi extends LaneApi {
    resource = "lanes";
  }
  return new PitLaneApi();
}
`,
  "src/pit.js": `import axios from "axios";

export class PitApi {
  resource = "";
  all() {
    return axios.get(\`/pits/\${this.resource}/all\`);
  }
}
export class CachedPitApi extends PitApi {}
export class FuelPitApi extends CachedPitApi {
  resource = "fuel";
}
export class TyrePitApi extends CachedPitApi {
  resource = "tyres";
}
`,
  "test/club.test.js": `import { Club } from "../src/club";
import { StandApi } from "../src/stand";
import { KitApi } from "../src/kit";
import { ScarfApi } from "../src/scarf";
import { BlockApi } from "../src/block";

describe("club", () => {
  it("seeds a note", () => {
    class WithNote extends Club {
      writeOnly() {
        return { Note: "" };
      }
    }
    expect(new WithNote({ ID: 1 }).Note).toBe("");
  });
  it("keeps a note", () => {
    class WithNote extends Club {
      writeOnly() {
        return { Note: "" };
      }
    }
    expect(new WithNote({ ID: 1, Note: "x" }).Note).toBe("x");
  });
  it("asks a fake stand", () => {
    class FakeStand extends StandApi {
      base = "/fakes";
      note = "fake";
    }
    new FakeStand().fans();
  });
  it("asks a home kit", () => {
    class AwayApi extends KitApi {
      get url() {
        return "/home";
      }
    }
    new AwayApi().kit(1);
  });
  it("asks an away scarf", () => {
    class AwayScarfApi extends ScarfApi {
      get url() {
        return "/away";
      }
    }
    new AwayScarfApi().scarf(1);
  });
  it("asks a fixed block", () => {
    class FixedBlock extends BlockApi {
      blockId = "7";
    }
    new FixedBlock().fans();
  });
});
`,
};

describe("a base class's requests and the subclasses a function declares", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "held-subclass-"));
    for (const [rel, text] of Object.entries(FILES)) {
      const file = join(dir, "app", rel);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 180_000);
  afterAll(() => rm(dir, { recursive: true, force: true }));

  const rows = (file: string): string[] => summary.apiCalls.filter((c) => c.filePath === `src/${file}`)
    .map((c) => `${c.name.toUpperCase()} ${c.target} ${c.viaSubclass ?? "-"}`).sort();
  const routes = (file: string): string[] => (summary.apiRouteLinks ?? []).filter((l) => l.source === `src/${file}`)
    .map((l) => `${l.routePath} ${l.viaSubclasses?.join(",") ?? "-"}`).sort();

  it("keeps the class's own request where a test callback's subclass states nothing the URL reads", () => {
    expect(rows("club.js")).toEqual(["POST /clubs/{}/like -"]);
    expect(routes("club.js")).toEqual(["/clubs/:id/like -"]);
  });

  it("expands the base's request to the top-level subclasses alone", () => {
    expect(rows("rest.js")).toEqual(["GET /clubs/{} Club", "GET /linesmen/{} Linesman", "GET /players/{} Player", "GET /referees/{} CupReferee", "GET /referees/{} Referee"]);
  });

  it("lists a request a top-level subclass inherits under that subclass", () => {
    expect(rows("referee.js")).toEqual(["POST /linesmen/{}/warn Linesman", "POST /referees/{}/warn CupReferee"]);
    expect(routes("referee.js")).toEqual(["/linesmen/:id/warn Linesman", "/referees/:id/warn CupReferee"]);
  });

  it("keeps the request a top-level subclass inherits unchanged beside a test callback's class that restates the URL", () => {
    expect(routes("scarf.ts")).toEqual(["/away/:id AwayScarfApi", "/scarves/:id -"]);
    expect(rows("block.js").filter((r) => r.endsWith(" -"))).toHaveLength(1);
    expect(routes("block.js")).toContain("/blocks/:id/fans -");
  });

  it("makes no request of a base whose empty field a factory's class fills", () => {
    expect(rows("lane.js")).toEqual(["GET /api/lanes PitLaneApi"]);
    expect(routes("lane.js")).toEqual(["/api/lanes PitLaneApi"]);
  });

  it("makes no request of a placeholder a middle class hands on to its subclasses", () => {
    expect(rows("pit.js").filter((r) => r.endsWith(" -"))).toEqual([]);
    expect(summary.apiRouteLinkStats?.misses?.filter((m) => m.file === "src/pit.js") ?? []).toEqual([]);
  });

  it("gives a base that leaves its URL to a factory's classes each one's request, and none of its own", () => {
    expect(rows("car-api.js")).toEqual(["GET /bays PlaceApi", "GET /garages PlaceApi"]);
  });

  it("adds the request of a function's subclass that restates the URL, the class's own runtime field left open", () => {
    expect(routes("stand.js")).toEqual(["/fakes/:id/fans FakeStand", "/stands/:id/fans -"]);
  });

  it("makes no request of a placeholder every subclass restates", () => {
    expect(rows("shift.js")).toEqual(["GET /shifts/day DayShiftApi", "GET /shifts/night NightShiftApi"]);
  });

  it("gives a class whose instances have requests of their own none beside them", () => {
    expect(rows("gate.js")).toEqual(["GET /gates/count north"]);
  });

  it("gives an abstract class none, and its subclasses theirs, an override's through super too", () => {
    expect(rows("ticket.ts")).toEqual(["GET /season-tickets/all SeasonTicketApi", "GET /tickets/all DayTicketApi"]);
  });

  it("reads each of two namesakes' own getter", () => {
    expect(routes("kit.js")).toEqual(["/away/:id AwayApi", "/home/:id AwayApi"]);
  });

  it("expands to every subclass declared in the function that declares the base", () => {
    expect(rows("bundle.js")).toEqual(["GET /boxes BoxSeatApi", "GET /seats HomeSeatApi"]);
  });
});
