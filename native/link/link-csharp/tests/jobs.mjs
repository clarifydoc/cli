/** Recurring jobs: what they are registered with, how their id is written, and ids that stand for two jobs or for none. */
let line = 0;
const call = (name, args, fields = {}) => ({ name, line: ++line, kind: "internal", args, ...fields });
const add = (...args) => call("RecurringJob.AddOrUpdate<IKitService>", args);
const trigger = (...args) => call("RecurringJob.TriggerJob", args);
const method = (name, calls = [], fields = {}) => ({ name, isExported: true, line: ++line, calls, ...fields });
const type = (name, fields = {}) => ({ name, kind: "class", ...fields });

const IDS = { WashKits: "wash-kits", MowPitch: "mow-pitch", Unknown: "unknown", constructor: "made" };
const registrations = [
  add('"wash"', "IKitService", "Wash"), add('@"mow"', "Pitch.PitchKeeper<T>", "Mow"), add("Jobs.WashKits", "KitService", "Wash"), add("League.Jobs.MowPitch", "PitchKeeper", "Mow"), add(" OwnId ", "", "Sweep"), add('""', "KitService", "Dry"),
  add('"two"', "KitService", "Wash"), add('"two"', "PitchKeeper", "Mow"), add('"two"', "KitService", "Wash"), add('"again"', "Part", "Run"), add('"again"', "Part", "Run"), add('"half"', "Part", "Run"), add('"half"', "KitService", "Wash"),
  add('"refused"', "IRefused", "Run"), add('"nobody"', "INobody", "Run"), add('"missing"', "Missing", "Run"), add('"no-method"', "KitService", "Fly"), add('"both"', "Both", "Run"), add('"above"', "IAbove", "Run"),
  add('"short"', "KitService"), add("1 + 1", "KitService", "Wash"), add('"a\\\\b"', "KitService", "Wash"), add("Missing.WashKits", "KitService", "Wash"), add("Jobs.Nothing", "KitService", "Dry"), add("Jobs.constructor", "KitService", "Dry"), add("Twins.Id", "KitService", "Wash"), add("Alike.Id", "KitService", "Dry"), add(".DotId", "KitService", "Wash"),
  call("AddOrUpdate", ['"wash"', "PitchKeeper", "Mow"]), call("League.RecurringJob.AddOrUpdate", ['"dotted"', "KitService", "Wash"]), call("_recurringJobManager.AddOrUpdate", ['"manager"', "KitService", "Wash"]), call("recurring.AddOrUpdate", ['"other"', "KitService", "Wash"]),
];
const ids = ['"wash"', '"mow"', "Jobs.WashKits", "Other.Jobs.MowPitch", '""', '"two"', '"again"', '"half"', '"refused"', '"nobody"', '"missing"', '"no-method"', '"both"', '"above"', '"short"', "1 + 1", '"a\\\\b"', "Missing.WashKits", "Jobs.Nothing", "Jobs.constructor", "Twins.Id", "Alike.Id", '"dotted"', '"manager"', '"other"', "OwnId", '"sweep"', '"dot"', "WashKits", "constructor", "Agreed", "Differs"];

const world = (files) => ({ files: files.map((file) => ({ language: "csharp", ...file })), ask: [["dispatch", ["hangfire-trigger.csharp"]]] });

export const JOBS = [
  world([
    { path: "Jobs.cs", classes: [type("Jobs", { fieldValues: IDS }), type("Twins", { fieldValues: { Id: "one" } }), type("Alike", { fieldValues: { Id: "same", Differs: "x", Agreed: "wash" } })] },
    { path: "MoreJobs.cs", classes: [type("Twins", { fieldValues: { Id: "other" } }), type("Alike", { fieldValues: { Id: "same", Differs: "y", Agreed: "wash" } }), type("Alike")] },
    { path: "Startup.cs", functions: [method("<setup>", [add("Agreed", "PitchKeeper", "Fly")])], classes: [type("Startup", { fieldValues: { OwnId: "sweep", DotId: "dot" }, methods: [method("Configure", registrations), method("Sweep"), method("Sweep", [trigger("OwnId"), trigger(".DotId"), trigger("WashKits")])] })] },
    { path: "Kits.cs", classes: [type("IKitService", { kind: "interface", methods: [method("Wash")] }), type("KitService", { implements: ["IDisposable", "League.IKitService<Kit>"], methods: [method("Wash", [trigger('"wash"'), trigger('"two"')]), method("Dry")] })] },
    { path: "Pitch.cs", classes: [type("PitchKeeper", { methods: [method("Mow"), method("Mow", [trigger('"mow"')])] }), type("Part", { methods: [method("Run")] }), type("Part", { methods: [method("Run")] })] },
    { path: "Refused.cs", classes: [type("IRefused", { kind: "interface" }), type("OneRefused", { implements: ["IRefused"], methods: [method("Run")] }), type("TwoRefused", { extends: "IRefused", methods: [method("Run")] }), type("INobody", { kind: "interface" })] },
    { path: "Both.cs", classes: [type("Both", { kind: "interface", extends: "Both", methods: [method("Run")] }), type("Both", { implements: ["Both"], methods: [method("Run")] }), type("BothLeague", { implements: ["Both"], methods: [method("Run")] }), type("IAbove", { kind: "interface" }), type("Above", { extends: "IAbove", methods: [method("Run")] })] },
    { path: "Controller.cs", functions: ids.map((id, at) => method(`top${at}`, [trigger(id)])), classes: [type("Controller", { methods: [
      ...ids.map((id, at) => method(`run${at}`, [call("_recurringJobs.Trigger", [id])])), method("twice", [trigger('"wash"'), trigger('"wash"'), call("RecurringJob.TriggerJob", ['"mow"'], { line: 0 })]),
      method("decoy", [trigger(), call("RecurringJob.TriggerJob", undefined), call("TriggerJob", ['"wash"']), call("RecurringJob.TriggerJobs", ['"wash"']), call("Recurring.Trigger", ['"wash"']), call("RecurringJob.RemoveIfExists", ['"wash"'])]),
    ] })] },
  ]),
  // Nothing registers what is triggered.
  world([{ path: "Alone.cs", classes: [type("Alone", { methods: [method("Run", [trigger('"wash"')])] })] }]),
  world([{ path: "Idle.cs", classes: [type("Idle", { methods: [method("Run", [add('"wash"', "Idle", "Run")])] })] }]),
];
