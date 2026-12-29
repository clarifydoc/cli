/** An aspect with many pointcuts over a small league, and what else each can meet: other packages, names twice, aliases, tests. */
const LEAGUE = "com.example.league", SHARED = "com.example.shared";
const ANNOTATION = "org.aspectj.lang.annotation";

let line = 0;
const method = (name, fields = {}) => ({ name, isExported: true, line: ++line, ...fields });
const params = (...types) => types.map((type, n) => (type === null ? { name: `p${n}` } : { name: `p${n}`, type }));
const advice = (written, n) => method(`advice${n}`, { decorators: [`Before("${written}")`] });
const aspect = (name, methods, fields = {}) => ({ name, kind: "class", decorators: ["Aspect"], methods, ...fields });

const SIGNATURES = [
  ...["* sign(..)", "* com.example.league.ClubService.*(..)", "* com.example.league.ClubService.s*n(..)", "* com.example..ClubService.sign(..)", "* com.exam..ClubService.sign(..)", "* com..league..*Service.*(..)", "* ..ClubService.sign(..)", "* com.example.*.ClubService.sign(..)", "* com.example.*.sign(..)", "* *.sign(..)", "* ClubService.sign(..)", "* Missing.sign(..)", "* *Service.sign(..)", "* .sign(..)", "* com.example..sign(..)", "* *..*.sign(..)", "* !ClubService.sign(..)"],
  ...["public * ClubService.*(..)", "protected * ClubService.sign(..)", "public protected * ClubService.sign(..)", "protected public * Bench.sit(..)", "!public * ClubService.sign(..)", "!native * ClubService.sign(..)", "static final * ClubService.sign(..)", "odd * ClubService.sign(..)", "ClubService.sign(..)", "* ClubService.sign", "* ClubService.sign(..", "* ClubService.sign(..) throws Exception", ""],
  ...["void ClubService.*(..)", "Club ClubService.*(..)", "com.example.league.Club ClubService.*(..)", "List<Club> ClubService.*(..)", "java.util.List ClubService.*(..)", "C* ClubService.*(..)", "Club+ ClubService.*(..)", "!void ClubService.*(..)", "com..Club ClubService.*(..)"],
  ...["* ClubService.*()", "* ClubService.*( )", "* ClubService.*(*)", "* ClubService.*(*, *)", "* ClubService.*(*, ..)", "* ClubService.*(.., int)", "* ClubService.*(.., int, ..)", "* ClubService.*(String, int)", "* ClubService.*(java.lang.String, ..)", "* ClubService.*(Str*, int)", "* ClubService.*(String,, int)", "* ClubService.*(Club+)", "* ClubService.*(!Club)", "* ClubService.*(.., ..)", "* ClubService.*(List)", "* ClubService.*(List<Club>)", "* ClubService.*(Map<Club, Kit>, int)"],
  ...["* com.example.league.Roster.add(..)", "* com.example.league.Roster.sign(..)", "* com.example.league.Roster+.*(..)", "* Listed.*(..)", "* com.example.league.Listed+.sign(..)", "* com.example.shared.Shop.buy(..)", "* Shop+.*(..)", "* Fixer.*(..)", "* Mechanic.*(..)", "* mend.*(..)", "* pitch.*(..)", "* Twin.*(..)", "* Wild.*(..)", "* Double.*(..)"],
].map((written) => `execution(${written})`);

const TYPES = [
  ...["ClubService", "com.example.league.*", "com.example.league..*", "com.example..*", "*", "..", "Roster+", "com.example.league.Roster+", "*+", "Listed+", "Roster", "*Service", "!ClubService", "ClubService || Bench", "ClubService && Bench", "com.example.league.ClubService ", "", "+", "com.example.garage.Garage", "Garage", "com.example.league.", "com.example..", "Bare"],
  ...["@com.example.shared.Managed *", "@com.example.shared.Managed com.example.league..*", "@com.example.shared.Managed ClubService", "@com.example.shared.Managed Roster+", "@Managed *", "@com.example.shared.Managed * *", "@com.example.shared.Managed", "@com.example.shared.Managed\\t Bench", "@com.example.shared.Managed* *"],
].map((written) => `within(${written})`);

const LEAGUE_ONLY = "within(com.example.league..*)";
const OTHERS = [
  ...["@within(com.example.shared.Managed)", "@within(com.example.league.Managed)", "@within(managed)", "@within()", "@annotation(com.example.shared.Audited)", "@annotation(com.example.league.Audited)", "@annotation(com.example.other.Audited)", "@annotation(com.example.shared.Audited*)", "@annotation(Audite)", "@target(com.example.shared.Managed)", "@args(com.example.shared.Managed)"],
  ...["own()", "own", "missing()", "Pointcuts.kicks()", "com.example.shared.Pointcuts.kicks()", "com.example.other.Pointcuts.kicks()", "com.example.shared.Pointcuts.passes()", "Pointcuts.passes()", "Pointcuts.missing()", "Missing.kicks()", "broken()", "round()", "deep1()", "deep2()", ".own()", "twice()", "both.own()"],
  ...["within(Bench) && within(com.example..*)", "within(Bench) && args(int)", "args(int) && within(Bench)", "within(Bench) || args(int)", "args(int) || within(Bench)", "within(Bench) || within(ClubService)", "within(Bench) && within(ClubService)", "!within(Bench)", "!!within(Bench)", "!args(int)", `!(within(Bench) || within(ClubService)) && ${LEAGUE_ONLY}`, `${LEAGUE_ONLY} && !within(Bench) && !within(ClubService)`, "within(Bench) || within(ClubService) && args(int)", "(within(Bench) || within(ClubService)) && args(int)", "( ( within( Bench ) ) )", "!(args(int) && within(Bench))", "!(args(int) || within(Bench))"],
  ...["within(Bench) &&", "within(Bench) ||", "|| within(Bench)", "(within(Bench)", "within(Bench))", "within(Bench) within(Bench)", "!", "()", "within(Bench) & within(Bench)", "within(Bench) and within(Bench)", "within (Bench)", "within(Bench", "@@within(Bench)", "1.$(x)", "  within(Bench)  ", `${"x".repeat(201)}(Bench)`],
  ...["args(int)", "this(Bench)", "target(Bench)", "bean(bench)", "call(* *(..))", "get(* *)", "set(* *)", "handler(Bench)", "initialization(Bench)", "preinitialization(Bench)", "staticinitialization(Bench)", "cflow(own())", "cflowbelow(own())", "adviceexecution()", "if()", "withincode(Bench)"],
];

const bound = (name, type, ...more) => ({ params: [{ name, type }, ...more] });
/** Annotations by the parameter that takes them; the other ways to write advice; and what is none. */
const WRITTEN = [
  method("byParameter", { ...bound("audited", "Audited"), decorators: ['Before("@annotation(audited)")'] }),
  method("byFullType", { ...bound("audited", "com.example.shared.Audited"), decorators: ['Before("@annotation(audited)")'] }),
  method("byAlias", { ...bound("audited", " Checked "), decorators: ['Before("@annotation(audited)")'] }),
  method("byClass", { ...bound("managed", "Managed"), decorators: ['Before("@within(managed)")'] }),
  method("byTheLast", { ...bound("audited", "Missing", { name: "audited", type: "Audited" }, { name: "audited" }), decorators: ['Before("@annotation(audited)")'] }),
  method("byUnknown", { ...bound("ghost", "Ghost"), decorators: ['Before("within(Bench) && !@annotation(ghost)")'] }),
  method("byNamed", { ...bound("audited", "Audited"), decorators: ['Before("com.example.shared.Pointcuts.audits()")'] }),
  method("untyped", { params: [{ name: "audited" }], decorators: ['Before("@annotation(audited)")'] }),
  ...["@After(value = \"within(Bench)\")", `${ANNOTATION}.Around("within(" + "Bench)")`, 'AfterReturning(pointcut = "within(Bench)", returning = "goal")', 'AfterThrowing(value = "within(Bench)")'].map((written, n) => method(`kind${n}`, { decorators: [written] })),
  method("block", { decorators: ['Before("""\n    within(Bench)\n      || within(ClubService)\n    """)'] }),
  method("noAdvice", { decorators: ['Before(pointcut = "within(Bench)")', "Before(BENCH)", "Before", "Before()", 'BeforeAll("within(Bench)")', "Before(\"within(Bench)\"", 'AfterReturning(returning = "goal")', 'Before("$bench")'] }),
  method("same", { line: 900, decorators: ['Before("within(Bench)")'] }),
  method("same", { line: 900, decorators: ['After("within(Bench)")'] }),
  method("same", { line: 901, decorators: ['After("within(Bench)")'] }),
];

const pointcut = (name, written) => method(name, { decorators: [`Pointcut("${written}")`] });
const NAMED = [
  pointcut("own", "within(Bench)"),
  pointcut("broken", "within(Bench"),
  pointcut("round", "round()"),
  pointcut("twice", "within(ClubService)"),
  pointcut("twice", "within(Bench)"),
  ...Array.from({ length: 8 }, (_, n) => pointcut(`deep${n + 1}`, n === 7 ? "within(Bench)" : `deep${n + 2}()`)),
  pointcut("deep9", "deep1()"),
  method("noPointcut", { decorators: ["Pointcut", "Pointcut(BENCH)"] }),
];

const managed = { decorators: ["Managed"] };
const files = [
  {
    path: "src/main/java/com/example/league/LeagueAspect.java",
    package: LEAGUE,
    imports: [[`${ANNOTATION}.Aspect`, "Aspect"], [`${SHARED}.Audited`, "Audited"], [`${SHARED}.Managed`, "Managed"], { source: SHARED, isNamespace: true }, { source: "com.example.garage", isNamespace: true }, { source: "com.example.other", isNamespace: true }],
    classes: [aspect("LeagueAspect", [...NAMED, ...[...SIGNATURES, ...TYPES, ...OTHERS, "deep9()"].map(advice), ...WRITTEN])],
  },
  {
    path: "src/main/java/com/example/league/ClubService.java",
    package: LEAGUE,
    imports: [[`${SHARED}.Shop`, "Shop"], { source: SHARED, isNamespace: true }],
    classes: [
      {
        name: "ClubService", kind: "class", implements: ["Roster", "Shop<Club>", ""], ...managed,
        methods: [
          method("ClubService"), method("constructor"), method("sign", { params: params("String", "int"), returnType: "void" }), method("sign", { params: params("String"), returnType: "Club" }),
          method("spin", { params: params("java.lang.String", "int"), returnType: "List<Club>" }), method("scan", { params: params("Club[]"), returnType: "java.util.List<Club>" }), method("seek", { params: params("String?"), returnType: "" }), method("send", { params: params("String...") }),
          method("add", { params: params("Club"), returnType: "com.example.league.Club" }), method("untyped", { params: params(null, "int"), returnType: null }), method("group", { params: params("Map<Club, Kit>", "int") }), method("list", { params: params("List <Club>") }), method("buy"),
          method("hide", { isExported: false }), method("made", { synthetic: true }), method("audit", { decorators: ["@Audited"] }), method("check", { decorators: [`${SHARED}.Audited(level = 1)`, "Transactional"] }), method("odd", { decorators: ["Audited x"] }),
        ],
      },
      { name: "Bench", kind: "class", extends: "com.example.league.ClubService", methods: [method("sit"), method("hide", { isExported: false }), method("rest", { decorators: ["Audited"] })] },
      { name: "Roster", kind: "interface", extends: "Listed<Club>", methods: [method("add", { isExported: false }), method("drop")] },
      { name: "Listed", kind: "interface", methods: [method("list")] },
    ],
  },
  { path: "src/main/java/com/example/league/Round.java", package: LEAGUE, classes: [{ name: "Home", extends: "Away", methods: [method("play")] }, { name: "Away", extends: "Home", methods: [method("play")] }, { name: "Twin", methods: [method("play")] }, { name: "Under", extends: "Twin", methods: [method("play")] }] },
  { path: "src/main/java/com/example/league/Twin.java", package: LEAGUE, classes: [{ name: "Twin", methods: [method("play")] }] },
  {
    path: "src/main/java/com/example/shared/Shop.java",
    package: SHARED,
    classes: [{ name: "Shop", kind: "interface", methods: [method("buy"), method("sell")] }, { name: "Audited", kind: "interface" }, { name: "Wild", methods: [method("grow")] }, { name: "Double", methods: [method("count")] }],
  },
  {
    path: "src/main/java/com/example/shared/Pointcuts.java",
    package: SHARED,
    classes: [aspect("Pointcuts", [pointcut("kicks", "within(com.example.league.Bench)"), pointcut("passes", "within(ClubService)"), pointcut("audits", "@annotation(audited)")], { decorators: [`@${ANNOTATION}.Aspect()`] })],
  },
  { path: "src/main/java/com/example/old/ClubService.java", package: "com.example.old", classes: [{ name: "ClubService", methods: [method("sign", { decorators: ["Audited"] })] }] },
  { path: "src/main/java/com/example/other/Pointcuts.java", package: "com.example.other", classes: [aspect("Pointcuts", [pointcut("kicks", "within(com.example.league.ClubService)"), method("log", { decorators: ['Before("kicks()")'] })]), { name: "Double", methods: [method("count")] }, aspect("Idle", [method("rest")])] },
  { path: "src/main/java/com/example/garage/Garage.java", package: "com.example.garage", imports: [["com.example.other.Audited", "Audited"]], classes: [{ name: "Garage", methods: [method("mend", { decorators: ["Audited"] }), method("mend", { decorators: [`${SHARED}.Audited`] })], decorators: [`${SHARED}.Managed`] }] },
  {
    path: "src/main/kotlin/com/example/garage/Bay.kt",
    package: "com.example.garage",
    imports: [
      { source: "com.example.garage.Mechanic", specifiers: ["Mechanic"], aliases: { Fixer: "Mechanic" } }, { source: "com.example.shared.Wild", specifiers: ["Wild"], aliases: { Tame: "Other" } }, { source: "com.example.shared.Audited", specifiers: ["Audited"], aliases: { Checked: "Audited" } },
      { source: "com.example.garage.Mechanic.mend", specifiers: ["mend"], inScope: { module: "com.example.garage" } }, { source: "com.example.garage.pitch", specifiers: ["pitch"], inScope: { module: "com.example.garage" } }, { source: "com.example.league.Club", specifiers: ["Club"], aliases: {} },
    ],
    classes: [
      aspect("BayAspect", ["execution(* Fixer.*(..))", "execution(* Mechanic.*(..))", "execution(* mend.*(..))", "execution(* pitch.*(..))", "within(Wild)", "within(Tame)"].map(advice).concat(WRITTEN.filter(({ name }) => name === "byAlias"))),
      { name: "Mechanic", methods: [method("mend", { decorators: ["Checked"] }), method("wash", { decorators: ["Audited"] })] }, { name: "pitch", methods: [method("mow")] },
    ],
  },
  { path: "src/main/java/Bare.java", classes: [{ name: "Bare", methods: [method("run", { decorators: ["Audited", "Audite"] })] }, aspect("BareAspect", ["within(Bare)", "@annotation(audited)", "!within(Bare) && within(Bare)"].map((written, n) => ({ ...advice(written, n), ...bound("audited", "Bare") })))] },
  { path: "src/test/java/com/example/league/BenchTest.java", package: LEAGUE, classes: [{ name: "BenchTest", extends: "Bench", methods: [method("sit")] }] },
];

export const ADVICE = { files, ask: [["dispatch", ["aop-advice.java"]]] };
