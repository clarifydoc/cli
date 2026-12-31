//! One Rust file and what is read of it, in the order in which the TypeScript asks (`index.ts`, `rustSpec`).

use file_core::{is_keyword, Facts, File};
use file_program::{inline_body_column, place_of_name, Body, Class, Code, Declared, Draft, Entities, Function, Head, Import, LiteralRules, Made, Texts};
use js_regex::js_regex;

use crate::once::Once;
use crate::test_modules::TestModules;
use crate::{
    classes, data_sources, embedded_files, entities, event_dispatch, inline_tests, locals, member_effects, module_calls, module_refs, own_servers, params,
    path_heads, request_wrappers, rocket_mounts, routes, struct_receivers, text, type_aliases, url_helpers, Rust,
};

pub struct Program<'t> {
    texts: Texts<'t>,
    pub once: Once<'t>,
    /// The text of the file as it is written.
    source: &'t str,
    /// The lines as bodies are read.
    plain: Code<'t>,
    /// It is the file at the root of a crate.
    is_root: bool,
}

/// `Club { … }` and `league::Club { … }` make a value of a type.
// port: src/extractors/plugins/rust/index.ts#RUST_LITERALS@9d24f0a0d544
const LITERALS: LiteralRules = LiteralRules {
    separator: "::",
    is_capital: true,
    lead_words: &["return", "=>", "break", "Some", "Ok", "Err"],
    not_types: &["Self", "Some", "None", "Ok", "Err", "Box", "Vec", "Arc", "Rc", "Option", "Result"],
};

/// The name of the function that a line declares.
pub fn declared_name(line: &str) -> Option<(&str, usize)> {
    let found = js_regex!(r"(?:pub\s+)?(?:async\s+)?fn\s+([a-zA-Z_]\w*)\s*[<(]").exec(line, 0)?;
    let name = found.get(1)?;
    let at = found.start() + line[found.start()..].find(name)?;
    Some((name, at))
}

/// Whether another file can call the function that a line declares.
pub fn is_open(line: &str) -> bool {
    model::trim_start(line).starts_with("pub") || declared_name(line).is_none()
}

impl<'t> file_program::Program<'t> for Program<'t> {
    fn new(texts: Texts<'t>, file: &File<'t>) -> Self {
        let name = file.path.rsplit('/').next();
        Program { texts, once: Once::new(texts.forms), source: file.text, plain: text::plain(texts.forms), is_root: matches!(name, Some("main.rs" | "lib.rs")) }
    }

    // port: src/extractors/plugins/rust/index.ts#rustSpec@474f5083c9ff
    fn declared(&self, row: usize) -> Option<Declared<'t>> {
        let line = &self.texts.forms.raw[row];
        let (name, at) = declared_name(line.text)?;
        (!is_keyword(name) && self.texts.forms.starts_in_code(row)).then_some(Declared { name, at })
    }

    fn body_column(&self, row: usize, from: usize) -> Option<usize> {
        inline_body_column(self.texts.forms.raw[row].text, from)
    }

    fn head(&self, row: usize, name: &str, at: Option<usize>) -> Head<'t> {
        let line = self.texts.forms.raw[row].text;
        let return_type = params::return_type(line, at.unwrap_or_default()).map(Into::into);
        let is_async = line.contains("async ") && declared_name(line).is_some();
        Head { params: params::params(self.texts.forms, row, name), return_type, is_async }
    }

    fn is_exported(&self, row: usize, _name: &str) -> bool {
        is_open(self.texts.forms.raw[row].text)
    }

    fn handler(&self, function: &mut Function<'t>) {
        let forms = self.texts.forms;
        let row = function.line as usize - 1;
        let inline = forms.raw.get(row).and_then(|line| {
            let at = place_of_name(line.text, &function.name)?;
            inline_body_column(line.text, at + function.name.len())
        });
        let body = Body::of(forms, &self.plain, text::plain_line, (function.line, function.end_line), inline);
        function.locals = locals::locals(forms, &body, &function.params);
        function.locals_first = !function.locals.is_empty();
    }

    fn classes(&self, functions: &mut Vec<Function<'t>>, is_parsed: bool) -> Vec<Class<'t>> {
        classes::classes(self.texts.forms, &self.plain, self, functions, is_parsed)
    }

    fn imports(&self) -> Vec<Import<'t>> {
        self.once.imports().to_vec()
    }

    /// They are read of the lines without comments. What a test serves is there for it alone.
    fn routes(&self, draft: &mut Draft<'t>, facts: &mut Facts) {
        let forms = self.texts.forms;
        let tests = TestModules::of(forms);
        let mut told: Vec<_> = rocket_mounts::fact(forms).into_iter().chain(tests.fact()).collect();
        draft.routes = routes::routes(forms, &mut told);
        draft.routes.retain(|route| !tests.hold(route.line));
        facts.list("routeFacts", &told);
    }

    /// The TypeScript reads a file again of which it blanked strings, and does not look for the servers of its tests then.
    fn data_sources(&self, _draft: &Draft<'t>, facts: &mut Facts) -> Vec<u32> {
        let mut sources;
        if self.texts.is_changed() {
            sources = data_sources::sources(&Once::new(self.texts.written));
        } else {
            sources = data_sources::sources(&self.once);
            own_servers::mark_requests(&self.once, &mut sources);
        }
        facts.list("dataSources", &sources);
        Vec::new()
    }

    fn finish(&self, draft: &mut Draft<'t>) {
        let forms = self.texts.forms;
        struct_receivers::name_receivers(forms, &mut draft.functions);
        let made = Made::new::<Rust>(forms, LITERALS);
        draft.members_mut().for_each(|function| made.add_calls(function));
        inline_tests::mark(forms, &mut draft.functions);
    }

    fn lists(&self, _draft: &Draft<'t>, facts: &mut Facts) {
        tell(facts, "pathReferences", &module_refs::files(self.texts.forms));
        let forms = self.texts.forms;
        facts.list("typeAliases", &type_aliases::aliases(&self.once));
        facts.list("messageHandlers", &event_dispatch::registrations(forms));
        let mut calls = request_wrappers::path_calls(&self.once);
        own_servers::mark_arguments(&self.once, &mut calls);
        facts.list("pathArgCalls", &calls);
        facts.list("packageVariables", &member_effects::static_variables(forms));
    }

    fn entities(&self, draft: &mut Draft<'t>) -> Entities<'t> {
        entities::entities(&self.texts, draft)
    }

    // port: src/extractors/plugins/rust/meta.ts#rustMeta@8ec1e62055e3
    fn settle(&self, draft: &mut Draft<'t>, imports: &[Import<'t>], facts: &mut Facts) {
        module_calls::follow(self.texts.forms, self.is_root, draft, imports, facts);
        facts.list("routes", &draft.routes);
        url_helpers::add(self.texts.written, &mut draft.functions);
        tell(facts, "packageReferences", &path_heads::crates(self.texts.text, imports));
        facts.list("filePathReads", &embedded_files::files(self.source, self.texts.written));
    }
}

/// Gives a list of texts, if there is something in it.
fn tell<S: AsRef<str>>(facts: &mut Facts, key: &'static str, texts: &[S]) {
    if !texts.is_empty() {
        facts.value(key, |out| out.list(texts, |out, text| out.text(text.as_ref())));
    }
}
