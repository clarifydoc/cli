use link_api::{Run, Text};
use model::{ClassInfo, FileAnalysis, FunctionInfo};

/// The function that stands for what a file does outside of its own functions.
pub const SETUP: &str = "<setup>";
/// What a link calls the markup of a file, which no function holds.
pub const COMPONENT: &str = "<component>";

/// The functions of a file, and behind them the methods of its classes with their class.
pub fn functions_of<'m>(run: &Run<'m>, file: &'m FileAnalysis) -> impl Iterator<Item = (Option<&'m ClassInfo>, &'m FunctionInfo)> + use<'m> {
    let model = run.model();
    let functions = file.functions.of(model).iter().map(|function| (None, function));
    functions.chain(file.classes.of(model).iter().flat_map(move |class| class.methods.of(model).iter().map(move |method| (Some(class), method))))
}

/// What a link calls a function: its name, `Club.play` for a method. It is kept, so it is asked for the end of a link only.
pub fn symbol_of(run: &Run, class: Option<&ClassInfo>, function: &FunctionInfo) -> Text {
    class.map_or(function.name.into(), |class| run.texts.member(run.class_name(class), function.name))
}

/// The first class of a file with the name.
pub fn class_named<'m>(run: &Run<'m>, file: &'m FileAnalysis, name: Text) -> Option<&'m ClassInfo> {
    file.classes.of(run.model()).iter().find(|class| run.class_name(class) == name)
}

/// The first function of a file with the name. A method is none.
pub fn function_named<'m>(run: &Run<'m>, file: &'m FileAnalysis, name: Text) -> Option<&'m FunctionInfo> {
    file.functions.of(run.model()).iter().find(|function| function.name == name)
}

/// The function [`SETUP`] of a file, which has none where it does nothing by itself.
pub fn setup_of<'m>(run: &Run<'m>, file: &'m FileAnalysis) -> Option<&'m FunctionInfo> {
    function_named(run, file, run.texts.find(SETUP)?)
}
