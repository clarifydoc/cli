//! What Go's handlers read of a request and which calls must not have it: `src/extractors/plugins/go/taint.ts`. The walk is
//! the one of the crate `file-taint`.

use file_program::Taint;
use file_taint::{followed, names_where, Assignment, Call, Danger, Part, TaintSpec};
use js_regex::{dynamic, escape, js_regex, JsRegex};
use reader_core::abi::parse;
use std::borrow::Cow;
use std::rc::Rc;

use crate::syntax::without_space;

/// Where the values of requests go in a text with `\n` at the end of each line. None: no type of it stands for a request.
///
// port: src/extractors/plugins/go/taint.ts#goTaint@8cd11643c1f6
pub fn taint(text: &str) -> Option<Taint<'_>> {
    // port: src/extractors/plugins/go/meta.ts#goMeta@1040c1c51ddb
    if !js_regex!(r"\b(?:gin\.Context|echo\.Context|fiber\.Ctx|buffalo\.Context|http\.Request)\b").test(text) {
        return None;
    }
    let tree = parse(text.as_bytes()).filter(|tree| !tree.root_node().has_error())?;
    taint_in(Part::of(&tree, text))
}

fn taint_in(root: Part) -> Option<Taint<'static>> {
    if ends_without_name(root) {
        return None;
    }
    let requests = request_names(root);
    if requests.is_empty() {
        return Some(Taint::default());
    }
    Some(followed(root, &GoTaint::new(root, &requests)))
}

/// Whether the last token of a tree has no name: the end of the text where it ends a statement, in a file without a line feed
/// behind its last line. The TypeScript takes one for an error.
///
// port: src/parsers/flat-tree.ts#flattenTree@041ff936c1ae
fn ends_without_name(root: Part) -> bool {
    let mut last = root;
    while let Some(part) = last.children().last() {
        last = *part;
    }
    last.kind().is_empty()
}

/// The type of what stands in the field `type`, without white space.
fn type_of<'a>(part: Part<'a>) -> Cow<'a, str> {
    without_space(part.text_in("type"))
}

/// Whether a parameter is a request or what a router hands to a handler for one. `context.Context` is none.
///
// port: src/extractors/plugins/go/taint.ts#REQUEST_TYPE@3d79f91d90cb
fn is_request(parameter: Part) -> bool {
    parameter.is("parameter_declaration")
        && js_regex!(r"^\*?(?:gin\.Context|echo\.Context|fiber\.Ctx|buffalo\.Context|http\.Request)$").test(&*type_of(parameter))
}

/// The names that the requests of a file have.
///
// port: src/extractors/plugins/go/taint.ts#contextNames@5562eee104fa
fn request_names(root: Part<'_>) -> Vec<&str> {
    names_where(root, |part| if is_request(part) { part.fields("name").into_iter().map(Part::text).collect() } else { Vec::new() })
}

/// The names on the left side of a statement.
///
// port: src/extractors/plugins/go/taint.ts#identifiersOf@bdea551205e4
fn left_names(statement: Part<'_>) -> Vec<&str> {
    let Some(left) = statement.field("left") else { return Vec::new() };
    if left.is("identifier") {
        return vec![left.text()];
    }
    let names = left.named().into_iter().filter(|part| part.is("identifier"));
    names.map(Part::text).filter(|name| *name != "_").collect()
}

/// The variable that is given to be filled: `&req`, or `req` where it is a pointer.
///
// port: src/extractors/plugins/go/taint.ts#boundTarget@0bd151ba9043
fn filled(argument: Part<'_>) -> Option<&str> {
    let is_address = argument.is("unary_expression") && argument.field("operator").is_some_and(|operator| operator.text() == "&");
    let variable = if is_address { argument.field("operand")? } else { argument };
    variable.is("identifier").then(|| variable.text())
}

/// The struct that a variable has as its type.
enum Struct<'a> {
    Named(&'a str),
    /// `var req struct { … }`
    Unnamed(Part<'a>),
}

fn struct_of(part: Option<Part<'_>>) -> Option<Struct<'_>> {
    let part = part?;
    match part.kind() {
        "type_identifier" => Some(Struct::Named(part.text())),
        "struct_type" => Some(Struct::Unnamed(part)),
        "unary_expression" => struct_of(part.field("operand")),
        "composite_literal" => struct_of(part.field("type")),
        "call_expression" if part.field("function")?.text() == "new" => struct_of(part.field("arguments")?.first_named()),
        _ => None,
    }
}

/// The struct that a function gives a variable as its type: `var req T`, `req := T{}`, `req := &T{}`, `req := new(T)`. The
/// last one counts.
///
// port: src/extractors/plugins/go/taint.ts#localStructType@5d5cfd7be0cc
fn local_struct<'a>(function: Part<'a>, name: &str) -> Option<Struct<'a>> {
    let mut found = None;
    let first = |part: Part<'a>, field: &str| part.field(field).and_then(Part::first_named);
    function.each_named(&mut |part: Part<'a>| {
        if part.is("var_spec") && part.fields("name").iter().any(|own| own.text() == name) {
            found = struct_of(part.field("type")).or_else(|| struct_of(first(part, "value")));
        } else if part.is("short_var_declaration") && part.field("left").is_some_and(|left| left.text() == name) {
            found = struct_of(first(part, "right"));
        }
    });
    found
}

/// The fields of a struct that can hold a text, as they are read of the variable (`req.Name`). None: the file does not
/// declare the struct, or it has all that another type has. Then the variable stands for all of it.
///
// port: src/extractors/plugins/go/taint.ts#textFields@72a244eade87
// port: src/extractors/plugins/go/taint.ts#INERT_FIELD@2b27ff77572e
fn text_fields(root: Part, of: Struct, variable: &str) -> Option<Vec<String>> {
    let body = match of {
        Struct::Unnamed(body) => body,
        Struct::Named(name) => {
            let mut body = None;
            root.each_named(&mut |part| {
                if part.is("type_spec") && part.field("name").is_some_and(|own| own.text() == name) {
                    body = part.field("type");
                }
            });
            body.filter(|body| body.is("struct_type"))?
        }
    };
    let mut fields = Vec::new();
    body.each_named(&mut |part| {
        if part.is("field_declaration") {
            fields.push(part);
        }
    });
    let mut names = Vec::new();
    for field in fields {
        let own = field.fields("name");
        if own.is_empty() {
            return None;
        }
        let inert = js_regex!(r"^(?:\*|\[\])*(?:u?int(?:8|16|32|64)?|float(?:32|64)|bool|time\.(?:Time|Duration)|uuid\.UUID|decimal\.Decimal)$");
        if !inert.test(&*type_of(field)) {
            names.extend(own.into_iter().map(|name| format!("{variable}.{}", name.text())));
        }
    }
    Some(names)
}

/// Whether a program is started that is a shell and is handed a script: `exec.Command("sh", "-c", script)`. `flag` is where
/// the `-c` stands.
///
// port: src/extractors/plugins/go/taint.ts#shellForm@1426485e5483
fn is_shell(arguments: &[Part], flag: usize) -> bool {
    let text = |at: usize| js_regex!(r#"^["'`]|["'`]$"#, "g").replace(arguments.get(at).map_or("", |argument| argument.text()), "");
    js_regex!(r"^(?:\/bin\/)?(?:ba|z|da|a)?sh$|^cmd(?:\.exe)?$|^powershell(?:\.exe)?$").test(&*text(flag - 1))
        && js_regex!(r"^(?:-c|\/c|-Command)$", "i").test(&*text(flag))
}

/// What Go says of its trees, for one file.
struct GoTaint<'t> {
    root: Part<'t>,
    source: Rc<JsRegex>,
    /// A call that fills a variable from the request: a method of the router, or the decoder of its body.
    fills: Rc<JsRegex>,
    reads: Rc<JsRegex>,
    dangers: Vec<Danger>,
}

impl<'t> GoTaint<'t> {
    /// Something is read of the request only by the names that the requests of the file have. A database is asked only by a
    /// name that says that it is one, as `Query` of a `repo` is a method like any other.
    ///
    // port: src/extractors/plugins/go/taint.ts#buildSpec@0e5e2d0d624a
    fn new(root: Part<'t>, requests: &[&str]) -> Self {
        let request = format!("(?:{})", requests.iter().map(|name| escape(name)).collect::<Vec<_>>().join("|"));
        let source = [
            &format!(
                r"(?<![\w.]){request}\.(?:Query|DefaultQuery|QueryParam|QueryParams|QueryArray|QueryMap|GetQuery|GetQueryArray|Param|Params|ParamsInt|ParamValues|PostForm|PostFormArray|DefaultPostForm|GetPostForm|FormValue|PostFormValue|PathValue|GetHeader|Cookie|Request(?:\(\))?\.(?:URL|Form|PostForm|FormValue|PostFormValue|Header|PathValue|Cookie))\b"
            ),
            &format!(r"|(?<![\w.]){request}\.(?:URL\.(?:Query\(\)|Path|RawQuery)|Form\b|PostForm\b|Header\.Get\s*\(|Referer\s*\()"),
            r"|\bchi\.URLParam(?:FromCtx)?\s*\(|\bmux\.Vars\s*\(",
        ]
        .concat();
        let fills = format!(
            r"^{request}\.(?:ShouldBind\w*|Bind\w*|MustBindWith|BodyParser|QueryParser|ParamsParser|ReqHeaderParser)$|^(?:json|jsoniter)\.NewDecoder\({request}\.(?:Body|Request(?:\(\))?\.Body)\)\.Decode$"
        );
        let reads = format!(
            r"(?<![\w.]){request}\.[\w.()]*?(?:Query|Param|PostForm|FormValue|PostFormValue|PathValue|GetHeader|QueryParam|DefaultQuery|Cookie|Get)\([^()]*\)"
        );
        GoTaint {
            root,
            source: dynamic(&source, "").expect("the pattern is one"),
            fills: dynamic(&fills, "").expect("the pattern is one"),
            reads: dynamic(&reads, "g").expect("the pattern is one"),
            dangers: dangers(&request),
        }
    }
}

/// The calls that must not have a value of a request.
fn dangers(request: &str) -> Vec<Danger> {
    // port: src/extractors/plugins/go/taint.ts#DB_HANDLE@34d618a31cef
    let database = format!(
        r"^(?=.*\b(?:[dD][bB]\w*|\w*(?:DB|Db)\w*|[tT]x|\w*Tx|[cC]onn\w*|\w*Conn|[pP]ool\w*|\w*Pool|[sS]tmt\w*|\w*Stmt|[dD]atabase|[gG]orm\w*|[sS]qlx?\w*|\w*Sql\w*|\w*SQL\w*|[sS]ession|[rR]ows)\b)(?!{request}\.)"
    );
    let queries = dynamic(&format!(r"{database}.*\.(?:Query|QueryRow|Queryx|QueryRowx|Exec|MustExec|Prepare|Preparex|Raw|Where|Order|Having|Joins)$"), "")
        .expect("the pattern is one");
    let queries_with_context =
        dynamic(&format!(r"{database}.*\.(?:QueryContext|QueryRowContext|ExecContext|PrepareContext|QueryxContext|NamedQueryContext)$"), "")
            .expect("the pattern is one");
    let script = |callee: &'static JsRegex, argument, when: fn(&[Part]) -> bool| Danger {
        what: "the shell command",
        when: Some(when),
        ..Danger::program(callee, argument)
    };
    vec![
        Danger::sql(queries, 0),
        Danger::sql(queries_with_context, 1),
        Danger::program(js_regex!(r"^exec\.Command$"), 0),
        script(js_regex!(r"^exec\.Command$"), 2, |arguments| is_shell(arguments, 1)),
        Danger::program(js_regex!(r"^exec\.CommandContext$"), 1),
        script(js_regex!(r"^exec\.CommandContext$"), 3, |arguments| is_shell(arguments, 2)),
        Danger::file(
            js_regex!(
                r"^(?:os\.(?:Open|OpenFile|ReadFile|Remove|RemoveAll|Create|WriteFile|Stat|ReadDir|Mkdir|MkdirAll)|ioutil\.(?:ReadFile|WriteFile|ReadDir)|filepath\.(?:Walk|WalkDir)|afero\.\w+)$"
            ),
            0,
        ),
        Danger::file(js_regex!(r"^http\.ServeFile$"), 2),
        Danger::file(js_regex!(r"^\w+\.(?:File|FileAttachment|SendFile|Attachment|Download)$"), 0),
        Danger::request(js_regex!(r"^(?:http\.(?:Get|Head|Post|PostForm)|(?:client|httpClient|http\.DefaultClient)\.(?:Get|Head|Post|PostForm))$"), 0),
        Danger::request(js_regex!(r"^http\.NewRequest$"), 1),
        Danger::request(js_regex!(r"^http\.NewRequestWithContext$"), 2),
        Danger::redirect(js_regex!(r"^http\.Redirect$"), 2),
        Danger::redirect(js_regex!(r"^(?!http\.)\w+\.Redirect$"), 0),
        Danger::redirect(js_regex!(r"^(?!http\.)\w+\.Redirect$"), 1),
    ]
}

impl TaintSpec for GoTaint<'_> {
    fn functions(&self) -> &[&str] {
        &["function_declaration", "method_declaration", "func_literal"]
    }

    fn handler(&self, function: Part) -> Option<Vec<String>> {
        let has_request = function.field("parameters")?.named().into_iter().any(is_request);
        has_request.then(Vec::new)
    }

    fn source(&self) -> &JsRegex {
        &self.source
    }

    fn assignment<'a>(&self, node: Part<'a>) -> Option<Assignment<'a>> {
        match node.kind() {
            "short_var_declaration" | "assignment_statement" => {
                let keeps = node.field("operator").is_some_and(|operator| operator.text() != "=");
                Some(Assignment { value: node.field("right")?, names: left_names(node), keeps })
            }
            "var_spec" => Some(Assignment { value: node.field("value")?, names: node.fields("name").into_iter().map(Part::text).collect(), keeps: false }),
            "range_clause" => Some(Assignment { value: node.field("right")?, names: left_names(node), keeps: false }),
            _ => None,
        }
    }

    fn call<'a>(&self, node: Part<'a>) -> Option<Call<'a>> {
        if !node.is("call_expression") {
            return None;
        }
        let callee = node.field("function").map(Part::text).filter(|callee| !callee.is_empty())?;
        let arguments = node.field("arguments").into_iter().flat_map(Part::named).filter(|part| !part.is("comment"));
        Some(Call { callee: without_space(callee).into_owned(), arguments: arguments.collect() })
    }

    fn binds(&self, node: Part, function: Part) -> Vec<String> {
        let first = || {
            let callee = node.field("function").filter(|_| node.is("call_expression"))?;
            node.field("arguments").filter(|_| self.fills.test(&*without_space(callee.text())))?.first_named()
        };
        let Some(variable) = first().and_then(filled) else { return Vec::new() };
        let fields = local_struct(function, variable).and_then(|of| text_fields(self.root, of, variable));
        fields.unwrap_or_else(|| vec![variable.to_string()])
    }

    // port: src/extractors/plugins/go/taint.ts#SANITIZER@bab940fd43ec
    fn sanitizer(&self) -> &JsRegex {
        js_regex!(
            r"^\s*(?:len|cap|u?int(?:8|16|32|64)?|float(?:32|64)|bool|strconv\.(?:Atoi|Itoa|Parse\w+|Quote\w*|FormatInt|FormatUint)|url\.(?:QueryEscape|PathEscape)|html\.EscapeString|template\.(?:HTMLEscapeString|JSEscapeString|URLQueryEscaper)|filepath\.Base|path\.Base|uuid\.(?:Parse|MustParse)|shellescape\.Quote|pq\.Quote(?:Identifier|Literal)|bluemonday\.\w+|\w+\.(?:Sanitize|Escape|Len))\s*\(|^\s*(?!(?:filepath|path)\.Clean\b)[\w.]*(?:[Cc]lean|[Ss]anitiz|[Ee]scape|[Qq]uote|[Vv]alidat|[Nn]ormali[sz]e)[\w.]*\s*\("
        )
    }

    fn file_name(&self) -> Option<&JsRegex> {
        Some(js_regex!(r"^\s*(?:filepath|path)\.Base\s*\("))
    }

    fn propagator(&self) -> &JsRegex {
        js_regex!(
            r"^(?:fmt\.(?:Sprintf|Sprint|Sprintln)|strings\.(?:Join|Replace|ReplaceAll|TrimSpace|Trim|TrimLeft|TrimRight|TrimPrefix|TrimSuffix|ToLower|ToUpper|Split|SplitN|Fields|Title|Repeat)|filepath\.(?:Join|Clean|Abs)|path\.(?:Join|Clean)|string|\[\]byte|\[\]string|url\.(?:Parse|JoinPath))$"
        )
    }

    fn conditionals(&self) -> &[&str] {
        &["if_statement"]
    }

    fn condition<'a>(&self, statement: Part<'a>) -> Vec<Part<'a>> {
        ["initializer", "condition"].into_iter().filter_map(|field| statement.field(field)).collect()
    }

    /// A test of how a text begins or what it holds, a reading of it as something else, or a look into a table.
    ///
    // port: src/extractors/plugins/go/taint.ts#GUARD@db753def12c9
    fn guard(&self) -> Option<&JsRegex> {
        Some(js_regex!(r"\b(?:HasPrefix|HasSuffix|Contains|MatchString|IsAbs|Rel|Parse\w*|Atoi|Valid\w*|Is[A-Z]\w*)\s*\(|:=\s*[\w.]+\["))
    }

    fn reads(&self) -> Option<&JsRegex> {
        Some(&self.reads)
    }

    fn leading<'a>(&self, value: Part<'a>) -> Option<Part<'a>> {
        let first = if value.is("expression_list") { value.first_named()? } else { value };
        first.first_operand()
    }

    // port: src/extractors/plugins/go/taint.ts#paramNamesOf@526e74f5a862
    fn parameters<'a>(&self, function: Part<'a>) -> Vec<&'a str> {
        let list = function.field("parameters").into_iter().flat_map(Part::named);
        let parameters = list.filter(|part| matches!(part.kind(), "parameter_declaration" | "variadic_parameter_declaration"));
        parameters.flat_map(|parameter| parameter.fields("name")).map(Part::text).collect()
    }

    fn strings(&self) -> &[&str] {
        &["interpreted_string_literal", "raw_string_literal"]
    }

    fn dangers(&self) -> &[Danger] {
        &self.dangers
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The reader reads each file before this and loads the grammar. A copy of the tree says the same.
    fn taint_of(text: &str) -> Option<Taint<'_>> {
        crate::reader::read_text("");
        let taint = taint(text);
        let copy = file_tree::read(go_grammar::LANGUAGE, text).unwrap();
        if taint.is_some() {
            let of_copy = taint_in(Part::of_copy(&copy, &file_tree::Names::of(go_grammar::LANGUAGE), text));
            assert_eq!(format!("{of_copy:?}"), format!("{taint:?}"), "{text}");
        }
        taint
    }

    /// The findings, the parameters that reach a call and the calls into other files, each as a line, in a text of the web
    /// handler `Show(c *gin.Context)` with these statements and what stands behind it.
    fn told(statements: &str, behind: &str) -> Vec<String> {
        let text = format!("package league\nfunc Show(c *gin.Context) {{\n{statements}\n}}\n{behind}\n");
        let Some(taint) = taint_of(&text) else { return vec!["none".into()] };
        let steps = |steps: &[(u32, String)]| steps.iter().map(|(line, note)| format!("{line} {note}")).collect::<Vec<_>>().join(" > ");
        let findings = taint.tainted.findings.iter().map(|found| format!("{} {} [{}]", found.line, found.message, steps(&found.flow)));
        let functions = taint.functions.iter().flat_map(|function| {
            function.sinks.iter().map(|sink| format!("{} {}: {} to {} [{}]", function.line, function.name, sink.param, sink.callee, steps(&sink.path)))
        });
        let calls = taint.calls.iter().flat_map(|call| {
            call.arguments
                .iter()
                .map(|given| format!("{}:{} {}#{} from {} [{}]", call.line, call.column.unwrap(), call.callee, given.index, given.from, steps(&given.path)))
        });
        let cleared = taint.tainted.cleared.iter().map(|(line, _)| format!("{line} cleared"));
        findings.chain(functions).chain(calls).chain(cleared).collect()
    }

    fn lines(statements: &str) -> Vec<u32> {
        told(statements, "").iter().filter(|told| told.contains("unsanitized")).map(|told| told.split(' ').next().unwrap().parse().unwrap()).collect()
    }

    #[test]
    fn a_copied_tree_has_the_parts_of_the_one_it_was_made_from() {
        let text = "package league\n\nfunc (club *Club) Kick(first, last string, kits ...int) (int, error) {\n\ts := `é🏆\n` + \"a\"; if s := f(1, s); !s {\n\t\treturn 1, nil\n\t}\n}\n";
        crate::reader::read_text("");
        let (tree, copy) = (parse(text.as_bytes()).unwrap(), file_tree::read(go_grammar::LANGUAGE, text).unwrap());
        let names = file_tree::Names::of(go_grammar::LANGUAGE);
        let places = |parts: Vec<Part>| parts.into_iter().map(|part| (part.start(), part.end(), part.kind().to_string())).collect::<Vec<_>>();
        let place = |part: Option<Part>| places(part.into_iter().collect());
        let told = |part: Part| {
            let at = (part.kind().to_string(), part.text().to_string(), part.line(), part.column(), part.is_named(), part.is_leaf());
            let beside = [part.parent(), part.first_named(), part.previous_named(), part.next_named()].map(place);
            let fields = ["name", "parameters", "left", "condition", "type", "result", "none"];
            (at, beside, places(part.children()), places(part.named()), fields.map(|field| (place(part.field(field)), places(part.fields(field)))))
        };
        let (mut parts, mut of_copy) = (vec![Part::of(&tree, text)], vec![Part::of_copy(&copy, &names, text)]);
        while let (Some(part), Some(copied)) = (parts.pop(), of_copy.pop()) {
            assert_eq!(told(copied), told(part));
            assert!(copied == copied && copied.parent() != Some(copied));
            parts.extend(part.children());
            of_copy.extend(copied.children());
        }
    }

    #[test]
    fn a_value_goes_from_name_to_name() {
        let all = [
            "6 Request input (from line 3) reaches the SQL text of db.Query() unsanitized. [3 request input read here; club carries it > 4 q carries it > 6 reaches the SQL text of db.Query()]",
            "7 Request input reaches the file path of os.Open() unsanitized. []",
        ];
        assert_eq!(told("club := c.Query(\"club\")\nq := \"a\" + club\nq += \"b\"\ndb.Query(q)\nos.Open(c.Param(\"id\"))", ""), all);
        // Another value, a number of it, a string with its name and a member of that name have it no longer.
        assert_eq!(lines("q := c.Query(\"q\")\nn := strconv.Atoi(q)\ndb.Query(n)\ndb.Query(\"q\")\ndb.Query(kit.q)\nq = \"a\"\ndb.Query(q)"), []);
        assert_eq!(told("os.Open(c.Param(\"id\"))", "func Kick() {}\nreturn"), told("os.Open(c.Param(\"id\"))", ""));
    }

    #[test]
    fn a_check_clears_a_name() {
        let checked = |check: &str| lines(&format!("q := c.Query(\"q\")\n{check}\nos.Open(q)"));
        assert_eq!(checked("if !validKit(q) {\nreturn\n}"), []);
        assert_eq!(checked("if validKit(q) {\nreturn\n}"), [7]);
        assert_eq!(checked("if !validKit(q) {\nkick()\n}"), [7]);
        assert_eq!(checked("if _, ok := kits[q]; !ok {\nreturn\n}"), []);
        assert_eq!(checked("if validKit(q) {\nos.Open(q)\n} else {\nos.Open(q)\n}"), [7, 9]);
        assert!(told("q := c.Query(\"q\")\nif !validKit(q) {\nreturn\n}\nos.Open(q)", "").contains(&"7 cleared".to_string()));
        assert_eq!(lines("if !validKit(c.Query(\"q\")) {\nreturn\n}\nos.Open(c.Query(\"q\"))\nos.Open(c.Query(\"id\"))"), [7]);
    }

    #[test]
    fn a_parameter_of_a_function_in_another_is_its_own() {
        let inner = |function: &str| lines(&format!("q := c.Query(\"q\")\n{function}\nos.Open(q)"));
        for own in ["q string", "kit, q string", "q ...string", "q func(kit string) string"] {
            assert_eq!(inner(&format!("each(func({own}) {{ os.Open(q) }})")), [5], "{own}");
        }
        assert_eq!(inner("each(func(kit Kit) { os.Open(q) })"), [4, 5]);
        assert_eq!(inner("each(func() { os.Open(q) })"), [4, 5]);
        // Given the outer value: where it stands, or of what the call is made on.
        assert_eq!((inner("func(q string) { os.Open(q) }(q)"), inner("func(q string) { os.Open(q) }(\"a\")")), (vec![4, 5], vec![5]));
        assert_eq!((inner("q.Each(func(q string) { os.Open(q) })"), inner("load(q).Each(func(q string) { os.Open(q) })")), (vec![4, 5], vec![5]));
        assert_eq!((inner("each(func(q string) { os.Open(q) }, q)"), inner("each(q, func(q string) { os.Open(q) })")), (vec![4, 5], vec![5]));
        // What happens to its own name stays in it, and a check of the outer name does not count in it.
        assert_eq!(lines("q := \"a\"\neach(func(q string) { q = c.Query(\"q\") })\nos.Open(q)"), []);
        assert_eq!(lines("q := c.Query(\"q\")\nif !validKit(q) {\nreturn\n}\neach(func(q string) { q = c.Query(\"q\"); os.Open(q) })\nos.Open(q)"), [7]);
        let field = "var req struct { Name string }\nc.Bind(&req)\neach(func(req Kit) { os.Open(req.Name) })\nos.Open(req.Name)";
        assert_eq!(lines(field), [6]);
    }

    #[test]
    fn some_values_are_safe_in_some_calls() {
        assert_eq!(lines("q := c.Query(\"q\")\nos.Open(filepath.Join(\"/kits\", filepath.Base(q)))\nos.Open(filepath.Join(q, filepath.Base(q)))"), [5]);
        assert_eq!(lines("q := c.Query(\"q\")\nhttp.Get(\"https://league.example/\" + q)\nhttp.Get(\"https://\" + q)\nhttp.Get(q + \"a\")"), [5, 6]);
        assert_eq!(lines("q := c.Query(\"q\")\nhttp.Get(scheme + \"://\" + q)\nhttp.Get(`https://` + q)\nhttp.Get(scheme + \"://\" + base + \"/\" + q)\nhttp.Get(scheme + \"://\" + base + q)\nhttp.Get(scheme + \"://league.example/\" + q)"), [4, 5, 7]);
        assert_eq!(lines("q := c.Query(\"q\")\nexec.Command(\"sh\", \"-c\", q)\nexec.Command(\"git\", \"-c\", q)\nrepo.Query(q)\nc.Query(q)"), [4]);
    }

    #[test]
    fn a_call_fills_the_fields_that_hold_text() {
        let club = "type Club struct {\nName, Coach string\nAge int\n}";
        let bound = |variable: &str, field: &str, club: &str| {
            told(&format!("{variable}\nc.Bind(&req)\ndb.Query(req.{field})"), club).iter().filter(|told| told.contains("unsanitized")).count()
        };
        for variable in ["var req Club", "req := Club{}", "req := &Club{}", "req := new(Club)", "var req struct { Name string; Age int }"] {
            assert_eq!((bound(variable, "Name", club), bound(variable, "Age", club)), (1, 0), "{variable}");
        }
        assert_eq!((bound("var req Club", "Age", ""), bound("var req Club", "Age", "type Club struct {\nBase\nAge int\n}")), (1, 1));
    }

    #[test]
    fn a_value_goes_into_another_function() {
        let helper = "func find(kit string, name string) string {\nq := name\ndb.Query(q)\nreturn kit\n}";
        let all = [
            "8 Request input (from line 3) reaches the SQL text of db.Query() unsanitized. [3 request input read here; q carries it > 4 passed to find() as name > 7 q carries it > 8 reaches the SQL text of db.Query()]",
            "6 find: 1 to db.Query [7 q carries it > 8 reaches the SQL text of db.Query()]",
        ];
        assert_eq!(told("q := c.Query(\"q\")\nfind(\"a\", q)", helper), all);
        let returned = told("q := c.Query(\"q\")\nkit := find(q, \"a\")\nos.Open(kit)", helper);
        assert_eq!(returned[0], "5 Request input (from line 3) reaches the file path of os.Open() unsanitized. [3 request input read here; q carries it > 4 passed to find() as kit > 4 returned by find(); kit carries it > 5 reaches the file path of os.Open()]");
        assert_eq!(told("q := c.Query(\"q\")\n/* é🏆 */ kit.Find(1, q)", ""), ["4:10 kit.Find#1 from 3 [3 request input read here; q carries it]"]);
    }

    #[test]
    fn what_a_parameter_reaches_is_read_from_its_note() {
        let text = "package league\nfunc Show(c *gin.Context) {}\nfunc find(kit string) {\nreaches := kit; db.Query(reaches)\nof := kit; os.Open(of)\n}\n";
        let taint = taint_of(text).unwrap();
        let sinks = taint.functions[0].sinks.iter().map(|sink| (&*sink.what, &*sink.callee));
        assert_eq!(sinks.collect::<Vec<_>>(), [("carries it; reaches the SQL text", "db.Query"), ("the file path", "os.Open")]);
    }

    #[test]
    fn a_function_on_one_line_tells_what_it_reaches() {
        let one_line = "func find(kit string, name string) { db.Query(name) }";
        assert_eq!(told("", one_line)[0], "5 find: 1 to db.Query [5 reaches the SQL text of db.Query()]");
        let begun = "func find(name string) { q := name\ndb.Query(q)\n}";
        assert_eq!(told("", begun)[0], "5 find: 0 to db.Query [5 q carries it > 6 reaches the SQL text of db.Query()]");
    }

    #[test]
    fn a_text_that_ends_with_a_statement_is_not_read() {
        let text = "package league\nfunc Show(c *gin.Context) {\nos.Open(c.Param(\"id\"))\n}";
        let count = |text: &str| taint_of(text).map(|taint| taint.tainted.findings.len());
        assert_eq!(
            (count(text), count(&format!("{text}\n")), count(&format!("{text}\nvar a = 1")), count(&format!("{text}\nfunc ("))),
            (Some(1), Some(1), None, None)
        );
        assert_eq!((count("package a\nvar a http.Request\n"), count("package a\n")), (Some(0), None));
    }
}
