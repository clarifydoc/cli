//! The types that a file names: those of what it declares, and those that only its tree shows.

use file_core::{called_types, encloses, type_names};
use file_tree::Node;
use lookup::LookupSet;
use model::type_text::bare_supertype_name;
use model::{trim, trim_start, Writer};

use crate::index::Index;
use crate::records::{Analysis, Class, Column, EntityRelation, Function, NamedType, Text};
use crate::shared::type_parameter_bounds::type_parameter_names_of;
use crate::syntax::{fields, kinds, Steps};
use crate::type_binders::type_binder_names;

mod own {
    file_tree::kinds! {
        crate::family();
        kinds: abstract_method_signature, call_signature, construct_signature, function_type, method_signature;
        fields: ;
    }
}

/// Writes the list `typeReferences`, if there is something in it. A use that both ways of reading find stands there once: a
/// variable that is the field of a class is the field.
///
// port: src/core/file-analyzer.ts#mergeTypeRefs@5c2a59d395a9
pub fn write_type_references<'t>(index: &Index<'t>, analysis: &Analysis<'t>, out: &mut Writer) {
    let of_records = extract_type_references(index, analysis);
    let of_tree = extract_ts_type_references(index);
    let fields: LookupSet<(&str, &str)> = of_records.iter().filter(|named| named.usage == "field").map(|named| (named.name, &*named.symbol)).collect();
    let mut seen = LookupSet::default();
    let mut named: Vec<&NamedType> = of_records.iter().chain(&of_tree).collect();
    named.retain(|of| {
        let is_field = of.usage == "variable" && fields.contains(&(of.name, &*of.symbol));
        !is_field && seen.insert((of.name, of.usage, of.line, &*of.symbol))
    });
    if !named.is_empty() {
        out.key("typeReferences");
        out.list(named, |out, of| of.write(out));
    }
}

/// The names of the type parameters that hold where something is written, of one declaration after the other.
type Placeholders<'a, 't> = Vec<&'a [Text<'t>]>;

/// Who names a type, and where.
#[derive(Clone, Copy)]
struct Site<'a> {
    line: u32,
    symbol: &'a str,
    class: Option<&'a str>,
}

/// The types that are named so far.
struct Found<'a> {
    path: &'a str,
    builtin_types: &'a [&'a str],
    named: Vec<NamedType<'a>>,
}

impl<'a> Found<'a> {
    fn new<'t: 'a>(index: &Index<'t>) -> Self {
        Found { path: index.file.path, builtin_types: index.file.builtin_types, named: Vec::new() }
    }

    /// The names in the text of a type that are no placeholders.
    ///
    // port: src/extractors/shared/type-parser.ts#emitTypeRefs@77e54a6065b6
    // port: src/extractors/shared/type-ref-helpers.ts#dropShadowed@fb12b1109741
    fn types(&mut self, of: &'a str, usage: &'static str, confidence: &'static str, site: Site, is_placeholder: impl Fn(&str) -> bool) {
        for named in type_names(of, self.builtin_types).into_iter().filter(|named| !is_placeholder(named.name)) {
            let usage = if named.argument { "generic-arg" } else { usage };
            self.add(named.raw, named.name, usage, confidence, site);
        }
    }

    fn add(&mut self, raw: &'a str, name: &'a str, usage: &'static str, confidence: &'static str, site: Site) {
        self.named.push(NamedType {
            raw: raw.into(),
            name,
            usage,
            path: self.path,
            line: site.line,
            symbol: site.symbol.to_string().into(),
            confidence,
            class: site.class.filter(|class| !class.is_empty()).map(|class| class.to_string().into()),
        });
    }

    /// Those that a function names in a call of one of their members.
    fn calls(&mut self, function: &'a Function, symbol: &str, class: Option<&str>) {
        for (name, line) in called_types(function.calls.iter().map(|call| (&*call.name, call.line)), self.builtin_types) {
            self.add(name, name, "instantiation", "INFERRED", Site { line, symbol, class });
        }
    }

    // port: src/core/type-reference-extractor.ts#emitFunctionRefs@aba6ac122c26
    fn signature(&mut self, function: &'a Function, symbol: &str, class: Option<&str>, outer: &[&[Text]]) {
        let outer = if function.sees_outer_type_parameters == Some(false) { &[] } else { outer };
        let is_placeholder = |name: &str| holds(&function.type_parameter_names, name) || outer.iter().any(|names| holds(names, name));
        let site = Site { line: function.line, symbol, class };
        for of in function.params.iter().filter_map(|param| param.of.as_deref()) {
            self.types(of, "parameter", "EXTRACTED", site, is_placeholder);
        }
        if let Some(of) = function.return_type.as_deref() {
            self.types(of, "return", "EXTRACTED", site, is_placeholder);
        }
    }

    // port: src/core/type-reference-extractor.ts#emitClassRefs@23cfe2282990
    fn class(&mut self, class: &'a Class, relations: &[&'a EntityRelation], outer: Placeholders) {
        let mut unknown = outer;
        unknown.push(&class.type_parameter_names);
        let is_placeholder = |name: &str| unknown.iter().any(|names| holds(names, name));
        let member = |name: &str| [&class.name, ".", name].concat();
        fn at<'a>(class: &'a Class, symbol: &'a str) -> Site<'a> {
            Site { line: class.line, symbol, class: Some(&class.name) }
        }
        if let Some(of) = class.extends.as_deref() {
            self.types(of, "extends", "EXTRACTED", at(class, &class.name), is_placeholder);
        }
        // port: src/core/typed-receivers.ts#declaredSupertypes@d3cc01fbd56d
        for of in class.implements.iter().filter(|of| !relations.iter().any(|relation| relation.to_entity == bare_supertype_name(of))) {
            self.types(of, "implements", "EXTRACTED", at(class, &class.name), is_placeholder);
        }
        for relation in relations {
            self.types(&relation.to_entity, "field", "EXTRACTED", at(class, &member(&relation.from_field)), is_placeholder);
        }
        for (field, of) in class.properties.iter().filter_map(|field| Some((field, field.of.as_deref()?))) {
            let sees_all = field.sees_outer_type_parameters == Some(false);
            self.types(of, "field", "EXTRACTED", at(class, &member(&field.name)), |name| !sees_all && is_placeholder(name));
        }
        for method in &class.methods {
            self.signature(method, &member(&method.name), Some(&class.name), &unknown);
        }
    }
}

/// What the types and functions that are read of a file name.
///
// port: src/core/type-reference-extractor.ts#extractTypeReferences@c6e043913295
fn extract_type_references<'a, 't: 'a>(index: &Index<'t>, analysis: &'a Analysis<'t>) -> Vec<NamedType<'a>> {
    let mut found = Found::new(index);
    let generic: Vec<&Class> = analysis.classes.iter().filter(|class| !class.type_parameter_names.is_empty()).collect();
    for class in &analysis.classes {
        // port: src/core/type-reference-extractor.ts#outerShadows@d02c03207c69
        let outer = generic
            .iter()
            .filter(|outer| encloses((outer.line, outer.end_line), (class.line, class.end_line)))
            .map(|outer| &*outer.type_parameter_names)
            .collect();
        let is_its = |relation: &&EntityRelation| relation.from_entity == class.name && relation.from_line.is_none_or(|line| line == class.line);
        found.class(class, &analysis.relations.iter().filter(is_its).collect::<Vec<_>>(), outer);
        for method in &class.methods {
            found.calls(method, &[&class.name, ".", &method.name].concat(), Some(&class.name));
        }
    }
    for function in &analysis.functions {
        found.signature(function, &function.name, None, &[]);
        found.calls(function, &function.name, None);
    }
    found.named
}

fn holds(names: &[Text], name: &str) -> bool {
    names.iter().any(|of| of == name)
}

/// What holds inside a node of the tree.
struct Scope<'t> {
    /// The node that the next one behind it has.
    end: usize,
    /// The nearest function or class that has a name.
    symbol: Option<&'t str>,
    class: Option<&'t str>,
    placeholders: Vec<Text<'t>>,
}

/// What only the tree shows: the types of the arrows, of the variables and of the casts, and what is made with `new`.
///
// port: src/extractors/plugins/javascript/type-references.ts#extractTsTypeReferences@0fa73e3a5b0e
// port: src/extractors/plugins/javascript/type-references.ts#walkTsLike@bed9c95287f2
pub fn extract_ts_type_references<'t>(index: &Index<'t>) -> Vec<NamedType<'t>> {
    let (k, f, o) = (kinds(), fields(), own::kinds());
    // port: src/extractors/plugins/javascript/type-references.ts#GENERIC_SCOPES@0cbb0f6caa9d
    let generic = [
        k.function_declaration,
        k.generator_function_declaration,
        k.function_expression,
        k.generator_function,
        k.arrow_function,
        k.method_definition,
        k.class_declaration,
        k.abstract_class_declaration,
        k.class,
        k.interface_declaration,
        k.type_alias_declaration,
        o.method_signature,
        o.abstract_method_signature,
        o.function_type,
        o.call_signature,
        o.construct_signature,
    ];
    let named = [k.function_declaration, k.method_definition, k.class_declaration, k.interface_declaration];
    let casts = [k.as_expression, k.type_assertion, k.satisfies_expression];

    let mut found = Found::new(index);
    let mut scopes: Vec<Scope> = Vec::new();
    for node in index.of_kinds(&[&generic[..], &casts, &[k.variable_declarator, k.new_expression]].concat()) {
        while scopes.last().is_some_and(|scope| scope.end <= node.index()) {
            scopes.pop();
        }
        let binds = node.kind() == k.variable_declarator || node.is_one_of(&casts);
        let placeholders = match binds {
            true => type_binder_names(index, stated_type(node)),
            false if node.is_one_of(&generic) => type_parameter_names_of(index, node),
            false => Vec::new(),
        };
        let (symbol, class) = scopes.last().map_or((None, None), |scope| (scope.symbol, scope.class));
        let is_placeholder = |name: &str| holds(&placeholders, name) || scopes.iter().any(|scope| holds(&scope.placeholders, name));
        let at = |line, symbol| Site { line, symbol, class };
        let around = symbol.unwrap_or("(top-level)");
        let line = index.line(node);
        if node.is(k.arrow_function) {
            // port: src/extractors/plugins/javascript/type-references.ts#extractTsFnTypes@be3f5f2eb5d8
            let list = node.child(f.parameters).or_else(|| node.children().find(|child| child.is(k.formal_parameters)));
            let params = list.into_iter().flat_map(Node::children);
            for param in params.filter(|param| param.is_one_of(&[k.required_parameter, k.optional_parameter, k.rest_pattern])) {
                if let Some(of) = stated_type(param) {
                    found.types(without_colon(of.text()), "parameter", "EXTRACTED", at(index.line(param), around), is_placeholder);
                }
            }
            if let Some(of) = node.child(f.return_type) {
                found.types(without_colon(of.text()), "return", "EXTRACTED", at(line, around), is_placeholder);
            }
        } else if node.is(k.variable_declarator) {
            if let Some(of) = stated_type(node) {
                let name = node.text_of(f.name).unwrap_or("(variable)");
                let inside = symbol.map(|symbol| [symbol, ".", name].concat());
                found.types(without_colon(of.text()), "variable", "EXTRACTED", at(line, inside.as_deref().unwrap_or(name)), is_placeholder);
            }
        } else if node.is_one_of(&casts) {
            let first = |kind| node.children().find(|child| child.is(kind));
            if let Some(of) = node.child(f.type_name).or_else(|| first(k.type_identifier)).or_else(|| first(k.generic_type)) {
                found.types(of.text(), "cast", "EXTRACTED", at(line, around), is_placeholder);
            }
        } else if node.is(k.new_expression) {
            if let Some(of) = node.child(f.constructor).or_else(|| node.child(f.name)) {
                found.types(of.text(), "instantiation", "INFERRED", at(line, around), is_placeholder);
            }
        }
        let name = node.is_one_of(&named).then(|| node.text_of(f.name)).flatten().filter(|name| !name.is_empty());
        let is_type = node.is_one_of(&[k.class_declaration, k.interface_declaration]);
        if name.is_some() || !placeholders.is_empty() {
            scopes.push(Scope { end: node.end_index(), symbol: name.or(symbol), class: name.filter(|_| is_type).or(class), placeholders });
        }
    }
    found.named
}

/// The type that a variable or a parameter states.
fn stated_type(node: Node<'_>) -> Option<Node<'_>> {
    node.child(fields().type_name).or_else(|| node.children().find(|child| child.is(kinds().type_annotation)))
}

// port: src/extractors/shared/type-ref-helpers.ts#stripLeadingColon@accb232658a1
fn without_colon(text: &str) -> &str {
    let text = trim(text);
    text.strip_prefix(':').map_or(text, trim_start)
}

#[cfg(test)]
mod tests {
    use file_core::File;

    use super::*;
    use crate::records::{Call, Param, Property};
    use crate::{read, Grammar};

    /// Each use of a type in the order of the list: its name, how it is used, the line and who names it. One that is not
    /// certain has a `?`.
    fn uses(text: &str, analysis: &Analysis) -> Vec<String> {
        let tree = read(Grammar::Tsx, text).expect("there is a tree");
        let file = File { text, path: "squad.ts", builtin_types: &["string", "null", "Map"], ..File::default() };
        let mut out = Writer::default();
        out.open(model::Kind::Object);
        write_type_references(&Index::new(&file, &tree, "typescript", false), analysis, &mut out);
        out.close(model::Kind::Object);
        let json = out.finish();
        let items = json.split("{\"rawType\"").skip(1).map(|item| {
            let of = |key: &str| item.split_once(&format!("\"{key}\":")).map_or("-", |(_, rest)| rest.split([',', '}']).next().unwrap_or("").trim_matches('"'));
            let doubt = if of("confidence") == "INFERRED" { "?" } else { "" };
            format!("{} {}{doubt} {} {} {}", of("typeName"), of("usageKind"), of("sourceLine"), of("sourceSymbol"), of("sourceClass"))
        });
        items.collect()
    }

    fn function<'t>(name: &'t str, line: u32, params: &[&'t str], answer: Option<&'t str>, calls: &[(&'t str, u32)], binds: &[&'t str]) -> Function<'t> {
        Function {
            name: name.into(),
            line,
            params: params.iter().map(|of| Param { of: Some((*of).into()), ..Param::default() }).collect(),
            return_type: answer.map(Text::Borrowed),
            calls: calls.iter().map(|(name, line)| Call { name: (*name).into(), line: *line, ..Call::default() }).collect::<Vec<_>>().into(),
            type_parameter_names: binds.iter().map(|name| (*name).into()).collect(),
            ..Function::default()
        }
    }

    fn property<'t>(name: &'t str, of: &'t str, sees_outer: Option<bool>) -> Property<'t> {
        Property { name: name.into(), of: Some(of.into()), sees_outer_type_parameters: sees_outer, ..Property::default() }
    }

    #[test]
    fn what_is_declared_names_its_types() {
        let class = Class {
            name: "League".into(),
            extends: Some("Table<Squad>".into()),
            implements: vec!["Named".into(), "Ranked".into()],
            line: 1,
            end_line: 9,
            type_parameter_names: vec!["Squad".into()],
            properties: vec![property("clubs", "Map<string, Club>", None), property("best", "Squad", Some(false)), property("next", "Squad", None)],
            methods: vec![
                function(
                    "add",
                    4,
                    &["Club", "Squad"],
                    Some("Round | null"),
                    &[("Referee.call", 5), ("Referee.warn", 5), ("Referee.warn", 6), ("squad.add", 6)],
                    &[],
                ),
                Function { sees_outer_type_parameters: Some(false), ..function("make", 7, &["Squad"], None, &[], &[]) },
            ],
            ..Class::default()
        };
        let functions = vec![function("pick", 11, &["Player", "Club"], Some("Coach"), &[], &["Player"])];
        assert_eq!(
            uses("", &Analysis { classes: vec![class], functions, ..Analysis::default() }),
            [
                "Table extends 1 League League",
                "Named implements 1 League League",
                "Ranked implements 1 League League",
                "Club generic-arg 1 League.clubs League",
                "Squad field 1 League.best League",
                "Club parameter 4 League.add League",
                "Round return 4 League.add League",
                "Squad parameter 7 League.make League",
                "Referee instantiation? 5 League.add League",
                "Referee instantiation? 6 League.add League",
                "Club parameter 11 pick -",
                "Coach return 11 pick -",
            ]
        );
    }

    #[test]
    fn a_type_inside_another_knows_its_placeholders() {
        let class = |name: &'static str, line, end_line, binds: &[&'static str]| Class {
            name: name.into(),
            line,
            end_line,
            type_parameter_names: binds.iter().map(|name| (*name).into()).collect(),
            properties: vec![property("of", "Squad", None)],
            ..Class::default()
        };
        let classes = vec![class("League", 1, 5, &["Squad"]), class("Table", 2, 3, &[]), class("Cup", 7, 9, &[])];
        assert_eq!(uses("", &Analysis { classes, ..Analysis::default() }), ["Squad field 7 Cup.of Cup"]);
    }

    #[test]
    fn a_relation_is_a_field_and_no_type_above() {
        let relation =
            |line| EntityRelation { from_entity: "Club".into(), from_line: line, from_field: "squad".into(), to_entity: "Squad".into(), ..Default::default() };
        let class = Class { name: "Club".into(), implements: vec!["Squad".into(), "Named".into()], line: 1, ..Class::default() };
        let of = |relations| {
            let analysis = Analysis { classes: vec![class.clone()], relations, ..Analysis::default() };
            crate::testkit::with_tree("", |index| {
                let named = extract_type_references(index, &analysis).into_iter();
                named.map(|of| format!("{} {} {}", of.name, of.usage, of.symbol)).collect::<Vec<_>>()
            })
        };
        assert_eq!(of(vec![relation(None)]), ["Named implements Club", "Squad field Club.squad"]);
        assert_eq!(of(vec![relation(Some(1))]), of(vec![relation(None)]));
        assert_eq!(of(vec![relation(Some(9))]), ["Squad implements Club", "Named implements Club"]);
    }

    /// Those that only the tree shows.
    fn in_the_tree(grammar: Grammar, text: &str) -> Vec<String> {
        crate::testkit::with_grammar(grammar, text, |index| {
            let named = extract_ts_type_references(index).into_iter();
            named.map(|of| format!("{} {} {} {}", of.name, of.usage, of.line, of.symbol)).collect()
        })
    }

    #[test]
    fn arrows_variables_casts_and_what_is_made() {
        let text = "const kick = (ball: Ball, far?: Far, ...of: Club[]): Goal => ball as Shot;
class League {
  add() { const club: Club = new Stadium.Home(); return club satisfies Named<Squad>; }
}";
        let found = [
            "Ball parameter 1 (top-level)",
            "Far parameter 1 (top-level)",
            "Club parameter 1 (top-level)",
            "Goal return 1 (top-level)",
            "Shot cast 1 (top-level)",
            "Club variable 3 add.club",
            "Home instantiation 3 add",
            "Named cast 3 add",
            "Squad generic-arg 3 add",
        ];
        assert_eq!(in_the_tree(Grammar::Tsx, text), found);
        // One in front of the value is not read.
        assert_eq!(in_the_tree(Grammar::TypeScript, "const club: Club = <Squad>of;"), ["Club variable 1 club"]);
    }

    #[test]
    fn a_placeholder_holds_in_what_binds_it_alone() {
        let text = "const pick = <Player,>(from: Player, to: Club): Player => { const last: Player = from; return last; };
const other: Player = pick();
const first: Club extends Squad<infer Coach> ? Coach : never = make(new Coach());";
        assert_eq!(in_the_tree(Grammar::Tsx, text), ["Club parameter 1 (top-level)", "Player variable 2 other", "Club variable 3 first"]);
    }

    #[test]
    fn a_use_stands_once_and_a_field_is_no_variable() {
        let class = Class { name: "add".into(), line: 1, properties: vec![property("club", "Club", None)], ..Class::default() };
        let analysis = Analysis { classes: vec![class], functions: vec![function("draw", 2, &["Club", "Club"], None, &[], &[])], ..Analysis::default() };
        let text = "function add() { const club: Club = x, away: Club = y; new Club(); new Club(); }";
        let found = ["Club field 1 add.club add", "Club parameter 2 draw -", "Club variable 1 add.away -", "Club instantiation? 1 add -"];
        assert_eq!(uses(text, &analysis), found);
        assert_eq!(uses("kick();", &Analysis::default()), [""; 0]);
    }
}
