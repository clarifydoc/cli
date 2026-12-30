//! What the handlers of axum, actix-web and rocket read of a request and which calls must not have it:
//! `src/extractors/plugins/rust/taint.ts`. The walk is the one of the crate `file-taint`.

use file_program::Taint;
use file_taint::{followed, Assignment, Call, Danger, Part, Pattern, TaintSpec, Worth};
use js_regex::{dynamic, escape, js_regex, JsRegex};
use model::{without_space, SecurityCategory};
use tree_sitter::{Parser, Tree};

/// Where the values of requests go in a text with `\n` at the end of each line. None: it names no framework, or a part of it
/// is no code.
///
// port: src/extractors/plugins/rust/taint.ts#rustTaint@afe49bb6c76f
pub fn taint(text: &str) -> Option<Taint<'_>> {
    // port: src/extractors/plugins/rust/meta.ts#rustMeta@8ec1e62055e3
    if !js_regex!(r"\b(?:axum|actix_web|rocket|poem)\b").test(text) {
        return None;
    }
    let tree = as_written(text).filter(|tree| !tree.root_node().has_error())?;
    Some(followed(&tree, text, &RustTaint::new(Part::new(tree.root_node(), text), text)))
}

/// The tree of a text as it is written. The one that the functions are read of takes `&raw.len()` for what it is, while the
/// grammar alone finds an error in it.
fn as_written(text: &str) -> Option<Tree> {
    let mut parser = Parser::new();
    parser.set_language(&tree_sitter_rust::LANGUAGE.into()).ok()?;
    parser.parse(text, None)
}

/// The named children of what stands in a field.
fn named_in<'a>(part: Part<'a>, field: &str) -> Vec<Part<'a>> {
    part.field(field).map(Part::named).unwrap_or_default()
}

fn text_in<'a>(part: Part<'a>, field: &str) -> &'a str {
    part.field(field).map_or("", Part::text)
}

/// What stands between the quotes of a string, without its escapes.
///
// port: src/extractors/plugins/rust/taint.ts#contentOf@4d6a0bd91fda
fn content(string: Part) -> String {
    string.named().into_iter().filter(|part| part.is("string_content")).map(Part::text).collect()
}

/// What is called, as it is written. A call in it keeps its first argument where that is a string:
/// `Command::new(sh).arg(-c).arg`.
///
// port: src/extractors/plugins/rust/taint.ts#calleeText@6d2b9f296543
fn callee(function: Option<Part>) -> String {
    let Some(function) = function else { return String::new() };
    match function.kind() {
        "generic_function" => callee(function.field("function")),
        "field_expression" => [&*callee(function.field("value")), ".", text_in(function, "field")].concat(),
        "call_expression" => {
            let first = function.field("arguments").and_then(Part::first_named).filter(|first| first.is("string_literal"));
            [&*callee(function.field("function")), "(", &first.map(content).unwrap_or_default(), ")"].concat()
        }
        "await_expression" | "try_expression" | "parenthesized_expression" | "reference_expression" => callee(function.first_named()),
        _ => without_space(function.text()).into_owned(),
    }
}

/// The last name of a type and what stands between its `<` and `>`: `Query` and `Search` of `web::Query<Search>`.
struct Head<'a> {
    name: &'a str,
    arguments: Vec<Part<'a>>,
}

// port: src/extractors/plugins/rust/taint.ts#typeHead@92c977c0890a
fn head_of(of: Option<Part>) -> Option<Head> {
    let of = of?;
    match of.kind() {
        "generic_type" => {
            let path = of.field("type")?;
            let name = if path.is("scoped_type_identifier") { text_in(path, "name") } else { path.text() };
            (!name.is_empty()).then(|| Head { name, arguments: named_in(of, "type_arguments") })
        }
        "scoped_type_identifier" => Some(Head { name: text_in(of, "name"), arguments: Vec::new() }),
        "type_identifier" | "primitive_type" => Some(Head { name: of.text(), arguments: Vec::new() }),
        _ => None,
    }
}

/// The first struct of a name that stands in a part and in no function.
///
// port: src/extractors/plugins/rust/taint.ts#structOf@f2ad505e32ab
fn struct_of<'a>(part: Part<'a>, name: &str) -> Option<Part<'a>> {
    if part.is("struct_item") && part.field("name").is_some_and(|own| own.text() == name) {
        return Some(part);
    }
    if part.is("function_item") {
        return None;
    }
    part.named().into_iter().find_map(|inner| struct_of(inner, name))
}

/// What a value of a type can hold.
enum Shape<'a> {
    Text,
    /// Numbers, truth values, ids and times: nothing that does harm.
    Inert,
    /// The fields of a struct of the file that can hold more than that.
    Fields(Vec<&'a str>),
}

/// None: the file does not say it, as it has no such type.
///
// port: src/extractors/plugins/rust/taint.ts#shapeOf@e2e6ec78ea9f
fn shape_of<'a>(of: Option<Part<'a>>, root: Part<'a>, depth: usize) -> Option<Shape<'a>> {
    let of = of.filter(|_| depth <= 3)?;
    let shape = |of: Option<Part<'a>>| shape_of(of, root, depth + 1);
    match of.kind() {
        "reference_type" | "array_type" | "slice_type" => return shape(of.field("type").or_else(|| of.first_named())),
        "tuple_type" => {
            let parts: Vec<_> = of.named().into_iter().map(|part| shape(Some(part))).collect();
            if parts.iter().any(|part| matches!(part, Some(Shape::Text | Shape::Fields(_)))) {
                return Some(Shape::Text);
            }
            return parts.iter().all(Option::is_some).then_some(Shape::Inert);
        }
        _ => {}
    }
    let head = head_of(Some(of))?;
    let argument = |at: usize| head.arguments.get(at).copied();
    match head.name {
        "HashMap" | "BTreeMap" => return Some(shape(argument(1)).filter(|of| matches!(of, Shape::Inert)).unwrap_or(Shape::Text)),
        "Cow" | "Arc" | "Rc" | "Bytes" if head.arguments.is_empty() => return Some(Shape::Text),
        "Cow" | "Arc" | "Rc" | "Bytes" | "Option" | "Vec" | "Box" => return shape(argument(0)),
        "String" | "str" | "PathBuf" | "Value" => return Some(Shape::Text),
        _ => {}
    }
    // port: src/extractors/plugins/rust/taint.ts#INERT@ca2a731ffc64
    if js_regex!(r"^(?:[iu](?:8|16|32|64|128|size)|f(?:32|64)|bool|char|Uuid|Duration|DateTime|NaiveDate|NaiveDateTime|SystemTime|IpAddr)$").test(head.name) {
        return Some(Shape::Inert);
    }
    let fields = struct_of(root, head.name)?.field("body").filter(|body| body.is("field_declaration_list"))?;
    let holds_more = |field: &Part<'a>| shape(field.field("type")).is_some_and(|of| !matches!(of, Shape::Inert));
    let fields = fields.named().into_iter().filter(|field| field.is("field_declaration")).filter(holds_more);
    Some(Shape::Fields(fields.map(|field| text_in(field, "name")).filter(|name| !name.is_empty()).collect()))
}

/// The names that a pattern gives a value: `q`, `Query(q)`, `(a, b)`, `mut x`. The name of what is taken apart is none.
///
// port: src/extractors/plugins/rust/taint.ts#patternNames@de35163ac9c4
fn pattern_names(pattern: Option<Part<'_>>) -> Vec<&str> {
    let Some(pattern) = pattern else { return Vec::new() };
    if pattern.is("identifier") {
        return vec![pattern.text()];
    }
    let taken_apart = pattern.field("type");
    let inner = pattern.named().into_iter().filter(|part| taken_apart != Some(*part));
    inner.flat_map(|part| pattern_names(Some(part))).collect()
}

/// The parameters of a function, without `self` and what stands between them.
fn parameters(function: Part) -> Vec<Part> {
    named_in(function, "parameters").into_iter().filter(|part| part.is("parameter")).collect()
}

/// The attribute above a function that makes it a handler of rocket: `#[get("/clubs/<id>")]`. Empty where there is none.
///
// port: src/extractors/plugins/rust/taint.ts#routeAttribute@9e33d09c0402
fn route_attribute<'a>(function: Part<'a>) -> &'a str {
    let above = std::iter::successors(function.previous_named(), |part| part.previous_named());
    let mut attributes = above.take_while(|part| matches!(part.kind(), "attribute_item" | "line_comment")).filter(|part| part.is("attribute_item"));
    // port: src/extractors/plugins/rust/taint.ts#ROUTE_ATTRIBUTE@94c6b29bc7f1
    let is_route = |part: &Part| js_regex!(r"^#\[\s*(?:rocket::)?(?:get|post|put|patch|delete|head|options|route)\s*\(").test(part.text());
    attributes.find(is_route).map_or("", Part::text)
}

/// Whether a function of a file that names axum is a handler which gets the body of a request as its last parameter
/// `parameter`: it is `async`, and another parameter is one that axum fills, or there is none and it returns what only a
/// handler does.
///
// port: src/extractors/plugins/rust/taint.ts#isAxumHandler@71102e9d3ff8
fn gets_body(function: Part, parameter: Part) -> bool {
    let is_async = |part: &Part| part.is("function_modifiers") && js_regex!(r"\basync\b").test(part.text());
    if !function.children().iter().any(is_async) {
        return false;
    }
    let all = parameters(function);
    let Some((_, others)) = all.split_last().filter(|(last, _)| **last == parameter) else { return false };
    if others.is_empty() {
        // port: src/extractors/plugins/rust/taint.ts#AXUM_RESPONSE@a058a1fb54f6
        return js_regex!(r"\bIntoResponse\b").test(text_in(function, "return_type"));
    }
    // port: src/extractors/plugins/rust/taint.ts#AXUM_EXTRACTOR@5654e279b7e5
    let extractor =
        js_regex!(r"^(?:State|Extension|Path|Query|Json|Form|HeaderMap|TypedHeader|ConnectInfo|Request|Multipart|OriginalUri|Host|CookieJar|MatchedPath)$");
    others.iter().any(|other| head_of(other.field("type")).is_some_and(|head| extractor.test(head.name)))
}

/// The names in the parameters of a handler that a request fills: `q`, or `q.name` for each field of a struct that can hold
/// a text.
///
// port: src/extractors/plugins/rust/taint.ts#requestParams@a76ecdfab08c
fn request_parameters(function: Part, root: Part, uses_axum: bool) -> Vec<String> {
    let attribute = route_attribute(function);
    let mut filled = Vec::new();
    for parameter in parameters(function) {
        let of = parameter.field("type");
        let names = pattern_names(parameter.field("pattern"));
        let head = head_of(of);
        // port: src/extractors/plugins/rust/taint.ts#EXTRACTOR@f7b7e2dbcc5e
        if let Some(head) = head.as_ref().filter(|head| matches!(head.name, "Query" | "Json" | "Path" | "Form")) {
            let value = head.arguments.first().copied();
            let parts = value.filter(|value| value.is("tuple_type")).map(Part::named).filter(|parts| parts.len() == names.len() && names.len() > 1);
            for (at, name) in names.iter().enumerate() {
                match shape_of(parts.as_ref().map_or(value, |parts| Some(parts[at])), root, 0) {
                    Some(Shape::Text) => filled.push(name.to_string()),
                    Some(Shape::Fields(fields)) => filled.extend(fields.iter().map(|field| format!("{name}.{field}"))),
                    Some(Shape::Inert) | None => {}
                }
            }
            continue;
        }
        // port: src/extractors/plugins/rust/taint.ts#AXUM_TEXT@7def5efd5c81
        let is_text = head.as_ref().is_some_and(|head| matches!(head.name, "String" | "Bytes") && head.arguments.is_empty());
        if is_text && uses_axum && gets_body(function, parameter) {
            filled.extend(names.into_iter().map(str::to_string));
        } else if let [name] = names[..] {
            // Rocket itself checks a path that it hands over as a `PathBuf`.
            let is_named = attribute.contains(&format!("<{name}>")) || attribute.contains(&format!("<{name}..>"));
            if is_named && matches!(shape_of(of, root, 0), Some(Shape::Text)) && head.is_none_or(|head| head.name != "PathBuf") {
                filled.push(name.to_string());
            }
        }
    }
    filled
}

/// The names that the requests of a file have, of which a handler reads by itself: `req: HttpRequest`.
///
// port: src/extractors/plugins/rust/taint.ts#requestObjects@e995fcc322fc
fn request_names<'a>(root: Part<'a>) -> Vec<&'a str> {
    let mut names = Vec::new();
    root.each_named(&mut |part: Part<'a>| {
        if part.is("parameter") && head_of(part.field("type")).is_some_and(|head| head.name == "HttpRequest") {
            for name in pattern_names(part.field("pattern")) {
                if !names.contains(&name) {
                    names.push(name);
                }
            }
        }
    });
    names
}

/// The macro that puts a text together of which a part is one.
fn is_format(part: Part) -> bool {
    // port: src/extractors/plugins/rust/taint.ts#FORMAT_MACROS@d50c5e1ce22e
    part.is("macro_invocation") && matches!(text_in(part, "macro"), "format" | "format_args" | "write" | "writeln")
}

/// What Rust says of its trees, for one file.
struct RustTaint<'t> {
    root: Part<'t>,
    uses_axum: bool,
    requests: Vec<&'t str>,
    source: Pattern,
    dangers: Vec<Danger>,
    worths: [(&'static str, Worth); 4],
}

impl<'t> RustTaint<'t> {
    // port: src/extractors/plugins/rust/taint.ts#buildSpec@ecbf8e76e4fd
    fn new(root: Part<'t>, text: &str) -> Self {
        let requests = request_names(root);
        let any = requests.iter().map(|name| escape(name)).collect::<Vec<_>>().join("|");
        let source = [r"(?<![\w.])(?:", &any, r")\.(?:query_string|match_info|uri|path|headers|cookie|cookies|query)\b"].concat();
        RustTaint {
            root,
            uses_axum: js_regex!(r"\buse\s+axum\b|\baxum::").test(text),
            source: if requests.is_empty() { js_regex!(r"(?!)").into() } else { dynamic(&source, "").expect("the pattern is one").into() },
            requests,
            dangers: dangers(js_regex!(r"\breqwest\b").test(text)),
            worths: [
                ("binary_expression", Worth::Nothing(Some(js_regex!(r"^(?:==|!=|<|>|<=|>=|&&|\|\|)$").into()))),
                ("if_expression", Worth::Fields(&["consequence", "alternative"])),
                ("else_clause", Worth::Children),
                ("match_expression", Worth::Arms { body: "body", arm: "match_arm", value: "value" }),
            ],
        }
    }
}

/// The calls that must not have a value of a request.
fn dangers(uses_reqwest: bool) -> Vec<Danger> {
    let danger = |callee: &'static JsRegex, category, cwe, what| Danger { callee: callee.into(), argument: 0, category, cwe, what, when: None };
    let sql = |callee| danger(callee, SecurityCategory::SqlInjection, "CWE-89", "the SQL text");
    let program = |callee, what| danger(callee, SecurityCategory::CommandInjection, "CWE-78", what);
    let redirect = |callee| danger(callee, SecurityCategory::OpenRedirect, "CWE-601", "the redirect target");
    // A `client` is one of HTTP only in a file that names `reqwest`.
    let request = if uses_reqwest {
        js_regex!(
            r"^(?:reqwest|ureq|surf|isahc|attohttpc)::(?:blocking::)?(?:get|post|put|delete|head|patch)$|(?:^|\.)(?:http_?client|client|reqwest_client|http)\.(?:get|post|put|delete|head|patch)$|^reqwest::(?:blocking::)?Client::new\(\)\.(?:get|post|put|delete|head|patch)$"
        )
    } else {
        js_regex!(r"^(?:reqwest|ureq|surf|isahc|attohttpc)::(?:blocking::)?(?:get|post|put|delete|head|patch)$")
    };
    vec![
        sql(js_regex!(r"^(?:sqlx::)?(?:query|query_as|query_scalar|raw_sql)$|^(?:diesel::)?sql_query$")),
        Danger { argument: 1, ..sql(js_regex!(r"^Statement::from_string$")) },
        // port: src/extractors/plugins/rust/taint.ts#DB_HANDLE@f4e04665d328
        sql(js_regex!(
            r"(?:^|\.)(?:db|conn|connection|client|pool|tx|txn|transaction|pg|sqlite|mysql|stmt|\w*_(?:db|conn|pool|client|tx))\w*\.(?:execute|execute_unprepared|query|query_one|query_opt|query_row|query_map|prepare|batch_execute|simple_query|fetch_all|fetch_one|fetch_optional)$"
        )),
        sql(js_regex!(r"(?:^|\.)(?:qb|query_builder|\w+_qb|\w*query_builder)\.push$")),
        program(js_regex!(r"^(?:(?:std|tokio)::process::)?Command::new$"), "the command"),
        program(
            js_regex!(r"^(?:(?:std|tokio)::process::)?Command::new\((?:\/bin\/)?(?:ba|z|da|a)?sh\)(?:\.\w+\([^()]*\))*\.arg\(-c\)\.arg$"),
            "the shell command",
        ),
        danger(
            js_regex!(
                r"^(?:(?:std|tokio|async_std)::)?(?:fs::File|File)::(?:open|create|create_new)$|^(?:(?:std|tokio|async_std)::)?fs::(?:read|read_to_string|read_dir|write|remove_file|remove_dir|remove_dir_all|create_dir|create_dir_all|copy|rename|metadata|canonicalize|hard_link)$"
            ),
            SecurityCategory::PathTraversal,
            "CWE-22",
            "the file path",
        ),
        danger(request, SecurityCategory::Ssrf, "CWE-918", "the URL"),
        redirect(js_regex!(r"^(?:Redirect|axum::response::Redirect|rocket::response::Redirect)::(?:to|temporary|permanent|found|see_other|moved)$")),
        Danger {
            when: Some(|arguments| {
                js_regex!(r#"^\(\s*(?:"location"|(?:header::)?LOCATION)\b"#, "i").test(arguments.first().map_or("", |header| header.text()))
            }),
            ..redirect(js_regex!(
                r"^HttpResponse::(?:Found|SeeOther|TemporaryRedirect|PermanentRedirect|MovedPermanently)\(\)\.(?:insert_header|append_header)$"
            ))
        },
    ]
}

impl TaintSpec for RustTaint<'_> {
    fn functions(&self) -> &[&str] {
        &["function_item"]
    }

    fn handler(&self, function: Part) -> Option<Vec<String>> {
        let filled = request_parameters(function, self.root, self.uses_axum);
        let is_request = |parameter: &Part| pattern_names(parameter.field("pattern")).iter().any(|name| self.requests.contains(name));
        (!filled.is_empty() || (!self.requests.is_empty() && parameters(function).iter().any(is_request))).then_some(filled)
    }

    fn source(&self) -> &JsRegex {
        &self.source
    }

    fn assignment<'a>(&self, node: Part<'a>) -> Option<Assignment<'a>> {
        match node.kind() {
            "let_declaration" | "let_condition" => Some(Assignment { value: node.field("value")?, names: pattern_names(node.field("pattern")), keeps: false }),
            "assignment_expression" | "compound_assignment_expr" => {
                let left = node.field("left").filter(|left| left.is("identifier"))?;
                Some(Assignment { value: node.field("right")?, names: vec![left.text()], keeps: node.is("compound_assignment_expr") })
            }
            // `sql.push_str(&x)`: what is put together holds what it is given beside what it had.
            "call_expression" => {
                let function = node.field("function").filter(|function| function.is("field_expression"))?;
                let built = function.field("value").filter(|built| built.is("identifier"))?;
                let value = node.field("arguments")?.first_named()?;
                let grows = matches!(text_in(function, "field"), "push_str" | "insert_str" | "extend" | "push");
                (grows && !js_regex!(r"(?:qb|builder)", "i").test(built.text())).then(|| Assignment { names: vec![built.text()], value, keeps: true })
            }
            _ => None,
        }
    }

    fn call<'a>(&self, node: Part<'a>) -> Option<Call<'a>> {
        if is_format(node) {
            return Some(Call { callee: [text_in(node, "macro"), "!"].concat(), arguments: Vec::new() });
        }
        if !node.is("call_expression") {
            return None;
        }
        let callee = Some(callee(node.field("function"))).filter(|callee| !callee.is_empty())?;
        let arguments = named_in(node, "arguments").into_iter().filter(|part| !matches!(part.kind(), "line_comment" | "block_comment"));
        Some(Call { callee, arguments: arguments.collect() })
    }

    /// What makes a number or a quoted value of a text, and what says by its name that it cleans one.
    ///
    // port: src/extractors/plugins/rust/taint.ts#SANITIZER@6de604390270
    fn sanitizer(&self) -> &JsRegex {
        js_regex!(
            r"\.parse\s*(?:::\s*<[^>]*>)?\s*\(\s*\)(?:\s*(?:\?|\.unwrap\w*\([^()]*\)|\.expect\([^()]*\)|\.ok\(\)))*(?:\s*\.map_err\([\s\S]*\)(?:\s*\?)*)?\s*$|\.(?:len|count|is_empty|is_some|is_none|is_ok|is_err)\s*\(\s*\)\s*$|\.(?:starts_with|ends_with|contains|contains_key|eq|ne|eq_ignore_ascii_case)\s*\([^()]*\)\s*$|^\s*(?:[iu](?:8|16|32|64|128|size)|f(?:32|64)|Uuid|bool)::(?:from_str|from|parse_str|try_from)\s*\(|^\s*(?:urlencoding|percent_encoding|shlex|shell_escape|html_escape|ammonia|htmlescape)::\w+\s*\(|^\s*(?:utf8_percent_encode|encode_text|encode_safe|encode_double_quoted_string)\s*\(|^\s*(?!(?:Path|PathBuf)::)[\w:.]*(?:[Cc]lean|[Ss]anitiz|[Ee]scape|[Qq]uote|[Vv]alidat|[Nn]ormali[sz]e)[\w:.]*\s*\("
        )
    }

    fn file_name(&self) -> Option<&JsRegex> {
        Some(js_regex!(r"^\s*(?:std::path::)?Path::new\s*\([^()]*\)\s*\.file_name\s*\("))
    }

    fn propagator(&self) -> &JsRegex {
        js_regex!(
            r"^(?:format|format_args|write|writeln)!$|^(?:(?:std::path::)?Path(?:Buf)?::(?:new|from)|String::from|(?:std::)?format|(?:std::)?(?:String|str)::from_utf8(?:_lossy|_unchecked)?)$|\.(?:to_vec|join|push|push_str|replace|replacen|concat|to_string|to_owned|to_lowercase|to_uppercase|trim|trim_matches|trim_start|trim_end|as_str|as_ref|clone|into|unwrap|unwrap_or|unwrap_or_default|expect|cloned|borrow|display|to_str|to_string_lossy|into_inner|as_deref)$"
        )
    }

    fn conditionals(&self) -> &[&str] {
        &["if_expression"]
    }

    /// A test of how a text begins, what it holds or whether it fits a pattern.
    ///
    // port: src/extractors/plugins/rust/taint.ts#GUARD@4db776b8f21f
    fn guard(&self) -> Option<&JsRegex> {
        Some(js_regex!(
            r"\b(?:starts_with|ends_with|strip_prefix|contains|contains_key|is_match|is_absolute|is_ascii_alphanumeric|canonicalize|validate\w*|is_valid\w*|\w*allowed\w*)\s*\(|\bmatches!\s*\(|\.(?:all|any)\s*\("
        ))
    }

    fn strings(&self) -> &[&str] {
        &["string_literal", "raw_string_literal"]
    }

    fn string_reads(&self, string: Part) -> Option<String> {
        string.parent().filter(|tokens| tokens.is("token_tree"))?.parent().filter(|of| is_format(*of))?;
        let text = content(string);
        let text = js_regex!(r"\{\{|\}\}", "g").replace(&*text, "");
        let names: Vec<_> = js_regex!(r"\{([A-Za-z_]\w*)(?::[^}]*)?\}", "g").match_all(&*text).filter_map(|hole| hole.get(1).map(str::to_string)).collect();
        (!names.is_empty()).then(|| names.join(" "))
    }

    /// `format!("https://league.example/{}", x)` begins with the text that says the host, and `format!("{}{x}", base)` with
    /// what fills the first `{}`.
    fn leading<'a>(&self, value: Part<'a>) -> Option<Part<'a>> {
        let mut first = if value.is("reference_expression") { value.first_named()? } else { value };
        if is_format(first) {
            let tokens = first.named().into_iter().find(|part| part.is("token_tree"))?;
            let string = tokens.named().into_iter().find(|part| part.is("string_literal"))?;
            let text = content(string);
            if js_regex!(r"^[a-z][a-z0-9+.-]*:\/\/[^/{\s]+", "i").test(&*text) {
                return Some(string);
            }
            return string.next_named().filter(|_| js_regex!(r"^\{(?:0)?(?::[^}]*)?\}").test(&*text));
        }
        if !first.is("binary_expression") || text_in(first, "operator") != "+" {
            return None;
        }
        while first.is("binary_expression") {
            first = first.field("left")?;
        }
        Some(first)
    }

    fn worths(&self) -> &[(&str, Worth)] {
        &self.worths
    }

    fn returns(&self) -> &[&str] {
        &["return_expression"]
    }

    fn dangers(&self) -> &[Danger] {
        &self.dangers
    }
}
