import { FILES } from "../../link-plugins/tests/answers.mjs";
import { SERVICE_CLASSES, SERVICE_STRUCTS } from "../../link-plugins/tests/service-classes.mjs";
import { SHARED_TYPES, USES } from "../../link-plugins/tests/written-types.mjs";

const files = [
  { path: "main.go" },
  { path: "club/club.go" },
  { path: "club/v2/club.go" },
  { path: "kits/pad/pad.go" },
  { path: "kits/vendor/example.com/glove/glove.go" },
  { path: "kits/cup/vendor/example.com/glove/glove.go" },
  { path: "kits/cup/cup.go" },
  { path: "kits_old/pad.go" },
  { path: "vendor/fmt/print.go" },
];

/** Modules of the repository, directories below them, downloads, the standard library; near misses of each. */
const SOURCES = [
  ...["example.com/league", "example.com/league/club", "example.com/league/club/v2", "example.com/league/none", "example.com/league/", "example.com/league//club", "example.com/leagues/club", "Example.com/league"],
  ...["example.com/league/kits", "example.com/league/kits/pad", "example.com/league/kits/cup", "example.com/league/kitsch", "example.com/league/tools", "example.com/league/tools/pad"],
  ...["example.com/glove", "example.com/glove/left", "fmt", "net/http", "", "/", "./club", "../club", "club"],
];

const packages = [
  ["npm", "example.com/league/club", "web"],
  ["go", "example.com/league", ""],
  ["go", "example.com/league/kits", "kits"],
  ["go", "example.com/league/kits/cup", "kits/cup"],
  // required from outside, though it lies below the path of a module here; the second one is a module here too
  ["go", "example.com/league/tools", "", true],
  ["go", "example.com/shared", "", true],
  ["go", "example.com/shared", "kits_old"],
];

const CLAUSES = [["club"], ["club", "club_test"], ["club_test"], ["club_test", "club"], ["club", "cup"], ["main"], ["main", "club"], ["main_test"], ["_test"], ["club_test_test"], ["club_tests"], []];

/** Slices, arrays, maps and channels, with pointers and packages; near misses of each. */
const TYPES = [
  ...["map[string]Club", "map[string]*Club", "map[string]**league.Club", "map[string][]Club", "map[[2]string]Club", "map[struct{ a [2]int }]Club", "map[string", "map[string]", "map [string]Club", "*map[string]Club", "map[string]map[string]Club", "map[string]cup.league.Club", "map[string]cup.", "map[string].Club", "map[string]1Club"],
  ...['map[struct{ a int `json:"]"` }]Club', 'map[struct{ a int "\\"]" }]Club', "map[']']Club", "map[`\\`]Club", "map['\\']]Club"],
  ...["chan Club", "chan *Club", "<-chan Club", "<- chan Club", "chan<- Club", "chan <- Club", "chan<-Club", "chan", "chan ", "chan<-", "channel Club", "chan\tleague.Club", "chan chan Club", "chan []Club", "* chan Club", "*chan Club", "chan\n Club", "**[]Club", "*[]Club", "...Club"],
];

/** Types made of others, as the linker asks for them, without their spaces: fixed and open arrays, directions, nested keys; near misses. */
const COMPOSED = [
  ...["[]T", "[3]T", "[12]*T", "[...]T", "[..]T", "[n]T", "[3.]T", "[", "[]", "[3", "[ ]T", "*T", "**T", "*", "chanT", "<-chanT", "chan<-T", "<-chan<-T", "<-T", "<-", "chan", "channelT", "chan[]T", "chanchanT"],
  ...["map[K]V", "map[[2]K][]*V", "map[K]map[K]V", "map[Pair[K]]V", "map[]V", "map[K]", "map[K", "map[K]]V", "map[[K]V", "map", "mapK", "Map[K]V", "map[É]Ü"],
];

/** Signatures as Go writes them: what is a package, a type parameter, a word of the language, the name of a parameter. */
const SIGNATURES = [
  ...["Match", "*Match", "**Match", "cup.Match", "*cup.Match", "[]*cup.Match", "a.b.Match", "...Match", "...cup.Match", "...*Match", "cup. Match", " cup .Match ", "cup.", ".Match", "2nd.Match", "2nd", "x2.Match", "_cup.Match", "Größe.Match", "Größe"],
  ...["T", "*T", "[]T", "T1", "K2", "T12", "Tx", "aT", "xT.Match", "T.Match", "cup.T", "cup.T2", "map[K]V", "map[string]Match", "Table[T]", "Table[Match]", "Table[cup.Match, int]", "_T", "T_", "éT", "Té", "1T", "T\u00a0"],
  ...["interface{}", "interface {}", "[]interface{}", "interface{ Play() }", "map[string]interface{}", "any", "cup.interface{}", "*interface{}", "interface{}interface{}"],
  ...["struct{}", "struct{ Id string }", "struct{ Side struct{ Id string } }", "map[string]struct{ Id string }", "chan struct{}", "struct{}Match", "Cup{}Match", "cup{}.Match", "a{b}c{d}e", "{", "}", "a}b", "{a{b}", "a{b", "a{b{c}d}e", "a{b}{c", "{}{}"],
  ...["func()", "func(order *Order) error", "func(order *Order, cup cup.Match) (Match, error)", "func(Match) error", "func(_ Match) _x", "error", "func", "cup.func", "functor Match error", "chan Match", "<-chan cup.Match", "chan<- error", "map[cup.Side]chan Match", "structure", "...", "....", "a...b", "a..b", "a.b.c.D", "a.1b", "1a.b"],
  ...["", " ", "\t\n", "*", "**", "* *Match", "[4]Match", "[]byte", "string", "\ufeffMatch"],
];

const MOUNTING = ["Mount", "mount", "Garage.Mount", "Garage.mount", "garage.", "Éclair", "_Mount", "", "Z"];

export const worlds = [
  {
    files,
    packages,
    ask: [
      ["packageDirectory", FILES, [...SOURCES, "example.com/shared", "example.com/shared/pad"]],
      ["importBindingNames", ["go"], [["club", "v2"], []], CLAUSES],
    ],
  },
  // no module at the root, two of one name and one with two roots
  {
    files,
    packages: [["go", "example.com/league", "kits"], ["go", "example.com/league", "kits_old"], ["go", "example.com/cup", "kits/cup"], ["go", "", "club"]],
    ask: [["packageDirectory", FILES, SOURCES]],
  },
  { files, ask: [["packageDirectory", ["main.go"], SOURCES]] },
  { files: [{ path: "main.go" }], ask: [["importKey", ["go"], ["fmt", "example.com/League/kit", "Example.com/league", ".", "./kit", "../kit", "", "example.com/KÜCHE"]]] },
  {
    files: [{ path: "kits.go" }],
    ask: [["collectionElementOf", ["go"], [...SHARED_TYPES, ...TYPES], USES], ["composedTypeOf", ["go"], [...SHARED_TYPES, ...TYPES, ...COMPOSED]]],
  },
  {
    files: [{ path: "match.go" }],
    ask: [
      ["typeKey", ["go"], [null, ...SHARED_TYPES, ...TYPES, ...SIGNATURES], [false, true]],
      ["typeNames", ["go"], [...SHARED_TYPES, ...TYPES, ...SIGNATURES]],
      ["packagePrivate", ["go"], ["play", "Play", "_play", "éplay", "Éplay", "", "2play", "z", "Z", "."]],
    ],
  },
  { files: [{ path: "keepers.go", classes: [...SERVICE_CLASSES, ...SERVICE_STRUCTS] }], ask: [["grpcServiceOf", FILES]] },
  {
    // What a library offers to other repositories: exported functions of packages that no import names.
    files: [
      { path: "main.go", imports: ["example.com/league/garage", "stadium", "example.com/xclub/kit", "example.com/kits/pad/"].map((source) => ({ source })), functions: ["Mount"] },
      ...["garage/cars.go", "stadium/seats.go", "club/kit/shirt.go", "kits/pad/pad.go", "arage/bay.go"].map((path) => ({ path, functions: MOUNTING })),
    ],
    ask: [["keepUncalledRoutes", FILES]],
  },
];
