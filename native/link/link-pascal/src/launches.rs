use js_regex::js_regex;
use link_api::{NumberSet, NumberTable, Text};
use link_shared::cut;
use link_shared::launch::{Called, Launch, LaunchCx};
use link_shared::written::after_last;
use lookup::LookupMap;
use model::{said, ExportInfoKind, FileId, Language};

/// The code of a unit outside its routines, which has the calls of the routines once more.
const UNIT: &str = "<setup>";

/// The forms of the project by the names, in small letters, that code has for them.
#[derive(Default)]
struct Forms {
    /// The class of the form. None is one that two forms declare.
    classes: LookupMap<String, Option<FileId>>,
    /// The variable that holds its instance.
    instances: LookupMap<String, Option<FileId>>,
    /// The path of its unit, without the ending.
    units: LookupMap<String, FileId>,
}

impl Forms {
    fn new(cx: &LaunchCx) -> Self {
        let (run, model, mut forms) = (cx.run, cx.run.model(), Forms::default());
        for file in run.files().iter().filter(|file| file.language == Language::Dfm) {
            let path = file.file_path;
            let class = file.classes.of(model).first().and_then(|class| run.class_name(class).said());
            let instance = file.exports.of(model).iter().find(|export| export.kind == ExportInfoKind::Variable).and_then(|export| said(export.name));
            let keep = |names: &mut LookupMap<String, Option<FileId>>, name: &str| {
                names.entry(name.to_lowercase()).and_modify(|form| *form = None).or_insert(Some(path));
            };
            if let Some(class) = class {
                keep(&mut forms.classes, run.texts.get(class));
            }
            if let Some(instance) = instance {
                keep(&mut forms.instances, run.text(instance));
            }
            forms.units.insert(cut(run.path(path), js_regex!(r"\.(dfm|lfm|fmx)$", "i")).to_lowercase(), path);
        }
        forms
    }

    /// The form of the unit, or the unit where it has none.
    fn screen_of(&self, cx: &LaunchCx, unit: FileId) -> FileId {
        let stem = cut(cx.run.path(unit), js_regex!(r"\.(pas|pp)$", "i")).to_lowercase();
        self.units.get(&stem).copied().unwrap_or(unit)
    }

    /// The form that a call opens: `TKitForm.Create` makes it, `KitForm.Show` shows it.
    fn opened_by(&self, call: &str) -> Option<FileId> {
        let (receiver, method) = call.split_once('.').filter(|(receiver, method)| !receiver.is_empty() && !method.contains('.'))?;
        *match method.to_lowercase().as_str() {
            "create" => self.classes.get(&receiver.to_lowercase())?,
            "show" | "showmodal" => self.instances.get(&receiver.to_lowercase())?,
            _ => return None,
        }
    }
}

/// The launches, each once.
#[derive(Default)]
struct Launches {
    all: Vec<Launch>,
    seen: NumberSet<Text>,
}

impl Launches {
    fn add(&mut self, cx: &LaunchCx, launch: Launch) {
        let [source, target] = [launch.source_file, launch.target_file].map(|file| cx.run.path(file));
        // The key is one text, as in the TypeScript: a path can hold a blank.
        let key = format!("{source} {target} {}", cx.run.texts.get(launch.launcher));
        if source != target && self.seen.insert(cx.run.texts.keep(&key)) {
            self.all.push(launch);
        }
    }
}

/// A routine that opens the form of its own unit.
struct Opener {
    unit: FileId,
    routine: Text,
    form: FileId,
}

/// What opens a form: a program of this kind makes one and shows it, without a route or an import. The description of the
/// form says which class and which variable is its own. A launch goes from form to form. A routine that opens the form of its
/// own unit is a helper for others, so there it goes from the forms that call it.
// port: src/core/component-launches.ts#buildFormLaunches@ef8327874e8d
pub fn form_launches(cx: &LaunchCx) -> Vec<Launch> {
    let (run, model, forms) = (cx.run, cx.run.model(), Forms::new(cx));
    if forms.classes.is_empty() {
        return Vec::new();
    }
    let (mut launches, mut openers) = (Launches::default(), Vec::new());
    for file in run.files().iter().filter(|file| file.language == Language::Pascal) {
        let unit = file.file_path;
        let screen = forms.screen_of(cx, unit);
        let methods = file.classes.of(model).iter().flat_map(|class| class.methods.of(model));
        for routine in methods.chain(file.functions.of(model)).filter(|routine| run.text(routine.name) != UNIT) {
            let name = Text::from(routine.name);
            for call in routine.calls.of(model) {
                match forms.opened_by(run.text(call.name)) {
                    Some(form) if form == screen => openers.push(Opener { unit, routine: name, form }),
                    Some(form) => launches.add(cx, Launch { source_file: screen, source_symbol: name, target_file: form, launcher: name, line: call.line }),
                    None => {}
                }
            }
        }
    }

    let key = |file: FileId, routine: &str| Some((file, run.texts.find(&routine.to_lowercase())?));
    let mut callers: NumberTable<(FileId, Text), Vec<&Called>> = NumberTable::default();
    for opener in &openers {
        let routine = run.texts.keep(&run.texts.get(opener.routine).to_lowercase());
        callers.get_or_set((opener.unit, routine), Vec::new);
    }
    if !openers.is_empty() {
        for link in cx.links {
            let routine = after_last(run.texts.get(link.target_symbol), ".");
            if let Some(callers) = key(link.target_file, routine).and_then(|key| callers.get_mut(key)) {
                callers.push(link);
            }
        }
    }
    for Opener { unit, routine, form } in openers {
        let calls = key(unit, run.texts.get(routine)).and_then(|key| callers.get(key));
        for call in calls.into_iter().flatten() {
            // A call that the unit makes outside its routines names the helper: no reader finds a routine of that other name.
            let from_unit = run.texts.get(call.source_symbol) == UNIT;
            let launch = Launch {
                source_file: forms.screen_of(cx, call.source_file),
                source_symbol: if from_unit { routine } else { call.source_symbol },
                target_file: form,
                launcher: routine,
                line: call.source_line,
            };
            launches.add(cx, launch);
        }
    }
    launches.all
}
