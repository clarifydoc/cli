import { FILES } from "../../link-plugins/tests/answers.mjs";
import { IMPORT_SOURCES } from "../../link-plugins/tests/import-sources.mjs";
import { SERVICE_CLASSES } from "../../link-plugins/tests/service-classes.mjs";
import { SHARED_TYPES, TUPLES, USES } from "../../link-plugins/tests/written-types.mjs";

/** Containers of the standard library, with what they hold as a value or by a pointer; maps, nested ones and near misses. */
const TYPES = [
  ...["std::vector<Club>", "vector<Club>", "const std::vector<Club>&", "std :: vector <Club> &", "std::vector<Club*>", "std::vector<Club *>", "std::vector<const Club*>", "std::vector<Club* const>", "std::vector<Club&>", "std::vector<class Club>", "vector<struct Club*>* const"],
  ...["std::vector<std::shared_ptr<Club>>", "std::vector<std::unique_ptr<Club>>", "std::list<std::weak_ptr<const Club>>", "std::vector<std::optional<Club>>", "std::vector<shared_ptr<Club*>>", "std::vector<shared_ptr<>>", "std::vector<std::vector<Club>>"],
  ...["std::array<Club, 11>", "std::set<Club, Less>", "std::vector<Club, Pool<Club>>", "std::span<Club, 11>", "std::span<Club>", "std::initializer_list<Club>", "std::valarray<Club>", "std::map<Boot, Club>", "std::vector<, Club>", "std::vector<>", "std::vector< >"],
  ...["std::vector<league::Club>", "std::vector<::league::Club>", "std::vector<::::Club>", "std::vector<league:Club>", "std::vector<int>", "std::vector<int*>", "std::vector<::int>", "std::vector<uint32_t>", "std::vector<int_t>", "std::vector<int8_t>", "std::vector<intx_t>", "std::vector<std::string>", "std::vector<stringy>"],
  ...["Vector<Club>", "my_std::vector<Club>", "squad<Club>", "&", "* &", "vector<Club>*", "vector<Club>**&", "vector<constant>", "<Club>", "vector<Club"],
];

/** Declared types as parameters and variables write them: numbers in each order, strings, pointers, arrays, templates, functions. */
const DECLARED = [
  ...["?", "->1:void", "", " ", "int", "unsigned", "signed", "unsigned int", "long", "long long", "long int", "long unsigned int", "unsigned long long", "short", "short int", "unsigned short", "char", "signed char", "unsigned char", "float", "double", "long double", "long Club", "int int"],
  ...["int8_t", "uint8_t", "std::int16_t", "uint16_t", "std::int32_t", "uint32_t", "wchar_t", "char16_t", "char32_t", "int64_t", "uint64_t", "size_t", "std::size_t", "::std::size_t", "ssize_t", "ptrdiff_t", "intptr_t", "uintptr_t", "bool", "boolean", "void", "object", "auto", "decltype(auto)", "decltype(kit)"],
  ...["std::string", "const std::string&", "std::string_view", "std::wstring", "u8string", "QString", "const QString &", "cstring", "string*", "std::string *"],
  ...["char*", "const char*", "const char *", "char const *", "char* const", "char**", "const char**", "unsigned char*", "wchar_t*", "int*", "int *", "int&", "int&&", "int**", "int * *", "int*&", "void*", "const void *", "void**", "size_t*", "Club*", "const Club *", "Club const*", "Club&", "const Club&", "Club&&", "Club**", "struct Club*", "enum Position", "class league::Club", "typename T::value_type"],
  ...["char[]", "const char[]", "int[]", "Club[]", "char*[]", "Club[][]", "[]", "unsigned char[]", "const Club*[]"],
  ...["std::vector<Club>", "const std::vector<Club>&", "std::vector<const Club*>", "std::vector< Club >*", "std::map<Boot, Club>", "std::vector<Club>::iterator", "std::function<void(int)>", "Box<int>", "Box<unsigned int>", "Box<int", "Box>int<", "vector<vector<Club>>"],
  ...["void (*)(int)", "void(int)", "int (*)[11]", "Club (*pick)(Boot*)", "league::Club", "::league::Club", "league::cup::Club", "league:::Club", "constant", "const_iterator", "classy", "my_struct", "volatile int", "static const int", "register char", "mutable Club", "toString", "constructor", "Clüb", "constClüb", "const\nClub", "union Kit*"],
];

export const worlds = [
  { files: [{ path: "kits.cpp" }], ask: [["collectionElementOf", ["cpp"], [...SHARED_TYPES, ...TYPES], USES], ["tupleElementsOf", ["cpp"], TUPLES], ["importKey", ["vcpkg", "conan"], IMPORT_SOURCES], ["overloadTypeKey", ["cpp"], DECLARED], ["misfitCheckedParam", ["cpp"], [...DECLARED, "int* ", "Club *\n"]], ["placeholderType", ["cpp"], DECLARED], ["knownForeignType", ["cpp"], ["Club", ""]]] },
  { files: [{ path: "keepers.cpp", classes: SERVICE_CLASSES }], ask: [["grpcServiceOf", FILES]] },
];
