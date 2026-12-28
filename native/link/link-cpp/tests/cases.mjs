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
  ...["void (*)(int)", "void(int)", "int (*)[11]", "Club (*pick)(Boot*)", "league::Club", "::league::Club", "league::cup::Club", "league:::Club", "std:::Club", "::std:::string", "std:::vector<Club>", "std:::league::Club", ":::Club", "constant", "const_iterator", "classy", "my_struct", "volatile int", "static const int", "register char", "mutable Club", "toString", "constructor", "Clüb", "constClüb", "const\nClub", "union Kit*"],
];

/** Parameters and aliases with each place for a `const`, and pointers that own what they reach. */
const BOUND = [
  ...["Kit&", "Kit &", "const Kit&", "Kit const&", "Kit const &", "Kit&&", "const Kit&&", "Kit& &", "Kit&&&", "Kit & ", "Kit&\n", "&", "const&", "constKit&", "Kit* &", "Kit* const&", "const Kit*&", "const Kit* const &", "Kit const*&&", "T&&", "T &&", "T&& ", "_T1&&", "1T&&", "league::T&&", "const T&&", "T...&&"],
  ...["std::vector<Kit>&", "const std::vector<const Kit>&", "std::vector<const Kit>&", "std::vector<const Kit&>", "std::function<void(int)>&", "void (&)(int)", "void (*&)(int)", "int (&)[11]", "Box<int>const&", "std::vector<Kit*>&", "std::vector<Kit> const * &"],
  ...["Kit*const", "Kit * volatile", "Kit* __restrict", "Kit* __restrict__ const", "Kit* restrict", "Kit* kit", "Kit*[]", "Kit const *", "constant*", "volatile Kit*", "const Kit * *", "std::vector<const Kit>*", "*", "**", "Kit*,"],
  ...["std::shared_ptr<Kit>", "std::unique_ptr<const Kit>", "unique_ptr<Kit const>", "const std::shared_ptr<Kit>&", "std::shared_ptr<Kit> const", "std::unique_ptr<const Kit, Closer>", "std::unique_ptr<Bag<const Kit>>", "std::unique_ptr<const Bag<Kit>>", "QPointer <Kit>", "my_unique_ptr<Kit>", "league unique_ptr<const Kit>", "weak_ptr<Kit>", "shared_ptr<>", "shared_ptr<Kit>*", "shared_ptr<constant>", "not_null<Kit*>", "not_null<const Kit*>", "scoped_refptr<Kit> &", "QSharedPointer<Kit>", "QScopedPointer<Kit>", "intrusive_ptr<Kit>", "ComPtr<Kit>", "CComPtr<Kit>", "observer_ptr<Kit>", "shared_ptr<a;b>"],
  ...["Bench<const Kit>", "std::add_const_t<Kit>", "add_const_t <Kit>", "kit_t", "typename T::reference", "typename T::kit", "auto", "autoKit", "decltype(kit)", "T::const_reference", "T::pointer", "T::pointers", "T::type", "T::typed", "T:: type", "T::reference_wrapper", "Kit(Boot)", "Kit[11]"],
];
/** Template arguments as calls write them: values, types, names that may be either, and expressions. */
const TEMPLATE_ARGUMENTS = [
  ...["&kick", "& kick", "3", "-1", "- 1", "-x", "0x1F", "3 + 4", "true", "false", "trueish", "true && x", "nullptr", "nullptr_t", '"kit"', "'k'", "sizeof(T)", "sizeof (T)", "sizeof...(Ts)", "sizeof ... (Ts)", "sizeof(T) * 2", "sizeof(f(T))", "sizeofKit", "sizeof", "alignof(T)", "alignof(T) + 1"],
  ...["Trait<T>::value", "Trait<T>::value ", "Trait::value", "value", "is_kit_v<T>", "kit_v", "Trait<T>::type", "N & 1", "A < B", "A > B", "A < B > C", "Kit<Boot<Club>>", "Kit<Boot>::Lace", "Kit<Boot", ">", "std::vector<Kit>", "<Kit>"],
  ...["int", "unsigned", "unsigned int", "const int", "long long", "signed char", "double", "float", "bool", "void", "auto", "wchar_t", "size_t", "uint8_t", "int32_t", "std::size_t", "integer", "int_t", "volatile short", "constant int", "Kit", "league::Kit", "const Kit", "Kit const", "Kit const volatile", "Kit*", "Kit *", "Kit&", "Kit&&", "const Kit* const&", "Kitconst", "const", "*", " ", "", "Kit[11]", "Kit(int)", "kit()", "N + 1", "!N", "ünit"],
];
const BRACED = ["std::initializer_list<Club>", "initializer_list<Club>", "const std::initializer_list <Club>&", "::std::initializer_list<Club>", "const ::initializer_list<Club>", "constinitializer_list<Club>", "initializer_list", "my_initializer_list<Club>", " initializer_list<Club>", "std::vector<initializer_list<Club>>"];

export const worlds = [
  { files: [{ path: "kits.cpp" }], ask: [["collectionElementOf", ["cpp"], [...SHARED_TYPES, ...TYPES], USES], ["tupleElementsOf", ["cpp"], TUPLES], ["importKey", ["vcpkg", "conan"], IMPORT_SOURCES], ["overloadTypeKey", ["cpp"], DECLARED], ["forwardedParameter", ["cpp"], [...DECLARED, ...BOUND]], ["parameterBinding", ["cpp"], [...DECLARED, ...BOUND]], ["pointeeConst", ["cpp"], [...DECLARED, ...BOUND]], ["aliasedValue", ["cpp"], [...DECLARED, ...BOUND]], ["templateArgumentKind", ["cpp"], [...TEMPLATE_ARGUMENTS, ...DECLARED]], ["bracedListType", ["cpp"], BRACED], ["misfitCheckedParam", ["cpp"], [...DECLARED, "int* ", "Club *\n"]], ["placeholderType", ["cpp"], DECLARED], ["knownForeignType", ["cpp"], ["Club", ""]]] },
  { files: [{ path: "keepers.cpp", classes: SERVICE_CLASSES }], ask: [["grpcServiceOf", FILES]] },
];
