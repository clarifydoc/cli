import { FILES } from "../../link-plugins/tests/answers.mjs";

const files = [
  { path: "jobs/season.jcl" },
  { path: "jobs/TRANSFER.JCL" },
  { path: "league/prod/proclib/score.prc" },
  { path: "league/test/proclib/SCORE.PRC" },
  { path: "league/test/proclib/score.jcl" },
  { path: "cup/proclib/draw.jcl" },
  { path: "cup/proclib/draw.prc" },
  { path: "cup/jobs/draw.prc" },
  { path: "kits/wash.jcl" },
  { path: "kits/old/wash.jcl" },
  { path: "season.prc" },
  { path: "größe/kits/paint.prc" },
  { path: "kits/paint.prc" },
  { path: "kits/two.part.prc" },
  { path: "kits/notes.txt", language: "jcl" },
];

const MEMBERS = ["SCORE", "score", "DRAW", "WASH", "SEASON", "TRANSFER", "PAINT", "TWO.PART", "NOTES", "SCORE.PRC", "NONE", "", " SCORE"];
/** Libraries by their whole names and by their last parts, in both orders, and near misses. */
const ORDERS = [
  ...["LEAGUE.PROD.PROCLIB", "LEAGUE.TEST.PROCLIB", "league.prod.proclib", "PROCLIB", "CUP.PROCLIB", "OTHER.PROCLIB", "PROD.PROCLIB", "X.LEAGUE.TEST.PROCLIB", "KITS", "OLD.KITS", "OLD", "GRÖSSE.KITS", "NONE", "JOBS", ".", ""],
  ...["LEAGUE.PROD.PROCLIB,LEAGUE.TEST.PROCLIB", "LEAGUE.TEST.PROCLIB,LEAGUE.PROD.PROCLIB", "OTHER.PROCLIB,LEAGUE.TEST.PROCLIB", " CUP.JOBS , CUP.PROCLIB ", "NONE,KITS", "X.KITS,X.OLD", "X.PROCLIB,Y.JOBS", ",", "KITS,"],
];

export const worlds = [
  { files, ask: [["resolveImport", FILES, [...MEMBERS, "A(B", "A)B", "(SCORE)", "KITS()", "KITS(WASH)X", "KITS((WASH))", "KITS(WASH)(WASH)"], [null, "SCORE"]]] },
  { files, ask: [["resolveImport", FILES, ORDERS.flatMap((order) => ["SCORE", "draw", "WASH", "PAINT", "SEASON"].map((member) => `${order}(${member})`)), [null]]] },
];
