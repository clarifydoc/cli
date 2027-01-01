//! Functions that a library is given, by the option each stands at.
//!
//! `const table = useVueTable({ onPaginationChange: (page) => loadPage(page) })` runs the option when the page calls
//! `table.nextPage()`, and no call in the text says so. Which method runs which option is known here for each library. Only what
//! the text states counts: the factory is imported from the package of the library, and the options are an object that is written
//! at the call.
//!
//! The object is held as `table.nextPage`, what it hands out as `table.column.toggleSorting`, and a name that is taken out of it
//! as a holder of its own with one method: `const { mutate } = useMutation(…)` gives `mutate.mutate`. A name that an iteration
//! over what the object hands out binds is another name for it.

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};

use crate::index::{HeldName, Index, NamesFunction};
use crate::node_utils::{is_name, key_text};
use crate::reactive_cells::parts::arguments_of;
use crate::records::{Call, Function, FunctionProp, Keyed, Text};
use crate::shared::node_helpers::{is_function, unquoted};
use crate::syntax::{fields, kinds, Steps};
use crate::wrapped_functions::is_function_expression;

#[derive(Clone, Copy)]
pub struct ImportedBinding<'t> {
    pub imported: &'t str,
    pub source: &'t str,
}
#[derive(Clone)]
pub struct LibraryObjectMember<'t> {
    pub method: Text<'t>,
    pub name: Text<'t>,
    pub node: Node<'t>,
    pub option: Text<'t>,
}
pub struct LibraryObject<'t> {
    pub holder: Text<'t>,
    pub members: Vec<LibraryObjectMember<'t>>,
}
/// A member of an object of a library, and the function that it runs.
#[derive(Debug, Clone, PartialEq)]
pub struct LibraryMethod<'t> {
    pub method: Text<'t>,
    pub name: Text<'t>,
}

/// Options with the methods that run each.
type Runs = &'static [(&'static str, &'static [&'static str])];

/// What a library runs of the options that its factories are given.
struct Library {
    /// Whether a module is a package of it.
    exports: fn(&str) -> bool,
    factories: &'static [&'static str],
    runs: Runs,
    /// The option that runs where the one of a method is not written, and the methods that run it in any case.
    fallback: Option<(&'static str, &'static [&'static str])>,
    /// The same for what the object hands out, by the name under which that is held.
    members: &'static [(&'static str, Runs)],
}

fn exports_table(source: &str) -> bool {
    js_regex!(r"^@tanstack\/(?:(?:vue|react|solid|angular|lit|qwik|preact|svelte)-)?table(?:-core)?$").test(source)
}

fn exports_query(source: &str) -> bool {
    js_regex!(r"^@tanstack\/(?:react|vue|solid|svelte|angular|preact)-query$|^react-query$").test(source)
}

// port: src/extractors/plugins/javascript/library-callbacks.ts#tableFeature@0d3fe9145cbf
// port: src/extractors/plugins/javascript/library-callbacks.ts#LIBRARY_OBJECTS@89ead951df4d
// port: src/extractors/plugins/javascript/library-callbacks.ts#TABLE_MEMBERS@dfb4d0394219
const LIBRARIES: &[Library] = &[
    Library {
        exports: exports_table,
        factories: &["useVueTable", "useReactTable", "createSolidTable", "createSvelteTable", "createAngularTable", "useQwikTable", "createTable"],
        runs: &[
            (
                "onPaginationChange",
                &[
                    "setPagination",
                    "resetPagination",
                    "setPageIndex",
                    "resetPageIndex",
                    "setPageSize",
                    "resetPageSize",
                    "nextPage",
                    "previousPage",
                    "firstPage",
                    "lastPage",
                ],
            ),
            ("onSortingChange", &["setSorting", "resetSorting"]),
            ("onColumnFiltersChange", &["setColumnFilters", "resetColumnFilters"]),
            ("onGlobalFilterChange", &["setGlobalFilter", "resetGlobalFilter"]),
            ("onRowSelectionChange", &["setRowSelection", "resetRowSelection", "toggleAllRowsSelected", "toggleAllPageRowsSelected"]),
            ("onColumnVisibilityChange", &["setColumnVisibility", "resetColumnVisibility", "toggleAllColumnsVisible"]),
            ("onExpandedChange", &["setExpanded", "resetExpanded", "toggleAllRowsExpanded"]),
            ("onColumnOrderChange", &["setColumnOrder", "resetColumnOrder"]),
            ("onColumnPinningChange", &["setColumnPinning", "resetColumnPinning"]),
            ("onRowPinningChange", &["setRowPinning", "resetRowPinning"]),
            ("onColumnSizingChange", &["setColumnSizing", "resetColumnSizing"]),
            ("onColumnSizingInfoChange", &["setColumnSizingInfo", "resetHeaderSizeInfo"]),
            ("onGroupingChange", &["setGrouping", "resetGrouping"]),
        ],
        fallback: Some(("onStateChange", &["setState", "reset"])),
        members: &[
            (
                "column",
                &[
                    ("onSortingChange", &["toggleSorting", "clearSorting", "getToggleSortingHandler"]),
                    ("onColumnVisibilityChange", &["toggleVisibility", "getToggleVisibilityHandler"]),
                ],
            ),
            (
                "row",
                &[
                    ("onRowSelectionChange", &["toggleSelected", "getToggleSelectedHandler"]),
                    ("onExpandedChange", &["toggleExpanded", "getToggleExpandedHandler"]),
                ],
            ),
        ],
    },
    Library {
        exports: exports_query,
        factories: &["useMutation", "createMutation", "injectMutation"],
        runs: &[("mutationFn", &["mutate", "mutateAsync"])],
        fallback: None,
        members: &[],
    },
    Library {
        exports: exports_query,
        factories: &["useQuery", "createQuery", "injectQuery", "useSuspenseQuery"],
        runs: &[("queryFn", &["refetch"])],
        fallback: None,
        members: &[],
    },
    Library {
        exports: exports_query,
        factories: &["useInfiniteQuery", "createInfiniteQuery", "injectInfiniteQuery", "useSuspenseInfiniteQuery"],
        runs: &[("queryFn", &["refetch", "fetchNextPage", "fetchPreviousPage"])],
        fallback: None,
        members: &[],
    },
    Library {
        exports: |source| source == "formik",
        factories: &["useFormik"],
        runs: &[("onSubmit", &["handleSubmit", "submitForm"]), ("onReset", &["handleReset", "resetForm"])],
        fallback: None,
        members: &[],
    },
];

// port: src/extractors/plugins/javascript/library-callbacks.ts#unwrap@585d4c60bbc5
// port: src/extractors/plugins/javascript/library-callbacks.ts#WRAPPERS@271bc0736f60
fn unwrap(node: Option<Node<'_>>) -> Option<Node<'_>> {
    let k = kinds();
    node?.under(&[k.parenthesized_expression, k.as_expression, k.satisfies_expression, k.non_null_expression])
}

fn import_statements<'t>(index: &Index<'t>) -> impl Iterator<Item = Node<'t>> {
    index.tree.root().named_children().filter(|statement| statement.is(kinds().import_statement))
}

/// The module of an import, where it names one.
fn module_of(statement: Node<'_>) -> Option<&str> {
    statement.text_of(fields().source).map(unquoted).filter(|source| !source.is_empty())
}

/// What the imports by name of a file bind.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#importsOf@f656de5886e8
pub fn imported_bindings<'t>(index: &Index<'t>) -> LookupMap<&'t str, ImportedBinding<'t>> {
    let f = fields();
    let mut bindings = LookupMap::new();
    for statement in import_statements(index) {
        let Some(source) = module_of(statement) else { continue };
        for specifier in index.below(statement, kinds().import_specifier) {
            if let Some(imported) = specifier.text_of(f.name).filter(|name| !name.is_empty()) {
                bindings.insert(specifier.text_of(f.alias).unwrap_or(imported), ImportedBinding { imported, source });
            }
        }
    }
    bindings
}

/// The module that an import takes a name from, and what the module calls it.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#importedBinding@8e7047c30967
pub fn imported_binding<'t>(index: &Index<'t>, local: &str) -> Option<ImportedBinding<'t>> {
    index.imported_bindings().get(local).copied()
}

/// The module whose default is imported under a name.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#defaultImportSource@e8003bd4261a
pub fn default_import_source<'t>(index: &Index<'t>, local: &str) -> Option<&'t str> {
    index.default_imports().get(local).copied()
}

pub fn default_imports<'t>(index: &Index<'t>) -> LookupMap<&'t str, &'t str> {
    let mut defaults = LookupMap::new();
    for statement in import_statements(index) {
        let clause = statement.named_children().find(|child| child.is(kinds().import_clause));
        let name = clause.and_then(|clause| clause.named_children().find(|child| child.is(kinds().identifier)));
        if let (Some(source), Some(name)) = (module_of(statement), name) {
            defaults.insert(name.text(), source);
        }
    }
    defaults
}

/// The library that a name comes from as one of its factories.
fn library_of(binding: &ImportedBinding) -> Option<&'static Library> {
    LIBRARIES.iter().find(|library| library.factories.contains(&binding.imported) && (library.exports)(binding.source))
}

/// A call that makes an object of a library: the factory as the package calls it, and the options that are written.
struct Built<'t> {
    library: &'static Library,
    factory: &'t str,
    options: Node<'t>,
}

/// `useVueTable({ … })`, and `createAngularTable(() => ({ … }))`.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#libraryObjectCall@3830e409ce59
fn library_object_call<'t>(index: &Index<'t>, call: Option<Node<'t>>) -> Option<Built<'t>> {
    let (k, f) = (kinds(), fields());
    let call = call.filter(|call| call.is(k.call_expression))?;
    let binding = index.imported_bindings().get(call.child_of(f.function, k.identifier)?.text())?;
    let library = library_of(binding)?;
    let mut options = unwrap(arguments_of(call).next())?;
    if is_function_expression(options) {
        options = unwrap(options.child(f.body))?;
    }
    options.is(k.object).then_some(Built { library, factory: binding.imported, options })
}

/// An option of such a call that the library runs, and the methods that run it.
struct Stated<'t> {
    option: Text<'t>,
    value: Node<'t>,
    methods: Vec<Text<'t>>,
}

// port: src/extractors/plugins/javascript/library-callbacks.ts#statedCallbacks@d33e60d7702e
fn stated_callbacks<'t>(index: &Index<'t>, built: &Built<'t>) -> Vec<Stated<'t>> {
    let (k, f, library) = (kinds(), fields(), built.library);
    let mut written: Vec<(Text, Node)> = Vec::new();
    for member in built.options.named_children() {
        if member.is(k.shorthand_property_identifier) {
            written.push((member.text().into(), member));
        } else if member.is(k.pair) {
            let key = key_text(index, member.child(f.key)).filter(|key| !key.is_empty());
            written.extend(key.zip(unwrap(member.child(f.value))));
        }
    }
    let is_written = |option: &str| written.iter().any(|(name, _)| name == option);
    let of_members = |is_wanted: &dyn Fn(&str) -> bool| -> Vec<Text<'t>> {
        let runs = library.members.iter().flat_map(|(path, runs)| runs.iter().map(move |(option, methods)| (path, option, methods)));
        runs.filter(|(_, option, _)| is_wanted(option))
            .flat_map(|(path, _, methods)| methods.iter().map(move |method| format!("{path}.{method}").into()))
            .collect()
    };
    let mut stated = Vec::new();
    for (option, value) in &written {
        let mut methods: Vec<Text>;
        if let Some((_, own)) = library.runs.iter().find(|(name, _)| name == option) {
            methods = own.iter().map(|method| (*method).into()).collect();
            methods.extend(of_members(&|name| name == option));
        } else if let Some((_, own)) = library.fallback.filter(|(name, _)| name == option) {
            let unclaimed = library.runs.iter().filter(|(name, _)| !is_written(name)).flat_map(|(_, methods)| *methods);
            methods = own.iter().chain(unclaimed).map(|method| (*method).into()).collect();
            methods.extend(of_members(&|name| !is_written(name)));
        } else {
            continue;
        }
        stated.push(Stated { option: option.clone(), value: *value, methods });
    }
    stated
}

/// The name of a function that is written as an option of a library: `<useVueTable:onPaginationChange@21>`.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#libraryCallbackName@7c08ddcbbda1
pub fn library_callback_name<'t>(index: &Index<'t>, function: Node<'t>) -> Option<Text<'t>> {
    if !index.library_factory() {
        return None;
    }
    let (k, f) = (kinds(), fields());
    let pair = function.parent().filter(|pair| pair.is(k.pair) && unwrap(pair.child(f.value)) == Some(function))?;
    let key = key_text(index, pair.child(f.key)).filter(|key| !key.is_empty())?;
    // The object, then the call that it is the options of: `f({ … })`, `f(() => ({ … }))`.
    let object = pair.parent()?;
    let arguments = std::iter::once(object).chain(object.around()).take(5).find(|node| node.is(k.arguments))?;
    let built = library_object_call(index, arguments.parent()).filter(|built| built.options == object)?;
    let is_stated = stated_callbacks(index, &built).iter().any(|stated| stated.option == key && stated.value == function);
    is_stated.then(|| format!("<{}:{key}@{}>", built.factory, index.line(function)).into())
}

/// `const table = useVueTable({ onPaginationChange: … })`: the name, and for each method what it runs. A value that is neither a
/// function nor the name of one is left out.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#libraryObjectMembers@8120f6b4c55d
pub fn library_object_members<'t>(
    index: &Index<'t>,
    declarator: Node<'t>,
    held_name: HeldName<'_, 't>,
    names_function: NamesFunction<'_, 't>,
) -> Option<LibraryObject<'t>> {
    let (k, f) = (kinds(), fields());
    if !index.library_factory() || !declarator.is(k.variable_declarator) {
        return None;
    }
    let holder = declarator.child_of(f.name, k.identifier)?.text();
    let built = library_object_call(index, unwrap(declarator.child(f.value)))?;
    let mut members = Vec::new();
    for stated in stated_callbacks(index, &built) {
        let Some(name) = callback_name(index, stated.value, held_name, names_function) else { continue };
        let option: Text = format!("{}:{}", built.factory, stated.option).into();
        members.extend(stated.methods.into_iter().map(|method| LibraryObjectMember { method, name: name.clone(), node: stated.value, option: option.clone() }));
    }
    (!members.is_empty()).then(|| LibraryObject { holder: holder.into(), members })
}

/// The function that is the value of an option: one that is written there, or one that it names.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#callbackName@1dd738502ebc
fn callback_name<'t>(index: &Index<'t>, value: Node<'t>, held_name: HeldName<'_, 't>, names_function: NamesFunction<'_, 't>) -> Option<Text<'t>> {
    let k = kinds();
    let name = if is_function_expression(value) {
        held_name(value)
    } else if value.is(k.member_expression) {
        imported_member_name(index, value)
    } else {
        let is_named = value.is_one_of(&[k.identifier, k.shorthand_property_identifier]) && names_function(value, value.text());
        is_named.then(|| value.text().into())
    };
    name.filter(|name| !name.is_empty())
}

/// The names that the imports of a file bind.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#importedLocals@9017a9ba2260
pub fn imported_locals<'t>(index: &Index<'t>) -> LookupSet<&'t str> {
    let (k, f) = (kinds(), fields());
    let names = import_statements(index).flat_map(|statement| statement.and_below().filter(|node| node.is_one_of(&[k.identifier, k.import_specifier])));
    names
        .filter_map(|name| {
            if name.is(k.import_specifier) {
                name.child(f.alias).or_else(|| name.child(f.name)).map(Node::text)
            } else {
                (!name.parent().is_some_and(|around| around.is(k.import_specifier))).then(|| name.text())
            }
        })
        .collect()
}

/// `Gateway.closeClub`, a member of a name that the file imports: the name that a call of it would have.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#importedMemberName@31bf35f7c833
fn imported_member_name<'t>(index: &Index<'t>, member: Node<'t>) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let object = member.child_of(f.object, k.identifier)?.text();
    let property = member.child_of(f.property, k.property_identifier)?.text();
    let is_free = index.imported_locals().contains(object) && !member.around().any(|around| takes_name(index, around, object));
    is_free.then(|| format!("{object}.{property}").into())
}

/// Whether a function has a parameter of this name.
fn takes_name<'t>(index: &Index<'t>, function: Node<'t>, name: &str) -> bool {
    let f = fields();
    is_function(function) && function.child(f.parameters).or_else(|| function.child(f.parameter)).is_some_and(|list| binds_name(index, list, name))
}

/// What a pattern binds, each name with the member that it reads: `{ mutate, mutateAsync: go }`.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#patternMembers@b052585557a9
fn pattern_members<'t>(index: &Index<'t>, pattern: Node<'t>) -> Vec<(&'t str, Text<'t>)> {
    let (k, f) = (kinds(), fields());
    let mut members = Vec::new();
    for property in pattern.named_children() {
        if property.is(k.shorthand_property_identifier_pattern) {
            members.push((property.text(), property.text().into()));
        } else if property.is(k.object_assignment_pattern) {
            members.extend(property.text_of(f.left).map(|name| (name, name.into())));
        } else if property.is(k.pair_pattern) {
            let value = property.child(f.value);
            let local = value.and_then(|value| if value.is(k.assignment_pattern) { value.child(f.left) } else { Some(value) });
            let local = local.filter(|local| local.is(k.identifier)).map(Node::text);
            members.extend(local.zip(key_text(index, property.child(f.key)).filter(|key| !key.is_empty())));
        }
    }
    members
}

/// `const { mutate, mutateAsync: save } = useMutation({ mutationFn })`: each name is a holder with one method.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#libraryDestructuredMembers@e21c08c79f90
pub fn library_destructured_members<'t>(
    index: &Index<'t>,
    declarator: Node<'t>,
    held_name: HeldName<'_, 't>,
    names_function: NamesFunction<'_, 't>,
) -> Vec<LibraryObject<'t>> {
    let mut objects = Vec::new();
    let Some((pattern, built)) = destructured_call(index, declarator) else { return objects };
    let bound = pattern_members(index, pattern);
    for stated in stated_callbacks(index, &built) {
        let Some(name) = callback_name(index, stated.value, held_name, names_function) else { continue };
        for (local, key) in bound.iter().filter(|(_, key)| stated.methods.contains(key)) {
            let option = format!("{}:{}", built.factory, stated.option).into();
            let member = LibraryObjectMember { method: key.clone(), name: name.clone(), node: stated.value, option };
            objects.push(LibraryObject { holder: (*local).into(), members: vec![member] });
        }
    }
    objects
}

/// The pattern that takes an object of a library apart, and the call that makes it.
fn destructured_call<'t>(index: &Index<'t>, declarator: Node<'t>) -> Option<(Node<'t>, Built<'t>)> {
    let (k, f) = (kinds(), fields());
    if !index.library_factory() || !declarator.is(k.variable_declarator) {
        return None;
    }
    let pattern = declarator.child_of(f.name, k.object_pattern)?;
    library_object_call(index, unwrap(declarator.child(f.value))).map(|built| (pattern, built))
}

/// Whether a list of parameters, or the only one of an arrow function, binds a name.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#bindsName@8b10a8692126
// port: src/extractors/plugins/javascript/library-callbacks.ts#BINDING_PARENTS@84b44c7da0ef
fn binds_name<'t>(index: &Index<'t>, list: Node<'t>, name: &str) -> bool {
    let (k, f) = (kinds(), fields());
    if list.is(k.identifier) {
        return list.text() == name;
    }
    let patterns = [
        k.formal_parameters,
        k.required_parameter,
        k.optional_parameter,
        k.rest_pattern,
        k.array_pattern,
        k.object_pattern,
        k.pair_pattern,
        k.arrow_function,
        k.assignment_pattern,
        k.object_assignment_pattern,
    ];
    let is_bound = |identifier: Node<'t>| {
        let Some(around) = identifier.parent().filter(|around| around.is_one_of(&patterns)) else { return false };
        // A value that is given instead is none, and of `{ key: local }` only the second is one.
        let is_default = around.is_one_of(&[k.assignment_pattern, k.object_assignment_pattern]) && around.child(f.right) == Some(identifier);
        !is_default && !(around.is(k.pair_pattern) && around.child(f.key) == Some(identifier))
    };
    index.below(list, k.shorthand_property_identifier_pattern).any(|short| short.text() == name)
        || index.below(list, k.identifier).any(|identifier| identifier.text() == name && is_bound(identifier))
}

/// Whether the file imports a factory of a library that is known here.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#importsLibraryFactory@7c783396042e
pub fn imports_library_factory<'t>(index: &Index<'t>) -> bool {
    import_statements(index).flat_map(|statement| index.below(statement, kinds().import_specifier)).any(|specifier| {
        let bound = specifier.text_of(fields().alias).or_else(|| specifier.text_of(fields().name));
        bound.and_then(|local| index.imported_bindings().get(local)).is_some_and(|binding| library_of(binding).is_some())
    })
}

/// The names that are taken out of the objects of libraries.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#libraryBoundNames@7b8e02a4af65
pub fn library_bound_names<'t>(index: &Index<'t>) -> LookupSet<&'t str> {
    let patterns = index.of(kinds().variable_declarator).filter_map(|declarator| destructured_call(index, declarator));
    patterns.flat_map(|(pattern, _)| pattern_members(index, pattern)).map(|(local, _)| local).collect()
}

/// `$table.nextPage()` for a store of Svelte that is an object of a library: `table.nextPage`.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#librarySubscriptionCallee@db7ff572fbd4
pub fn library_subscription_callee<'t>(index: &Index<'t>, call: Node<'t>) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    if !index.library_factory() {
        return None;
    }
    let callee = call.child_of(f.function, k.member_expression)?;
    let method = callee.child_of(f.property, k.property_identifier)?.text();
    let name = callee.child_of(f.object, k.identifier)?.text().strip_prefix('$')?;
    let is_store = is_name(name) && !name.starts_with('$') && index.library_holders().contains(name);
    // With a parameter of that name in between, `$name` is another store.
    (is_store && !call.around().any(|around| takes_name(index, around, name))).then(|| format!("{name}.{method}").into())
}

/// The names that hold an object of a library.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#libraryHolderNames@c0eb2c8510cb
pub fn library_holder_names<'t>(index: &Index<'t>) -> LookupSet<&'t str> {
    let (k, f) = (kinds(), fields());
    let holders = index.of(k.variable_declarator).filter(|_| *index.library_factory()).filter_map(|declarator| {
        let name = declarator.child_of(f.name, k.identifier)?;
        library_object_call(index, unwrap(declarator.child(f.value))).map(|_| name.text())
    });
    holders.collect()
}

/// The name of a call of what is taken out of an object of a library: `mutate("a")` is `mutate.mutate`.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#libraryBindingCallee@d5d2c055d0d8
pub fn library_binding_callee<'t>(index: &Index<'t>, call: Node<'t>) -> Option<Text<'t>> {
    library_bound_name(index, call.child_of(fields().function, kinds().identifier)?)
}

/// The same for the name alone, called or handed on. The nearest declaration of the name is the one that counts, and only a method
/// that runs an option which is written has another name.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#libraryBoundName@4e57002c6ea3
pub fn library_bound_name<'t>(index: &Index<'t>, site: Node<'t>) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let name = site.text();
    if !site.is(k.identifier) || !index.library_bound_names().contains(name) {
        return None;
    }
    for around in site.around() {
        let binds = |field: u16| around.child(field).is_some_and(|bound| binds_name(index, bound, name));
        let is_bound = takes_name(index, around, name) || (around.is(k.for_in_statement) && binds(f.left)) || (around.is(k.catch_clause) && binds(f.parameter));
        if is_bound {
            return None;
        }
        if !around.is_one_of(&[k.statement_block, k.program]) {
            continue;
        }
        for statement in around.named_children() {
            if statement.is(k.import_statement) {
                if index.imported_bindings().contains_key(name) {
                    return None;
                }
                continue;
            }
            let Some(declared) = declared_by(statement) else { continue };
            if declared.is_one_of(&[k.function_declaration, k.generator_function_declaration, k.class_declaration]) && declared.text_of(f.name) == Some(name) {
                return None;
            }
            for declarator in declarators(declared) {
                let Some(target) = declarator.child(f.name) else { continue };
                if let Some((pattern, built)) = destructured_call(index, declarator) {
                    if let Some((_, key)) = pattern_members(index, pattern).into_iter().find(|(local, _)| *local == name) {
                        let is_run = stated_callbacks(index, &built).iter().any(|stated| stated.methods.contains(&key));
                        return is_run.then(|| format!("{name}.{key}").into());
                    }
                }
                if binds_name(index, target, name) {
                    return None;
                }
            }
        }
    }
    None
}

/// What a statement declares, exported or not.
fn declared_by(statement: Node<'_>) -> Option<Node<'_>> {
    if statement.is(kinds().export_statement) {
        statement.child(fields().declaration)
    } else {
        Some(statement)
    }
}

/// The variables of a declaration, none where it is something else.
fn declarators(declared: Node<'_>) -> impl Iterator<Item = Node<'_>> {
    let k = kinds();
    let is_of_variables = declared.is_one_of(&[k.lexical_declaration, k.variable_declaration]);
    declared.named_children().filter(move |child| is_of_variables && child.is(k.variable_declarator))
}

/// The object of a library that a name of the markup is: what the nearest block around it declares under the name.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#libraryObjectAt@181b907815f7
pub fn library_object_at<'t>(
    index: &Index<'t>,
    site: Node<'t>,
    name: &str,
    held_name: HeldName<'_, 't>,
    names_function: NamesFunction<'_, 't>,
) -> Option<Vec<LibraryObjectMember<'t>>> {
    let k = kinds();
    if !index.library_factory() {
        return None;
    }
    let blocks = site.around().filter(|around| around.is_one_of(&[k.statement_block, k.program]));
    let mut declared = blocks.flat_map(Node::named_children).filter_map(declared_by).flat_map(declarators);
    let declarator = declared.find(|declarator| declarator.text_of(fields().name) == Some(name))?;
    library_object_members(index, declarator, held_name, names_function).map(|object| object.members)
}

/// The holder and the method of a call that stands for a method of a library's object.
fn held_method<'c>(call: &'c Call) -> Option<(&'c str, &'c str)> {
    call.returned_as.as_deref().filter(|_| call.passed == Some("property") && call.library_option.is_some())?.split_once('.')
}

/// The objects of libraries that the functions of a file hold, each with its methods and what they run.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#libraryHoldersOf@4b84d4771e7f
pub fn library_holders_of<'t>(functions: &[Function<'t>]) -> LookupMap<Text<'t>, Vec<LibraryMethod<'t>>> {
    let mut holders: LookupMap<Text, Vec<LibraryMethod>> = LookupMap::new();
    for call in functions.iter().flat_map(|function| function.calls.iter()) {
        let Some((holder, method)) = held_method(call).filter(|(holder, _)| !holder.is_empty()) else { continue };
        let methods = holders.entry(holder.to_string().into()).or_default();
        if !methods.iter().any(|known| known.method == method && known.name == call.name) {
            methods.push(LibraryMethod { method: method.to_string().into(), name: call.name.clone() });
        }
    }
    holders
}

/// `<Pager :table="table" />`: each method of the object is a property of the child, `table.nextPage`.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#libraryObjectProps@718b00c97926
pub fn library_object_props<'t>(bindings: &[FunctionProp<'t>], members_of: &dyn Fn(&str) -> Option<Vec<LibraryMethod<'t>>>) -> Vec<FunctionProp<'t>> {
    let mut props = Vec::new();
    for binding in bindings {
        for member in members_of(&binding.handler).into_iter().flatten() {
            props.push(FunctionProp {
                component: binding.component.clone(),
                prop: format!("{}.{}", binding.prop, member.method).into(),
                handler: member.name,
                line: binding.line,
                ..FunctionProp::default()
            });
        }
    }
    props
}

/// The names by which a method of what an object hands out is called on a name that comes from it: `header.column.toggleSorting()`
/// on a header, `column.toggleSorting()` on the column itself.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#derivedMemberKeys@b8ce8fa980a5
pub fn derived_member_keys<'t>(local: &str, method: &str) -> Vec<Text<'t>> {
    let last = method.split_once('.').map(|(_, last)| last);
    last.map_or_else(Vec::new, |last| vec![format!("{local}.{method}").into(), format!("{local}.{last}").into()])
}

/// The name that an expression begins with: `table` of `table.getHeaderGroups()`.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#rootIdentifier@b857d09dcbce
fn root_identifier(node: Option<Node<'_>>) -> Option<&str> {
    const HOPS: usize = 12;
    let (k, f) = (kinds(), fields());
    let mut node = unwrap(node)?;
    for _ in 0..HOPS {
        if node.is(k.identifier) {
            return Some(node.text());
        }
        let inner = if node.is(k.call_expression) {
            node.child(f.function)
        } else if node.is_one_of(&[k.member_expression, k.subscript_expression]) {
            node.child(f.object)
        } else if node.is(k.await_expression) {
            node.named_child(0)
        } else {
            None
        };
        node = unwrap(inner)?;
    }
    None
}

/// `rows.map((row) => …)`: the name of the element, what the list begins with, and the call.
struct Iteration<'t> {
    parameter: &'t str,
    root: &'t str,
    call: Node<'t>,
}

/// The methods of a list that give each element to the function handed to them.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#ITERATORS@4afb01f79a32
pub const ITERATORS: [&str; 7] = ["map", "forEach", "flatMap", "filter", "find", "some", "every"];

// port: src/extractors/plugins/javascript/library-callbacks.ts#iterationOf@9611f75eca22
fn iteration_of(function: Node<'_>) -> Option<Iteration<'_>> {
    let (k, f) = (kinds(), fields());
    let arguments = function.parent().filter(|around| is_function_expression(function) && around.is(k.arguments))?;
    let call = arguments.parent().filter(|call| call.is(k.call_expression))?;
    let callee =
        call.child_of(f.function, k.member_expression).filter(|callee| callee.text_of(f.property).is_some_and(|method| ITERATORS.contains(&method)))?;
    if arguments_of(call).next() != Some(function) {
        return None;
    }
    let root = root_identifier(callee.child(f.object)).filter(|root| !root.is_empty())?;
    let first = function.child(f.parameter).or_else(|| function.child(f.parameters)?.named_children().find(|first| !first.is(k.comment)))?;
    let name = if first.is(k.identifier) { Some(first) } else { first.child(f.pattern) };
    Some(Iteration { parameter: name.filter(|name| name.is(k.identifier))?.text(), root, call })
}

/// The names that a block takes from an object by going through what it hands out, in the order of the text.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#derivedLocalsIn@535a95be5b51
pub fn derived_locals_in<'t>(scope: Node<'t>, holder: &str) -> Vec<Text<'t>> {
    let k = kinds();
    let (mut locals, mut known): (Vec<Text>, LookupSet<&str>) = (Vec::new(), LookupSet::new());
    known.insert(holder);
    for iteration in scope.of_kinds(&[k.arrow_function, k.function_expression]).filter_map(iteration_of) {
        if known.contains(iteration.root) && known.insert(iteration.parameter) {
            locals.push(iteration.parameter.into());
        }
    }
    locals
}

/// The object that a name comes from which an iteration around it binds: `headers.map((header) => <Cell header={header} />)`.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#derivedObjectAt@a8f6fe2e0754
pub fn derived_object_at<'t>(
    index: &Index<'t>,
    site: Node<'t>,
    name: &str,
    held_name: HeldName<'_, 't>,
    names_function: NamesFunction<'_, 't>,
) -> Option<Vec<LibraryObjectMember<'t>>> {
    const HOPS: usize = 200;
    if !index.library_factory() {
        return None;
    }
    let mut site = site;
    let mut name = name.to_string();
    loop {
        let iteration = site.around().take(HOPS).filter_map(iteration_of).find(|iteration| iteration.parameter == name)?;
        let object = library_object_at(index, iteration.call, iteration.root, held_name, names_function);
        if object.is_some() {
            return object;
        }
        (site, name) = (iteration.call, iteration.root.to_string());
    }
}

/// The names that a template of Vue takes from the objects of the script, each with the holder: `v-for="header in group.headers"`.
/// The names stand in the order in which the template binds them.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#derivedTemplateLocals@745e83c7cd43
pub fn derived_template_locals<'t>(template: &'t str, is_holder: impl Fn(&str) -> bool) -> Keyed<'t, Text<'t>> {
    let mut locals: Keyed<Text> = Keyed::default();
    if !template.contains("v-for") {
        return locals;
    }
    for each in js_regex!(r#"\bv-for\s*=\s*(?:"([^"]*)"|'([^']*)')"#, "g").match_all(template) {
        let text = each.first_of(1..=2).unwrap_or_default();
        let Some(each) = js_regex!(r"^\s*\(?\s*([A-Za-z_$][\w$]*)\s*(?:,[^)]*)?\)?\s+(?:in|of)\s+([\s\S]*)$").exec(text, 0) else { continue };
        let (Some(local), Some(root)) = (each.get(1), js_regex!(r"^\s*([A-Za-z_$][\w$]*)").first_group(each.get(2).unwrap_or_default())) else { continue };
        let holder: Option<Text> = if is_holder(root) { Some(root.into()) } else { locals.get(root).cloned() };
        if let Some(holder) = holder.filter(|_| !is_holder(local)) {
            locals.set(local, holder);
        }
    }
    locals
}

/// Holds what the objects of libraries hand out under the names that a template takes from them too.
///
// port: src/extractors/plugins/javascript/library-callbacks.ts#addDerivedLibraryMembers@56e1d049f8b6
pub fn add_derived_library_members<'t>(functions: &mut [Function<'t>], locals: &Keyed<'t, Text<'t>>) {
    let locals = locals.rows();
    if locals.is_empty() {
        return;
    }
    for function in functions {
        let mut more = Vec::new();
        for call in function.calls.iter() {
            let Some((holder, method)) = held_method(call) else { continue };
            for (local, _) in locals.iter().filter(|(_, from)| from == holder) {
                more.extend(derived_member_keys(local, method).into_iter().map(|key| Call { returned_as: Some(key), ..call.clone() }));
            }
        }
        function.calls.extend(more);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{at, first, with_tree};

    fn held<'t>(index: &Index<'t>, function: Node<'t>) -> Option<Text<'t>> {
        library_callback_name(index, function)
    }

    fn names(_: Node, name: &str) -> bool {
        name != "count"
    }

    const TABLE: &str = "import { useVueTable as make } from '@tanstack/vue-table';\nimport Gateway, * as all from './gateway';\n";

    /// `holder.method = name` for each member that a declarator holds.
    fn members(text: &str) -> Vec<String> {
        with_tree(&[TABLE, text].concat(), |index| {
            let declarator = first(index, kinds().variable_declarator);
            let object = library_object_members(index, declarator, &|function| held(index, function), &names);
            let objects = library_destructured_members(index, declarator, &|function| held(index, function), &names);
            let rows = object.into_iter().chain(objects).flat_map(|object| object.members.into_iter().map(move |member| (object.holder.clone(), member)));
            rows.map(|(holder, member)| format!("{holder}.{} = {} ({})", member.method, member.name, member.option)).collect()
        })
    }

    #[test]
    fn a_table_runs_the_options_it_is_given() {
        let told = members("const table = make({ onSortingChange: (sort) => load(sort), data, count, onExpandedChange: count } as Options)");
        let of = |method: &str| format!("table.{method} = <useVueTable:onSortingChange@3> (useVueTable:onSortingChange)");
        assert_eq!(told, ["setSorting", "resetSorting", "column.toggleSorting", "column.clearSorting", "column.getToggleSortingHandler"].map(of));
        assert_eq!(
            members("const table = make(() => ({ onColumnOrderChange: Gateway.order, onRowPinningChange: other.order }))")[0],
            "table.setColumnOrder = Gateway.order (useVueTable:onColumnOrderChange)"
        );
        assert!(members("const table = useVueTable({ onColumnOrderChange: order })").is_empty());
        assert!(members("const table = make(options)").is_empty());
    }

    #[test]
    fn an_option_for_all_runs_where_none_of_its_own_is_written() {
        let told = members("const table = make({ onStateChange, onSortingChange })");
        assert_eq!(told[..2], ["table.setState = onStateChange (useVueTable:onStateChange)", "table.reset = onStateChange (useVueTable:onStateChange)"]);
        assert!(told.contains(&"table.nextPage = onStateChange (useVueTable:onStateChange)".to_string()));
        assert!(told.contains(&"table.row.toggleSelected = onStateChange (useVueTable:onStateChange)".to_string()));
        assert!(told.contains(&"table.setSorting = onSortingChange (useVueTable:onSortingChange)".to_string()));
        assert!(!told.contains(&"table.setSorting = onStateChange (useVueTable:onStateChange)".to_string()));
    }

    #[test]
    fn a_name_that_is_taken_out_is_a_holder_of_its_own() {
        let told = members("const { setSorting, nextPage: go, reset = 1, state } = make({ onSortingChange: sort, onPaginationChange: turn })");
        assert_eq!(told, ["setSorting.setSorting = sort (useVueTable:onSortingChange)", "go.nextPage = turn (useVueTable:onPaginationChange)"]);
    }

    const MUTATION: &str = "import { useMutation } from '@tanstack/react-query';\nimport { useFormik } from 'formik';\n";

    fn bound(text: &str, site: &str) -> Option<String> {
        with_tree(&[MUTATION, text].concat(), |index| library_binding_callee(index, at(index, site)).map(|name| name.to_string()))
    }

    #[test]
    fn a_call_of_a_name_that_is_taken_out_has_the_name_of_its_holder() {
        let club =
            |inside: &str| format!("function Club() {{ const {{ mutate, mutateAsync: save, isPending }} = useMutation({{ mutationFn: load }}); {inside} }}");
        assert_eq!(bound(&club("mutate(1)"), "mutate(1)").as_deref(), Some("mutate.mutate"));
        assert_eq!(bound(&club("return () => save(1)"), "save(1)").as_deref(), Some("save.mutateAsync"));
        assert_eq!(bound(&club("isPending(1)"), "isPending(1)"), None);
        for nearer in [
            "((mutate) => mutate(1))",
            "(mutate => mutate(1))",
            "(({ a: mutate }) => mutate(1))",
            "(({ mutate = 1 }) => mutate(1))",
            "for (const mutate of all) mutate(1)",
            "try {} catch (mutate) { mutate(1) }",
            "{ const mutate = 1; mutate(1) }",
            "{ function mutate() {} mutate(1) }",
            "{ const [mutate] = all; mutate(1) }",
        ] {
            assert_eq!(bound(&club(nearer), "mutate(1)"), None, "{nearer}");
        }
        assert_eq!(bound(&club("(({ mutate: other, a = mutate }) => mutate(1))"), "mutate(1)").as_deref(), Some("mutate.mutate"));
    }

    #[test]
    fn a_store_of_svelte_is_named_without_its_sign() {
        let text = "import { createSvelteTable } from '@tanstack/svelte-table';\nconst table = createSvelteTable({ onStateChange }); $table.nextPage(1); $other.nextPage(2); (table) => $table.nextPage(3);";
        with_tree(text, |index| {
            let read = |text| library_subscription_callee(index, at(index, text)).map(|name| name.to_string());
            assert_eq!(read("$table.nextPage(1)").as_deref(), Some("table.nextPage"));
            assert_eq!((read("$other.nextPage(2)"), read("$table.nextPage(3)")), (None, None));
        });
    }

    #[test]
    fn a_name_of_an_iteration_stands_for_the_object() {
        let text = "function Club() { const table = make({ onSortingChange: sort }); table.getHeaderGroups().map((group) => group.headers.map(function (header: Header) { return header.column + 0; })); others.map((other) => other + 0); all.sort((one) => one + 0) }";
        with_tree(&[TABLE, text].concat(), |index| {
            assert_eq!(derived_locals_in(index.tree.root(), "table"), ["group", "header"]);
            let read = |site, name| derived_object_at(index, at(index, site), name, &|_| None, &names).map(|members| members.len());
            assert_eq!((read("header.column + 0", "header"), read("other + 0", "other"), read("one + 0", "one")), (Some(5), None, None));
            assert_eq!(library_object_at(index, at(index, "header.column + 0"), "table", &|_| None, &names).map(|members| members.len()), Some(5));
        });
    }

    #[test]
    fn a_template_takes_names_from_the_objects_of_its_script() {
        let template = r#"<tr v-for="group in table.getHeaderGroups()"><th v-for='(header, at) of group.headers'/></tr><i v-for="table in group"/><b v-for="club in clubs"/>"#;
        let locals = derived_template_locals(template, |name| name == "table");
        assert_eq!(locals.rows().into_iter().cloned().collect::<Vec<_>>(), [("group".into(), "table".into()), ("header".into(), Text::from("table"))]);

        let call = |name: &'static str, held: &'static str, option: Option<&'static str>| Call {
            name: name.into(),
            passed: Some("property"),
            returned_as: Some(held.into()),
            library_option: option.map(Text::from),
            ..Call::default()
        };
        let calls = vec![call("sort", "table.column.toggleSorting", Some("a")), call("turn", "table.nextPage", Some("b")), call("own", "table.own", None)];
        let mut functions = [Function::setup(calls.into())];
        add_derived_library_members(&mut functions, &locals);
        let told: Vec<_> = functions[0].calls.iter().skip(3).filter_map(|call| call.returned_as.as_deref()).collect();
        assert_eq!(told, ["group.column.toggleSorting", "group.toggleSorting", "header.column.toggleSorting", "header.toggleSorting"]);

        let holders = library_holders_of(&functions[..]);
        assert_eq!(holders.get("table").map(Vec::len), Some(2));
        let binding = FunctionProp { component: "Pager".into(), prop: "of".into(), handler: "table".into(), line: 3, ..FunctionProp::default() };
        let props = library_object_props(&[binding], &|holder| holders.get(holder).cloned());
        assert_eq!(props.iter().map(|prop| (&*prop.prop, &*prop.handler)).collect::<Vec<_>>(), [("of.column.toggleSorting", "sort"), ("of.nextPage", "turn")]);
    }

    #[test]
    fn imports_bind_names() {
        with_tree("import club, { goal as kick, type Away } from './club'; import 'side'; import * as all from 'all';", |index| {
            let kick = imported_binding(index, "kick").map(|binding| (binding.imported, binding.source));
            assert_eq!((kick, default_import_source(index, "club"), default_import_source(index, "all")), (Some(("goal", "./club")), Some("./club"), None));
            assert!(imported_binding(index, "goal").is_none() && index.imported_locals().contains("all") && !index.imported_locals().contains("goal"));
        });
    }
}
