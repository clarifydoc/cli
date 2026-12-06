import { describe, it, expect } from "vitest";
import { scanFiles } from "./scan-testkit.js";

/** `contract Striker is Kit, Boots` linearises right-most first: `Boots.wear` answers `wear()`. */
describe("Solidity base order", () => {
  it("links an inherited call to the right-most base that declares it", async () => {
    const scan = await scanFiles({
      "contracts/Squad.sol": [
        "pragma solidity ^0.8.0;",
        "contract Kit {\n  function wear() public virtual {}\n  function clean() public virtual {}\n}",
        "contract Boots {\n  function wear() public virtual {}\n}",
        "contract Striker is Kit, Boots {\n  function play() public {\n    wear();\n    clean();\n  }\n}",
      ].join("\n"),
    });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol === "Striker.play").map((l) => `${l.callName} -> ${l.targetSymbol}`).sort();
      expect(links).toEqual(["clean -> Kit.clean", "wear -> Boots.wear"]);
    } finally {
      await scan.done();
    }
  });
});
