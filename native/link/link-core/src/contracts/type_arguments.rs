//! What a class closes the type parameters of its bases over.

use crate::lookup::evidence::package_at;
use crate::visible::project_of;
use crate::{Cx, Res, TypeRef};
use link_api::Text;
use link_shared::written::is_word;
use model::{said, ClassInfo, FileId, Id};
use std::borrow::Cow;

use super::class_type_parameters;

/// What stands for each type parameter: the last row of a name holds.
type Bound = Vec<(Text, Text)>;

/// So far above a written type its bases are followed.
const MAX_ABOVE: u32 = 8;

/// The words of a written type with what each is bound to in its place.
// port: src/core/symbol-linker.ts#substituteTypeParameters@d8e3a6135e5f
fn substitute_type_parameters<'t>(cx: Cx, written: &'t str, bound: &Bound) -> Cow<'t, str> {
    let texts = &cx.run.texts;
    if bound.is_empty() {
        return Cow::Borrowed(written);
    }
    let mut out = String::with_capacity(written.len());
    let mut rest = written;
    while let Some(from) = rest.find(is_word) {
        let (before, word) = rest.split_at(from);
        let (word, behind) = word.split_at(word.find(|c| !is_word(c)).unwrap_or(word.len()));
        let argument = bound.iter().rev().find(|(name, _)| texts.get(*name) == word);
        out.extend([before, argument.map_or(word, |(_, argument)| texts.get(*argument))]);
        rest = behind;
    }
    out.push_str(rest);
    Cow::Owned(out)
}

impl Cx<'_, '_> {
    /// The other declarations of a class that is written in several, of its language, its sub-project and its namespace.
    // port: src/core/symbol-linker.ts#otherParts@4ae8fc59dbc8
    pub(crate) fn other_parts(self, class: Id<ClassInfo>, file: FileId) -> Vec<Id<ClassInfo>> {
        let (run, model) = (self.run, self.run.model());
        let is_partial = |class: Id<ClassInfo>| class.of(model).partial(model).is_some();
        if !is_partial(class) {
            return Vec::new();
        }
        let space_of = |class: Id<ClassInfo>, file: FileId| {
            let class = class.of(model);
            run.class_namespace(class).map_or_else(|| package_at(run, run.analysis(file), Some(class.line)), |space| run.texts.get(space))
        };
        let (name, space) = (run.class_name(class.of(model)), space_of(class, file));
        let near = |other: &FileId| run.language_of(*other) == run.language_of(file) && project_of(run, *other) == project_of(run, file);
        let mut parts = Vec::new();
        for other in self.tables.class_files.of(name).iter().copied().filter(near) {
            let named = self.class_parts_named(other).of(name);
            parts.extend(named.filter(|part| *part != class && is_partial(*part) && space_of(*part, other) == space));
        }
        parts
    }

    /// Walks the classes of the project that a written type is: itself and its bases, each with the type arguments it is
    /// closed over from there. `enter` says whether to go on above one. A class that is named without its type arguments
    /// leaves its bases the letters that it writes, or `unstated` in their place.
    // port: src/core/symbol-linker.ts#walkClosedTypes@98b0590a483d
    fn walk_closed_types(self, written: &str, near: FileId, enter: &mut dyn FnMut(TypeRef, &[Text]) -> bool, unstated: Option<Text>, depth: u32) -> Res<()> {
        let (run, model) = (self.run, self.run.model());
        let Some((name, args)) = self.parse_generic_type(written)?.filter(|_| depth <= MAX_ABOVE) else { return Ok(()) };
        let Some(file) = self.locate_class(name, near, project_of(run, near))? else { return Ok(()) };
        let at = TypeRef { name, file };
        let Some(class) = self.class_info(at).filter(|_| enter(at, &args)) else { return Ok(()) };
        let params = class_type_parameters(run, class).of(model).iter().map(|param| Text::from(*param));
        let bound: Bound = match unstated {
            _ if params.len() == args.len() => params.zip(args).collect(),
            Some(unstated) => params.map(|param| (param, unstated)).collect(),
            None => Vec::new(),
        };
        for base in said(class.extends).into_iter().chain(class.implements.of(model).iter().copied()) {
            let base = run.text(base);
            if !base.is_empty() {
                self.walk_closed_types(&substitute_type_parameters(self, base, &bound), file, enter, unstated, depth + 1)?;
            }
        }
        Ok(())
    }

    /// Every class that a written type is, itself first and then its bases, each with the type arguments that it is closed
    /// over from there: from `ClubRepository`, a `BasicRepository<Club>`, that one with `Club`, and with `Club` too what
    /// stands above it. The first way to a class counts.
    // port: src/core/symbol-linker.ts#closedAncestors@2889ebe269d2
    pub(crate) fn closed_ancestors(self, written: &str, from: FileId) -> Res<Vec<(TypeRef, Vec<Text>)>> {
        let mut found: Vec<(TypeRef, Vec<Text>)> = Vec::new();
        let mut enter = |class: TypeRef, args: &[Text]| {
            let new = found.iter().all(|(known, _)| *known != class);
            if new {
                found.push((class, args.to_vec()));
            }
            new
        };
        self.walk_closed_types(written, from, &mut enter, None, 0)?;
        Ok(found)
    }

    /// What the type parameters of the class of a method are bound to where a receiver of the written type calls it: by the
    /// type's own arguments where the class is among its bases, else through a base that both have (a receiver
    /// `IRepository<Club>`, and the method of `Repository<T> : IRepository<T>`). `None` for a class without type parameters,
    /// where nothing binds one, and where two ways disagree.
    // port: src/core/symbol-linker.ts#typeArgumentsAt@2dcd9d0a0257
    pub(crate) fn type_arguments_at(self, written: &str, from: FileId, target: FileId, symbol: Text) -> Res<Option<Vec<Option<Text>>>> {
        let (run, model) = (self.run, self.run.model());
        let Some((class, _)) = run.texts.get(symbol).rsplit_once('.').filter(|(class, _)| !class.is_empty()) else { return Ok(None) };
        let at = TypeRef { name: run.texts.keep(class), file: target };
        let params = self.class_info(at).and_then(|class| class.type_parameters(model)).unwrap_or_default().of(model);
        if params.is_empty() {
            return Ok(None);
        }
        let up = self.closed_ancestors(written, from)?;
        let above = |class: TypeRef| up.iter().find(|(known, _)| *known == class).map(|(_, args)| args);
        if let Some(direct) = above(at) {
            return Ok((direct.len() == params.len()).then(|| direct.iter().map(|arg| Some(*arg)).collect()));
        }
        let letters: Vec<&str> = params.iter().map(|param| run.text(*param)).collect();
        let down = self.closed_ancestors(&format!("{class}<{}>", letters.join(", ")), target)?;
        let mut binding = vec![None; params.len()];
        for (class, symbolic) in down {
            let Some(closed) = above(class).filter(|closed| closed.len() == symbolic.len()) else { continue };
            for (letter, argument) in symbolic.into_iter().zip(closed) {
                let Some(at) = params.iter().position(|param| Text::from(*param) == letter) else { continue };
                if binding[at].is_some_and(|known| known != *argument) {
                    return Ok(None);
                }
                binding[at] = Some(*argument);
            }
        }
        Ok(binding.iter().any(Option::is_some).then_some(binding))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{borrowed, class, classes, fields, package, with_run, Given};

    /// Classes that hold each other over one letter, in files of one sub-project.
    fn asked<const N: usize, T>(files: [(&str, String); N], ask: impl FnOnce(Cx) -> T) -> T {
        with_run(Given { language: "csharp", files: &borrowed(&files), ..Given::default() }, ask)
    }

    fn of(name: &str, more: &str) -> String {
        class(name, [1, 9], &[], more)
    }

    fn repositories() -> [(&'static str, String); 1] {
        let one = r#""typeParameters":["T"]"#;
        [(
            "club.cs",
            classes(&[
                of("IRepo", one),
                of("Repo", &fields(&[one, r#""implements":["IRepo<T>"]"#])),
                of("ClubRepo", r#""extends":"Repo<Club>""#),
                of("Pair", r#""typeParameters":["K","V"],"implements":["IPair<V, List<K>>","IRepo<K>"]"#),
                of("IPair", r#""typeParameters":["A","B"]"#),
                of("Both", &fields(&[r#""typeParameters":["T","U"]"#, r#""implements":["IRepo<T>","IStore<T>"]"#])),
                of("IStore", one),
                of("Mixed", r#""implements":["IRepo<Club>","IStore<Player>"]"#),
            ]),
        )]
    }

    #[test]
    fn a_type_is_closed_over_its_arguments_up_to_its_last_base() {
        asked(repositories(), |cx| {
            let ancestors = |written| {
                let found = cx.closed_ancestors(written, cx.file_of("club.cs")).unwrap();
                let args = |args: Vec<Text>| args.into_iter().map(|arg| cx.run.texts.get(arg)).collect::<Vec<_>>().join("; ");
                found.into_iter().map(|(class, own)| format!("{} {}", cx.run.texts.get(class.name), args(own))).collect::<Vec<_>>()
            };
            assert_eq!(ancestors("ClubRepo"), ["ClubRepo ", "Repo Club", "IRepo Club"]);
            assert_eq!(ancestors("Pair<Club, Player>"), ["Pair Club; Player", "IPair Player; List<Club>", "IRepo Club"]);
            // Without its arguments the letters stay.
            assert_eq!(ancestors("Repo"), ["Repo ", "IRepo T"]);
            assert_eq!(ancestors("Club[]"), [""; 0]);
        });
    }

    #[test]
    fn a_walk_puts_what_nothing_states_in_the_place_of_a_letter() {
        asked(repositories(), |cx| {
            let mut seen = Vec::new();
            let mut enter = |class: TypeRef, args: &[Text]| {
                seen.push(format!("{} {}", cx.run.texts.get(class.name), args.iter().map(|arg| cx.run.texts.get(*arg)).collect::<String>()));
                class.name != cx.name("IPair")
            };
            cx.walk_closed_types("Pair", cx.file_of("club.cs"), &mut enter, Some(cx.name("?")), 0).unwrap();
            assert_eq!(seen, ["Pair ", "IPair ?List<?>", "IRepo ?"]);
        });
    }

    #[test]
    fn a_walk_ends_eight_bases_above() {
        let chain: Vec<String> = (0..12).map(|step| of(&format!("Car{step}"), &format!(r#""extends":"Car{}""#, step + 1))).collect();
        asked([("cars.cs", classes(&chain))], |cx| {
            assert_eq!(cx.closed_ancestors("Car0", cx.file_of("cars.cs")).unwrap().len(), 9);
        });
    }

    #[test]
    fn the_class_of_a_method_is_bound_by_the_receiver() {
        asked(repositories(), |cx| {
            let file = cx.file_of("club.cs");
            let bound = |written, symbol| {
                let found = cx.type_arguments_at(written, file, file, cx.name(symbol)).unwrap();
                found.map(|args| args.into_iter().map(|arg| arg.map_or("-", |arg| cx.run.texts.get(arg))).collect::<Vec<_>>().join("; "))
            };
            assert_eq!(bound("ClubRepo", "Repo.save").as_deref(), Some("Club"));
            assert_eq!(bound("IRepo<Club>", "Repo.save").as_deref(), Some("Club"));
            assert_eq!(bound("IRepo<Club>", "Pair.save").as_deref(), Some("Club; -"));
            // One interface says a club and the other a player.
            assert_eq!(bound("Mixed", "Both.save"), None);
            assert_eq!(bound("IRepo<Club>", "Both.save").as_deref(), Some("Club; -"));
            // The receiver leaves its argument out; the class has no letters; a function has no class.
            assert_eq!(
                [bound("Repo", "Repo.save"), bound("ClubRepo", "ClubRepo.save"), bound("ClubRepo", "save"), bound("ClubRepo", ".save")],
                [None, None, None, None]
            );
            assert_eq!(bound("Pair<Club, Player>", "IStore.save"), None);
        });
    }

    #[test]
    fn the_other_parts_of_a_class_share_its_namespace() {
        let part = r#""partial":true"#;
        let files = [
            ("club.cs", fields(&[&package("League"), &classes(&[of("Club", part)])])),
            ("club.fans.cs", fields(&[&package("League"), &classes(&[of("Club", part), of("Club", ""), of("Player", part)])])),
            ("cup.cs", classes(&[of("Club", &fields(&[part, r#""namespace":"League""#])), of("Club", part)])),
            ("away.cs", fields(&[&package("Cup"), &classes(&[of("Club", part)])])),
        ];
        asked(files, |cx| {
            let parts = |path: &str, name: &str| {
                let class = cx.class_parts_named(cx.file_of(path)).of(cx.name(name)).next().unwrap();
                cx.other_parts(class, cx.file_of(path)).len()
            };
            assert_eq!([parts("club.cs", "Club"), parts("away.cs", "Club"), parts("club.fans.cs", "Player")], [2, 0, 0]);
        });
    }
}
