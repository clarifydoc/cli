/** A category (`@implementation Steward (Late)`) reaches what the superclass its class's header states declares. */
import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { analyzeEach } from "../../../core/scan-testkit.js";

describe("an Objective-C category in another folder", () => {
  it("inherits from the superclass of the class it adds to", async () => {
    const links = buildSymbolLinks(await analyzeEach({
      "include/Official.h": "@interface Official : NSObject\n- (void)report;\n@end\n",
      "include/Steward.h": "#import \"Official.h\"\n@interface Steward : Official\n- (void)open;\n@end\n",
      "src/Official.m": "#import \"../include/Official.h\"\n@implementation Official\n- (void)report {\n}\n@end\n",
      "late/Steward+Late.m": "#import \"../include/Steward.h\"\n@implementation Steward (Late)\n- (void)late {\n  [self report];\n}\n@end\n",
    }, { language: "objc" }));
    expect(links.filter((l) => l.sourceSymbol === "Steward.late").map((l) => `${l.targetFile}:${l.targetSymbol} [${l.strategy}]`))
      .toEqual(["src/Official.m:Official.report [inheritance]"]);
  });
});
