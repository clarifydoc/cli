import { IMPORT_SOURCES } from "../../link-plugins/tests/import-sources.mjs";
import { FORMS, SHARED_TYPES, STEPS } from "../../link-plugins/tests/written-types.mjs";

export const worlds = [{ files: [{ path: "Kits.cs" }], ask: [["valueTakes", ["csharp"], STEPS, FORMS], ["collectionElementOf", ["csharp"], SHARED_TYPES, [null]], ["importKey", ["nuget"], IMPORT_SOURCES]] }];
