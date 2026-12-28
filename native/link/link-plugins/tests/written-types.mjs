/** Types as languages write them, for the crates that read an element, a value or a list of types out of one. */

/** What is done with a value of the type: nothing in particular, or one of `ElementUse`. */
export const USES = [null, "iterated", "dereferenced", "received"];

/** The spellings that the reader in `link-shared` knows, and near misses of each. */
export const SHARED_TYPES = [
  ...["", " ", "Club", "Club?", "*Club", "Club[]", "Club []", " Club[] ", "readonly Club[]", "(readonly Club)[]", "(Club)[]", "(\nClub)[]", "(Club | null)[]", "(() => Club)[]", "Club[][]", "Box<Club>[]", "[]"],
  ...["[]Club", "[]*Club", "[]**Club", "[11]Club", "[11] league.Club", "[n]Club", "[][]Club", "[11]", "[ ]Club", "[] Club\nBoot", "[Club]", "[Club, Boot]"],
  ...["List<Club>", "List <Club>", "java.util.List<Club>", "List.<Club>", ".List<Club>", "List<Club>?", "List<Club?>", "List<Club>??", "List<>", "List<", "List", "List< >", "List<Club, Boot>", "List<Club,>", "List<List<Club>>", "List<league.Club>", "List<League::Club>", "List<League\\Club>"],
  ...["Array<readonly Club>", "Set<Club>", "Map<Boot, Club>", "Squad<Club>", "Seq[Club]", "IEnumerable<Club>", "MutableList<Club>", "Stream<Club>", "Iterator<Club>", "List<Club]", "List[Club>", "List<{ club: Club }>", "List<Club & Boot>", "List<Clüb>"],
  ...["list[Club]", "list['Club']", 'list["Club"]', `list['Club"]`, "list['Club?']", "list['league Club']", "tuple[Club, ...]", "tuple[Club]", "tuple[Club, Boot]", "Tuple[..., Club]", "list[Club, ...]", "dict[str, Club]"],
  ...["Optional[list[Club]]", "Optional[Club]", "Optional[]", "Optional[\nlist[Club]]", "Optional[ list[Club] ]", "Optional[Club[]]", "list[Optional[Club]]"],
  ...["Club[] | null", "null | Club[]", "Club[] | undefined | None", "Club[] | Boot[]", "|", "| Club[]", "None", "Club[] | Null", "Optional[Club | None]"],
  ...["typing.List[Club]", "collections.abc.Iterable[Club]", "collections.deque[Club]", "collections.abc.collections.Set[Club]", "retyping.List[Club]", "typing.Optional[typing.List[typing.Club]]", "list[retyping.Club]", "typing.readonly Club[]"],
];

/** Steps of a chain by name: those that take a value out in one of the languages, and names that take nothing out in any. */
export const STEPS = ["join", "get", "orElseThrow", "block", "await", "value", "Value", "CurrentValue", "first", "last", "randomElement", "popLast", "removeFirst", "removeLast", "[]", "", "toString", "promote"];
/** How such a step is written. */
export const FORMS = ["call", "member", "index"];

/** Declared types that a step may take a value out of, and near misses of each: a value in a wrapper, an element of a list, of a map and of an array. */
export const VALUES = [
  ...["", "Club", "Club>", "<Club>", "<Club>>", " Optional<Club> ", "Optional <Club>", "java.util.Optional<Club>", "kit::Optional<Club>", "Optional<List<Club>>", "Optional<Club, Boot>", "Optional<>", "Optional<Club>?", "optional<Club>"],
  ...["CompletableFuture<Club>", "Future<Club>", "Provider<? extends Club>", "Supplier<Club>", "Mono<Club>", "Deferred<Club>", "Lazy<Club>", "IOptions<Club>", "IOptionsSnapshot<Club>", "IOptionsMonitor<league.Club>", "Box<Club>"],
  ...["List<Club>", "List<? extends Club>", "List<out Club>", "List<?>", "List<List<Club>>", "java.util.ArrayList<Club>", "List<Club, Boot>", "Array<Club>", "Set<Club>", "final List<Club>", "MutableList<Club?>"],
  ...["Map<Boot, Club>", "Map<Boot, ? super Club>", "Map<Boot>", "MutableMap<in Boot, out Club>", "Map<Boot, *>", "Map<Boot, Club[]>"],
  ...["Club[]", "Club []", "league.Club[]", "Club[][]", "List<Club>[]", "[]"],
];

/** Types that a value is taken apart by, as the languages write them, and near misses of each. */
export const TUPLES = [
  ...["", "Club", "[Club, Player]", "readonly [Club, Player]", "readonly[Club, Player]", "[club: Club, player: Player]", "[club?: Club, player: Player]", "[club : Club, $p1:Player[]]", "[1club: Club, Player]", "[Club, Player][]", "[Club][Player]", "[Club]", "[]", "[Club, ]"],
  ...["[Club, ...Player[]]", "[Club, Player?]", "[() => Club, Map<Club, Player>]", "[{ club: Club, kit: Kit }, Player]", "[club: { kit: Kit }, Player]", "Club[]"],
  ...["(Club, Player)", " ( Club , Player ) ", "(Club club, Player player)", "(Club)", "(Club, Player)?", "(Club, Player).Kit(Boot)", "((Club, Player), Kit)", "(Dictionary<string, Club> byName, Kit[] kits)", "(Dictionary<string, Club>, Kit)", "(ref Club, in Player)", "(ref Club club, xin Player)", "(Club,)", "(, Club)", "()", "(int? club, Kit [] kits)", "(Club, Player"],
  ...["(club: Club, player: Player)", "(club : Club, _ kit: Kit)", "(done: (Club) -> Void, club: Club)", "(A, B) -> (C)", "((Club) -> Kit, Player)", "(Club \u2192 Kit, Player)", "(club:, Kit)", "(kits: [Kit: Boot], [Kit])"],
  ...["Pair<Club, Player>", "Pair<Club, Player>?", "kotlin.Pair<out Club, List<Player>?>", "Pair<Club, *>", "Pair<Club>", "Triple<Club, Player, Kit>", "Triple<Club, Player>", "Pair<Club, (Player) -> Kit>", "Pair<Club??, Kit>", "Pair<List<Kit> , Kit<>>", "Tuple<Club, Player>", "System.ValueTuple<Club, Player>", "ValueTuple<Club>"],
  ...["std::pair<Club, Player>", "const std::pair<Club, Player>&", "std :: tuple<Club, Player, Kit> &&", "pair<Club, Player> & &", "std::map<Club, Player, Less<Club>>", "unordered_map <Club, Player>", "multimap<Club>", "std::tuple<Club, >", "std::tuple<>", "std::vector<Club>", "constpair<Club, Kit>", "std::pair<Club, Player>*", "boost::map<Club, Kit>", "std::tuple<void(int, Club), Kit>", "std::tuple<Kit[2, 3], Club>"],
  ...["tuple[Club, Car]", "Tuple[Club, Car]", "typing.Tuple[Club, Car]", "tuple[Club, ...]", "tuple[Club, Car, ...]", "tuple[...]", "tuple[Club]", "list[Club]", "List[Club, Car]", "Sequence[Club]", "tuple[Club, *Rest]", "tuple[]", "tuple[ ]", "TUPLE[Club, Car]", "set[Club]", "dict[str, Club]"],
  ...["Optional[tuple[Club, Car]]", "tuple[Club, Car] | None", "None | tuple[Club, Car]", "Union[tuple[Club, Car], None]", "Union[tuple[Club, Car], Kit]", "typing.Optional[list[Club] | None]", "'tuple[Club, Car]'", "\"list['Club']\"", "tuple['Club', \"Car\"]", "tuple['Club\", Car]", "'tuple[Club]\"", "Optional['tuple[Club, Car]']", "tuple[Optional[Club], Club | None]", "None", "'", "tuple['Kit\nCar', Club]"],
];
