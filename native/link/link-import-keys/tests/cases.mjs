import { IMPORT_SOURCES } from "../../link-plugins/tests/import-sources.mjs";

/** The registries whose rule is in this crate. */
const REGISTRIES = [
  ...["vpm", "opam", "zig", "racket", "quicklisp", "dub", "nimble", "haxelib", "cpan", "cran", "shards", "hackage", "luarocks", "psgallery", "julia", "raku", "conda"],
];

export const worlds = [{ files: [{ path: "main.zig" }], ask: [["importKey", REGISTRIES, IMPORT_SOURCES]] }];
