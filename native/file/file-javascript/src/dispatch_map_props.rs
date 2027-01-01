//! Tables of functions that are handed to a component as a property.
//!
//! `const ACTIONS = { save: saveClub }` with `<ClubTable actions={ACTIONS} />`: the component calls `props.actions.save(row)`,
//! so each function of the table is a property of its own (`actions.save`). A function that the file loads says where from.

use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupMap;

use crate::dispatch_maps::dispatch_map_entries;
use crate::index::Index;
use crate::library_callbacks::imported_binding;
use crate::member_values::names_function;
use crate::node_utils::is_name;
use crate::records::{Function, FunctionProp, Import, Imported, Text};
use crate::syntax::{fields, kinds, Steps};

/// A function that a table holds.
#[derive(Debug, Clone, PartialEq)]
pub struct MapHeld<'t> {
    pub key: Text<'t>,
    pub name: Text<'t>,
    pub handler_import: Option<Imported<'t>>,
}

/// Whether an import may name a module of the project, by its spelling alone: relative, rooted, by an alias of a source folder,
/// or one that has been spelled out. The name of a package never does.
///
// port: src/extractors/plugins/javascript/dispatch-map-props.ts#isWrittenProjectImport@7d30dc8ccd17
fn is_of_project(import: &Import) -> bool {
    is_project_source(&import.source) || import.rewritten
}

// port: src/extractors/plugins/javascript/dispatch-map-props.ts#PROJECT_SOURCE@f52169a42003
pub fn is_project_source(source: &str) -> bool {
    js_regex!(r"^(?:\.{1,2}(?:\/|$)|\/|@\/|~\/?|#)").test(source)
}

/// The import that gives the file a name of a module of the project.
///
// port: src/extractors/plugins/javascript/dispatch-map-props.ts#projectImportOf@bdf0b0074c66
pub fn project_import_of<'i, 't>(imports: &'i [Import<'t>], local: &str) -> Option<&'i Import<'t>> {
    imports.iter().find(|import| import.specifiers.iter().any(|name| name == local) && !import.is_type && !import.executes && is_of_project(import))
}

/// Whether an import takes names out of a module, and neither the whole of it nor its default.
fn takes_names(import: &Import) -> bool {
    !(import.is_type || import.executes || import.is_default || import.is_namespace)
}

/// What a name that the file has is called in its module.
fn imported<'t>(import: &Import<'t>, local: &Text<'t>) -> Imported<'t> {
    Imported { source: import.source.clone(), name: import.aliases.get(local).unwrap_or(local).clone() }
}

/// The names that the file takes out of modules of the project.
///
// port: src/extractors/plugins/javascript/dispatch-map-props.ts#writtenImportedBindings@d83f20792ee2
// port: src/extractors/plugins/javascript/dispatch-map-props.ts#bindingsWhere@122c2475f251
pub fn written_imported_bindings<'t>(imports: &[Import<'t>]) -> LookupMap<Text<'t>, Imported<'t>> {
    let mut bound = LookupMap::new();
    for import in imports.iter().filter(|import| takes_names(import) && is_of_project(import)) {
        for local in &import.specifiers {
            bound.entry(local.clone()).or_insert_with(|| imported(import, local));
        }
    }
    bound
}

/// The properties whose value the file loads: it may be a table there.
///
// port: src/extractors/plugins/javascript/dispatch-map-props.ts#importedMapProps@96a4693af619
pub fn imported_map_props<'t>(bindings: &[FunctionProp<'t>], bound: &LookupMap<Text<'t>, Imported<'t>>) -> Vec<FunctionProp<'t>> {
    let from = |binding: &FunctionProp<'t>| Some(FunctionProp { map_import: Some(bound.get(&binding.handler)?.clone()), ..binding.clone() });
    bindings.iter().filter_map(from).collect()
}

/// The tables of the file by their names, with the functions under each key. What a library runs is no table.
///
/// `/^([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)$/` is asked of the member that holds a function.
///
// port: src/extractors/plugins/javascript/dispatch-map-props.ts#dispatchMapHoldersOf@0db5d8331547
// port: src/extractors/plugins/javascript/dispatch-map-props.ts#importOfName@5cab5e27544f
// port: src/extractors/plugins/javascript/dispatch-map-props.ts#SINGLE_KEY@20044f775c06
// port: src/extractors/plugins/javascript/dispatch-map-props.ts#PLAIN_NAME@aaead8a12766
pub fn dispatch_map_holders_of<'t>(functions: &[Function<'t>], imports: &[Import<'t>]) -> LookupMap<Text<'t>, Vec<MapHeld<'t>>> {
    let mut holders: LookupMap<Text<'t>, Vec<MapHeld<'t>>> = LookupMap::new();
    for call in functions.iter().flat_map(|function| function.calls.iter()) {
        let of_library = call.library_option.as_ref().is_some_and(|option| !option.is_empty());
        if call.passed != Some("property") || of_library || !is_name(&call.name) {
            continue;
        }
        let member = call.returned_as.as_ref().and_then(|member| member.split_once('.')).filter(|(holder, key)| is_name(holder) && is_name(key));
        let Some((holder, key)) = member else { continue };
        let held = holders.entry(holder.to_string().into()).or_default();
        if held.iter().any(|held| held.key == key && held.name == call.name) {
            continue;
        }
        let import = imports.iter().find(|import| takes_names(import) && import.specifiers.contains(&call.name));
        let handler_import = import.map(|import| imported(import, &call.name));
        held.push(MapHeld { key: key.to_string().into(), name: call.name.clone(), handler_import });
    }
    holders
}

/// A property that is a table, as a property for each of its functions.
///
// port: src/extractors/plugins/javascript/dispatch-map-props.ts#dispatchMapProps@fb79df6cb3ff
pub fn dispatch_map_props<'t>(bindings: &[FunctionProp<'t>], held_of: &dyn Fn(&str) -> Option<Vec<MapHeld<'t>>>) -> Vec<FunctionProp<'t>> {
    let mut props = Vec::new();
    for binding in bindings {
        for held in held_of(&binding.handler).unwrap_or_default() {
            props.push(FunctionProp {
                component: binding.component.clone(),
                prop: [&binding.prop, ".", &held.key].concat().into(),
                handler: held.name,
                line: binding.line,
                handler_import: held.handler_import,
                ..FunctionProp::default()
            });
        }
    }
    props
}

/// The functions of the table that a name is at a place: that of the `const` or `let` in a block around it or in the file.
///
// port: src/extractors/plugins/javascript/dispatch-map-props.ts#dispatchMapAt@6af0c2cb36f0
// port: src/extractors/plugins/javascript/dispatch-map-props.ts#importedAs@5b79ba88a84b
pub fn dispatch_map_at<'t>(index: &Index<'t>, site: Node<'t>, name: &str) -> Option<Vec<MapHeld<'t>>> {
    let (k, f) = (kinds(), fields());
    let blocks = site.around().filter(|around| around.is_one_of(&[k.statement_block, k.program]));
    let statements = blocks.flat_map(Node::named_children);
    let declarations = statements.filter_map(|statement| if statement.is(k.export_statement) { statement.child(f.declaration) } else { Some(statement) });
    let mut declared = declarations.filter(|declaration| declaration.is(k.lexical_declaration)).flat_map(Node::named_children);
    let declaration = declared.find(|declaration| declaration.is(k.variable_declarator) && declaration.text_of(f.name) == Some(name))?;
    let held = dispatch_map_entries(index, declaration)?.entries.into_iter().filter_map(|entry| {
        let function = entry.value.text();
        if !is_name(function) || !names_function(index, entry.value, function) {
            return None;
        }
        let import = imported_binding(index, function).filter(|import| import.imported != "default");
        let handler_import = import.map(|import| Imported { source: import.source.into(), name: import.imported.into() });
        Some(MapHeld { key: entry.key.into(), name: function.into(), handler_import })
    });
    Some(held.collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::records::Call;

    fn import(source: &'static str, names: &[&'static str]) -> Import<'static> {
        Import { source: source.into(), specifiers: names.iter().map(|name| (*name).into()).collect(), ..Import::default() }
    }

    fn told(of: &FunctionProp) -> String {
        let from = |of: &Option<Imported>| of.as_ref().map(|from| [" ", &from.source, "#", &from.name].concat()).unwrap_or_default();
        format!("{} {} {} {}{}{}", of.component, of.prop, of.handler, of.line, from(&of.handler_import), from(&of.map_import))
    }

    fn table(handler: &'static str) -> FunctionProp<'static> {
        FunctionProp { component: "ClubTable".into(), prop: "actions".into(), handler: handler.into(), line: 4, ..FunctionProp::default() }
    }

    #[test]
    fn a_source_of_the_project_is_told_by_its_spelling() {
        for source in [".", "..", "./clubs", "../clubs", "/clubs", "@/clubs", "~", "~/clubs", "#clubs"] {
            assert!(is_project_source(source), "{source}");
        }
        for source in ["clubs", "@clubs/api", ".clubs", "...", ""] {
            assert!(!is_project_source(source), "{source}");
        }
        let imports = [
            Import { is_type: true, ..import("./types", &["save"]) },
            import("clubs", &["save"]),
            Import { rewritten: true, ..import("src/clubs", &["save"]) },
        ];
        assert_eq!(project_import_of(&imports, "save").map(|import| &*import.source), Some("src/clubs"));
        assert_eq!(project_import_of(&imports, "load"), None);
    }

    #[test]
    fn a_table_that_the_file_loads_is_told() {
        let renamed = Import { aliases: [("ACTIONS", Text::from("clubActions"))].into_iter().collect(), ..import("./clubs", &["ACTIONS", "OTHER"]) };
        let whole = Import { is_default: true, ..import("./whole", &["WHOLE"]) };
        let bound = written_imported_bindings(&[whole, import("clubs", &["PACKED"]), renamed, import("./cars", &["ACTIONS"])]);
        let props = imported_map_props(&[table("ACTIONS"), table("OTHER"), table("WHOLE"), table("PACKED")], &bound);
        assert_eq!(props.iter().map(told).collect::<Vec<_>>(), ["ClubTable actions ACTIONS 4 ./clubs#clubActions", "ClubTable actions OTHER 4 ./clubs#OTHER"]);
    }

    #[test]
    fn each_function_of_a_table_is_a_property() {
        let held = |name: &'static str, at: &'static str| Call { name: name.into(), passed: Some("property"), returned_as: Some(at.into()), ..Call::default() };
        let calls = vec![
            held("saveClub", "ACTIONS.save"),
            held("saveClub", "ACTIONS.save"),
            held("dropClub", "ACTIONS.drop"),
            held("clubs.load", "ACTIONS.load"),
            held("loadClub", "ACTIONS[].load"),
            held("loadClub", "ACTIONS.all.load"),
            Call { library_option: Some("onSave".into()), ..held("loadClub", "ACTIONS.load") },
            Call { passed: Some("argument"), ..held("loadClub", "ACTIONS.load") },
        ];
        let functions = [Function { calls: calls.into(), ..Function::default() }];
        let holders = dispatch_map_holders_of(&functions, &[import("clubs", &["dropClub"])]);
        let props = dispatch_map_props(&[table("OTHER"), table("ACTIONS")], &|holder| holders.get(holder).cloned());
        assert_eq!(props.iter().map(told).collect::<Vec<_>>(), ["ClubTable actions.save saveClub 4", "ClubTable actions.drop dropClub 4 clubs#dropClub"]);
    }
}
