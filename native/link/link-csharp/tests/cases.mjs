import { IMPORT_SOURCES } from "../../link-plugins/tests/import-sources.mjs";
import { SHARED_TYPES } from "../../link-plugins/tests/written-types.mjs";

export const worlds = [{ files: [{ path: "Kits.cs" }], ask: [["collectionElementOf", ["csharp"], SHARED_TYPES, [null]], ["importKey", ["nuget"], IMPORT_SOURCES]] }];
