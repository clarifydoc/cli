//! The functions of a script with their lines, and what each takes apart of its first parameter: that is how a component takes its
//! props (`function KitRow({ order, onRemove: remove, ...rest })`).

use crate::dispatch::children::Children;
use crate::dispatch::targets::{innermost_at, spans_of, Span};
use link_api::{NotAnswered, NumberSet, PerFile, Run, Text};
use link_shared::dispatch::DispatchCx;
use link_shared::{destructured_array_props, destructured_props, destructured_rest};
use model::{trim, ClassInfoKind, FileAnalysis, FileId, FunctionInfo};
use std::cell::OnceCell;

/// What stands at the end of a link where only the template of a component is.
pub const TEMPLATE: &str = "<template>";

/// The files of a resolver, each read when it is first asked for.
pub struct Scripts<'c, 'r, 'm> {
    pub cx: &'c DispatchCx<'r, 'm>,
    pub children: Children<'c, 'r, 'm>,
    read: PerFile<Script<'r, 'm>>,
}

impl<'c, 'r, 'm> Scripts<'c, 'r, 'm> {
    pub fn of(cx: &'c DispatchCx<'r, 'm>) -> Result<Self, NotAnswered> {
        Ok(Scripts { cx, children: Children::of(cx)?, read: PerFile::default() })
    }

    pub fn read(&self, file: FileId) -> &Script<'r, 'm> {
        let run = self.cx.run;
        self.read.of(run, file, || {
            let file = run.analysis(file);
            Script { run, file, spans: spans_of(run, file), signatures: OnceCell::new(), components: OnceCell::new() }
        })
    }

    /// The function around a line, or the template where none is.
    pub fn symbol_at(&self, file: FileId, line: u32) -> Text {
        self.read(file).innermost_at(line).map_or_else(|| self.cx.run.texts.keep(TEMPLATE), |span| span.symbol)
    }

    /// The file that an import names, where the resolver sees it.
    pub fn module(&self, source: &str, from: FileId) -> Result<Option<FileId>, NotAnswered> {
        Ok(self.cx.resolve_target(source, from)?.filter(|file| self.cx.sees(*file)))
    }
}

/// What several resolvers read of a file. Only the resolver of props asks what the functions take apart.
pub struct Script<'r, 'm> {
    run: &'r Run<'m>,
    file: &'m FileAnalysis,
    pub spans: Vec<Span>,
    /// The members that the interfaces of the file state without a body: types, never functions that anybody runs.
    signatures: OnceCell<NumberSet<Text>>,
    /// The functions that take their first parameter apart, the shortest first, so that of those around a line the first is the
    /// innermost.
    components: OnceCell<Vec<Component<'m>>>,
}

/// What a function takes apart of its first parameter.
struct Component<'m> {
    line: u32,
    end_line: u32,
    props: Vec<(&'m str, Option<&'m str>)>,
    arrays: Vec<(&'m str, Vec<Option<&'m str>>)>,
    rest: Option<&'m str>,
}

impl<'m> Script<'_, 'm> {
    fn signatures(&self) -> NumberSet<Text> {
        let (run, file) = (self.run, self.file);
        let interfaces = file.classes.of(run.model()).iter().filter(|class| class.kind == Some(ClassInfoKind::Interface));
        let mut signatures = NumberSet::default();
        for class in interfaces {
            for method in class.methods.of(run.model()) {
                signatures.insert(run.texts.member(run.class_name(class), method.name));
            }
        }
        signatures
    }

    fn components(&self) -> Vec<Component<'m>> {
        let functions = functions_of(self.run, self.file);
        let mut components: Vec<Component> = functions.filter_map(|function| Component::read(self.run, function)).collect();
        components.sort_by_key(|component| component.end_line.saturating_sub(component.line));
        components
    }

    // port: src/extractors/plugins/javascript/dispatch.ts#signaturesOf@35488621d0cf
    pub fn is_signature(&self, symbol: Text) -> bool {
        self.signatures.get_or_init(|| self.signatures()).contains(&symbol)
    }

    /// The first function of the very name, that of a method with its class.
    pub fn span(&self, symbol: Text) -> Option<Span> {
        self.spans.iter().find(|span| span.symbol == symbol).copied()
    }

    /// The first function or method of a name, without the class of the method.
    pub fn function_named(&self, name: &str) -> Option<Span> {
        self.spans.iter().find(|span| self.is_named(**span, name)).copied()
    }

    /// All functions whose name begins so.
    pub fn spans_from(&self, start: &str) -> Vec<Span> {
        self.spans.iter().filter(|span| self.run.texts.get(span.symbol).starts_with(start)).copied().collect()
    }

    /// Whether a function has a name, or is a method of it (`ClubPage.save` is `save`).
    pub fn is_named(&self, span: Span, name: &str) -> bool {
        self.run.texts.get(span.symbol).strip_suffix(name).is_some_and(|before| before.is_empty() || before.ends_with('.'))
    }

    pub fn innermost_at(&self, line: u32) -> Option<Span> {
        innermost_at(&self.spans, line)
    }

    // port: src/extractors/plugins/javascript/dispatch.ts#enclosingFunctions@716d5bf2682f
    fn around(&self, line: u32) -> impl Iterator<Item = &Component<'m>> {
        self.components.get_or_init(|| self.components()).iter().filter(move |component| (component.line..=component.end_line).contains(&line))
    }

    /// The name that the component around a line binds a prop to: `remove` of `{ onRemove: remove }`. `Some(None)` where a pattern
    /// inside takes the prop apart (`{ club: { id } }`), and none where no such component takes it.
    // port: src/extractors/plugins/javascript/dispatch.ts#propLocalOf@2ab1aa4f0d08
    pub fn local_of(&self, prop: &str, line: u32) -> Option<Option<&'m str>> {
        self.around(line).find_map(|component| component.local_of(prop))
    }

    /// The name of an element of a prop that is taken apart as an array: `second` is the element 1 of `{ pair: [first, second] }`.
    // port: src/extractors/plugins/javascript/dispatch.ts#arrayLocalOf@f44a31ee6428
    pub fn element_local_of(&self, prop: &str, index: usize, line: u32) -> Option<&'m str> {
        let element = |component: &Component<'m>| *component.arrays.iter().find(|(known, _)| *known == prop)?.1.get(index)?;
        self.around(line).find_map(element)
    }

    /// The name of all props that the pattern around a line does not name (`others` of `{ size, ...others }`).
    // port: src/extractors/plugins/javascript/dispatch.ts#restOf@1233f979c072
    pub fn rest_of(&self, line: u32) -> Option<&'m str> {
        self.around(line).find_map(|component| component.rest)
    }

    /// Whether the component around a line takes its props apart, instead of taking them whole.
    // port: src/extractors/plugins/javascript/dispatch.ts#destructuresProps@0b607a48ffff
    pub fn takes_apart(&self, line: u32) -> bool {
        self.around(line).next().is_some()
    }

    /// The prop that a component around the line takes under a name of its own: `onRelease` of `{ onRelease: release }`.
    // port: src/extractors/plugins/javascript/dispatch.ts#propKeyOf@364123e9290d
    pub fn prop_of(&self, local: &str, line: u32) -> Option<&'m str> {
        self.around(line).find_map(|component| component.props.iter().find(|(_, bound)| *bound == Some(local)).map(|(prop, _)| *prop))
    }

    /// Whether some component of the file takes a prop under its own name.
    pub fn destructures(&self, prop: &str) -> bool {
        self.components.get_or_init(|| self.components()).iter().any(|component| component.local_of(prop) == Some(Some(prop)))
    }
}

impl<'m> Component<'m> {
    /// None for a function that takes nothing apart: it answers to none of the questions.
    fn read(run: &Run<'m>, function: &FunctionInfo) -> Option<Self> {
        let pattern = run.text(function.params.of(run.model()).first()?.name);
        trim(pattern).starts_with('{').then(|| Component {
            line: function.line,
            end_line: function.end_line,
            props: destructured_props(pattern),
            arrays: destructured_array_props(pattern),
            rest: destructured_rest(pattern),
        })
    }

    fn local_of(&self, prop: &str) -> Option<Option<&'m str>> {
        self.props.iter().find(|(known, _)| *known == prop).map(|(_, local)| *local)
    }
}

/// The functions of a file, then the methods of its classes, as [`spans_of`] has them.
pub fn functions_of<'m>(run: &Run<'m>, file: &FileAnalysis) -> impl Iterator<Item = &'m FunctionInfo> + use<'m> {
    let model = run.model();
    file.functions.of(model).iter().chain(file.classes.of(model).iter().flat_map(move |class| class.methods.of(model)))
}
