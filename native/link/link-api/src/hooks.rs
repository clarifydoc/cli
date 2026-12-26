use crate::run::NotAnsweredCounts;
use crate::{ImportCx, Run};
use model::{CallInfoIndexOrigin, ClassInfo, FileId, ImportInfo, Language, Model, PackageEcosystem, Str};
use std::borrow::Cow;

/// What a language has under the name of a hook.
#[derive(Clone, Copy, Debug)]
pub enum Hook<F> {
    /// The language has no such rule: its TypeScript plugin has no function of the name. The linker branches on that.
    Absent,
    /// The TypeScript plugin has the function and it is not ported. What it would say is not known, so whoever needs the
    /// answer has none either. It is never read as `Absent`.
    NotPorted,
    There(F),
}

impl<F> Hook<F> {
    /// Whether the language has the rule, ported or not: what `has` of the plugin table says of the name.
    pub fn exists(&self) -> bool {
        !matches!(self, Hook::Absent)
    }

    fn state(&self) -> &'static str {
        match self {
            Hook::Absent => "absent",
            Hook::NotPorted => "not ported",
            Hook::There(_) => "there",
        }
    }
}

/// The form of a hook that nobody has written down yet. It has no value, so such a hook is `Absent` or `NotPorted` and
/// never `There`. Who ports the first function of the name replaces it with a type of its own.
#[derive(Clone, Copy, Debug)]
pub enum Unwritten {}

/// The answer to a question about a hook that is not ported. It ends the work that needed the answer (`?`), up to where
/// the linker leaves the call unanswered.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NotAnswered {
    /// The path of the hook in the record: `resolve_import`, `calls.overload_type_key`.
    pub hook: &'static str,
    pub language: Language,
}

/// A record of one language's hooks as a function of the run asks it: each hook is a method that gives the function, or
/// nothing where the language has no such rule, or [`NotAnswered`], which the run has then counted.
pub struct Asked<'r, G: 'static> {
    pub(crate) language: Language,
    pub(crate) group: &'static G,
    pub(crate) counts: &'r NotAnsweredCounts,
}

impl<'r, G> Asked<'r, G> {
    fn answer<F: Copy>(&self, hook: &'static str, held: Hook<F>) -> Result<Option<F>, NotAnswered> {
        match held {
            Hook::Absent => Ok(None),
            Hook::There(function) => Ok(Some(function)),
            Hook::NotPorted => Err(self.counts.add(NotAnswered { hook, language: self.language })),
        }
    }

    fn within<H>(&self, group: &'static H) -> Asked<'r, H> {
        Asked { language: self.language, group, counts: self.counts }
    }
}

/// A record of hooks. From one list of names: the record, `NONE` (a language without any of them), the state of each by
/// name for the test that compares the languages with their TypeScript plugins, and the methods of [`Asked`]. A group is
/// an object of the plugin with hooks inside: a language has the object or not, and each hook in it has its own state.
macro_rules! hooks {
    ($(#[$doc:meta])* $name:ident at $path:literal {
        $($(#[$hook_doc:meta])* $hook:ident: $form:ty,)*
    } $(groups { $($group:ident: $record:ident,)* })? $(rows { $($(#[$row_doc:meta])* $row:ident: $item:ty,)* })?) => {
        $(#[$doc])*
        #[derive(Clone, Copy)]
        pub struct $name {
            $($(#[$hook_doc])* pub $hook: Hook<$form>,)*
            $($(pub $group: Option<&'static $record>,)*)?
            $($($(#[$row_doc])* pub $row: &'static [$item],)*)?
        }

        impl $name {
            pub const NONE: $name = $name { $($hook: Hook::Absent,)* $($($group: None,)*)? $($($row: &[],)*)? };

            /// Every hook of the record and of its groups with its state, and every group with whether it is there.
            pub fn states(&self) -> Vec<(&'static str, &'static str)> {
                let states = vec![$((concat!($path, stringify!($hook)), self.$hook.state()),)*];
                $($(
                    let group = (concat!($path, stringify!($group)), if self.$group.is_some() { "there" } else { "absent" });
                    let states = [states, vec![group], self.$group.unwrap_or(&$record::NONE).states()].concat();
                )*)?
                states
            }
        }

        impl<'r> Asked<'r, $name> {
            $(pub fn $hook(&self) -> Result<Option<$form>, NotAnswered> {
                self.answer(concat!($path, stringify!($hook)), self.group.$hook)
            })*
            $($(pub fn $group(&self) -> Option<Asked<'r, $record>> {
                self.group.$group.map(|group| self.within(group))
            })*)?
        }
    };
}

/// The importing file, the source of its import and the one name asked for; the file the import names.
pub type ResolveImport = fn(FileId, &str, Option<&str>, ImportCx) -> Option<FileId>;
/// The importing file and the source of its import, and whether a path is a file an import may name; whether the import
/// is of the language's standard library.
pub type StandardImport = fn(FileId, &str, &dyn Fn(&str) -> bool) -> bool;
/// The importing file and the source of its import.
pub type ImportedFileOf = fn(FileId, &str, ImportCx) -> ImportedFile;
/// The source of an import that names a member of a type another language declares.
pub type ForeignImportTarget = for<'s> fn(&'s str) -> Option<ForeignImport<'s>>;
/// A file and its imports; the modules it declares below itself, each name once.
pub type ChildModules = fn(FileId, &[ImportInfo], &Run) -> Vec<(Str, FileId)>;
/// The importing file, the source of its import, a name and the file the source names; what the file calls the name.
pub type ImportedItemName = fn(FileId, &str, &str, FileId, ImportCx) -> Option<String>;
/// The importing file and the source of its import; the directory that holds everything the import can name.
pub type ImportConfinement = fn(FileId, &str, ImportCx) -> Option<String>;
/// A receiver as written; the type its name states (`match_report`: `MatchReport`).
pub type TypeNamedByReceiver = fn(&str) -> Option<String>;
/// A file, what an index of it is read from, and the keys of the record it indexes; the keys its users pick by their
/// place in the list, each with the places that pick it. Nothing where every key stays possible.
pub type RecordChoice = fn(FileId, &CallInfoIndexOrigin, &[&str], &Run) -> Option<Vec<(usize, Vec<Site>)>>;
/// A class and all classes of its file; the path it is declared at.
pub type LexicalPath = fn(&ClassInfo, &[ClassInfo], &Model) -> String;
/// The classes of a file and a line of it; the paths open there, innermost first.
pub type LexicalNesting = fn(&[ClassInfo], u32, &Model) -> Vec<String>;
/// A declared type; the spelling in which overloads compare it.
pub type OverloadTypeKey = fn(&str) -> Cow<'_, str>;
/// The head of a chain of members (`super(Club, self)`); the class whose bases answer it.
pub type SuperStartClass = fn(&str) -> Option<&str>;
/// A question about a type as written, or about the key of one.
pub type TypeTest = fn(&str) -> bool;

/// What a language says an import names, from the text of the import and the packages alone. Only `Unknown` leaves the
/// import to the general rules; the other three settle it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ImportedFile {
    Unknown,
    /// Nothing of this repository.
    Outside,
    /// A path in this repository where no analyzed file lies (a file a build writes).
    NotAnalyzed,
    At(FileId),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ForeignImport<'s> {
    pub language: Language,
    pub type_name: &'s str,
    pub member: &'s str,
}

/// A line of a file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Site {
    pub file: FileId,
    pub line: u32,
}

hooks! {
    /// How a language looks a constant up by the class bodies around it.
    Lexical at "lexical_constants." {
        path_of: LexicalPath,
        nesting: LexicalNesting,
    }
}

hooks! {
    /// How a type satisfies an interface that no class names.
    StructuralMatch at "structural_match." {
        type_key: Unwritten,
        type_names: Unwritten,
        package_private: Unwritten,
    }
}

hooks! {
    /// What a member of a library type that holds a value gives out.
    ValueOut at "value_out." {
        takes: Unwritten,
        at: Unwritten,
    }
}

hooks! {
    /// The parameter lists after a callee's own.
    ResultApplication at "calls.result_application." {
        never: Unwritten,
        takes: Unwritten,
    }
}

hooks! {
    /// `LanguagePluginMeta.calls`. A language that has only data there has the record too, with nothing in it.
    CallHooks at "calls." {
        // the overload a call means
        overload_type_key: OverloadTypeKey,
        refuses_argument: Unwritten,
        handed_arguments: Unwritten,
        value_form: Unwritten,
        value_supertypes: Unwritten,
        library_ancestors: Unwritten,
        is_function_type: Unwritten,
        empty_closure_picks: Unwritten,
        result_type_hint: Unwritten,
        braced_list_type: Unwritten,
        forwarded_parameter: Unwritten,
        misfit_checked_param: TypeTest,
        parameter_binding: Unwritten,
        placeholder_type: TypeTest,
        pointee_const: Unwritten,
        template_argument_kind: Unwritten,
        known_foreign_type: TypeTest,
        // what a value or a member of a library is
        aliased_value: Unwritten,
        library_member_result: Unwritten,
        library_static_result: Unwritten,
        super_start_class: SuperStartClass,
    } groups {
        result_application: ResultApplication,
    }
}

hooks! {
    /// The functions of a language that the linker calls. Its data is in the plugin table.
    Hooks at "" {
        // what an import names
        resolve_import: ResolveImport,
        resolve_import_by_files: Unwritten,
        standard_import: StandardImport,
        imported_file: ImportedFileOf,
        foreign_import_target: ForeignImportTarget,
        child_modules: ChildModules,
        import_binding_names: Unwritten,
        imported_item_name: ImportedItemName,
        import_confinement: ImportConfinement,
        package_directory: Unwritten,
        autoloaded_files: Unwritten,
        // names, members and types
        sees_restricted_member: Unwritten,
        directory_member_name: Unwritten,
        type_named_by_receiver: TypeNamedByReceiver,
        bean_property_reads: Unwritten,
        collection_element_of: Unwritten,
        tuple_elements_of: Unwritten,
        function_type_parameters: Unwritten,
        parameter_injector: Unwritten,
        library_property_type: Unwritten,
        library_supertypes: Unwritten,
        record_choice: RecordChoice,
        // routes and services
        grpc_service_of: Unwritten,
        keep_uncalled_routes: Unwritten,
    } groups {
        lexical_constants: Lexical,
        structural_match: StructuralMatch,
        value_out: ValueOut,
        calls: CallHooks,
    } rows {
        packages: PackageRules,
        /// By reference: two languages can share one resolver, and the linker then runs it once.
        resolvers: &'static Resolver,
    }
}

/// How the names of one package registry compare, where a language has a function for it. The linker asks by the registry
/// and not by a language: in all languages together it has at most one row.
#[derive(Clone, Copy)]
pub struct PackageRules {
    pub ecosystem: PackageEcosystem,
    pub import_key: Hook<Unwritten>,
    pub package_key: Hook<Unwritten>,
}

/// A rule that links a message to its handler (`DispatchResolver`).
pub struct Resolver {
    /// Not a name for it alone: two resolvers of two languages can have the same one.
    pub id: &'static str,
    /// The languages of the files it sees.
    pub languages: &'static [Language],
    /// Where its links come in the output: the resolvers run by this number, equal ones in the order of the languages.
    pub priority: i32,
    pub resolve: Hook<Unwritten>,
}

impl Resolver {
    pub const fn not_ported(id: &'static str, languages: &'static [Language], priority: i32) -> Self {
        Resolver { id, languages, priority, resolve: Hook::NotPorted }
    }
}

/// A row of the list of languages.
#[derive(Clone, Copy)]
pub struct Plugin {
    pub language: Language,
    pub hooks: &'static Hooks,
}
