# Solidity plugin

Reads `.sol` source with a regex front end (`RegexLangSpec`, `index.ts`, `family: solidity`). No project marker: a Foundry or Hardhat
project sits beside the frontend that calls it, whose own manifest roots it. No tree-sitter grammar is used (none on npm loads under
web-tree-sitter 0.27, see the grammar-viability rule in [../AGENTS.md](../AGENTS.md)).

## Structure

- `contract` / `abstract contract` / `library` are classes, `interface` an interface class; `is A, B(args)` are the bases, read across lines from the header (the first that does not read as `IName` is the superclass, the rest are implemented; the manifest sets `multipleInheritance` and `rightmostBaseFirst`, so a member is looked up along the C3 order of the base list reversed: `contract Striker is Kit, Boots` takes `Boots.wear` before `Kit.wear`). Structs, enums, errors and modifiers are not read yet.
- `function`, `constructor` (named after its contract, as the linker expects), `receive` and `fallback` are methods; a function outside any contract is a free function. `blockEnds` ends a declaration at the `}` matching its `{`, or at the `;` of a bodiless one (an interface, an abstract function); strings are blanked before counting braces.
- `refineFunction` reads the header after the parameter list: visibility (`internal` / `private` are not exported), `returns (…)` as `returnType`, and `view` / `pure` / `payable`, `virtual`, `override(…)` and each modifier invocation (`onlyOwner`, `nonReentrant`) as `decorators`. Mutability is the only read/write fact the language states; there is no data source or mutation row for it.
- A storage variable at the contract's own depth is a property (`mapping(…)` types, `constant`, `immutable`); a variable with no visibility word is internal (no getter), only a `public` one gets a synthetic getter method (`FunctionInfo.synthetic`, params the mapping's keys), which is what a frontend's `functionName: "balance"` reaches. An `event` is a name in `ClassInfo.events`; `emit` and `revert` are no calls.
- `solidityBlank` blanks comments before any reading (strings stay: an import path is one).

## Calls and imports

- A call is a dotted name (`Table.points`, `club.call{value: 1}(…)`), `new Club(…)` (the constructor), or `Type(x).method(…)` (named `Type.method`). An undotted capitalized name without `new` is a cast or a struct literal, never a call; `require`, `abi.*`, `msg.*`, value types and keywords are dropped.
- Imports: `import "./x.sol";`, `import "./x.sol" as X;`, `import {A, B as C} from "./x.sol";`, `import * as X from "./x.sol";`; a remapped or package path (`@openzeppelin/…`, `forge-std/…`) is external.

## Frontend join

The join lives in the JavaScript plugin ([../javascript/contract-calls.ts](../javascript/contract-calls.ts)): it states what a frontend names (`functionName`, the ABI) and resolves it against the classes and methods this plugin produces, so changing a class name, a method's `isExported` or the getter methods here changes what links.
