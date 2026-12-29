//! What the elements of a desktop window or of a Blazor component run, where the method is in another file: `Click="Copy_Click"`
//! in `Garage.axaml` names a method of the class in `Garage.axaml.cs`, `@onclick="Save"` in `Garage.razor` one of
//! `Garage.razor.cs`, and `Open.Click += Open_Click;` in `Main.Designer.cs` one of another part of the class. The files are
//! joined by the name of the class. Of several classes with it the one whose path is most like that of the elements counts.

use super::classes::{ClassAt, Classes};
use js_regex::js_regex;
use link_api::{NumberSet, Res, Run, Text};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot};
use link_shared::written::is_name;
use link_shared::{cut, file_name, pick_by_path_affinity, with_slashes};
use model::{said, Confidence, FileAnalysis, FunctionInfo, InteractiveElementInfo, Language, Str};

/// What the elements of a file run.
struct Wiring<'c, 'r, 'm> {
    cx: &'c DispatchCx<'r, 'm>,
    classes: &'c Classes,
    file: &'m FileAnalysis,
}

/// The links of `dotnet-ui`.
// port: src/extractors/plugins/csharp/ui-bridge.ts#CsharpUiBridgeResolver.resolve@3b888ace9180
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let (run, classes) = (cx.run, Classes::of(cx)?);
    let (mut links, mut seen) = (Vec::new(), NumberSet::default());
    for file in cx.files() {
        let elements = file.interactive_elements.of(run.model());
        if elements.is_empty() {
            continue;
        }
        let wiring = Wiring { cx, classes: &classes, file };
        let (symbol, targets) = match file.language {
            Language::Xaml => (run.texts.keep("<component>"), wiring.of_xaml(elements)),
            Language::Blazor => (run.texts.keep("<component>"), wiring.of_blazor(elements)),
            _ => wiring.of_code(elements),
        };
        for (line, handler, target) in targets {
            let source = Spot { file: file.file_path, symbol, line };
            if seen.insert((source, target.file, target.symbol)) {
                links.push(DispatchLink::between(source, handler.into(), target, Confidence::Inferred));
            }
        }
    }
    Ok(links)
}

/// The line of an element, what it says that it runs, and the method that this is.
type Target = (u32, Str, Spot);

impl<'m> Wiring<'_, '_, 'm> {
    /// The class of a window is the one that `x:Class` names, else the one that the file is named after. A command that it does
    /// not have is one of its view model.
    fn of_xaml(&self, elements: &[InteractiveElementInfo]) -> Vec<Target> {
        let run = self.run();
        let screen = self.file.screens.of(run.model()).first();
        let path = with_slashes(run.path(self.file.file_path));
        let owner = screen.map_or_else(|| cut(file_name(&path), js_regex!(r"\.(axaml|xaml)$", "i")), |screen| run.text(screen.name));
        let (own, view_model) = (self.classes_named(owner), screen.and_then(|screen| screen.view_model).and_then(said));
        let of_model = view_model.map_or(Vec::new(), |name| self.classes_named(run.text(name)));
        let method = |element: &InteractiveElementInfo, handler: Str| {
            let command = || (run.text(element.event) == "command").then(|| self.find_command(&of_model, run.text(handler))).flatten();
            self.find_handler(&own, run.text(handler)).or_else(command)
        };
        wired(elements, method)
    }

    /// The class of a component is the one that the file is named after, the part in the file beside it where there is one. What
    /// the markup declares itself needs no link.
    fn of_blazor(&self, elements: &[InteractiveElementInfo]) -> Vec<Target> {
        let run = self.run();
        let path = run.path(self.file.file_path);
        let named = self.classes_named(cut(file_name(path), js_regex!(r"\.razor$", "i")));
        let beside: Vec<ClassAt> = named.iter().filter(|at| run.path(at.file).strip_prefix(path) == Some(".cs")).copied().collect();
        let candidates = if beside.is_empty() { named } else { beside };
        let is_own = |handler: Str| self.file.functions.of(run.model()).iter().any(|function| function.name == handler);
        wired(elements, |_, handler| (!is_own(handler)).then(|| self.find_handler(&candidates, run.text(handler))).flatten())
    }

    /// A handler that another file of the first class has. The function that wires it is the one that the designer writes.
    fn of_code(&self, elements: &[InteractiveElementInfo]) -> (Text, Vec<Target>) {
        let (run, model) = (self.run(), self.run().model());
        let classes = self.file.classes.of(model);
        let Some(class) = classes.first() else { return (Text::EMPTY, Vec::new()) };
        let mut others = self.classes_named(run.texts.get(run.class_name(class)));
        others.retain(|at| at.file != self.file.file_path);
        let has = |name: &str| class.methods.of(model).iter().any(|method| run.text(method.name) == name);
        let initialize = "InitializeComponent";
        let symbol = if has(initialize) { format!("{}.{initialize}", run.texts.get(run.class_name(class))) } else { "<wiring>".into() };
        let is_own = |handler: Str| classes.iter().any(|class| class.methods.of(model).iter().any(|method| method.name == handler));
        let targets = wired(elements, |_, handler| (!is_own(handler)).then(|| self.find_handler(&others, run.text(handler))).flatten());
        (run.texts.keep(&symbol), targets)
    }

    fn run(&self) -> &Run<'m> {
        self.cx.run
    }

    /// The classes of a name in the files that are code.
    fn classes_named(&self, name: &str) -> Vec<ClassAt> {
        let is_code = |at: &&ClassAt| !matches!(self.run().language_of(at.file), Language::Xaml | Language::Blazor);
        self.classes.written(self.cx, name).iter().filter(is_code).copied().collect()
    }

    /// The method that a handler names.
    // port: src/extractors/plugins/csharp/ui-bridge.ts#findHandler@2cd1cc858a5d
    fn find_handler(&self, candidates: &[ClassAt], handler: &str) -> Option<Spot> {
        if !is_name(handler) {
            return None;
        }
        self.nearest(candidates, |method| self.run().text(method.name) == handler)
    }

    /// The method that a bound command runs: one of that name, else the one that its property is made with
    /// (`KeepCommand = new RelayCommand(Keep)`), else the one with `[RelayCommand]` that the generator names it after:
    /// `Checkout`, `CheckoutAsync` or `OnCheckout` for `CheckoutCommand`.
    // port: src/extractors/plugins/csharp/ui-bridge.ts#findCommand@dc03701fe37c
    fn find_command(&self, candidates: &[ClassAt], handler: &str) -> Option<Spot> {
        let (run, model) = (self.run(), self.run().model());
        let base = handler.strip_suffix("Command").filter(|base| is_name(base))?;
        let made_with = |at: &ClassAt| {
            let property = at.class(self.cx).properties.of(model).iter().find(|property| run.text(property.name) == handler)?;
            property.command_handler(model).and_then(said)
        };
        let from_property = || {
            let made: Vec<ClassAt> = candidates.iter().filter(|at| made_with(at).is_some()).copied().collect();
            self.find_handler(&made, run.text(made_with(made.first()?)?))
        };
        let is_command = |method: &FunctionInfo| {
            let name = run.text(method.name);
            let name = name.strip_suffix("Async").unwrap_or(name);
            let named = name.strip_prefix("On").filter(|rest| rest.starts_with(|first: char| first.is_ascii_uppercase())).unwrap_or(name);
            named == base && method.decorators.of(model).iter().any(|decorator| js_regex!(r"^\[?\s*RelayCommand\b").test(run.text(*decorator)))
        };
        self.find_handler(candidates, handler).or_else(from_property).or_else(|| self.nearest(candidates, is_command))
    }

    /// The first method of a class that is asked for, in the file whose path begins most like that of the elements.
    fn nearest(&self, candidates: &[ClassAt], is_asked: impl Fn(&FunctionInfo) -> bool) -> Option<Spot> {
        let run = self.run();
        let found = candidates.iter().filter_map(|at| {
            let class = at.class(self.cx);
            let method = class.methods.of(run.model()).iter().find(|method| is_asked(method))?;
            Some(Spot { file: at.file, symbol: run.texts.member(run.class_name(class), method.name), line: method.line })
        });
        pick_by_path_affinity(&found.collect::<Vec<_>>(), |spot| run.path(spot.file), run.path(self.file.file_path))
    }
}

/// What each element that names a handler runs.
fn wired(elements: &[InteractiveElementInfo], method: impl Fn(&InteractiveElementInfo, Str) -> Option<Spot>) -> Vec<Target> {
    let of_element = |element: &InteractiveElementInfo| {
        let handler = element.handler.and_then(said)?;
        Some((element.line, handler, method(element, handler)?))
    };
    elements.iter().filter_map(of_element).collect()
}
