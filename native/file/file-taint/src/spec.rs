//! What a language says of its handlers, of what they read of a request, and of the calls that must not have it.

use std::rc::Rc;

use js_regex::JsRegex;
use model::SecurityCategory;

use crate::names::parameter_names;
use crate::part::Part;

/// A pattern that stands in the source, or one that is made for a file.
pub enum Pattern {
    Fixed(&'static JsRegex),
    Made(Rc<JsRegex>),
}

impl std::ops::Deref for Pattern {
    type Target = JsRegex;

    fn deref(&self) -> &JsRegex {
        match self {
            Pattern::Fixed(pattern) => pattern,
            Pattern::Made(pattern) => pattern,
        }
    }
}

impl From<&'static JsRegex> for Pattern {
    fn from(pattern: &'static JsRegex) -> Self {
        Pattern::Fixed(pattern)
    }
}

impl From<Rc<JsRegex>> for Pattern {
    fn from(pattern: Rc<JsRegex>) -> Self {
        Pattern::Made(pattern)
    }
}

/// A statement that gives names a value.
pub struct Assignment<'a> {
    pub names: Vec<&'a str>,
    pub value: Part<'a>,
    /// What the names had stays in them (`+=`).
    pub keeps: bool,
}

pub struct Call<'a> {
    pub callee: String,
    pub arguments: Vec<Part<'a>>,
}

/// A call that must not have a value of a request (`TaintSink`).
pub struct Danger {
    pub callee: Pattern,
    /// The argument that must not be one, from 0.
    pub argument: usize,
    pub category: SecurityCategory,
    pub cwe: &'static str,
    /// What the argument is: `the SQL text`.
    pub what: &'static str,
    /// The arguments with which the call is one. None: any.
    pub when: Option<fn(&[Part]) -> bool>,
}

impl Danger {
    fn new(callee: impl Into<Pattern>, argument: usize, category: SecurityCategory, cwe: &'static str, what: &'static str) -> Self {
        Danger { callee: callee.into(), argument, category, cwe, what, when: None }
    }

    pub fn sql(callee: impl Into<Pattern>, argument: usize) -> Self {
        Self::new(callee, argument, SecurityCategory::SqlInjection, "CWE-89", "the SQL text")
    }

    /// A program is started.
    pub fn program(callee: impl Into<Pattern>, argument: usize) -> Self {
        Self::new(callee, argument, SecurityCategory::CommandInjection, "CWE-78", "the command")
    }

    pub fn file(callee: impl Into<Pattern>, argument: usize) -> Self {
        Self::new(callee, argument, SecurityCategory::PathTraversal, "CWE-22", "the file path")
    }

    /// A request is sent.
    pub fn request(callee: impl Into<Pattern>, argument: usize) -> Self {
        Self::new(callee, argument, SecurityCategory::Ssrf, "CWE-918", "the URL")
    }

    pub fn redirect(callee: impl Into<Pattern>, argument: usize) -> Self {
        Self::new(callee, argument, SecurityCategory::OpenRedirect, "CWE-601", "the redirect target")
    }

    /// A text is run as code.
    pub fn code(callee: impl Into<Pattern>, argument: usize) -> Self {
        Self::new(callee, argument, SecurityCategory::EvalExec, "CWE-95", "the code")
    }
}

/// What an expression is worth whose value is less than its text (`ValuePart`).
pub enum Worth {
    /// It only says whether something is so. A pattern says with which operators.
    Nothing(Option<Pattern>),
    /// It is one of these fields.
    Fields(&'static [&'static str]),
    /// It is one of its named children.
    Children,
    /// It is the field `value` of each `arm` in the field `body`.
    Arms { body: &'static str, arm: &'static str, value: &'static str },
}

/// What a language says of its trees (`TaintSpec`). What it does not say is as in most of them.
pub trait TaintSpec {
    /// The kinds of the nodes that are functions.
    fn functions(&self) -> &[&str];

    /// The kinds of further functions that have parameters of their own but are no handler and are never called by a name:
    /// lambdas and closures.
    fn lambdas(&self) -> &[&str] {
        &[]
    }

    /// The parameters of a function that are filled from a request. None: it handles no request.
    fn handler(&self, function: Part) -> Option<Vec<String>>;

    /// What reads something of a request.
    fn source(&self) -> &JsRegex;

    fn assignment<'a>(&self, node: Part<'a>) -> Option<Assignment<'a>>;

    fn call<'a>(&self, node: Part<'a>) -> Option<Call<'a>>;

    /// A value that is as a whole the result of such a call is clean.
    fn sanitizer(&self) -> &JsRegex;

    /// A call that leaves only the name of a file, which is a safe path and nothing else that is safe.
    fn file_name(&self) -> Option<&JsRegex> {
        None
    }

    /// The calls whose result holds what they are given: they join paths or put texts together.
    fn propagator(&self) -> &JsRegex;

    /// The kinds of the statements with a condition that can check a value.
    fn conditionals(&self) -> &[&str];

    fn dangers(&self) -> &[Danger];

    /// The kinds of strings beside `string`, `template_string` and `concatenated_string`. What stands in one is no code.
    fn strings(&self) -> &[&str] {
        &[]
    }

    /// The kinds of what is code in a string beside `interpolation`, `template_substitution` and `string`.
    fn interpolations(&self) -> &[&str] {
        &[]
    }

    // port: src/extractors/plugins/shared/handler-taint.ts#functionNameOf@f3db060a02d1
    fn function_name<'a>(&self, function: Part<'a>) -> Option<&'a str> {
        function.field("name").map(Part::text)
    }

    /// What a function is called through where its own name does not do: a variable, the property of an object.
    fn holder<'a>(&self, _function: Part<'a>) -> Option<Part<'a>> {
        None
    }

    /// Whether a call in a function reaches the function that `holder` holds. No other call does.
    fn is_called(&self, _function: Part, _callee: &str, _holder: Part) -> bool {
        false
    }

    fn parameters<'a>(&self, function: Part<'a>) -> Vec<&'a str> {
        parameter_names(function)
    }

    // port: src/extractors/plugins/shared/handler-taint.ts#RETURN_TYPES@73a8f2e18851
    fn returns(&self) -> &[&str] {
        &["return_statement"]
    }

    /// The parts of a statement where a check is looked for.
    // port: src/extractors/plugins/shared/handler-taint.ts#conditionRoots@789e14568c29
    fn condition<'a>(&self, statement: Part<'a>) -> Vec<Part<'a>> {
        statement.field("condition").into_iter().collect()
    }

    /// What a text that is put together begins with. None for any other expression. What begins with something that is not of
    /// the request has a host that the request does not say.
    fn leading<'a>(&self, _value: Part<'a>) -> Option<Part<'a>> {
        None
    }

    /// All that reads one value of a request in a text (`params[:id]`). A condition that checks one checks the same one later
    /// in the handler too.
    fn reads(&self) -> Option<&JsRegex> {
        None
    }

    /// What checks a value beside what does so in most languages.
    fn guard(&self) -> Option<&JsRegex> {
        None
    }

    /// The beginning of what ends the branch of a check that fails beside what does so in most languages.
    fn exit(&self) -> Option<&JsRegex> {
        None
    }

    /// The names that a statement fills from the request without giving them a value: `req` of `c.Bind(&req)`.
    fn binds(&self, _node: Part, _function: Part) -> Vec<String> {
        Vec::new()
    }

    /// The names of the variables that a string reads by its text alone, with a space between two: `format!("{name}")`.
    fn string_reads(&self, _string: Part) -> Option<String> {
        None
    }

    /// The kinds of expressions whose value is less than their text. The first one whose operators fit counts.
    fn worths(&self) -> &[(&str, Worth)] {
        &[]
    }

    /// Whether an expression hands over all values in it beside its text, as a SQL text does whose tag binds them.
    fn is_bound(&self, _node: Part) -> bool {
        false
    }
}
