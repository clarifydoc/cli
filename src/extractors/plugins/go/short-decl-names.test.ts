import { describe, it, expect } from "vitest";
import { shortDeclNames } from "./syntax.js";

/** The names a short declaration binds, read back from each `:=` so a long name list costs one pass. */
describe("shortDeclNames", () => {
  // The leftmost-match regex the scan replaces: every case must read the same names.
  const reference = (code: string): string[] => {
    const re = /(?<![\w.])([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:=/g;
    const out: string[] = [];
    for (let m = re.exec(code); m; m = re.exec(code)) for (const n of m[1]!.split(",")) out.push(n.trim());
    return out;
  };

  it.each([
    "\tclub := NewClub()",
    "\tif club, err := league.Find(id); err != nil {",
    "\tfor _, tt := range tests {",
    "\tcoach.name, captain := pick()",
    "\tf(), keeper := g()",
    "\t1a, striker := h()",
    "\ta := b, c := d",
    "a:=b,c:=d",
    "\tmatches[0] := x",
    "\ta, := x",
    "\treferee  ,  linesman\t:=  pair()",
    "\tgo func() { car := garage.Next(); _ = car }()",
    "\tno declaration here",
  ])("reads %j like the regex", (code) => {
    expect(shortDeclNames(code)).toEqual(reference(code));
  });

  it("reads a line of many thousand names in linear time", () => {
    const names = Array.from({ length: 50_000 }, (_, i) => `player${i}`);
    const code = `\tsquad := []Club{${names.join(", ")}}`;
    const started = performance.now();
    expect(shortDeclNames(code)).toEqual(["squad"]);
    expect(shortDeclNames(`${names.join(", ")} := line()`)).toHaveLength(50_000);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
