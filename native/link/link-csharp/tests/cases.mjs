import { FILES } from "../../link-plugins/tests/answers.mjs";
import { IMPORT_SOURCES } from "../../link-plugins/tests/import-sources.mjs";
import { SERVICE_CLASSES } from "../../link-plugins/tests/service-classes.mjs";
import { FORMS, SHARED_TYPES, STEPS, TUPLES, VALUES } from "../../link-plugins/tests/written-types.mjs";

export const worlds = [
  { files: [{ path: "Kits.cs" }], ask: [["valueTakes", ["csharp"], STEPS, FORMS], ["collectionElementOf", ["csharp"], SHARED_TYPES, [null]], ["valueOf", ["csharp"], VALUES, STEPS, FORMS], ["tupleElementsOf", ["csharp"], TUPLES], ["importKey", ["nuget"], IMPORT_SOURCES]] },
  { files: [{ path: "Keepers.cs", classes: SERVICE_CLASSES }], ask: [["grpcServiceOf", FILES]] },
];
