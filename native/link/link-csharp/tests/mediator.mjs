/** Handlers of MediatR in every form, and functions that send to them: by what they make, what they get from a call and what they are given. */
let line = 100;
const method = (name, fields = {}) => ({ name, isExported: true, line: ++line, ...fields });
const handle = (...names) => names.map((name) => method(name));
const typed = (...types) => types.map((type, n) => (type === null ? { name: `p${n}` } : { name: `p${n}`, type }));
const sends = (name, calls, ...types) => method(name, { params: typed(...types), calls: calls.map((call, n) => (typeof call === "string" ? { name: call, line: line + n + 1 } : call)) });
const handler = (name, extends_, fields = {}) => ({ name, kind: "class", extends: extends_, methods: handle("Handle"), ...fields });

const HANDLERS = [
  handler("GetClubHandler", "IRequestHandler<GetClubQuery, Club>"),
  handler("GetClubAgainHandler", "IRequestHandler<GetClubQuery, Club>"),
  handler("SignHandler", "HandlerBase", { implements: ["IDisposable", "MediatR.IRequestHandler < League.Commands.SignCommand >"], methods: handle("Other", "HandleAsync", "Handle") }),
  handler("GoalHandler", null, { implements: ["INotificationHandler<GoalScored>"] }),
  handler("GoalAuditHandler", null, { implements: ["INotificationHandler<GoalScored>", "IRequestHandler<Ignored>"] }),
  handler("StreamHandler", "IStreamRequestHandler<ListClubs, Club>"),
  handler("ArrayHandler", "IRequestHandler<Kit[]>"), handler("NullableHandler", "IRequestHandler<Boot??>"), handler("GenericHandler", "IRequestHandler<Page<Club>, Club>"),
  handler("BlankHandler", "INotificationHandler< >"), handler("NoTypeHandler", "IRequestHandler<>"), handler("NamesakeHandler", "MyIRequestHandler<Namesake>"), handler("MissingHandle", "IRequestHandler<Unhandled>", { methods: handle("Run") }),
  handler("OpenHandler", "IRequestHandler<T, Club>", { typeParameters: ["T"] }),
  handler("BothHandler", "INotificationHandler<GetClubQuery>"),
  // By a generic class above.
  handler("GetHandler", "IRequestHandler<TQuery, TResult>", { typeParameters: ["TQuery", "TResult"], abstract: true, methods: handle("HandleAsync") }),
  handler("GetV2Handler", "GetHandler<GetV2Query, Club>", { methods: [] }), handler("GetV3Handler", "League.GetHandler < League.GetV3Query , Club > "), handler("GetV4Handler", "GetHandler<GetV4Query>"),
  handler("MiddleHandler", "GetHandler<TMiddle, Club>", { typeParameters: ["TMiddle"], methods: [] }), handler("GetV5Handler", "MiddleHandler<GetV5Query>", { methods: [] }), handler("PassedHandler", "MiddleHandler<TOwn>", { typeParameters: ["TOwn"] }),
  handler("SameNames", "IRequestHandler<T>", { typeParameters: ["T", "T"] }), handler("LastHandler", "SameNames<First, Last>", { methods: [] }),
  handler("Fixed", "IRequestHandler<Fixture>"), handler("BelowFixed", "Fixed", { methods: [] }), handler("Odd", "Fixed[]", { methods: handle("Handle") }), handler("Looped", "Looped"), handler("BlankBase", ""),
  handler("Twin", "IRequestHandler<TwinQuery>"), handler("TwinBelow", "Twin2", { methods: [] }), handler("Twin2", "IRequestHandler<TwinQuery2>"), handler("Twin2", "IRequestHandler<TwinQuery3>"),
  ...[1, 2, 3, 4, 5, 6].map((n) => handler(`Deep${n}`, n === 6 ? "IRequestHandler<DeepQuery>" : `Deep${n + 1}`, { methods: n === 6 ? handle("Handle") : [] })),
  ...[1, 2, 3, 4, 5, 6].map((n) => handler(`Low${n}`, n === 1 ? "Low2" : n === 6 ? null : `Low${n + 1}`, { implements: ["INotificationHandler<LowRaised>"], methods: n === 6 ? handle("Handle") : [] })),
];

const REQUESTS = ["GetClubQuery", "SignCommand", "ListClubs", "Kit", "Boot", "Page", "Namesake", "Unhandled", "T", "TQuery", "GetV2Query", "GetV3Query", "GetV4Query", "GetV5Query", "TOwn", "First", "Last", "Fixture", "TwinQuery", "TwinQuery2", "TwinQuery3", "DeepQuery", "Ignored", "GoalScored", "LowRaised"];
const SENDING = ["_mediator.Send", "Send", "SendAsync", "this.Sender.SendAsync", "eventBus.Publish", "publisher.PublishAsync", ".Send", "BUS.Publish", "_mediator.Send<Club>", "socket.Send", "_mediator.Sends", "_mediator.Post", "queue.PublishAsync", "_mediator"];
const SENDERS = [
  sends("Get", ["new GetClubQuery", "_mediator.Send"]),
  ...REQUESTS.map((name) => sends(`Make${name}`, ["_mediator.Send", `new League.${name}`])),
  ...SENDING.map((call, n) => sends(`Sending${n}`, [call, "new SignCommand"])),
  ...["new  SignCommand", "new\tSignCommand<Club>", "newSignCommand", "new", "new 1SignCommand", "new .SignCommand", "new League.", "renew SignCommand", "new SignCommand[]"].map((call, n) => sends(`Making${n}`, [call, "_mediator.Send"])),
  sends("Raise", ["AddEvent", "new GoalScored"]), sends("RaiseTwice", ["new GoalScored", "new GoalScored"]), sends("RaiseAndSend", ["new GoalScored", "_mediator.Publish"]), sends("OnlyMakes", ["new SignCommand"]),
  sends("Given", ["_mediator.Send"], "SignCommand", null, "string", "League.GetClubQuery?", "ListClubs[]", "Kit[]?", "List<SignCommand>", "", "Boot ??"),
  sends("GivenNoSender", ["Save"], "SignCommand"),
  sends("Converts", ["request.ToCommand", "_mediator.Send"]), sends("ConvertsSeveral", ["request.ToAny", "_mediator.Send"]), sends("ConvertsNamesake", ["ToCommands", "ToCommand.x", "_mediator.Send"]), sends("ConvertsLate", ["_mediator.Send", "ToQuery"]),
  sends("NoLine", [{ name: "new SignCommand", line: 0 }, { name: "_mediator.Send", line: 7 }, { name: "ToCommand", line: 0 }, { name: "new GoalScored", line: 0 }], "Fixture"),
  sends("NoLineToSend", [{ name: "new SignCommand", line: 3 }, { name: "_mediator.Send", line: 0 }]), sends("SecondLine", [{ name: "new SignCommand", line: 0 }, { name: "Send", line: 0 }, { name: "Send", line: 8 }]),
  { ...sends("NoOwnLine", ["_mediator.Send"], "Fixture"), line: 0 },
  method("ToCommand", { returnType: "League.SignCommand" }), method("ToAny", { returnType: "SignCommand" }), method("ToAny", { returnType: "GetClubQuery" }), method("ToAny", { returnType: "SignCommand" }), method("ToQuery", { returnType: "GetClubQuery?" }), method("ToCommands", { returnType: "List<SignCommand>" }), method("ToNothing", { returnType: "" }),
];

const files = [
  { path: "League/Handlers.cs", functions: [sends("Main", ["mediator.Send", "new GetClubQuery"]), method("ToQuery", { returnType: "GetClubQuery" })], classes: HANDLERS },
  { path: "League/ClubController.cs", functions: [method("ToCommand", { returnType: "SignCommand" })], classes: [{ name: "ClubController", kind: "class", methods: SENDERS }] },
  { path: "League/Again.cs", classes: [{ name: "FixtureHandler", extends: "IRequestHandler<Fixture>", methods: [{ ...sends("Handle", ["_mediator.Send", "new Fixture", "new GoalScored"]) }] }, { name: "GoalAgainHandler", extends: "INotificationHandler<GoalScored>", methods: [sends("Handle", ["new GoalScored"])] }] },
  { path: "League/Kits.vb", language: "vb", classes: [handler("KitsHandler", "IRequestHandler<Kits>")] },
];

export const MEDIATOR = [
  { files, ask: [["dispatch", ["mediatr.csharp"]]] },
  { files: [{ path: "Kits.cs", classes: [{ name: "Kits", methods: [sends("Get", ["_mediator.Send", "new GetClubQuery"])] }] }], ask: [["dispatch", ["mediatr.csharp"]]] },
];
