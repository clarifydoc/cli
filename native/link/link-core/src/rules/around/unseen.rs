//! What the file of a call cannot name, though the project declares it.

use crate::calls::{FitDef, TypePart};
use crate::{Cx, Fit, Res, TypeRef};
use link_api::Text;
use link_shared::family_name;
use model::{FileId, FunctionInfoVisibility, Language};

impl<'m> Cx<'_, 'm> {
    /// Whether a file of the language declares a class in a namespace.
    // port: src/core/symbol-linker.ts#hasClassNamespaces@c6b4d58bad2a
    pub(crate) fn has_class_namespaces(self, language: Language) -> Res<bool> {
        let languages = self.caches.rules.around.class_namespace_languages.get_or_init(|| {
            let run = self.run;
            let mut languages = Vec::new();
            for file in run.files() {
                let in_namespace = |class| run.class_namespace(class).and_then(Text::said).is_some();
                if !languages.contains(&file.language) && file.classes.of(run.model()).iter().any(in_namespace) {
                    languages.push(file.language);
                }
            }
            languages.into()
        });
        Ok(languages.contains(&language))
    }

    /// Whether the caller cannot name the class though its file declares it. A file with only a part of the class does not
    /// decide: what a part adds to a type of a library is in reach of a file that names the type, whichever module writes it.
    // port: src/core/symbol-linker.ts#typeUnseen@0aaea11be280
    pub(crate) fn type_unseen(self, file: FileId, class: TypeRef) -> Res<bool> {
        Ok(self.declaration_in(class.file, class.name)?.is_some() && self.module_unseen(file, class.file, class.name)?)
    }

    /// Whether the file may name a member that its declaration keeps to `module`: only from inside it. The member of another
    /// language is not kept.
    // port: src/core/symbol-linker.ts#seesRestricted@be95ddfb8e4c
    pub(crate) fn sees_restricted(self, file: FileId, target: FileId, module: Option<Text>) -> Res<bool> {
        let run = self.run;
        let Some(module) = module.and_then(Text::said) else { return Ok(true) };
        let language = run.language_of(file);
        if target == file || run.language_of(target) != language {
            return Ok(true);
        }
        let sees = run.ask(language).sees_restricted_member()?;
        Ok(sees.is_none_or(|sees| sees(target, run.texts.get(module), file, run.imports())))
    }

    /// Whether the compiler takes another overload of the method than the one that the part of the library's type in the file
    /// of `class` declares: one of a module that the caller's file does not import but another file of its module does, where
    /// the call leaves fewer of its parameters to a default.
    // port: src/core/symbol-linker.ts#nearerOverloadUnseen@1e306c1cd6e6
    pub(crate) fn nearer_overload_unseen(self, file: FileId, class: TypeRef, method: Text, fit: Option<&Fit>) -> Res<bool> {
        let Some(fit) = fit.filter(|fit| fit.positional.is_some()) else { return Ok(false) };
        if !self.run.states(self.run.language_of(file), |stated| stated.imports_reach_whole_module) {
            return Ok(false);
        }
        let parts = self.library_type_parts(family_name(self.run, file), class.name)?;
        if self.fewest_params_filled(parts.iter().filter(|part| part.file == class.file), file, method, fit)?.is_none() {
            return Ok(false);
        }
        for part in parts {
            if !self.part_visible(file, part.file)? {
                // `moduleImportedBeside`, for a part that then has to fill fewer.
                outside!(25633);
            }
        }
        Ok(false)
    }

    /// The fewest parameters of a method of the name that takes the call, whose labels bind: of two that it fits, the one with
    /// fewer leaves fewer to a default. None where no part has one. `file` is the caller's: it alone sees what is private.
    // port: src/core/symbol-linker.ts#fewestParamsFilled@ed46bdd10c1f
    fn fewest_params_filled<'p>(self, parts: impl Iterator<Item = &'p TypePart>, file: FileId, method: Text, fit: &Fit) -> Res<Option<usize>> {
        let model = self.run.model();
        let private = Some(Some(FunctionInfoVisibility::Private));
        let mut group: Vec<FitDef<'m>> = Vec::new();
        for part in parts {
            let own = part.methods.iter().map(|id| id.of(model)).filter(|own| own.name == method && (own.visibility != private || part.file == file));
            let fixed = own.filter(|own| own.variadic(model) != Some(true));
            group.extend(fixed.map(|own| FitDef { line: own.line, params: own.params.of(model).iter().collect(), variadic: false, min: None, max: None }));
        }
        let bound = Fit { count: None, labels: Some(fit.labels.clone().unwrap_or_default()), bound: true, ..fit.clone() };
        let fits = self.overloads_fitting(&group, &bound, &[])?;
        Ok(fits.into_iter().map(|place| group[place].params.len()).min())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{class, classes, fields, function, list, param, with_run, Given};
    use link_api::Hooks;

    #[test]
    fn a_language_has_class_namespaces_where_one_of_its_files_declares_a_class_in_one() {
        let asked = |more: &str| {
            let kit = classes(&[class("Kit", [1, 9], &[], more)]);
            with_run(Given { files: &[("a.go", ""), ("b.go", &kit)], ..Given::default() }, |cx| {
                [Language::Go, Language::Php].map(|language| cx.has_class_namespaces(language).unwrap())
            })
        };
        assert_eq!(asked(r#""namespace":"league""#), [true, false]);
        assert_eq!([asked(r#""namespace":"""#), asked("")], [[false; 2]; 2]);
    }

    #[test]
    fn a_file_with_only_a_part_of_the_class_hides_nothing() {
        let part = classes(&[class("Kit", [1, 9], &[], r#""extension":true"#)]);
        with_run(Given { files: &[("a.go", ""), ("b.go", &part)], ..Given::default() }, |cx| {
            let part = TypeRef { file: cx.file_of("b.go"), name: cx.name("Kit") };
            assert_eq!(cx.type_unseen(cx.file_of("a.go"), part), Ok(false));
        });
    }

    #[test]
    fn a_member_kept_to_a_module_is_seen_from_inside_it() {
        static HOOKS: Hooks = Hooks { sees_restricted_member: Some(|_, module, from, imports| imports.path(from).starts_with(module)), ..Hooks::NONE };
        let files = [("club/kit.go", ""), ("club/bus.go", ""), ("league/table.go", "")];
        let asked = |stated| {
            with_run(Given { hooks: &HOOKS, stated, files: &files, ..Given::default() }, |cx| {
                let kit = cx.file_of("club/kit.go");
                let from = |path, module: Option<&str>| cx.sees_restricted(cx.file_of(path), kit, module.map(|module| cx.name(module))).unwrap();
                let club = Some("club");
                [
                    from("club/bus.go", club),
                    from("league/table.go", club),
                    from("league/table.go", Some("")),
                    from("league/table.go", None),
                    from("club/kit.go", Some("league")),
                ]
            })
        };
        assert_eq!(asked(r#""has":{"seesRestrictedMember":true}"#), [true, false, true, true, true]);
        assert_eq!(asked(""), [true; 5]);
    }

    /// Whether another overload of `Kit.wash` can be nearer than the one that `kit.go` adds, for a call with one argument
    /// without a label.
    fn nearer(stated: &str, positional: Option<u32>, package: &str) -> Res<bool> {
        let unlabelled = |name: &str, more: &str| param(name, &fields(&[r#""argumentLabel":"_""#, more]));
        let wash = |line, params: &[String]| function("wash", [line, line], &list("params", params));
        let part = |methods: &[String]| classes(&[class("Kit", [1, 9], methods, r#""extension":true"#)]);
        let kit = part(&[wash(2, &[unlabelled("a", ""), unlabelled("b", r#""optional":true"#)])]);
        let other = format!(r#""packageName":"{package}",{}"#, part(&[wash(3, &[unlabelled("a", "")])]));
        let files = [("club.go", r#""packageName":"club""#), ("kit.go", kit.as_str()), ("laundry.go", other.as_str())];
        with_run(Given { stated, files: &files, ..Given::default() }, |cx| {
            let fit = Fit { count: None, labels: None, trailing: false, trailing_labels: None, positional, bound: true, exported: false };
            let class = TypeRef { file: cx.file_of("kit.go"), name: cx.name("Kit") };
            cx.nearer_overload_unseen(cx.file_of("club.go"), class, cx.name("wash"), Some(&fit))
        })
    }

    #[test]
    fn an_overload_is_nearer_only_in_a_module_that_the_file_does_not_import() {
        const WHOLE: &str = r#""importsReachWholeModule":true"#;
        assert_eq!([nearer("", Some(1), "club"), nearer(WHOLE, None, "club")], [Ok(false); 2]);
        // How many parameters the call fills is asked with its arguments known: round 2.
        assert_eq!(nearer(WHOLE, Some(1), "club"), Err(crate::Stop::Outside(("overload-fit", 99))));
    }
}
