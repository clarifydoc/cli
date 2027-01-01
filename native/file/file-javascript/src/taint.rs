//! Where the values of a request go in the handlers of Express, Fastify and Koa. The walk is the one of the crate
//! `file-taint`: this says what JavaScript calls its parts, what reads a request, and which calls must not have it.

use std::cell::OnceCell;

use file_program::Taint;
use file_taint::{bound_names, followed, Assignment, Call, Danger, Part, TaintSpec};
use js_regex::{js_regex, JsRegex};

use crate::index::Index;
use crate::shared::node_helpers::code_text;
use crate::template_tags::{js_bound_templates, BoundTemplates};

/// Values of a request that reach a call that must not have them.
///
// port: src/extractors/plugins/javascript/taint.ts#javascriptTaint@17f61a777661
pub fn javascript_taint<'t>(index: &Index<'t>) -> Taint<'static> {
    let names = crate::family().names();
    let root = Part::of_copy(index.tree, &names, index.text);
    followed(root, &JavascriptTaint { index, dangers: dangers(), templates: OnceCell::new() })
}

// port: src/extractors/plugins/javascript/taint.ts#spec@5e12248cab78
struct JavascriptTaint<'i, 't> {
    index: &'i Index<'t>,
    dangers: Vec<Danger>,
    /// The templates whose tag takes the values apart from the text.
    templates: OnceCell<BoundTemplates>,
}

fn dangers() -> Vec<Danger> {
    vec![
        Danger::sql(js_regex!(r"\.(?:query|execute|raw|\$queryRawUnsafe|\$executeRawUnsafe)$|^(?:sequelize|knex)\.raw$"), 0),
        Danger::program(js_regex!(r"^(?:exec|execSync|child_process\.(?:exec|execSync)|cp\.(?:exec|execSync)|shell\.exec)$"), 0),
        Danger::file(
            js_regex!(
                r"^(?:fs\.(?:promises\.)?(?:readFile|readFileSync|createReadStream|writeFile|writeFileSync|unlink|unlinkSync|rm|rmSync)|res\.sendFile|res\.download)$"
            ),
            0,
        ),
        Danger::request(
            js_regex!(r"^(?:fetch|axios(?:\.(?:get|post|put|patch|delete|request))?|got|needle|superagent\.(?:get|post)|https?\.(?:get|request))$"),
            0,
        ),
        Danger::redirect(js_regex!(r"^(?:res|reply|ctx|response)\.redirect$"), 0),
        Danger::code(js_regex!(r"^(?:eval|Function)$"), 0),
    ]
}

// port: src/extractors/plugins/javascript/taint.ts#FUNCTION_TYPES@9661d7a4972f
const FUNCTIONS: &[&str] = &["function_declaration", "function_expression", "arrow_function", "method_definition", "function"];

/// The variable whose value a function or an object is: `const wash = (kit) => …`, `const service = { … } as const`.
///
// port: src/extractors/plugins/javascript/taint.ts#variableOf@ed9b961194f7
fn variable_of(value: Part<'_>) -> Option<Part<'_>> {
    let mut holder = value.parent();
    while let Some(outer) = holder.filter(|holder| holder.is("as_expression") || holder.is("satisfies_expression")) {
        holder = outer.parent();
    }
    holder.filter(|holder| holder.is("variable_declarator") && holder.field("name").is_some_and(|name| name.is("identifier")))
}

/// What a function is called through: the variable that holds it, whatever name it has itself, or the property of an object. A
/// method stands for itself, and only one of an object with a name has a holder: any call of a member may be of another one.
///
// port: src/extractors/plugins/javascript/taint.ts#holderOf@8cf128210511
fn holder_of(function: Part<'_>) -> Option<Part<'_>> {
    let around = function.parent();
    if function.is("method_definition") {
        return around.filter(|object| object.is("object")).and_then(variable_of).map(|_| function);
    }
    let pair = around.filter(|pair| pair.is("pair") && pair.field("key").is_some_and(|key| key.is("property_identifier")));
    pair.or_else(|| variable_of(function))
}

/// The name of a variable, else that of a property.
///
// port: src/extractors/plugins/javascript/taint.ts#holderName@0a18bf055b9a
fn holder_name(holder: Part<'_>) -> &str {
    holder.field("name").or_else(|| holder.field("key")).map_or("", Part::text)
}

/// The object that `this` is in a function: an arrow has that of the function around it.
///
// port: src/extractors/plugins/javascript/taint.ts#objectOfThis@1ca4d4479355
fn object_of_this(function: Part<'_>) -> Option<Part<'_>> {
    let mut own = function;
    while own.is("arrow_function") || !FUNCTIONS.contains(&own.kind()) {
        own = own.parent()?;
    }
    let around = own.parent()?;
    let object = if around.is("pair") { around.parent()? } else { around };
    object.is("object").then_some(object)
}

/// The field of a node that names what it declares: a variable, a parameter, a function or a class, what a loop or a `catch`
/// binds.
///
// port: src/extractors/plugins/javascript/taint.ts#BINDING_FIELDS@fdc200afdbdf
fn binding_field(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "variable_declarator" | "function_declaration" | "generator_function_declaration" | "function_expression" | "class_declaration" => "name",
        "catch_clause" | "arrow_function" => "parameter",
        "for_in_statement" => "left",
        _ => return None,
    })
}

/// Whether a node or a part of it declares a name, other than `variable` does. What a parameter has where it is not given
/// counts as declared too: a function is rather not followed than the wrong one.
///
// port: src/extractors/plugins/javascript/taint.ts#declares@638b32e82350
fn declares(node: Part, name: &str, variable: Part) -> bool {
    let mut left = vec![node];
    while let Some(node) = left.pop() {
        let bound =
            if node.is("formal_parameters") { Some(node) } else { binding_field(node.kind()).filter(|_| node != variable).and_then(|field| node.field(field)) };
        let is_bound = match bound {
            Some(class) if class.is("type_identifier") => class.text() == name,
            bound => bound_names(bound).contains(&name),
        };
        if is_bound {
            return true;
        }
        left.extend(node.named());
    }
    false
}

/// Whether a call in a function is one of the function that `holder` holds: the variable is the module's or one of a function
/// around the call, and nothing else there has its name.
///
// port: src/extractors/plugins/javascript/taint.ts#callsHeld@881f4a962d86
// port: src/extractors/plugins/javascript/taint.ts#isIn@abc825ab14b7
fn calls_held(function: Part, callee: &str, holder: Part) -> bool {
    let object = if holder.is("variable_declarator") { None } else { holder.parent() };
    let member = holder_name(holder);
    if object.is_some() && callee.strip_prefix("this.") == Some(member) {
        return object_of_this(function) == object;
    }
    let Some(variable) = object.map_or(Some(holder), variable_of) else { return false };
    let name = holder_name(variable);
    let is_named = match object {
        Some(_) => callee.strip_prefix(name).and_then(|rest| rest.strip_prefix('.')) == Some(member),
        None => callee == name,
    };
    if !is_named {
        return false;
    }
    let mut outermost = function;
    let mut around = function.parent();
    while let Some(node) = around {
        if node.is("statement_block") || node.field("parameters").is_some() || node.field("parameter").is_some() {
            outermost = node;
        }
        around = node.parent();
    }
    let above = variable.parent().and_then(Part::parent);
    let is_of_module =
        above.is_some_and(|above| above.is("program") || (above.is("export_statement") && above.parent().is_some_and(|parent| parent.is("program"))));
    let is_in = outermost.start() <= variable.start() && variable.end() <= outermost.end();
    (is_of_module || is_in) && !declares(outermost, name, variable)
}

/// The parameters in order, a pattern as it is written, so that the ones behind it keep their place. The `this` of TypeScript
/// takes no argument.
///
// port: src/extractors/plugins/javascript/taint.ts#helperParams@f4f45c720efa
fn helper_parameters(function: Part<'_>) -> Vec<&str> {
    if let Some(single) = function.field("parameter") {
        return vec![single.text()];
    }
    let parameters = function.named_in("parameters").into_iter().filter(|parameter| !parameter.is("comment"));
    let names = parameters.map(|parameter| {
        let typed = parameter.field("pattern").unwrap_or(parameter);
        let plain = if typed.is("assignment_pattern") { typed.field("left").unwrap_or(typed) } else { typed };
        if plain.is("rest_pattern") { plain.first_named().unwrap_or(plain) } else { plain }.text()
    });
    names.filter(|name| *name != "this").collect()
}

impl TaintSpec for JavascriptTaint<'_, '_> {
    fn functions(&self) -> &[&str] {
        FUNCTIONS
    }

    fn lambdas(&self) -> &[&str] {
        &["generator_function", "generator_function_declaration"]
    }

    /// `(req, res)`, `(request, reply)`, `(ctx)`. What is read of the request is found by its name, so no parameter is a value.
    fn handler(&self, function: Part) -> Option<Vec<String>> {
        let parameters = match function.field("parameters") {
            Some(list) => list.named(),
            None => function.field("parameter").into_iter().collect(),
        };
        let first = *parameters.first()?;
        let is_typed = first.is("required_parameter") || first.is("optional_parameter");
        let name = *bound_names(if is_typed { first.field("pattern") } else { Some(first) }).first()?;
        // port: src/extractors/plugins/javascript/taint.ts#REQUEST_PARAM@4fff5995538a
        let is_request = matches!(name, "req" | "request" | "ctx");
        (is_request && !(name == "ctx" && parameters.len() > 2)).then(Vec::new)
    }

    fn function_name<'a>(&self, function: Part<'a>) -> Option<&'a str> {
        match holder_of(function) {
            Some(holder) => Some(holder_name(holder)),
            None => function.field("name").map(Part::text),
        }
    }

    fn holder<'a>(&self, function: Part<'a>) -> Option<Part<'a>> {
        holder_of(function)
    }

    fn is_called(&self, function: Part, callee: &str, holder: Part) -> bool {
        calls_held(function, callee, holder)
    }

    fn parameters<'a>(&self, function: Part<'a>) -> Vec<&'a str> {
        helper_parameters(function)
    }

    fn source(&self) -> &JsRegex {
        js_regex!(r"\b(?:req|request)\.(?:query|body|params|headers|cookies)\b|\bctx\.(?:query|params|request\.(?:body|query))\b")
    }

    fn assignment<'a>(&self, node: Part<'a>) -> Option<Assignment<'a>> {
        let (names, value) = match node.kind() {
            "variable_declarator" => ("name", "value"),
            "assignment_expression" | "augmented_assignment_expression" => ("left", "right"),
            _ => return None,
        };
        let value = node.field(value)?;
        Some(Assignment { names: bound_names(node.field(names)), value, keeps: false })
    }

    fn call<'a>(&self, node: Part<'a>) -> Option<Call<'a>> {
        if !node.is("call_expression") && !node.is("new_expression") {
            return None;
        }
        let function = node.field("function").or_else(|| node.field("constructor"))?;
        let callee = code_text(self.index, self.index.tree.node(function.id()));
        if callee.is_empty() {
            return None;
        }
        let arguments = node.named_in("arguments").into_iter().filter(|argument| !argument.is("comment")).collect();
        Some(Call { callee: model::without_space(&callee).replace("?.", "."), arguments })
    }

    fn sanitizer(&self) -> &JsRegex {
        js_regex!(
            r"^\s*(?:parseInt|parseFloat|Number|Boolean|encodeURIComponent|escape|escapeHtml|validator\.\w+|DOMPurify\.sanitize|sanitize\w*|Math\.\w+)\s*\("
        )
    }

    fn file_name(&self) -> Option<&JsRegex> {
        Some(js_regex!(r"^\s*(?:path\.basename|basename)\s*\("))
    }

    fn propagator(&self) -> &JsRegex {
        js_regex!(
            r"^(?:path\.(?:join|resolve|normalize)|String|URL|new URL|decodeURIComponent|.+\.(?:concat|replace|replaceAll|trim|toLowerCase|toUpperCase|join|toString|slice|substring|split))$"
        )
    }

    fn conditionals(&self) -> &[&str] {
        &["if_statement"]
    }

    fn dangers(&self) -> &[Danger] {
        &self.dangers
    }

    fn is_bound(&self, node: Part) -> bool {
        if !node.is("call_expression") {
            return false;
        }
        let Some(template) = node.field("arguments").filter(|template| template.is("template_string")) else { return false };
        // port: src/extractors/plugins/javascript/taint.ts#SQL_TAG@edd9552b644a
        js_regex!(r"sql|\$(?:query|execute)Raw", "i").test(node.text_in("function"))
            && self.templates.get_or_init(|| js_bound_templates(self.index.text)).holds(template.start() + 1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    /// The kind and the line of each danger, then what is known of the functions and of the calls into other files.
    fn taint(text: &str) -> (Vec<(String, usize)>, Vec<String>, Vec<String>) {
        with_tree(text, |index| {
            let taint = javascript_taint(index);
            let findings = taint.tainted.findings.iter().map(|finding| (format!("{:?}", finding.category), finding.line)).collect();
            let functions = taint.functions.iter().map(|function| {
                let sinks: Vec<_> = function.sinks.iter().map(|sink| format!("{}>{}", sink.param, sink.callee)).collect();
                format!("{}:{}{} {}", function.name, function.line, if function.is_held { "!" } else { "" }, sinks.join(","))
            });
            let calls =
                taint.calls.iter().map(|call| format!("{}:{}", call.callee, call.arguments.iter().map(|given| given.index.to_string()).collect::<String>()));
            (findings, functions.collect(), calls.collect())
        })
    }

    fn findings(text: &str) -> Vec<(String, usize)> {
        taint(text).0
    }

    fn found(kind: &str, line: usize) -> Vec<(String, usize)> {
        vec![(kind.to_string(), line)]
    }

    #[test]
    fn values_of_a_request_reach_what_must_not_have_them() {
        let of = |call: &str| findings(&format!("app.get('/clubs', (req, res) => {{\n  const club = req.query.club;\n  {call};\n}});"));
        assert_eq!(of("db.query('SELECT ' + club)"), found("SqlInjection", 3));
        assert_eq!(of("exec(`wash ${club}`)"), found("CommandInjection", 3));
        assert_eq!(of("fs.promises.readFile(path.join(root, club))"), found("PathTraversal", 3));
        assert_eq!(of("fs.readFile(path.join(root, path.basename(club)))"), []);
        assert_eq!(of("axios.get(club)"), found("Ssrf", 3));
        assert_eq!(of("res.redirect(club)"), found("OpenRedirect", 3));
        assert_eq!(of("new Function(club)"), found("EvalExec", 3));
        assert_eq!(of("db /* the league's */ ?.query(club)"), found("SqlInjection", 3));
        assert_eq!(of("db.query(parseInt(club))"), []);
        assert_eq!(of("db.query('SELECT ?', [club])"), []);
        assert_eq!(of("if (!isValid(club)) return;\n  exec(club)"), []);
    }

    #[test]
    fn a_handler_has_a_request_as_its_first_parameter() {
        let of = |parameters: &str| findings(&format!("const show = ({parameters}) => {{ eval(req.body.kit); eval(ctx.query.kit); }};")).len();
        assert_eq!(["req, res", "req: Request", "ctx", "ctx, next", "request"].map(of), [1; 5]);
        assert_eq!(["kit", "ctx, kit, next", "", "/* a club */ kit", "{ club: kit }"].map(of), [0; 5]);
        assert_eq!(findings("const show = req => eval(req.body.kit);"), found("EvalExec", 1));
    }

    #[test]
    fn a_function_is_followed_through_what_holds_it() {
        let of = |held: &str, call: &str| taint(&format!("{held}\nfunction show(req, res) {{ {call}(req.query.kit); }}"));
        let (findings, functions, calls) = of("const wash = (kit) => exec(kit);", "wash");
        assert_eq!((findings, functions, calls.len()), (found("CommandInjection", 1), vec!["wash:1! 0>exec".to_string()], 0));
        let service = "const garage = {\n  wash: (kit) => exec(kit),\n  dry(kit) { this.wash(kit); },\n} as const;";
        assert_eq!(of(service, "garage.wash").0, found("CommandInjection", 2));
        assert_eq!(of(service, "garage.dry").0, found("CommandInjection", 2));
        assert_eq!((of(service, "wash").0.len(), of(service, "stadium.wash").0.len()), (0, 0));
        // Another one of the name nearer to the call.
        let (findings, _, calls) = of("const wash = (kit) => exec(kit);", "const { wash } = garage; wash");
        assert_eq!((findings.len(), calls), (0, vec!["wash:0".to_string()]));
        // One in a block that the call is not in.
        assert_eq!(of("function park() { const wash = (kit) => exec(kit); }", "wash").0, []);
        assert_eq!(of("class Garage { wash(kit) { exec(kit); } }", "garage.wash").0, found("CommandInjection", 1));
    }

    #[test]
    fn a_parameter_keeps_its_place() {
        let functions = taint("function wash(this: Garage, { bay }, /* the kit */ kit: string = 'home', ...rest) { exec(kit); eval(rest); }").1;
        assert_eq!(functions, ["wash:1 1>exec,2>eval"]);
    }

    /// On a stack as small as that of the module.
    fn on_a_small_stack(read: impl FnOnce() + Send + 'static) {
        std::thread::Builder::new().stack_size(1 << 20).spawn(read).expect("a thread starts").join().expect("the text is read");
    }

    #[test]
    fn a_chain_can_be_as_long_as_it_wants() {
        on_a_small_stack(|| {
            for link in ["\n.trim()", "\n + 'a'"] {
                let links = link.repeat(1_200);
                assert_eq!(findings(&format!("const show = (req) => eval(req.body.kit{links});")), found("EvalExec", 1));
            }
        });
    }

    #[test]
    fn functions_that_lead_to_one_another_can_each_nest_deep() {
        on_a_small_stack(|| {
            let deep = |inside: &str| ["{\n".repeat(1_000).as_str(), inside, &"}\n".repeat(1_000)].concat();
            let functions = [("show(req)", "wash(req.query.kit);"), ("wash(kit)", "dry(kit);"), ("dry(kit)", "exec(kit);")];
            let text: String = functions.map(|(head, inside)| format!("function {head} {}", deep(inside))).concat();
            assert_eq!(findings(&text), found("CommandInjection", 5_001));
        });
    }
}
