//! How Ruby looks a constant up: by the class and module bodies around it (`src/extractors/plugins/ruby/autoload.ts`).

use link_api::Run;
use model::ClassInfo;
use std::cmp::Reverse;

/// The full path that a class or a module is declared at: the bodies around it in its file, outermost first, then its name
/// as it is written. `class League::Report` inside `module Cup` is `Cup::League::Report`, `class ::Report` there is
/// `Report`.
// port: src/extractors/plugins/ruby/autoload.ts#constantPath@f2e7693c38f1
pub(crate) fn path_of(class: &ClassInfo, classes: &[ClassInfo], run: &Run) -> String {
    let name = run.texts.get(run.class_name(class));
    let own = name.strip_prefix("::").unwrap_or(name);
    if class.from_top_level(run.model()).is_some() || own.len() < name.len() {
        return own.to_string();
    }
    let around = |outer: &&ClassInfo| {
        let holds = outer.line <= class.line && class.end_line <= outer.end_line;
        holds && (outer.line < class.line || class.end_line < outer.end_line)
    };
    // The innermost one spells its own path. Of two on the same lines it is the last.
    let innermost = classes.iter().filter(around).max_by_key(|outer| (outer.line, Reverse(outer.end_line)));
    innermost.map_or_else(|| own.to_string(), |outer| [path_of(outer, classes, run).as_str(), "::", own].concat())
}

/// `Module.nesting` at the line: the bodies that are open there, innermost first, each by its full path. A compact `class
/// League::Report` opens `League::Report` alone: the constants of `League` are not in scope in it.
// port: src/extractors/plugins/ruby/autoload.ts#constantNesting@5613195d3ae1
pub(crate) fn nesting(classes: &[ClassInfo], line: u32, run: &Run) -> Vec<String> {
    let mut open: Vec<&ClassInfo> = classes.iter().filter(|class| class.line <= line && line <= class.end_line).collect();
    open.sort_by_key(|class| (Reverse(class.line), class.end_line));
    open.into_iter().map(|class| path_of(class, classes, run)).collect()
}
