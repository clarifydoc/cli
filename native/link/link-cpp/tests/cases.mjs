import { IMPORT_SOURCES } from "../../link-plugins/tests/import-sources.mjs";
import { SHARED_TYPES, USES } from "../../link-plugins/tests/written-types.mjs";

/** Containers of the standard library, with what they hold as a value or by a pointer; maps, nested ones and near misses. */
const TYPES = [
  ...["std::vector<Club>", "vector<Club>", "const std::vector<Club>&", "std :: vector <Club> &", "std::vector<Club*>", "std::vector<Club *>", "std::vector<const Club*>", "std::vector<Club* const>", "std::vector<Club&>", "std::vector<class Club>", "vector<struct Club*>* const"],
  ...["std::vector<std::shared_ptr<Club>>", "std::vector<std::unique_ptr<Club>>", "std::list<std::weak_ptr<const Club>>", "std::vector<std::optional<Club>>", "std::vector<shared_ptr<Club*>>", "std::vector<shared_ptr<>>", "std::vector<std::vector<Club>>"],
  ...["std::array<Club, 11>", "std::set<Club, Less>", "std::vector<Club, Pool<Club>>", "std::span<Club, 11>", "std::span<Club>", "std::initializer_list<Club>", "std::valarray<Club>", "std::map<Boot, Club>", "std::vector<, Club>", "std::vector<>", "std::vector< >"],
  ...["std::vector<league::Club>", "std::vector<::league::Club>", "std::vector<::::Club>", "std::vector<league:Club>", "std::vector<int>", "std::vector<int*>", "std::vector<::int>", "std::vector<uint32_t>", "std::vector<int_t>", "std::vector<int8_t>", "std::vector<intx_t>", "std::vector<std::string>", "std::vector<stringy>"],
  ...["Vector<Club>", "my_std::vector<Club>", "squad<Club>", "&", "* &", "vector<Club>*", "vector<Club>**&", "vector<constant>", "<Club>", "vector<Club"],
];

export const worlds = [{ files: [{ path: "kits.cpp" }], ask: [["collectionElementOf", ["cpp"], [...SHARED_TYPES, ...TYPES], USES], ["importKey", ["vcpkg", "conan"], IMPORT_SOURCES]] }];
