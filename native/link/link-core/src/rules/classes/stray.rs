//! Of the files that declare a class of a name, those that production code can mean: a test has classes of its own under the
//! names of real ones.

use crate::languages::{imports_share_scope, package_scoped, types_span_files};
use crate::lookup::evidence::{evidence_full_name, package_at};
use crate::name_set::NameSet;
use crate::packages::enclosing_prefixes;
use crate::shape::begins_at;
use crate::visible::files::MOST_INCLUDES;
use crate::visible::project_of;
use crate::{Cx, FileSet, Res};
use js_regex::js_regex;
use link_api::Text;
use link_shared::{dir_of, is_test_file, is_test_support};
use model::{ClassInfo, FileId, Language, ManifestFacts};
use std::rc::Rc;

impl<'r, 'm> Cx<'r, 'm> {
    /// Of files in one folder that declare the class and are as near as each other, the one that is named after the class comes
    /// before the others: a second one is a copy that someone left there. Files of two folders keep their order.
    // port: src/core/symbol-linker.ts#copiesLast@f7d24d497184
    pub(super) fn copies_last(self, files: &mut [FileId], class: Text, as_near: impl Fn(FileId, FileId) -> Res<bool>) -> Res<()> {
        let folder = |file: FileId| dir_of(self.run.path(file));
        for i in 1..files.len() {
            let named = files[i];
            if !self.file_named_after(named, class)? {
                continue;
            }
            for at in 0..i {
                if folder(files[at]) != folder(named) || !as_near(files[at], named)? {
                    continue;
                }
                if !self.file_named_after(files[at], class)? {
                    files.swap(at, i);
                }
                break;
            }
        }
        Ok(())
    }

    /// Of the files that declare the class, those that a call at the line of `file` through the name `written` can mean. The
    /// declaration of a test stays only where something beside the name points at it, or where it is a part of a type that
    /// stays and imports its file. A caller that is a test or a double itself keeps them all.
    // port: src/core/symbol-linker.ts#withoutStrayTests@85a850049c0c
    pub(crate) fn without_stray_tests(self, file: FileId, line: u32, written: Text, class: Text, mut files: Vec<FileId>) -> Res<Vec<FileId>> {
        let language = self.run.language_of(file);
        if !files.iter().any(|one| self.package_test(*one)) || is_test_support(self.run.path(file), language, self.run) {
            return Ok(files);
        }
        let mut meant = Vec::new();
        for test in files.iter().copied().filter(|one| self.package_test(*one)) {
            if self.points_at_test(file, line, written, class, test)? {
                meant.push(test);
            }
        }
        let mut stray: Vec<FileId> = files.iter().copied().filter(|one| self.package_test(*one) && !meant.contains(one)).collect();
        if !meant.is_empty() && types_span_files(self.run, language) {
            let mut left = Vec::new();
            for part in stray {
                if !self.imports_one_of(part, &meant)? {
                    left.push(part);
                }
            }
            stray = left;
        }
        files.retain(|one| !stray.contains(one));
        Ok(files)
    }

    fn imports_one_of(self, file: FileId, others: &[FileId]) -> Res<bool> {
        for other in others {
            if self.imports_file(file, *other)? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Whether something beside the name says that a production file means the class that the test `test` declares: an import
    /// that leads to the test or names its package, the class's own name, the caller's package or build unit, the namespace
    /// that the candidate was found by, or a namespace of the project. A language whose packages keep their tests out of every
    /// import has no such case.
    // port: src/core/symbol-linker.ts#pointsAtTest@f2552765611d
    pub(crate) fn points_at_test(self, file: FileId, line: u32, written: Text, class: Text, test: FileId) -> Res<bool> {
        let (run, model, texts) = (self.run, self.run.model(), &self.run.texts);
        let analysis = run.analysis(file);
        let language = analysis.language;
        if package_scoped(run, language) {
            return Ok(false);
        }
        if self.imports_file(file, test)?
            || (imports_share_scope(run, language) && self.include_closure(file)?.contains(test))
            || self.loads_through_tests(file)?.contains(test)
            || (self.file_named_after(test, class)? && self.names_itself_test(test, class, language))
        {
            return Ok(true);
        }
        let Some(stated) = run.facts_for(language) else { return Ok(false) };
        if self.shares_unit_with_test(stated, file, line, test, class) {
            return Ok(true);
        }
        let (name, written) = (texts.get(class), texts.get(written));
        let separator = stated.class_names_by_evidence.map_or("", |rule| run.text(rule.of(model).separator));
        if !separator.is_empty() && evidence_full_name(run, analysis, separator, written, line).contains(separator) {
            return Ok(true);
        }
        if stated.imports_name_declarations.is_some() {
            let first = name.split_once('.').map(|(first, _)| texts.keep(first));
            return Ok(first.is_some_and(|first| self.production_namespaces(language).contains(first)));
        }
        let Some(lexical) = run.ask(language).lexical_constants() else { return Ok(false) };
        let (Some(nesting), Some(path_of)) = (lexical.nesting()?, lexical.path_of()?) else { return Ok(false) };
        let open = nesting(analysis.classes.of(model), line, run);
        let classes = run.analysis(test).classes.of(model);
        let first = |path: &str| path.split("::").next().unwrap_or_default().to_string();
        let opened = |declared: &ClassInfo| {
            let path = path_of(declared, classes, run);
            let within = |scope: &String| path.strip_prefix(&**scope).and_then(|rest| rest.strip_prefix("::")) == Some(written);
            open.iter().any(within) || (written.contains("::") && open.iter().any(|scope| first(scope) == first(&path)))
        };
        Ok(classes.iter().any(|declared| run.class_name(declared) == class && opened(declared)))
    }

    /// Whether a production file compiles with the class of a test as far as packages and the build say: it imports the
    /// package of the class; it is in that package and not in the main source set, which builds without the tests; it is in or
    /// below that namespace of one sub-project; or its language shares every type of a sub-project with no import to say so.
    // port: src/core/symbol-linker.ts#sharesUnitWithTest@c8f2fadaeda8
    fn shares_unit_with_test(self, stated: &ManifestFacts, file: FileId, line: u32, test: FileId, class: Text) -> bool {
        let (run, model) = (self.run, self.run.model());
        let holder = run.analysis(test);
        let own = package_at(run, run.analysis(file), (line != 0).then_some(line));
        let declared = holder.classes.of(model).iter().find(|declared| run.class_name(declared) == class);
        let package = package_at(run, holder, declared.map(|declared| declared.line));
        if !package.is_empty() {
            let relative = stated.imports_relative_to_package == Some(true);
            let prefixes: Vec<String> = enclosing_prefixes(if relative { own } else { "" }).collect();
            let names = |source: &str| prefixes.iter().any(|prefix| package.strip_prefix(&**prefix) == Some(source));
            let whole = |source| [".*", "._"].iter().find_map(|star| str::strip_suffix(source, star)).unwrap_or(source);
            if run.imports_of(file).iter().any(|import| names(whole(run.text(import.source))))
                || self.project_imports_of(file).iter().any(|import| run.texts.get(*import) == package)
            {
                return true;
            }
        }
        if (stated.imports_declared_packages == Some(true) || stated.imports_name_packages == Some(true)) && own == package {
            let path = run.path(file);
            let main = stated.main_source_roots.unwrap_or_default().ids().any(|root| run.pattern(root).test(path));
            return !main || dir_of(run.path(test)) == dir_of(path);
        }
        project_of(run, test) == project_of(run, file)
            && (stated.types_share_project == Some(true)
                || (stated.nested_package_lookup == Some(true) && (package.is_empty() || begins_at(own, package, "."))))
    }

    /// Whether the name of the class says test, in the file that is named after it: the file is a test by its name alone, or the
    /// name of the class has the word of the folder that makes the file one.
    // port: src/core/symbol-linker.ts#namesItselfTest@405d8b923b8c
    fn names_itself_test(self, file: FileId, class: Text, language: Language) -> bool {
        let (run, path) = (self.run, self.run.path(file));
        let (folders, name) = path.rsplit_once('/').unwrap_or(("", path));
        if is_test_file(name, language, run) {
            return true;
        }
        let words = js_regex!(r"\p{Lu}?[\p{Ll}\p{N}]+|\p{Lu}+(?!\p{Ll})", "gu").match_all(run.texts.get(class));
        let words: Vec<String> = words.map(|word| word.as_str().to_lowercase()).collect();
        folders.split('/').any(|folder| {
            let word = folder.to_lowercase();
            words.iter().any(|known| known == word.strip_suffix('s').unwrap_or(&word)) && is_test_file(&format!("{folder}/{name}"), language, run)
        })
    }

    /// The files that a file loads by way of a test that it imports, whose imports count too, and theirs.
    // port: src/core/symbol-linker.ts#loadsThroughTests@13212d1543e6
    fn loads_through_tests(self, file: FileId) -> Res<&'r FileSet> {
        self.caches.rules.classes.loads_through_tests.of_or_try(file, || {
            let mut files = FileSet::default();
            let imported = self.imported_files_of(file)?.rows().iter().filter(|(test, ())| self.package_test(*test));
            imported.for_each(|(test, ())| files.set(*test, ()));
            let mut at = 0;
            while at < files.len() && files.len() < MOST_INCLUDES {
                let (next, ()) = files.rows()[at];
                self.imported_files_of(next)?.rows().iter().for_each(|(loaded, ())| files.set(*loaded, ()));
                at += 1;
            }
            Ok(files)
        })
    }

    /// The first names of the dotted class names that the production files of the language declare.
    // port: src/core/symbol-linker.ts#productionNamespaces@bc028bca7f7c
    fn production_namespaces(self, language: Language) -> Rc<NameSet> {
        let run = self.run;
        self.caches.rules.classes.production_namespaces.get_or(language, || {
            let files = run.files().iter().filter(|file| file.language == language && !self.package_test(file.file_path));
            let names = files.flat_map(|file| file.classes.of(run.model())).filter_map(|class| run.texts.get(run.class_name(class)).split_once('.'));
            Rc::new(names.map(|(first, _)| run.texts.keep(first)).collect())
        })
    }
}
