//! One Go file and what is read of it, in the order in which the TypeScript asks (`index.ts`, `goSpec`).

use std::borrow::Cow;

use file_core::{undecorated, Facts, File};
use file_program::{Class, Declared, Draft, Entities, Forms, Function, Head, Import, LiteralRules, Made};
use js_regex::js_regex;
use lookup::LookupMap;
use model::Writer;

use crate::addressed_types::{addressed, code_lines};
use crate::call_args::CallArgs;
use crate::classes::classes;
use crate::functions::{functions, GoFunction};
use crate::generics::declared_return;
use crate::returned_text::returned_text;
use crate::shadows::hide_types;
use crate::signature::{grouped_params, signature, signature_named_at, stated_result};
use crate::text::{Text, Told};
use crate::{
    arg_origins, build_constraints, data_sources, declared_types, di_bindings, entities, func_vars, grpc_register, http_clients, huma, imports, method_values,
    module_values, package, path_arg_calls, request_access, responses, routes, scheduled_jobs, test_cases, test_suites, thrift_handlers, where_fields,
};

pub struct Program<'t> {
    text: Text<'t>,
    /// The variables of the package that hold a function, by the lines that declare them.
    func_vars: LookupMap<usize, &'t str>,
    functions: Vec<GoFunction<'t>>,
    /// The text of the file as it is written, and its path.
    source: &'t str,
    path: &'t str,
}

/// `Club{…}` and `&league.Club{…}` make a value of a type.
// port: src/extractors/plugins/go/index.ts#GO_LITERALS@00bd84708039
const LITERALS: LiteralRules = LiteralRules {
    separator: ".",
    line_comment: "//",
    is_capital: false,
    lead_words: &["return", "case"],
    not_types: &["struct", "interface", "map", "func", "chan", "var", "type", "if", "for", "switch", "else", "select", "go", "defer", "range"],
};

/// Whether a line declares a function or a method. Any other function is the one of a variable.
///
// port: src/extractors/plugins/go/index.ts#isFuncLine@6d4073048523
fn is_func_line(line: &str) -> bool {
    js_regex!(r"^\s*func\b").test(line)
}

fn json_of(write: impl FnOnce(&mut Writer)) -> String {
    let mut out = Writer::default();
    write(&mut out);
    out.finish()
}

impl<'t> file_program::Program<'t> for Program<'t> {
    fn new(forms: &'t Forms<'t>, file: &File<'t>) -> Self {
        Program { text: Text::new(forms), func_vars: func_vars::func_vars(forms), functions: functions(forms), source: file.text, path: file.path }
    }

    // port: src/extractors/plugins/go/index.ts#goSpec@f565d7a8b4b0
    fn declared(&self, row: usize) -> Option<Declared<'t>> {
        let line = self.text.raw(row);
        let name = match js_regex!(r"^func\s+(?:\([^)]+\)\s*)?([a-zA-Z_]\w*)\s*[[(]").first_group(line) {
            Some(name) if self.text.forms.starts_in_code(row) => name,
            _ => {
                let name = js_regex!(r"^(?:var\s+|\s+)([a-zA-Z_]\w*)\b").first_group(line)?;
                (!file_core::is_keyword(name) && self.func_vars.contains_key(&row)).then_some(name)?
            }
        };
        Some(Declared { name, at: line.find(name)? })
    }

    fn body_column(&self, row: usize, from: usize) -> Option<usize> {
        func_vars::body_column(self.text.raw(row), from)
    }

    /// A function of a variable has its parameters from its literal, which is read later (`classes`).
    ///
    // port: src/extractors/plugins/go/index.ts#goReturnType@ef47d7dcf070
    fn head(&self, row: usize, name: &str, at: Option<usize>) -> Head<'t> {
        let forms = self.text.forms;
        let of_line = is_func_line(self.text.raw(row)).then(|| signature(forms, row, Some(name))).flatten();
        let params = of_line.map_or_else(Vec::new, |signature| grouped_params(&signature.params));
        let results = signature_named_at(forms, row, at).map_or_else(Vec::new, |signature| signature.results);
        let return_type = stated_result(&results).filter(|of| !of.is_empty()).map(|of| Cow::Owned(undecorated(of).to_string()));
        Head { params, return_type }
    }

    fn is_exported(&self, row: usize, name: &str) -> bool {
        name.starts_with(|c: char| c.is_ascii_uppercase())
            || !js_regex!(r"^func\s+(?:\([^)]+\)\s*)?([a-zA-Z_]\w*)\s*[[(]").test(self.text.raw(row))
                && !js_regex!(r"^(?:var\s+|\s+)([a-zA-Z_]\w*)\b").test(self.text.raw(row))
    }

    fn handler(&self, function: &mut Function<'t>) {
        let rows = function.line as usize..(function.end_line as usize).min(self.text.count());
        function.responses = responses::responses(&self.text, rows.clone(), &function.params);
        function.request_access = request_access::access(&self.text, rows);
    }

    fn classes(&self, functions: &mut Vec<Function<'t>>) -> Vec<Class<'t>> {
        classes(&self.text, functions)
    }

    fn imports(&self) -> Vec<Import<'t>> {
        let mut all = imports::imports(&self.text);
        all.extend(imports::spawned(&self.text));
        all
    }

    fn routes(&self, draft: &mut Draft<'t>, facts: &mut Facts) {
        let text = &self.text;
        let mut told_facts = Vec::new();
        let mut routes = routes::routes(text, &mut told_facts);
        routes.extend(huma::routes(text, &mut told_facts));
        told_facts.extend(thrift_handlers::facts(text));
        told_facts.extend(grpc_register::facts(text));
        told_facts.extend(routes::function_values(text));
        // The tree tells of them itself.
        if !draft.is_parsed {
            draft.members_mut().for_each(|function| method_values::add(function, &text.served));
        }
        if !routes.is_empty() {
            draft.members_mut().for_each(|function| method_values::drop_handlers(function, &routes));
        }
        let mut told = Told::new(text);
        for route in &mut routes {
            if let Some(path) = told.of(&route.path) {
                route.path = path.into();
            }
        }
        for fact in &mut told_facts {
            if let Some(data) = told.of(&fact.data) {
                fact.data = data;
            }
        }
        facts.list("routes", &routes);
        facts.list("routeFacts", &told_facts);
    }

    fn data_sources(&self, _draft: &Draft<'t>, facts: &mut Facts) -> Vec<u32> {
        let mut sources = data_sources::sources(&self.text, &self.functions);
        where_fields::add(&self.text, &self.functions, &mut sources);
        facts.list("dataSources", &sources);
        sources.iter().map(|source| source.line).collect()
    }

    // port: src/extractors/plugins/go/index.ts#withGoDeclaredReturns@90b700b28e5d
    fn finish(&self, draft: &mut Draft<'t>) {
        let text = &self.text;
        let made = Made::new(text.forms, LITERALS);
        let of_literals = CallArgs::new(text);
        let complete = |function: &mut Function<'t>| {
            made.add_calls(function);
            if let Some(signature) = (function.line as usize).checked_sub(1).and_then(|row| signature(text.forms, row, Some(&function.name))) {
                let placeholders = if signature.type_params.is_empty() { signature.receiver_params } else { signature.type_params };
                if let Some(of) = declared_return(&signature.results, &placeholders) {
                    function.declared_return = Some(of);
                }
            }
            of_literals.add(function);
            arg_origins::add(function, text, &self.functions);
        };
        for function in &mut draft.functions {
            complete(function);
            test_cases::mark(function, text);
            hide_types(function, text);
        }
        for method in draft.classes.iter_mut().flat_map(|class| &mut class.methods) {
            complete(method);
            hide_types(method, text);
        }
        test_cases::mark_suites(&mut draft.classes, text);
        for method in draft.classes.iter_mut().flat_map(|class| &mut class.methods) {
            method.returns_text = returned_text(text, method);
        }
    }

    fn lists(&self, _draft: &Draft<'t>, facts: &mut Facts) {
        let text = &self.text;
        facts.list("diBindings", &di_bindings::bindings(text));
        let code = code_lines(text);
        let addressed = addressed(&code);
        if !addressed.is_empty() {
            facts.json(
                "addressedTypes",
                json_of(|out| {
                    out.list(&addressed, |out, name| out.text(name));
                }),
            );
        }
        if test_suites::may_run(text) {
            facts.list("testSuites", &test_suites::suites(text, &code));
        }
        facts.list("typeAliases", &declared_types::aliases(text));
        facts.list("collectionTypes", &declared_types::collections(text));
        if let Some(name) = package::clause(text) {
            facts.json(
                "packageClause",
                json_of(|out| {
                    out.text(name);
                }),
            );
        }
        facts.list("httpClientRegistrations", &http_clients::registrations(text));
        facts.list("pathArgCalls", &path_arg_calls::calls(text, &self.functions));
        let values = module_values::values(text);
        if !values.is_empty() {
            facts.json(
                "moduleValues",
                json_of(|out| {
                    out.object(|out| {
                        for (name, value) in &values {
                            out.key(name).text(value);
                        }
                    });
                }),
            );
        }
        facts.list("moduleBindings", &package::typed(text, None));
        facts.list("packageVariables", &package::names(text));
        facts.list("entryPoints", &scheduled_jobs::jobs(text));
    }

    fn entities(&self, draft: &mut Draft<'t>) -> Entities<'t> {
        entities::entities(&self.text, self.source, self.path, draft)
    }

    fn flags(&self, out: &mut Writer) {
        if let Some(constraint) = build_constraints::exclusion(self.source, self.path) {
            out.key("excludedFromDefaultBuild").text(&constraint);
        }
    }
}
