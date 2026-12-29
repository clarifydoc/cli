/** Worlds for the dispatch resolvers of Python. */

/** A method: its name, its lines, its calls, and what else it states. */
const method = (name, line, calls = [], rest = {}) => ({ name, line, endLine: line + 3, calls, ...rest });
const params = (...names) => ({ params: names.map((name) => ({ name })) });
const klass = (name, bases, line, methods = [], endLine = line + 40) => ({ name, extends: bases[0] ?? null, implements: bases.slice(1), line, endLine, methods });
const api = (httpMethod, path, handler, rest = {}) => ({ path, httpMethod, kind: "api", handler, calls: [], middleware: [], line: 3, ...rest });
const view = (owner, data) => ({ kind: "dj:view-class", line: 1, owner, data });
const fields = (owner, data) => ({ kind: "drf:serializer-fields", line: 1, owner, data: { methodFields: [], nested: [], fields: [], validators: [], ...data } });
const read = (line, kind = "database") => ({ kind, name: "Club", target: null, calls: [], line });
const local = (name, type, from) => ({ name, type, ...(from ? { from } : {}) });
const key = (name, mode, line = 2) => ({ name, key: `drf-serializer:${mode}`, line });

const VERBS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

const serializers = {
  path: "league/serializers.py",
  imports: [["rest_framework", "serializers"], ["league.checks", "no_reserved_name"], ["league", "checks"], ["league.players", "PlayerSerializer"], ["other_package.rules", "is_even"]],
  functions: [method("short_name", 5), method("is_even", 9)],
  classes: [
    klass("ClubSerializer", ["serializers.ModelSerializer"], 20, [
      method("get_size", 21), method("get_unused", 24), method("validate_name", 27, [], params("self", "value")), method("validate_city", 30, [], params("self", "value")),
      method("validate_founded", 33, [], params("self", "value", "other")), method("validate", 36), method("create", 39, ["super().create"]), method("validate_", 41, [], params("self", "value")),
    ]),
    klass("BigClubSerializer", ["ClubSerializer"], 70, [
      method("validate_city", 71, [], params("self", "value")), method("validate_name", 74, ["super().validate_name"], params("self", "value")), method("update", 77), method("save", 80, ["super().save"]),
      method("to_representation", 83, ["super(BigClubSerializer, self) . to_representation"]), method("get_size", 86, ["super().get_size"]),
    ]),
    klass("OpenSerializer", ["Serializer[Club]"], 120, [method("validate_anything", 121, [], params("self", "value")), method("run_validation", 124), method("get_size", 127), method("to_representation", 130)]),
    klass("KitSerializer", ["serializers.Serializer"], 170, [method("validate_colour", 171, [], params("value")), method("validate_shirt", 174, [], params("self", "value")), method("is_valid", 177, ["super().is_valid"])]),
    klass("NotSerializer", ["Club"], 220, [method("validate", 221), method("is_valid", 224)]),
  ],
  facts: {
    routeFacts: [
      fields("ClubSerializer", {
        fields: ["name"], metaFields: ["city"], methodFields: [{ name: "size", method: "get_size" }, { name: "age", method: "get_age" }], nested: ["PlayerSerializer", "NotSerializer", "KitSerializer", "Missing"],
        validators: ["no_reserved_name", "checks.no_empty_name", "short_name", "is_even", "league.checks.no_empty_name", "missing"],
      }),
      fields("BigClubSerializer", { methodFields: [{ name: "size", method: "get_size" }] }),
      fields("OpenSerializer", { metaFields: "__all__" }),
      fields("KitSerializer", { fields: ["colour"], metaFields: [], nested: ["ClubSerializer"] }),
      { kind: "drf:serializer-fields", line: 1, data: { methodFields: [], nested: [], fields: [], validators: ["short_name"] } },
    ],
  },
};
const players = {
  path: "league/players.py",
  imports: [{ source: "rest_framework.serializers", specifiers: ["ModelSerializer"], aliases: { Base: "ModelSerializer" } }],
  classes: [klass("PlayerSerializer", ["Base"], 4, [method("get_goals", 5), method("to_internal_value", 9, ["super().to_internal_value"])])],
  facts: { routeFacts: [fields("PlayerSerializer", { methodFields: [{ name: "goals", method: "get_goals" }], nested: ["ClubSerializer"] })] },
};
const checks = { path: "league/checks.py", functions: [method("no_reserved_name", 2), method("no_empty_name", 8)] };
const bases = {
  path: "league/bases.py",
  imports: [["rest_framework.viewsets", "ModelViewSet"], { source: "rest_framework.mixins", specifiers: [], aliases: { Lister: "ListModelMixin" } }],
  classes: [
    klass("LeagueViewSet", ["ModelViewSet"], 10, [method("get_queryset", 11, ["super().get_queryset"]), method("perform_create", 15, ["super().perform_create"]), method("get_object", 19, ["self.get_queryset"])]),
    klass("ListedView", ["Lister", "GenericAPIView"], 60),
    klass("Club", ["models.Model"], 110),
  ],
  facts: { dataSources: [read(12), read(30, "store"), read(200)] },
};

const viewsets = {
  path: "league/views.py",
  imports: [["league.bases", "LeagueViewSet", "ListedView"], ["league.serializers", "ClubSerializer", "BigClubSerializer", "OpenSerializer", "KitSerializer"], ["rest_framework.generics", "CreateAPIView"], ["league", "bases"]],
  functions: [
    method("get", 432, ["self.retrieve"], { endLine: 433 }),
    method("inner", 443, ["self.list", "deeper"], { endLine: 444 }), method("deeper", 445, ["self.create"], { endLine: 446 }), method("unused", 447, ["self.destroy"], { endLine: 448 }), method("list_clubs", 1),
  ],
  classes: [
    klass("ClubViewSet", ["LeagueViewSet"], 10, [method("partial_update", 14, ["super().partial_update"]), method("perform_update", 18, ["serializer.save"], params("self", "serializer")), method("retrieve", 22, ["Response"])]),
    klass("BareViewSet", ["LeagueViewSet"], 60),
    klass("PickingViewSet", ["LeagueViewSet"], 110, [method("get_serializer_class", 111)]),
    klass("OtherSerializerViewSet", ["LeagueViewSet"], 160, [method("get_serializer", 161, ["BigClubSerializer", "len", "kwargs.pop", "self.get_serializer_context"])]),
    klass("SameSerializerViewSet", ["LeagueViewSet"], 210, [method("get_serializer", 211, ["ClubSerializer"])]),
    klass("WrappingViewSet", ["LeagueViewSet"], 260, [method("get_serializer", 261, ["BigClubSerializer", "log"])]),
    klass("NotAView", ["Club"], 310, [method("list", 311)]),
    klass("ListingView", ["ListedView"], 360, [method("get", 361, ["self.list"]), method("post", 365, ["self.create"]), method("filter_queryset", 369), method("get_paginated_response", 373)]),
    klass("NestingView", ["ListedView", "CreateModelMixin", "DestroyModelMixin"], 440, [method("get", 441, ["inner", "self.help"], { endLine: 450 }), method("help", 452, ["self.get", "self.list", "self.help", "super().list"])]),
    klass("SignupView", ["CreateAPIView"], 490, [method("get_success_headers", 491)]),
    klass("EditView", ["generics.RetrieveUpdateDestroyAPIView"], 540, [method("put", 541, ["super().put"]), method("get", 545, ["Response"]), method("list", 549)]),
    klass("ShadowViewSet", ["bases.LeagueViewSet"], 600),
    klass("LoopViewSet", ["LoopViewSet", "GenericViewSet"], 650),
    klass("OwnReadViewSet", ["LeagueViewSet"], 700, [method("list", 710, ["self.get_queryset", "super().list"])]),
    klass("StatelessViewSet", ["LeagueViewSet"], 760),
  ],
  facts: {
    dataSources: [read(361), read(652), read(702), read(711), read(761, "store")],
    routes: [
      ...VERBS.flatMap((verb, at) => {
        const action = ["list", "create", "update", "partial_update", "destroy"][at];
        return ["ClubViewSet", "BareViewSet", "PickingViewSet", "OtherSerializerViewSet", "SameSerializerViewSet", "WrappingViewSet", "ShadowViewSet", "LoopViewSet", "OwnReadViewSet", "StatelessViewSet", "NotAView", "MissingViewSet"]
          .map((owner) => api(verb, `/${owner}`, `${owner}.${action}`, { owner, line: at + 1 }));
      }),
      ...VERBS.flatMap((verb) => ["ListingView", "NestingView", "SignupView", "EditView", "ListedView"].map((name) => api(verb, `/plain/${name}`, name))),
      api("GET", "/clubs/{pk}", "ClubViewSet.retrieve", { owner: "ClubViewSet" }), api(null, "/any", "ListingView"), api(null, "/any-of-them", "ListingView.get"), api("GET", "/dotted", "views.get"), api("GET", "/listing", "ListingView.get"), api("GET", "/nested", "NestingView.get"),
      api("GET", "/other-owner", "_ListingView.list", { owner: "BareViewSet" }), api("GET", "/own", "ClubViewSet.own_action", { owner: "ClubViewSet" }), api("GET", "/empty-owner", "ClubViewSet.list", { owner: "" }),
      api("GET", "/function", "list_clubs"), api("GET", "/nothing", null), api("GET", "/screen", "ClubViewSet.list", { kind: "frontend", owner: "ClubViewSet" }), api("GET", "/proto", "ClubViewSet.constructor", { owner: "ClubViewSet" }),
      api("CONSTRUCTOR", "/verb", "SignupView"), api("PUT", "/edit", "EditView.put"),
    ],
    routeFacts: [
      ...["ClubViewSet", "PickingViewSet", "OtherSerializerViewSet", "SameSerializerViewSet", "WrappingViewSet", "ShadowViewSet", "NestingView"].map((owner) => view(owner, { serializerClass: "ClubSerializer", mixins: ["x"], model: null })),
      view("SignupView", { serializerClass: "OpenSerializer" }), view("BareViewSet", { serializerClass: "BigClubSerializer" }), view("EditView", { serializerClass: "KitSerializer" }), view("StatelessViewSet", { serializerClass: "NotSerializer" }),
      view("OwnReadViewSet", { serializerClass: "Missing" }), view("LoopViewSet", {}), { kind: "dj:view-class", line: 1, data: { serializerClass: "ClubSerializer" } },
    ],
  },
};

const uses = {
  path: "league/uses.py",
  imports: [["league.serializers", "ClubSerializer", "BigClubSerializer", "OpenSerializer"], ["league.serializers", "NotSerializer"], ["league.bases", "LeagueViewSet"]],
  functions: [
    method("create_club", 3, [key("ClubSerializer", "create"), "serializer.is_valid", "serializer.save"], { localTypes: [local("serializer", "ClubSerializer")] }),
    method("update_club", 8, [key("serializers.BigClubSerializer", "update"), { name: "serializer.is_valid", line: 9 }, { name: "serializer.is_valid", line: 9 }, "serializer.save"], { localTypes: [local("serializer", "BigClubSerializer")] }),
    method("two_ways", 13, [key("ClubSerializer", "create"), key("ClubSerializer", "update"), "serializer.save", "serializer.is_valid"], { localTypes: [local("serializer", "ClubSerializer")] }),
    method("one_unknown", 18, ["ClubSerializer", key("ClubSerializer", "update"), "serializer.save"], { localTypes: [local("serializer", "ClubSerializer")] }),
    method("two_types", 23, ["serializer.is_valid"], { localTypes: [local("serializer", "ClubSerializer"), local("serializer", "BigClubSerializer")] }),
    method("same_types", 28, ["serializer.is_valid"], { localTypes: [local("serializer", "ClubSerializer", "x()"), local("other", "x"), local("serializer", "ClubSerializer")] }),
    method("no_types", 33, ["serializer.is_valid", "form.is_valid", "self.save", "a.b.save", "save"]),
    method("other_form", 38, ["form.is_valid", "form.save"], { localTypes: [local("form", "NotSerializer")] }),
    method("from_call", 43, ["it.is_valid", "that.is_valid"], { localTypes: [local("it", "", "build()"), local("that", "", "self.get_serializer()")] }),
    method("reads", 48, [key("ClubSerializer", "data"), key("serializers.BigClubSerializer", "update:data", 4), key("OpenSerializer", "create"), key("Serializer", "data"), key("clubSerializer", "data"), key("MissingSerializer", "data"), key("self.get_serializer", "data")]),
    method("nothing", 53, ["len"]),
    { name: "other_key", line: 58, endLine: 60, calls: [{ name: "ClubSerializer", key: "GET:data" }] },
  ],
  classes: [
    klass("SavingViewSet", ["LeagueViewSet"], 100, [
      method("perform_create", 101, ["serializer.save"], params("self", "serializer")), method("perform_update", 105, ["serializer.save", "serializer.is_valid", "other.save"], params("self", "serializer")),
      method("perform_destroy", 109, ["serializer.save"], params("self", "serializer")), method("play", 113, [key("self.get_serializer", "create"), "s.is_valid", "s.save"], { localTypes: [local("s", "", "self.get_serializer()")] }),
      method("show", 117, [key("self.get_serializer", "data")]),
    ]),
    klass("PlainClass", ["Club"], 160, [method("perform_create", 161, ["serializer.save"], params("self", "serializer")), method("show", 165, [key("self.get_serializer", "data")])]),
    klass("ReadingOnly", ["LeagueViewSet"], 210, [method("perform_create", 211, ["serializer.save"], params("serializer"))]),
  ],
  facts: { routeFacts: [view("SavingViewSet", { serializerClass: "BigClubSerializer" }), view("PlainClass", { serializerClass: "BigClubSerializer" })] },
};

/** What an import says of a name: a namesake elsewhere in the project is no answer to it. */
const names = [
  { path: "cup/base.py", classes: [klass("CupView", ["GenericAPIView", "ListModelMixin"], 1, [method("get_queryset", 3)]), klass("Twin", ["ListAPIView"], 50)] },
  { path: "cup/twin.py", classes: [klass("Twin", ["ListAPIView"], 1, [method("get_queryset", 2)]), klass("ListAPIView", ["LibraryList"], 60, [method("get_queryset", 61)])], imports: [{ source: "rest_framework.generics", specifiers: [], aliases: { LibraryList: "ListAPIView" } }] },
  {
    path: "cup/views.py",
    imports: [
      { source: "cup.base", specifiers: ["CupView"], aliases: { Tie: "CupView", Gone: "Nothing" } }, ["somewhere.else", "Foreign"], ["cup.base", "Reexported"], ["cup.base"], ["cup.base.deep", "deep"], ["cup.base.deep"],
      ["cup", "base"], { source: "rest_framework.generics", specifiers: ["ListAPIView"], aliases: { ListAPIView: "ListAPIView" } },
    ],
    classes: [
      klass("Direct", ["CupView"], 10), klass("Renamed", ["Tie"], 20), klass("RenamedGone", ["Gone"], 30), klass("FromPackage", ["Foreign"], 40), klass("FromReexport", ["Reexported"], 50), klass("ByModule", ["cup.base.CupView"], 60),
      klass("ByShortModule", ["base.CupView[Club]"], 70), klass("Ambiguous", ["Twin"], 80), klass("OnlyOne", ["LonelyView"], 90), klass("Listed", ["ListAPIView"], 100), klass("TooDeep", ["base.other.CupView"], 110), klass("NoBase", [], 120),
    ],
    facts: {
      routes: ["Direct", "Renamed", "RenamedGone", "FromPackage", "FromReexport", "ByModule", "ByShortModule", "Ambiguous", "OnlyOne", "Listed", "TooDeep", "NoBase", "Twin"].map((name, at) => api("GET", `/${name}`, `${name}.list`, { owner: name, line: at })),
    },
  },
  { path: "cup/lonely.py", classes: [klass("LonelyView", ["ReadOnlyModelViewSet"], 1, [method("get_queryset", 3)]), klass("Foreign", ["ModelViewSet"], 40), klass("Reexported", ["ModelViewSet"], 80)] },
];

/** Bases above each other, more than the resolver follows, and methods that hand on as often. */
const tower = Array.from({ length: 12 }, (_, at) => klass(`Level${at}`, [at === 11 ? "ModelViewSet" : `Level${at + 1}`], at * 50 + 1, [method("list", at * 50 + 2, ["super().list"]), method(`own_${at}`, at * 50 + 9)]));
const deep = (from) => ({ path: `tower/from${from}.py`, classes: tower.slice(from).map((held) => held), facts: { routes: [api("GET", "/tower", `Level${from}.list`, { owner: `Level${from}` })] } });

const DRF = [["dispatch", ["drf-action.python", "drf-serializer.python"]]];
const drf = [
  { files: [serializers, players, checks, bases, viewsets, uses], ask: DRF },
  { files: names, ask: DRF },
  ...[0, 3, 4, 8].map((from) => ({ files: [deep(from)], ask: DRF })),
  { files: [{ path: "empty.py" }, { path: "clubs.js", facts: { routes: [api("GET", "/clubs", "ClubViewSet.list")] } }], ask: DRF },
];

export const dispatchWorlds = [...drf];
