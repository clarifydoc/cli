//! What a question is asked with. A parameter keeps the number it has in the TypeScript, without those that are the context.

use crate::{Entry, Fit, Initializer, Literals, Place, Point, Segment, Site, SymbolDef, Told};
use link_api::{Run, Text};
use model::recording::{Caller, CallerPlace};
use model::{CallInfo, FileId, FunctionInfo, Id, Language};

/// One parameter.
#[derive(Clone, Copy)]
pub enum Arg<'r, 'm> {
    /// `undefined`, or left out.
    Unsaid,
    /// `null`
    Nothing,
    /// The path of a file, or its analysis.
    File(FileId),
    Files(&'r [FileId]),
    Text(Text),
    Texts(&'r [Text]),
    Language(Language),
    Number(u32),
    Flag(bool),
    /// `head_is_subject` is what the call itself has no field for: the TypeScript writes it into its copy.
    Call {
        call: &'m CallInfo,
        head_is_subject: bool,
    },
    /// The calls of one function.
    Calls(CallerPlace, &'m [CallInfo]),
    /// `mkLink`: the call that it makes links of.
    Link(&'r Site<'m>),
    Chain(&'r [Segment]),
    Point(&'r Point),
    Literals(&'r Literals),
    Initializer(&'r Initializer),
    Fit(&'r Fit),
    /// A definition in its file.
    Definition(FileId, SymbolDef),
    /// A name that one file has, or that `count` definitions share (`HeuristicEntry`).
    Entry(&'r Entry),
    /// Two values that stand for one: the file and the symbol of a scope.
    Within(FileId, Text),
    /// Marks of a set, a class in its file each.
    Seen(&'r [(FileId, Text)]),
}

impl Arg<'_, '_> {
    fn kind(self) -> &'static str {
        match self {
            Arg::Unsaid => "undefined",
            Arg::Nothing => "null",
            Arg::File(..) => "a file",
            Arg::Files(..) => "files",
            Arg::Text(..) => "a text",
            Arg::Texts(..) => "texts",
            Arg::Language(..) => "a language",
            Arg::Number(..) => "a number",
            Arg::Flag(..) => "a flag",
            Arg::Call { .. } => "a call",
            Arg::Calls(..) => "calls",
            Arg::Link(..) => "a call to link",
            Arg::Chain(..) => "a chain",
            Arg::Point(..) => "a point",
            Arg::Literals(..) => "literals",
            Arg::Initializer(..) => "an initializer",
            Arg::Fit(..) => "what a call states",
            Arg::Definition(..) => "a definition",
            Arg::Entry(..) => "an entry",
            Arg::Within(..) => "a scope",
            Arg::Seen(..) => "marks",
        }
    }
}

/// The parameters of one question. Who takes one as what it is not is told so by a panic.
#[derive(Clone, Copy)]
pub struct Params<'r, 'm>(pub &'r [Arg<'r, 'm>]);

macro_rules! takes {
    ($($(#[$doc:meta])* $name:ident, $or_none:ident: $variant:ident($($field:ident),+) => $value:expr, $type:ty;)+) => {
        impl<'r, 'm> Params<'r, 'm> {
            $(
                $(#[$doc])*
                pub fn $name(self, at: usize) -> $type {
                    self.$or_none(at).unwrap_or_else(|| panic!("parameter {at} of the question says nothing"))
                }

                pub fn $or_none(self, at: usize) -> Option<$type> {
                    match self.0[at] {
                        Arg::$variant($($field),+) => Some($value),
                        Arg::Unsaid | Arg::Nothing => None,
                        other => panic!("parameter {at} of the question is {}", other.kind()),
                    }
                }
            )+
        }
    };
}

takes! {
    file, file_or_none: File(file) => file, FileId;
    files, files_or_none: Files(files) => files, &'r [FileId];
    text, text_or_none: Text(text) => text, Text;
    texts, texts_or_none: Texts(texts) => texts, &'r [Text];
    language, language_or_none: Language(language) => language, Language;
    number, number_or_none: Number(number) => number, u32;
    flag, flag_or_none: Flag(flag) => flag, bool;
    calls, calls_or_none: Calls(_place, calls) => calls, &'m [CallInfo];
    /// The call that `mkLink` makes links of.
    link, link_or_none: Link(site) => site, &'r Site<'m>;
    chain, chain_or_none: Chain(chain) => chain, &'r [Segment];
    point, point_or_none: Point(point) => point, &'r Point;
    literals, literals_or_none: Literals(literals) => literals, &'r Literals;
    initializer, initializer_or_none: Initializer(local) => local, &'r Initializer;
    fit, fit_or_none: Fit(fit) => fit, &'r Fit;
    definition, definition_or_none: Definition(file, def) => (file, def), (FileId, SymbolDef);
    entry, entry_or_none: Entry(entry) => entry, &'r Entry;
    /// The file and the symbol that a scope is that of.
    within, within_or_none: Within(file, symbol) => (file, symbol), (FileId, Text);
    seen, seen_or_none: Seen(marks) => marks, &'r [(FileId, Text)];
}

/// A call as the TypeScript asked about it. A field that a copy of the call has there and the facts do not is set here.
pub fn site<'m>(file: FileId, symbol: Text, call: &'m CallInfo, reference: bool, head_is_subject: bool) -> Site<'m> {
    Site { head_is_subject, ..Site::new(file, symbol, call, reference) }
}

impl<'m> Params<'_, 'm> {
    pub fn call(self, at: usize) -> &'m CallInfo {
        self.call_or_none(at).unwrap_or_else(|| panic!("parameter {at} of the question says nothing"))
    }

    pub fn call_or_none(self, at: usize) -> Option<&'m CallInfo> {
        match self.0[at] {
            Arg::Call { call, .. } => Some(call),
            Arg::Unsaid | Arg::Nothing => None,
            other => panic!("parameter {at} of the question is {}", other.kind()),
        }
    }

    /// The call that is parameter `at`, in the function `symbol` of `file`.
    pub fn site(self, at: usize, file: FileId, symbol: Text) -> Site<'m> {
        match self.0[at] {
            Arg::Call { call, head_is_subject } => site(file, symbol, call, false, head_is_subject),
            other => panic!("parameter {at} of the question is {}", other.kind()),
        }
    }

    /// A text where the TypeScript tells `null` from `undefined`.
    pub fn told_text(self, at: usize) -> Told<Text> {
        match self.0[at] {
            Arg::Nothing => Told::Nothing,
            _ => self.text_or_none(at).map_or(Told::Unsaid, Told::Is),
        }
    }

    /// The caller in the file at `file`; its symbol and its class are the third parameter and the fourth.
    pub(super) fn place(self, file: usize) -> Place {
        Place { file: self.file(file), symbol: self.text(2), consumer: self.text(3) }
    }

    /// The function whose calls are asked about.
    pub(super) fn caller(self, at: usize) -> CallerPlace {
        match self.0[at] {
            Arg::Calls(place, _) => place,
            other => panic!("parameter {at} of the question is {}", other.kind()),
        }
    }

    /// The function or the method whose calls the parameter is.
    pub(crate) fn function_or_none(self, run: &Run<'m>, at: usize) -> Option<Id<FunctionInfo>> {
        self.calls_or_none(at)?;
        let CallerPlace { file, of } = self.caller(at);
        let file = &run.files()[file as usize];
        match of {
            Caller::Function(at) => file.functions.id(at),
            Caller::Method { class, method } => file.classes.of(run.model())[class as usize].methods.id(method),
            Caller::Route(_) | Caller::DataSource(_) => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_run, Given};

    #[test]
    fn a_parameter_is_taken_by_its_number() {
        with_run(Given { files: &[("club.go", "")], ..Given::default() }, |cx| {
            let (file, kit) = (cx.run.files()[0].file_path, cx.run.texts.keep("Kit"));
            let args = [Arg::File(file), Arg::Text(kit), Arg::Nothing, Arg::Unsaid];
            let asked = Params(&args);
            assert_eq!((asked.file(0), asked.text(1), asked.file_or_none(2), asked.text_or_none(3)), (file, kit, None, None));
            assert_eq!([1, 2, 3].map(|at| asked.told_text(at)), [Told::Is(kit), Told::Nothing, Told::Unsaid]);
        });
    }

    #[test]
    #[should_panic(expected = "parameter 0 of the question is a number")]
    fn a_parameter_is_what_it_is() {
        Params(&[Arg::Number(7)]).text_or_none(0);
    }
}
