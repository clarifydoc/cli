use js_regex::js_regex;
use link_api::{NumberSet, NumberTable};
use link_shared::launch::{Called, Launch, LaunchCx};

/// What opens a component by loading it in place: `import("./Kit.vue")` in a function is a call of `default` there. The
/// function's own file opens the component, and so does everything that calls the function.
// port: src/core/component-launches.ts#buildComponentLaunches@eed0b50948b9
pub fn component_launches(cx: &LaunchCx) -> Vec<Launch> {
    let Some(default) = cx.run.texts.find("default") else { return Vec::new() };
    let is_component = |link: &&Called| js_regex!(r"\.(vue|tsx|jsx)$", "i").test(cx.run.path(link.target_file));
    let launchers: Vec<&Called> = cx.links.iter().filter(|link| link.call_name == default).filter(is_component).collect();
    if launchers.is_empty() {
        return Vec::new();
    }
    let mut callers: NumberTable<_, Vec<&Called>> = NumberTable::default();
    for launcher in &launchers {
        callers.get_or_set((launcher.source_file, launcher.source_symbol), Vec::new);
    }
    for link in cx.links.iter().filter(|link| !link.is_from_usage) {
        if let Some(callers) = callers.get_mut((link.target_file, link.target_symbol)) {
            callers.push(link);
        }
    }

    let (mut launches, mut seen) = (Vec::new(), NumberSet::default());
    for opened in launchers {
        let own = std::iter::once(opened);
        for by in own.chain(callers.get((opened.source_file, opened.source_symbol)).into_iter().flatten().copied()) {
            let launch = Launch {
                source_file: by.source_file,
                source_symbol: by.source_symbol,
                target_file: opened.target_file,
                launcher: opened.source_symbol,
                line: by.source_line,
            };
            // A component does not open itself.
            if launch.source_file != launch.target_file && seen.insert((launch.source_file, launch.target_file, launch.launcher)) {
                launches.push(launch);
            }
        }
    }
    launches
}
