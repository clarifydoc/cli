/** Types as languages write them, for the crates that read the element of a collection out of one. */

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
