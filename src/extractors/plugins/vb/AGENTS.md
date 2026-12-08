# VB plugin

Reads Visual Basic — VB.NET (`.vb`), VB6 (`.bas`, `.cls`, `.frm`) and VBScript (`.vbs`) — through the regex path (`RegexLangSpec` in [index.ts](index.ts); no grammar). Family `dotnet`, so bare-name import resolution trusts C# candidates and the other way round. The .NET-wide pieces (UI bridge, NuGet, service config) live in [../csharp/AGENTS.md](../csharp/AGENTS.md); cross-language mechanisms in [../AGENTS.md](../AGENTS.md).

## File map

- [manifest.ts](manifest.ts) — static tier (extensions, `caseInsensitiveNames`, `typesSpanFiles`, markers, `.cls` adoption by Apex).
- [index.ts](index.ts) — the `RegexLangSpec`: `.vbs` `topLevelCalls`, `notAfter` call patterns, attribute reading, logical statements; a parameter on a ` _`-continued header line is read by its name, not by the `_`.
- [control-flow.ts](control-flow.ts) — `blockDelta`/`blockClose`/`inlineGuard` for the shared regex CFG scanner.
- [routes.ts](routes.ts) — ASP.NET attribute routing in VB. [request-schema.ts](request-schema.ts) — wire shapes. [winforms-screens.ts](winforms-screens.ts) — designer-code screens. [data-sources.ts](data-sources.ts) — API call sites. [di.ts](di.ts) — container registrations and typed locals. [reachability.ts](reachability.ts) — C#-shaped model.
- [module-members.ts](module-members.ts) — `FileAnalysis.projectGlobals` (the public members of a VB.NET `Module`, the public procedures of a VB6 `.bas`, with `Attribute VB_Name` as the module name) and `markVbLocalCalls` (`CallInfo.boundLocally` for a call of a name the procedure declares or takes, `CallInfo.withMember` for `.Name(` in a `With` block; a type after `New` is never marked). `extractVbImplicitMembers` states `FileAnalysis.implicitMembers` for a VB6 `.frm`/`.ctl`/`.pag` (the intrinsic Form members `Show`, `Refresh`, `Print`, …). `extractVbOpenNamespaces` states `FileAnalysis.openNamespaces` (a file's `Namespace` blocks with every enclosing prefix, plus plain `Imports`) and a Module in a `Namespace` states `ProjectGlobal.namespace`. `vbBaseMembers` lists the members of the framework bases it knows (`Form`, `UserControl`, `Control`, `Window`, `Page`, plus the `Object` members) as `ClassInfo.baseMembers`; any other undeclared base stays unstated. `markVbAccessors` sets `FunctionInfo.accessor` on VB6 `Property Get` (`get`) and `Let` / `Set` (`set`; `Set` also `accessorObject`), and `markVbLocalCalls` sets `CallInfo.written` on a call that is an assignment's target (`Goals(club) = 3`; `"object"` for `Set Captain(slot) = x`); a procedure that both reads and writes one name (`n = Size()` then `Size() = n + 1`, or `.Size() = 2` in a `With Me` block; another `With` names another object's member) gets a second call row for the other kind (`addWrittenTwinRows`: the first site of each kind, never a procedure's own header lines, never a local, a module-level variable, a field of a type the file declares (unless a bare name is also one of the file's properties) or a name the procedure `ReDim`s, and none in a `.vb` file, whose property holds both accessors in one block), so each twin of a `Property Get` / `Let` pair is reached; a name the procedure only reads or only writes keeps its one row. A line continuing a statement (after ` _`) starts no assignment, except after `Then _` / `Else _`. A `.vbproj`'s `<Import Include="League.Rules" />` items are the project's `SubProject.implicitImports` (read with the MSBuild `<Using>` items by `projectFileUsings` in the NuGet manifest spec), and a Module in such a namespace is reached bare from every file of that project. Core decides which call reaches which.
- [meta.ts](meta.ts) — runtime tier.

Each file's header comment holds its rules.

## Rules

- A VB6 project file (`*.vbp`) is a sub-project root (kind `vb6`): module procedures are global to one project only.
- A VB project loads the C# plugin (its `dispatchLanguages`) so the UI-bridge resolver runs.
- `keywordEnd.alternativeArmRe` (`#Else`, `#ElseIf`): a header whose conditional-compile arm is followed by an arm repeating a header of the kind is alone in its arm and ends before the `#Else`; the repeated header (the other arm) carries the one body after `#End If`. Two `#If` arms repeating one `Function` header are so two overloads, not one function nested in the other.
- A `CallPattern` anchored at a statement start sets `notAfter` so continuation lines are not calls; keywords are case-insensitive everywhere.

## Language server

The Docker LSP image is the .NET one: Roslyn `Microsoft.CodeAnalysis.LanguageServer` via the `misterkiem/roslyn-plusvb` fork that patches VB libraries into the upstream server; one container serves both `.cs` and `.vb`, and (like jdtls) its network is `"bridge"` because it restores packages to type-check (offline it loses most reference answers). Details in [../../../lsp/AGENTS.md](../../../lsp/AGENTS.md).
