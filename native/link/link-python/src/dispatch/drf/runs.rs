//! What a method of the library runs on the object: the project's methods where they override it, else the next steps of the library.

use super::{Chain, ClassAt, ClassIndex};
use js_regex::js_regex;
use link_api::{outside, NumberSet, Res, Text};
use link_shared::written::is_one_word;
use model::{ClassInfo, FileId, FunctionInfo, Id};

/// How many steps one behind the other are followed: from a method to that behind its `super()`, or to a step of the library.
const MAX_STEPS: u32 = 8;

/// How many serializers inside each other are read. No project has as many, and each takes some of the stack, of which the
/// TypeScript too has no more than for some hundreds.
const MAX_NESTING: u32 = 200;

/// The steps of a method of the library, by its name.
pub type Steps<'s> = &'s dyn Fn(&str) -> &'static [&'static str];

/// What [`follow`] comes to.
pub trait Follows<'m> {
    /// A method of the project that runs.
    fn declared(&mut self, class: ClassAt<'m>, method: &'m FunctionInfo) -> Res<()>;

    /// A method that no class of the project has. Says whether that is all, so that its steps are left out.
    fn library(&mut self, name: &str) -> Res<bool>;
}

/// The nearest declaration of a method from a class of the chain on, or what the library runs for it. A method that hands on to
/// `super()` is followed there too. `links_declared` says whether the first declaration is one to tell.
// port: src/extractors/plugins/python/django/drf.ts#follow@0f572384dfec
pub fn follow<'m>(
    index: &ClassIndex<'_, '_, 'm>,
    chain: &Chain<'m>,
    (name, from): (&str, usize),
    steps: Steps,
    visitor: &mut dyn Follows<'m>,
    links_declared: bool,
    depth: u32,
) -> Res<()> {
    let run = index.cx.run;
    let (mut from, mut links_declared) = (from, links_declared);
    // Behind a `super()` it goes on here, not in a call of its own: that would take the stack for each serializer in another.
    for depth in depth..=MAX_STEPS {
        let Some(declared) = index.declared_along(chain, name, from) else {
            if !visitor.library(name)? {
                for step in steps(name) {
                    follow(index, chain, (step, 0), steps, visitor, true, depth + 1)?;
                }
            }
            return Ok(());
        };
        if links_declared {
            visitor.declared(chain.classes[declared.at], declared.function)?;
        }
        let hands_on = |call: &str| js_regex!(r"^super\s*\([^)]*\)\s*\.\s*(\w+)$").first_group(call) == Some(name);
        if !declared.function.calls.of(run.model()).iter().any(|call| hands_on(run.text(call.name))) {
            return Ok(());
        }
        (from, links_declared) = (declared.at + 1, false);
    }
    Ok(())
}

/// What is done with a serializer.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Run {
    IsValid,
    Create,
    Update,
    Data,
}

impl Run {
    /// Its name in the steps.
    fn step(self) -> &'static str {
        match self {
            Run::IsValid => "is_valid",
            Run::Create => "save:create",
            Run::Update => "save:update",
            Run::Data => "data",
        }
    }

    /// What the source calls: `save` for both of its two ways.
    pub fn called(self) -> &'static str {
        match self {
            Run::Create | Run::Update => "save",
            Run::IsValid | Run::Data => self.step(),
        }
    }

    pub fn of_step(step: &str) -> Option<Self> {
        [Run::IsValid, Run::Create, Run::Update, Run::Data].into_iter().find(|run| run.step() == step)
    }
}

/// What a call on a serializer and each of its hooks run (`SERIALIZER_CALLS`).
fn serializer_calls(name: &str) -> &'static [&'static str] {
    match name {
        "is_valid" => &["run_validation"],
        "run_validation" => &["to_internal_value", "validate"],
        "save:create" => &["save", "create"],
        "save:update" => &["save", "update"],
        "data" => &["to_representation"],
        _ => &[],
    }
}

/// A place in the project that runs: its file, its symbol and its line.
pub type Emit<'e> = &'e mut dyn FnMut(FileId, Text, u32);

/// Tells every method of the project that a use of a serializer runs, those of the serializers in its fields too.
// port: src/extractors/plugins/python/django/drf.ts#serializerRuns@72bf5913e142
pub fn serializer_runs<'m>(index: &ClassIndex<'_, '_, 'm>, serializer: ClassAt<'m>, run: Run, emit: Emit) -> Res<()> {
    Uses { index, seen: NumberSet::default(), nesting: 0, emit }.run(serializer, run)
}

struct Uses<'e, 'c, 'r, 'm> {
    index: &'e ClassIndex<'c, 'r, 'm>,
    seen: NumberSet<Id<ClassInfo>>,
    /// How many serializers are being read around the one that is read.
    nesting: u32,
    emit: Emit<'e>,
}

impl<'m> Uses<'_, '_, '_, 'm> {
    fn run(&mut self, serializer: ClassAt<'m>, run: Run) -> Res<()> {
        let index = self.index;
        if !self.seen.insert(Id::of_record(index.cx.run.model(), serializer.class)) {
            return Ok(());
        }
        if self.nesting > MAX_NESTING {
            outside!("extractors/plugins/python/django/drf", 464);
        }
        let chain = index.chain_of(serializer)?;
        follow(index, &chain, (run.step(), 0), &serializer_calls, &mut OfSerializer { uses: self, chain: &chain }, true, 0)
    }

    fn tell(&mut self, class: ClassAt, method: &FunctionInfo) {
        let run = self.index.cx.run;
        (self.emit)(class.file.file_path, run.texts.member(run.class_name(class.class), method.name), method.line);
    }

    /// A method that the library runs for one field.
    fn follow_method(&mut self, chain: &Chain<'m>, name: Text) -> Res<()> {
        let index = self.index;
        follow(index, chain, (index.cx.run.texts.get(name), 0), &|_| &[], &mut OfField { uses: self }, true, 0)
    }

    /// The methods that compute a field, and what the serializers in the fields run for theirs.
    fn represent(&mut self, chain: &Chain<'m>) -> Res<()> {
        let mut done = NumberSet::default();
        for class in &chain.classes {
            for method in self.index.method_fields_of(*class) {
                if done.insert(*method) {
                    self.follow_method(chain, *method)?;
                }
            }
            for child in self.index.nested_serializers_of(*class)? {
                self.nesting += 1;
                self.run(child, Run::Data)?;
                self.nesting -= 1;
            }
        }
        Ok(())
    }

    /// The check of each field: `validate_<field>(value)` for one that the serializer has, and the functions that the
    /// field names itself.
    fn validate(&mut self, chain: &Chain<'m>) -> Res<()> {
        let run = self.index.cx.run;
        let mut done = NumberSet::default();
        for class in &chain.classes {
            for method in class.class.methods.of(run.model()) {
                let Some(field) = run.text(method.name).strip_prefix("validate_").filter(|field| is_one_word(field)) else { continue };
                let given = method.params.of(run.model()).iter().filter(|param| run.text(param.name) != "self").count();
                if given == 1 && !done.contains(&method.name) && self.index.has_field(chain, field) {
                    done.insert(method.name);
                    self.follow_method(chain, method.name.into())?;
                }
            }
            for validator in self.index.validators_of(*class) {
                if let Some((file, function)) = self.index.function_named(run.texts.get(*validator), class.file)? {
                    (self.emit)(file, function.name.into(), function.line);
                }
            }
        }
        Ok(())
    }
}

struct OfSerializer<'u, 'e, 'c, 'r, 'm> {
    uses: &'u mut Uses<'e, 'c, 'r, 'm>,
    chain: &'u Chain<'m>,
}

impl<'m> Follows<'m> for OfSerializer<'_, '_, '_, '_, 'm> {
    fn declared(&mut self, class: ClassAt<'m>, method: &'m FunctionInfo) -> Res<()> {
        self.uses.tell(class, method);
        Ok(())
    }

    fn library(&mut self, name: &str) -> Res<bool> {
        match name {
            "to_representation" => self.uses.represent(self.chain)?,
            "to_internal_value" => self.uses.validate(self.chain)?,
            _ => return Ok(false),
        }
        Ok(true)
    }
}

struct OfField<'u, 'e, 'c, 'r, 'm> {
    uses: &'u mut Uses<'e, 'c, 'r, 'm>,
}

impl<'m> Follows<'m> for OfField<'_, '_, '_, '_, 'm> {
    fn declared(&mut self, class: ClassAt<'m>, method: &'m FunctionInfo) -> Res<()> {
        self.uses.tell(class, method);
        Ok(())
    }

    fn library(&mut self, _: &str) -> Res<bool> {
        Ok(true)
    }
}
