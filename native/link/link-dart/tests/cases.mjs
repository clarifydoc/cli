import { dispatchWorlds } from "./dispatch.mjs";
import { FILES } from "../../link-plugins/tests/answers.mjs";
import { SHARED_TYPES } from "../../link-plugins/tests/written-types.mjs";

const files = [
  { path: "main.dart" },
  { path: "lib/club.dart" },
  { path: "apps/league/lib/main.dart" },
  { path: "apps/league/lib/models/club.dart" },
  { path: "apps/league/lib/models/two\nlines.dart" },
  { path: "apps/league/test/club_test.dart" },
  { path: "packages/kit/lib/pad.dart" },
  { path: "packages/kit_old/lib/pad.dart" },
  { path: "packages/kit_old/lib/glove.dart" },
  { path: "packages/küche/lib/pan.dart" },
];

/** Libraries of the SDK, of packages, beside the file and above it; near misses of each. */
const SOURCES = [
  ...["dart:async", "dart:", "Dart:async", "dart", "dart/async"],
  ...["package:league/models/club.dart", "package:league/main.dart", "package:league//main.dart", "package:league/./main.dart", "package:league/", "package:league", "package:", "package:/main.dart"],
  ...["package:kit/pad.dart", "package:kit/glove.dart", "package:cup/pad.dart", "package:root/club.dart", "package:dio/dio.dart", "package:League/main.dart", "Package:league/main.dart"],
  ...["package:küche/pan.dart", "package:kit-old/pad.dart", "package:web/pad.dart", "package:league/models/two\nlines.dart", "package:league/none\u2028.dart", "package:league/none.dart"],
  ...["club.dart", "./club.dart", "models/club.dart", "../models/club.dart", "../lib/models/club.dart", "../../../lib/club.dart", "../../../../lib/club.dart", "../../../../../../club.dart", "none.dart"],
  ...["lib/club.dart", "lib//club.dart", "lib/./club.dart", "lib/../main.dart", "", ".", "..", "/", "/lib/club.dart", "two\nlines.dart", "models/two\nlines.dart"],
  ...["https://club.example/club.dart", "asset:league/club.dart", "a+b.c-1:club.dart", "1a:club.dart", ":club.dart", "a b:club.dart", "ä:club.dart", "a_b:club.dart", "models:club.dart", "lib/a:b.dart"],
];

export const worlds = [
  {
    files,
    packages: [
      ["npm", "web", "packages/kit"],
      ["pub", "league", "apps/league"],
      ["pub", "root", ""],
      ["pub", "küche", "packages/küche"],
      // two packages of a name: the first in the list, declared or required
      ["pub", "kit", "packages/kit"],
      ["pub", "kit", "packages/kit_old"],
      ["pub", "cup", "packages/kit_old", true],
      ["pub", "cup", "packages/kit"],
    ],
    ask: [["importedFile", FILES, SOURCES]],
  },
  { files, ask: [["importedFile", ["apps/league/lib/main.dart"], SOURCES]] },
  { files: [{ path: "main.dart" }], ask: [["importKey", ["pub"], SOURCES]] },
  { files: [{ path: "kits.dart" }], ask: [["collectionElementOf", ["dart"], SHARED_TYPES, [null]]] },
  ...dispatchWorlds,
];
