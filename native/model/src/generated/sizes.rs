// Written by scripts/generate-model.mjs from the TypeScript types. Change those, and run it again.

use crate::*;

const _: () = assert!(size_of::<CallInfo>() <= 40);
const _: () = assert!(size_of::<FunctionInfo>() <= 92);
const _: () = assert!(size_of::<FunctionInfoLocalTypes>() <= 32);
const _: () = assert!(size_of::<SymbolLink>() <= 60);
const _: () = assert!(size_of::<TypeReference>() <= 28);
const _: () = assert!(size_of::<ValueCell>() <= 12);
const _: () = assert!(size_of::<ValueFlowFact>() <= 8);
const _: () = assert!(size_of::<ValueFlowFactArg>() <= 24);
