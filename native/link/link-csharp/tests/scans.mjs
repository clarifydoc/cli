/** Libraries that go through an assembly: what they are told to go through, from where, and classes that are handlers or only look so. */
let line = 100;
const method = (name) => ({ name, isExported: true, line: ++line, endLine: line });
const handler = (name, extends_, fields = {}) => ({ name, kind: "class", extends: extends_, methods: ["Handle", "HandleAsync", "Consume", "Handler"].map(method), ...fields });
const HANDLERS = [
  handler("ClubHandler", "IRequestHandler<GetClub>"), handler("GoalHandler", "HandlerBase", { implements: ["IDisposable", "MediatR.INotificationHandler <Goal>"] }), handler("StreamHandler", "IStreamRequestHandler<Clubs>"),
  handler("GoalConsumer", null, { implements: ["IConsumer<Goal>"] }), handler("GoalMessages", null, { implements: ["IHandleMessages<Goal>"] }), handler("Bare", "IRequestHandler"), handler("Near", "MyIConsumer<Goal>"), handler("Plain", null),
  handler("IGoalHandler", "IRequestHandler<Goal>", { kind: "interface" }), handler("HandlerBase", "IRequestHandler<T>", { abstract: true }), handler("Idle", "IConsumer<Goal>", { methods: [] }), handler("Twice", "IConsumer<Goal>", { methods: [method("Consume"), method("Consume"), { ...method("Consume"), line }] }),
];
const scan = (line, family, ...markers) => ({ kind: "cs:assembly-scan", line, data: { family, markers, namespaceOnly: false } });
const near = (line, ...markers) => ({ kind: "cs:assembly-scan", line, data: { family: "masstransit", markers, namespaceOnly: true } });
const span = (name, line, endLine) => ({ name, isExported: true, line, endLine });
const file = (project, path, package_, classes) => ({ path: `${project}/${path}`, project, package: package_, classes });

const files = [
  {
    path: "league/Startup.cs", project: "league", package: "League",
    functions: [span("<setup>", 1, 200), span("AddAll", 10, 30), span("AddSome", 12, 20), span("AlsoSome", 12, 20)],
    classes: [{ name: "Startup", kind: "class", methods: [span("Configure", 14, 16), span("<setup>", 15, 15), span("Same", 14, 16)] }],
    facts: { routeFacts: [
      { kind: "other", line: 1, data: "x" }, scan(5, "mediatr"), scan(11, "masstransit"), scan(13, "nservicebus"), scan(15, "mediatr", "Garage"), scan(15, "mediatr", "Garage"), scan(16, "mediatr", "Garage"), scan(20, "mediatr", "Shared"), scan(30, "mediatr", "Both"), scan(31, "mediatr", "Program"),
      scan(32, "mediatr", "Missing"), scan(33, "unknown"), scan(34, "masstransit", "Garage", "Missing", "ClubHandler"), scan(35, "masstransit", "Parts"), near(40, "Pitch"), near(41, "Garage"), near(42, "Bench"), near(43), near(44, "Program", "Pitch"), scan(300, "masstransit", "Garage"),
    ] },
  },
  file("league", "Handlers.cs", "League.Handlers", HANDLERS),
  file("league", "Shared.cs", "League", [{ name: "Shared", kind: "class" }]),
  file("garage", "Garage.cs", "Garage.Cars", [{ name: "Garage", kind: "class" }, { name: "Shared", kind: "class" }, { name: "Both", kind: "class" }, handler("CarHandler", "IRequestHandler<Car>")]),
  file("garage", "Parts.cs", "Garage", [{ name: "Parts", kind: "class" }, handler("PartsConsumer", "IConsumer<Parts>")]), file("garage", "Parts.Designer.cs", "Garage", [{ name: "Parts", kind: "class" }]), file("garage", "Empty.cs", "Garage", []),
  file("pitch", "Pitch.cs", "Pitch", [{ name: "Pitch", kind: "class" }, { name: "Both", kind: "class" }, handler("PitchConsumer", "IConsumer<Goal>")]), file("pitch", "Grass.cs", "Pitch.Grass", [handler("GrassConsumer", "IConsumer<Goal>")]), file("pitch", "Pitches.cs", "Pitches", [handler("PitchesConsumer", "IConsumer<Goal>")]),
  { path: "Bench.cs", classes: [{ name: "Bench", kind: "class" }, handler("BenchConsumer", "IConsumer<Goal>")] },
  { path: "garage/NoSetup.cs", project: "garage", functions: [span("Add", 10, 12), span("Later", 13, 12)], facts: { routeFacts: [scan(9, "mediatr"), scan(12, "nservicebus"), scan(13, "mediatr"), scan(10, "masstransit", "Program")] } },
  { path: "tool/Program.cs", project: "tool", functions: [span("<setup>", 3, 3)], classes: [{ name: "Program", kind: "class" }, handler("ToolHandler", "IRequestHandler<Tool>")], facts: { routeFacts: [scan(3, "mediatr", "Program")] } },
];

export const SCANS = { files, ask: [["dispatch", ["assembly-scan.csharp"]]] };
