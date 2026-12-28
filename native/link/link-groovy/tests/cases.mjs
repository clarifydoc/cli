/** Properties by one letter, by a word, and by names that no upper case begins. */
const PROPERTIES = ["kit", "k", "Kit", "_kit", "2nd", "élan", "ßkit", "ﬁeld", "\u{10428}kit", "\u{1f697}", "homeKit", ""];

/** Declared types: values and their boxes, arrays, annotations and closures. */
const DECLARED = [
  ...["", "->", "->1", "int", "Integer", "long", "Long", "short", "Short", "byte", "Byte", "float", "Float", "double", "Double", "char", "Character", "boolean", "Boolean", "String", "java.lang.String", "GString", "CharSequence", "Object", "def", "toString", "constructor", "Club", "league.Club", "Club?"],
  ...["int[]", "int [ ]", "int[][]", "int...", "String...", "Integer[]", "List<Club>", "List<Club>[]", "Map<Boot, List<Club>>", "Club[]<Boot>", "Club[]...", "Club...[]", "[]", "...", "Map.Entry<Club, Boot>", "Club<\nBoot>"],
  ...["Closure", "Closure<Club>", "groovy.lang.Closure", "Closure[]", "Closure<Club>[]", "@DelegatesTo(Club) Closure", "@DelegatesTo(value = Club, strategy = 1)Closure<Kit>", "@Nullable String", "@league.Kit int", "@Kit", "@Kit(a", "@ Club"],
];
/** Classes near `Throwable` and far from it, and names that the table leaves out. */
const LIBRARY_CLASSES = ["Throwable", "Exception", "NumberFormatException", "SQLWarning", "Club", "List", ""];

export const worlds = [{ files: [{ path: "Kits.groovy" }], ask: [["beanPropertyReads", ["groovy"], PROPERTIES], ["overloadTypeKey", ["groovy"], DECLARED], ["libraryAncestors", ["groovy"], LIBRARY_CLASSES]] }];
