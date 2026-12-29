/** Worlds for the generic functions of R: a call of one reaches each method of its name, whatever file declares it. */

const method = (name, line, calls = [], markers) => ({ name, line, endLine: line + 3, calls, ...(markers ? { markers } : {}) });
const klass = (name, line, methods) => ({ name, extends: null, implements: [], line, endLine: line + 40, methods });

const files = [
  { path: "R/generics.R", functions: [method("describe", 1, [], ["setGeneric"]), method("score", 5, [], ["export", "setGeneric"]), method("plain", 9, [], ["export"]), method("bare", 13), method("alone", 17, [], ["setGeneric"])] },
  { path: "R/club.R", classes: [klass("Club", 1, [method("describe", 2, ["describe", "score"]), method("plain", 6), method("describe", 8)]), klass("Player", 50, [method("describe", 51), method("score", 55), method("bare", 59)])] },
  {
    path: "R/report.R",
    functions: [
      method("report", 1, [{ name: "describe", line: 2 }, { name: "describe", line: 2 }, { name: "describe", line: 3 }, { name: "score", line: 2 }, { name: "plain", line: 4 }, { name: "bare", line: 5 }, { name: "alone", line: 6 }, { name: "club.describe", line: 7 }]),
      method("report", 1, [{ name: "describe", line: 2 }]), method("Cup.draw", 20, [{ name: "score", line: 21 }]),
    ],
    classes: [klass("Cup", 30, [method("draw", 31, [{ name: "score", line: 21 }, { name: "score", line: 33 }])])],
  },
  { path: "R/late.R", classes: [klass("Late", 1, [method("score", 2)])] },
];

const asked = (worlds) => ({ files: worlds, ask: [["dispatch", ["s4-generic.r"]]] });
export const worlds = [asked(files), asked(files.slice(1))];
