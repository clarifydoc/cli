/** Worlds for the dispatch resolver of stored routines. */

import { klass as classOf } from "../../link-plugins/tests/worlds.mjs";

const method = (name, line, calls = [], endLine = line + 3) => ({ name, line, endLine, calls });
const klass = (name, line, markers, ...methods) => classOf(name, line, methods, markers && { markers });
const routine = (target, line, rest = {}) => ({ kind: "database", name: "call", target, calls: [], line, routine: true, ...rest });
const program = (path, functions, targets, rest = {}) => ({ path, functions, facts: { dataSources: targets.map((target, at) => (typeof target === "string" ? routine(target, at + 1) : target)) }, ...rest });
/** A function for each target, so that no two links have the same ends. */
const calls = (path, targets, rest) => program(path, targets.map((_, at) => method(`call_${at}`, at + 1, [], at + 1)), targets, rest);

const BODY = ["package-body"];
const scripts = [
  {
    path: "db/procs.sql",
    functions: [
      method("dbo.usp_SignPlayer", 1), method("usp_SellPlayer", 6, ["Fee_Pkg.Bill_Club", "league.FEE_PKG.\"bill_club\"", "fee_pkg.missing", "bill_club", "other_pkg.start", "shared_pkg.run", "dbo.usp_SignPlayer"]), method("dbo.usp_Twice", 11), method("cup.usp_Twice", 16), method("usp_Again", 21), method("usp_Again", 26),
      method("league.dbo.usp_Deep", 31), method("<setup>", 36, ["fee_pkg.bill_club"]), method("ölwechsel", 41), method("bill_club", 46),
    ],
    classes: [
      klass("FEE_PKG", 60, BODY, method("Bill_Club", 61, ["fee_pkg.bill_club", "fee_pkg.refund"]), method("refund", 66)), klass("Fee_Pkg", 110, ["package-spec"], method("Bill_Club", 111, ["FEE_PKG.refund"])), klass("spec", 160, undefined, method("start", 161)), klass("other_pkg", 210, ["final", ...BODY], method("start", 211)),
      klass("shared_pkg", 260, BODY, method("run", 261)),
    ],
  },
  { path: "shop/procs.sql", project: "shop", functions: [method("dbo.usp_SignPlayer", 1), method("shop_only", 6)], classes: [klass("shared_pkg", 60, BODY, method("run", 61))] },
  { path: "db/more.sql", functions: [method("usp_Spread", 1), method("usp_Kit", 6)] }, { path: "db/again.sql", functions: [method("usp_Spread", 1), method("dbo.usp_Kit", 6)] },
];
const TARGETS = [
  "dbo.usp_SignPlayer", "[dbo].[usp_SignPlayer]", "DBO.USP_SIGNPLAYER", "usp_SignPlayer", "cup.usp_SignPlayer", "league.dbo.usp_SignPlayer", "usp_SellPlayer", "dbo.usp_SellPlayer", "usp_Twice", "cup.usp_Twice", "usp_Again", "league.dbo.usp_Deep", "dbo.usp_Deep", "usp_Deep", "`usp_SellPlayer`(?, ?)", "usp_SellPlayer (1)", "usp_SellPlayer\n (1)",
  "usp_SellPlayer(1)\n(2)", "ÖLWECHSEL", "fee_pkg.bill_club", "app.fee_pkg.refund", "bill_club", "refund", "spec.start", "start", "other_pkg.start", "shop_only", "usp_Spread", "usp_Kit", "dbo.usp_Kit", "missing", "", "(1)", "shared_pkg.run",
];

const cs = [
  calls("Api/PlayersController.cs", TARGETS), calls("shop/api.py", ["dbo.usp_SignPlayer", "usp_SignPlayer", "usp_SellPlayer", "shop_only", "shared_pkg.run"], { project: "shop" }), calls("cup/api.py", ["dbo.usp_SignPlayer", "usp_SellPlayer"], { project: "cup" }),
  {
    ...program("Api/Clubs.cs", [method("outer", 1, [], 50), method("inner", 10, [], 20), method("same", 10, [], 20), method("<setup>", 30, [], 31), method("<setup>", 5, [], 80)], [
      routine("usp_SellPlayer", 15), routine("dbo.usp_SignPlayer", 15), routine("usp_SellPlayer", 16), routine("usp_SellPlayer", 30), routine("usp_SellPlayer", 62), routine("usp_SellPlayer", 90), routine("dbo.usp_SignPlayer", 40, { routine: undefined }), routine(null, 40), routine("usp_Deep", 1), routine("usp_Deep", 20), routine("usp_Deep", 50),
    ]),
    classes: [klass("Clubs", 60, undefined, method("sell", 61))],
  },
  program("Api/Bare.cs", [method("far", 10)], [routine("usp_SellPlayer", 1), routine("usp_SellPlayer", 14)]),
  program("db/jobs.sql", [method("usp_Job", 1, ["fee_pkg.bill_club", "FEE_PKG.BILL_CLUB"]), method("usp_Second", 6, ["fee_pkg.bill_club"])], [routine("fee_pkg.bill_club", 2), routine("usp_Job", 3), routine("db.usp_Job", 4)]),
];
const ask = [["dispatch", ["sql-routine.sql"]]];
export const worlds = [{ files: [...scripts, ...cs], ask }, { files: cs.slice(0, 5), ask }, { files: [...scripts.slice(2), ...cs], ask }, { files: [{ path: "db/spec.sql", functions: [method("<setup>", 1)], classes: [klass("fee_pkg", 10, undefined, method("bill_club", 11))] }, calls("Api/A.cs", ["fee_pkg.bill_club", "bill_club"])], ask }];
