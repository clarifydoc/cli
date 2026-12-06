import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * A construction whose arguments the reader does not state (a Groovy spec's `new Club(handler)`) fits every
 * constructor of the class alike: its link names the class, not the first constructor declared. A Java caller that
 * states its arguments still reaches the constructor they fit.
 */
const FILES: Record<string, string> = {
  "build.gradle": `apply plugin: 'java'\n`,
  "src/main/java/com/example/league/Club.java": `package com.example.league;

public class Club {
    public Club() {
        this(null, null);
    }

    public Club(Config config) {
        this(config, null);
    }

    Club(Handler handler) {
        this(null, handler);
    }

    Club(Config config, Handler handler) {
    }
}
`,
  "src/main/java/com/example/league/Config.java": `package com.example.league;

public class Config {
}
`,
  "src/main/java/com/example/league/Handler.java": `package com.example.league;

public class Handler {
}
`,
  "src/main/java/com/example/league/Scout.java": `package com.example.league;

public class Scout {
    public Club sign(Handler handler) {
        return new Club(handler);
    }
}
`,
  "src/test/groovy/com/example/league/ClubSpec.groovy": `package com.example.league

import spock.lang.Specification

class ClubSpec extends Specification {
    Club club

    def setup() {
        club = new Club(handler)
    }

    def "starts"() {
        expect:
        club != null
    }
}
`,
};

describe("constructions whose arguments are not stated", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  });
  afterAll(async () => {
    await scan.done();
  });

  const into = (caller: string): string[] =>
    scan.summary.symbolLinks!.filter((x) => x.sourceSymbol === caller && /Club$/.test(x.callName)).map((x) => `${x.targetFile.split("/").pop()}:${x.targetSymbol.replace(/\(.*$/, "")}:${x.targetLine}`);

  it("a Groovy construction links the class, not the first constructor", () => {
    expect(into("ClubSpec.setup")).toEqual(["Club.java:Club:3"]);
  });

  it("a Java construction stating its argument still reaches the constructor it fits", () => {
    expect(into("Scout.sign").length).toBe(1);
    expect(into("Scout.sign")[0]).not.toBe("Club.java:Club:3");
  });
});
