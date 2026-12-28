use crate::run::NotAnsweredCounts;
use crate::{ImportCx, Package, Run, Text};
use model::{CallFacts, CallFactsHas, ClassInfo, FileId, FunctionInfo, FunctionInfoTemplateParameterKinds, ImportInfo, Language};
use model::{LoadedFacts, LoadedFactsHasLoaded, ManifestFacts, ManifestFactsHas, Model, PackageEcosystem, ValueBinding};
use std::borrow::Cow;

/// The form of a function that nobody has written down yet. It has no value, so nobody has one here. Who ports the first
/// one replaces it with a type of its own.
#[derive(Clone, Copy, Debug)]
pub enum Unwritten {}

/// The answer to a question about a hook that a language has and that is not ported: what it would say is not known, which
/// is never the same as a language without the rule. It ends the work that needed the answer (`?`), up to where the linker
/// leaves the call unanswered.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NotAnswered {
    /// The path of the hook in the record: `resolve_import`, `calls.overload_type_key`.
    pub hook: &'static str,
    pub language: Language,
}

/// Where the plugin table says that a language has a hook, or a group of hooks. A function that is here and that no flag
/// states is not called: the table is what the plugins of this run have.
#[derive(Clone, Copy)]
pub(crate) enum Flag {
    Stated(ManifestFactsHas),
    Loaded(LoadedFactsHasLoaded),
    OfCalls(CallFactsHas),
    /// The record of the group.
    ValueOut,
    StructuralMatch,
    NamesTypes,
    Calls,
    ResultApplication,
    /// A group that is there has the hook.
    WithGroup,
    /// A group that is there may lack the hook, and the table does not say so. Without a function here nobody can tell
    /// that from one that is not ported.
    Untold,
}

/// What the plugin table holds of one language.
#[derive(Clone, Copy)]
pub(crate) struct Facts<'r> {
    pub language: Language,
    pub model: &'r Model,
    pub stated: Option<&'r ManifestFacts>,
    pub loaded: Option<&'r LoadedFacts>,
}

impl<'r> Facts<'r> {
    /// What only the loaded plugin states. The table has it for the languages of the analyzed files alone. To ask it of
    /// another one is a mistake of who asks, as in TypeScript: nothing would read as a plugin that states none of it.
    pub fn loaded(&self) -> Option<&'r LoadedFacts> {
        assert!(self.loaded.is_some() || self.stated.is_none(), "no file is in {:?}, so the table has nothing of its loaded plugin", self.language);
        self.loaded
    }

    fn calls(&self) -> Option<&'r CallFacts> {
        self.loaded()?.calls.map(|calls| calls.of(self.model))
    }

    fn has(&self, flag: Flag) -> bool {
        let model = self.model;
        match flag {
            Flag::Stated(hook) => self.stated.is_some_and(|facts| facts.has.get(model, hook).is_some()),
            Flag::Loaded(hook) => self.loaded().is_some_and(|facts| facts.has_loaded.get(model, hook).is_some()),
            Flag::OfCalls(hook) => self.calls().is_some_and(|calls| calls.has.get(model, hook).is_some()),
            Flag::ValueOut => self.stated.is_some_and(|facts| facts.value_out.is_some()),
            Flag::StructuralMatch => self.stated.is_some_and(|facts| facts.structural_match.is_some()),
            Flag::NamesTypes => self.stated.and_then(|facts| facts.structural_match).is_some_and(|held| held.of(model).names_types.is_some()),
            Flag::Calls => self.calls().is_some(),
            Flag::ResultApplication => self.calls().is_some_and(|calls| calls.result_application.is_some()),
            Flag::WithGroup | Flag::Untold => true,
        }
    }
}

/// A record of one language's hooks as a function of the run asks it: each hook is a method that gives the function, or
/// nothing where the language has no such rule, or [`NotAnswered`], which the run has then counted.
pub struct Asked<'r, G: 'static> {
    pub(crate) facts: Facts<'r>,
    pub(crate) group: &'static G,
    pub(crate) counts: &'r NotAnsweredCounts,
}

impl<'r, G> Asked<'r, G> {
    fn answer<F: Copy>(&self, hook: &'static str, flag: Flag, held: Option<F>) -> Result<Option<F>, NotAnswered> {
        match held {
            _ if !self.facts.has(flag) => Ok(None),
            Some(function) => Ok(Some(function)),
            None => Err(self.counts.add(NotAnswered { hook, language: self.facts.language })),
        }
    }

    fn within<H>(&self, flag: Flag, group: &'static H) -> Option<Asked<'r, H>> {
        self.facts.has(flag).then_some(Asked { facts: self.facts, group, counts: self.counts })
    }
}

/// A record of hooks. From one list of names, each with the flag of the plugin table that says whether a language has it:
/// the record, `NONE` (nothing is ported), the names of the ported ones, and the methods of [`Asked`]. A group is an object
/// of the plugin with hooks inside.
macro_rules! hooks {
    ($(#[$doc:meta])* $name:ident at $path:literal {
        $($(#[$hook_doc:meta])* $hook:ident: $form:ty = $flag:expr,)*
    } $(groups { $($group:ident: $record:ident = $of_group:expr,)* })? $(rows { $($(#[$row_doc:meta])* $row:ident: $item:ty,)* })?) => {
        $(#[$doc])*
        #[derive(Clone, Copy)]
        pub struct $name {
            $($(#[$hook_doc])* pub $hook: Option<$form>,)*
            $($(pub $group: &'static $record,)*)?
            $($($(#[$row_doc])* pub $row: &'static [$item],)*)?
        }

        impl $name {
            pub const NONE: $name = $name { $($hook: None,)* $($($group: &$record::NONE,)*)? $($($row: &[],)*)? };

            /// The path of every hook of the record and of its groups that has a function here.
            pub fn ported(&self) -> Vec<&'static str> {
                let own = [$((concat!($path, stringify!($hook)), self.$hook.is_some()),)*];
                let ported = own.into_iter().filter(|(_, there)| *there).map(|(path, _)| path);
                ported$($(.chain(self.$group.ported()))*)?.collect()
            }
        }

        impl<'r> Asked<'r, $name> {
            $(pub fn $hook(&self) -> Result<Option<$form>, NotAnswered> {
                self.answer(concat!($path, stringify!($hook)), $flag, self.group.$hook)
            })*
            $($(pub fn $group(&self) -> Option<Asked<'r, $record>> {
                self.within($of_group, self.group.$group)
            })*)?

            /// The path of every hook and every group that the language has, whether the function is here or not.
            pub fn paths(&self) -> Vec<&'static str> {
                let own = [$((concat!($path, stringify!($hook)), $flag),)* $($((concat!($path, stringify!($group)), $of_group),)*)?];
                let paths = own.into_iter().filter(|(_, flag)| self.facts.has(*flag)).map(|(path, _)| path);
                paths$($(.chain(self.$group().into_iter().flat_map(|group| group.paths())))*)?.collect()
            }
        }
    };
}

/// The importing file, the source of its import and the one name asked for; the file the import names.
pub type ResolveImport = fn(FileId, &str, Option<&str>, ImportCx) -> Option<FileId>;
/// The same from the paths of the files alone. Only `Unknown` leaves the import to the general rules.
pub type ResolveImportByFiles = fn(FileId, &str, Option<&str>, ImportCx) -> ImportedFile;
/// The path of the importing file and the source of its import, and whether a path is a file an import may name; whether
/// the import is of the language's standard library.
pub type StandardImport = fn(&str, &str, &dyn Fn(&str) -> bool) -> bool;
/// The importing file and the source of its import.
pub type ImportedFileOf = fn(FileId, &str, ImportCx) -> ImportedFile;
/// The source of an import that names a member of a type another language declares.
pub type ForeignImportTarget = for<'s> fn(&'s str) -> Option<ForeignImport<'s>>;
/// A file and its imports; the modules it declares below itself, each name once.
pub type ChildModules = fn(FileId, &[ImportInfo], &Run) -> Vec<(Text, FileId)>;
/// The importing file, the source of its import, a name and the file the source names; what the file calls the name.
pub type ImportedItemName = fn(FileId, &str, &str, FileId, ImportCx) -> Option<String>;
/// The importing file and the source of its import; the directory that holds everything the import can name.
pub type ImportConfinement = fn(FileId, &str, ImportCx) -> Option<String>;
/// A file, and the analyzed files whose path is a given one or ends with a slash and it; the files that the constants it
/// names are loaded from.
pub type AutoloadedFiles = fn(FileId, &dyn Fn(&str) -> Vec<FileId>, &Run) -> Vec<FileId>;
/// A receiver as written; the type its name states (`match_report`: `MatchReport`).
pub type TypeNamedByReceiver = fn(&str) -> Option<String>;
/// The file that an import of another file names, by its source.
pub type ResolveTarget<'r> = &'r dyn Fn(&str, FileId) -> Result<Option<FileId>, NotAnswered>;
/// The keys that are picked, by their place in the list that was asked for, each with the places that pick it.
pub type Picked = Vec<(usize, Vec<Site>)>;
/// A file, the property of its component that it indexes a record by, and the keys of the record; those that its users
/// pick. Nothing where every key stays possible.
pub type RecordChoice = fn(FileId, &str, &[&str], ResolveTarget, &Run) -> Result<Option<Picked>, NotAnswered>;
/// A class and all classes of its file; the path it is declared at.
pub type LexicalPath = fn(&ClassInfo, &[ClassInfo], &Run) -> String;
/// The classes of a file and a line of it; the paths open there, innermost first.
pub type LexicalNesting = fn(&[ClassInfo], u32, &Run) -> Vec<String>;
/// A declared type; the spelling in which overloads compare it.
pub type OverloadTypeKey = fn(&str) -> Cow<'_, str>;
/// The kind of an argument, the type of a parameter as written and what is known of the names in both; whether the parameter
/// refuses it. Nothing where the language leaves it to the general rules.
pub type RefusesArgument = fn(&str, &str, &NamesInSight) -> Option<bool>;
/// A type as written; what the operators of that type of a library hand to the function that they are given
/// (`Map<String, Club>`: `String` and `Club`). Nothing for any other type.
pub type HandedArguments = for<'t> fn(&'t str) -> Option<Vec<Cow<'t, str>>>;
/// The types that two overloads write for the closures of a call, in order: one overload writes functions of no parameters, the
/// other fills them only by a type parameter that stands for nothing. Whether the first one is called whatever the closures do.
pub type EmptyClosurePicks = fn(&[&str], &[&str]) -> bool;
/// The kind of an argument that is a chain of calls (`.cup.getTime(12)`); the type that its last name tells (`Time`).
pub type ResultTypeHint = fn(&str) -> Option<&str>;
/// The type of a parameter as written; the template parameter that it forwards (`T&&`: `T`).
pub type ForwardedParameter = fn(&str) -> Option<&str>;
/// The type of a parameter as written; what it takes by reference. Nothing for one that is taken by value.
pub type ParameterBindingOf = for<'t> fn(&'t str) -> Option<ParameterBinding<'t>>;
/// The type of a parameter as written; whether what the pointer reaches is only read. Nothing where it is no pointer.
pub type PointeeConst = fn(&str) -> Option<bool>;
/// A template argument as a call writes it; what it is. Nothing where the text does not tell (`Kit` may be a constant).
pub type TemplateArgumentKind = fn(&str) -> Option<FunctionInfoTemplateParameterKinds>;
/// The type that an alias stands for, as written; what a value of it holds. Nothing where the text does not say.
pub type AliasedValueOf = fn(&str) -> Option<AliasedValue>;
/// A type of a library as declared, the name of a member and what the lambda returns that the member is handed, where that is
/// known; the type of the result. The type is `""` where the receiver has none that is known. Nothing where the result is not
/// known.
pub type LibraryMemberResult = for<'t> fn(&'t str, &str, Option<&'t str>) -> Option<Cow<'t, str>>;
/// A class of a library and the name of a static method; the type of the result.
pub type LibraryStaticResult = for<'t> fn(&'t str, &str) -> Option<&'t str>;
/// The declared type of a result, and whether the project gives a name a type of its own; whether no value of the type takes a
/// list of arguments.
pub type NeverApplied = fn(&str, &dyn Fn(&str) -> bool) -> bool;
/// The declared type of a result; the types of the one list of arguments that a value of it takes. Nothing where it is not
/// known.
pub type ResultTakes = fn(&str) -> Option<&'static [&'static str]>;
/// A function that nothing in the analysis calls and its file; whether something outside of it may still call it, so that the
/// routes declared there are kept.
pub type KeepUncalledRoutes = fn(&FunctionInfo, FileId, &Run) -> bool;
/// A type as written; whether it is a value or the box of one. Nothing for any other type.
pub type ValueFormOf = fn(&str) -> Option<ValueForm>;
/// The key of a value, or `[]` for any array; the types of the library that one may be passed as. Nothing where the language
/// does not say.
pub type ValueSupertypes = fn(&str) -> Option<&'static [&'static str]>;
/// The head of a chain of members (`super(Club, self)`); the class whose bases answer it.
pub type SuperStartClass = fn(&str) -> Option<&str>;
/// A question about a type as written, or about the key of one.
pub type TypeTest = fn(&str) -> bool;
/// A question about the name of a member.
pub type NameTest = fn(&str) -> bool;
/// The decorators of a function, its file, and that of a caller: whether a parameter of the function's name is given what it
/// returns.
pub type ParameterInjector = fn(&[&str], &str, &str) -> bool;
/// A type as written and what is done with a value of it; the type that comes out (`List<Club>`: `Club`).
pub type CollectionElementOf = for<'t> fn(&'t str, Option<ElementUse>) -> Option<Cow<'t, str>>;
/// The types that a value of a type has at its places.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TupleElements<'t> {
    /// Each place has its own.
    InOrder(Vec<Cow<'t, str>>),
    /// Every place has the same (`list[Club]`).
    Each(&'t str),
}
/// A type as written; what its value is taken apart into (`tuple[Club, Kit]`: `Club`, `Kit`).
pub type TupleElementsOf = for<'t> fn(&'t str) -> Option<TupleElements<'t>>;
/// A type as written; the types of the parameters, where it is one of a function (`impl Fn(&Club, u32) -> bool`: `&Club` and
/// `u32`).
pub type FunctionTypeParameters = for<'t> fn(&'t str) -> Option<Vec<&'t str>>;
/// The name of a property; the methods that a read of it runs, in the order in which they are looked for.
pub type PropertyGetters = fn(&str) -> Vec<String>;
/// The path of the importing file, the source of its import, packages of the language's registries, and whether a directory
/// holds analyzed files; the directory of the package. The first one of the list wins between two that fit alike.
pub type PackageDirectory = fn(&str, &str, &[Package], &dyn Fn(&str) -> bool) -> ImportedDirectory;
/// The names that an import may bind, as its path spells them, and the package clauses of the files in the directory that
/// it names, each once; the names that it binds. Nothing where they stay as they are.
pub type ImportBindingNames = for<'s> fn(&[&'s str], &[&'s str]) -> Option<Vec<Cow<'s, str>>>;
/// The file that declares a member, the scope that it is restricted to (`""`: the file's own module) and a file that names
/// it; whether that file sees it. Yes wherever the files do not settle it.
pub type SeesRestrictedMember = fn(FileId, &str, FileId, ImportCx) -> bool;
/// The type of a parameter or a result, and which of the two; the key by which signatures compare it. Nothing where it
/// cannot be compared.
pub type TypeKey = for<'t> fn(Option<&'t str>, TypePlace) -> Option<Cow<'t, str>>;
/// A type as written; the types it names, in the order in which it names them.
pub type TypeNames = fn(&str) -> Vec<NamedType>;
/// The name of a class of a library; the classes above it, the nearest first. Nothing for a class that the language does not
/// know, which is not one that is known to have none.
pub type LibrarySupertypes = fn(&str) -> Option<Vec<&'static str>>;
/// The name of a class of a library and that of a property; the type of the property.
pub type LibraryPropertyType = fn(&str, &str) -> Option<&'static str>;
/// A class; the service of a contract that a supertype of it, or its registration, says it serves.
pub type GrpcServiceOf = for<'r> fn(&'r ClassInfo, &'r Run) -> Option<&'r str>;
/// The source of an import; the name of the package it names, as packages compare. Nothing where it names none.
pub type ImportKey = for<'s> fn(&'s str) -> Option<Cow<'s, str>>;

/// What is known of the names that a parameter and an argument write. What an answer needs is worked out before the hook is
/// asked, or kept by who asks where it fails.
#[derive(Clone, Copy)]
pub struct NamesInSight<'n> {
    /// Whether the name is a type parameter in sight, or an alias, so that it can stand for any type (`openNames`).
    pub open: &'n dyn Fn(&str) -> bool,
    /// Whether the project declares a type of the name (`declared`).
    pub declared: &'n dyn Fn(&str) -> bool,
}

impl NamesInSight<'_> {
    /// Nothing is known of any name.
    pub const NONE: NamesInSight<'static> = NamesInSight { open: &|_| false, declared: &|_| false };
}

/// How a parameter takes an argument by reference.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParameterBinding<'t> {
    pub binding: ValueBinding,
    /// The type under the reference.
    pub referent: Cow<'t, str>,
}

/// What a value of an alias holds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AliasedValue {
    pub held: AliasHolds,
    /// What is held is only read; of a pointer, what it reaches.
    pub readonly: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AliasHolds {
    Value,
    Reference,
    Pointer,
}

/// The two forms of a number, a character or a truth value, in a language that tells them apart.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ValueForm {
    Primitive,
    Boxed,
}

/// What is done with a value whose type holds others.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ElementUse {
    Iterated,
    Dereferenced,
    Received,
}

/// Where a signature writes a type.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum TypePlace {
    Parameter,
    Result,
}

/// A name in a type as written (`cup.Match`: `Match` of `cup`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NamedType {
    pub name: String,
    pub qualifier: Option<String>,
}

/// Where the packages of the repository say that a package lies.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ImportedDirectory {
    /// The packages cannot say.
    Unknown,
    /// No package of this repository.
    Outside,
    /// From the root of the analysis, which is `""`.
    At(String),
}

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
        path_of: LexicalPath = Flag::WithGroup,
        nesting: LexicalNesting = Flag::WithGroup,
    }
}

hooks! {
    /// How a type satisfies an interface that no class names.
    StructuralMatch at "structural_match." {
        type_key: TypeKey = Flag::WithGroup,
        type_names: TypeNames = Flag::NamesTypes,
        package_private: NameTest = Flag::WithGroup,
    }
}

/// A step of a chain, as the rule for what it takes out reads it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ValueHop<'s> {
    pub name: &'s str,
    pub call: bool,
    pub index: bool,
}

/// What a step may take a value out of: a wrapper of one value, a collection of them, or either.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ValueTaken {
    pub wrapper: bool,
    pub element: bool,
}

/// What a step takes out by its name alone, before any declared type is read. `None` where it takes nothing out.
pub type ValueTakes = fn(ValueHop) -> Option<ValueTaken>;

/// What a step takes out of a declared type.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ValueHeld<'t> {
    /// The type that comes out, as it is written.
    pub written: &'t str,
    /// The name of the type that held it, without its path: a class of the project by that name is not the library's. `""`
    /// for a type with no name of its own.
    pub wrapper: &'t str,
    /// It is an element of a collection, and no value that a wrapper holds alone.
    pub element: bool,
}

/// A declared type as written, and the step; what comes out of it.
pub type ValueAt = for<'t> fn(&'t str, ValueHop) -> Option<ValueHeld<'t>>;

hooks! {
    /// What a member of a library type that holds a value gives out.
    ValueOut at "value_out." {
        takes: ValueTakes = Flag::WithGroup,
        at: ValueAt = Flag::WithGroup,
    }
}

hooks! {
    /// The parameter lists after a callee's own.
    ResultApplication at "calls.result_application." {
        never: NeverApplied = Flag::WithGroup,
        /// The plugin table does not say which language has it. One that has the group and not this function says so with one
        /// that answers nothing.
        takes: ResultTakes = Flag::Untold,
    }
}

hooks! {
    /// `LanguagePluginMeta.calls`. A language that has only data there has the group too, with no hook in it.
    CallHooks at "calls." {
        // the overload a call means
        overload_type_key: OverloadTypeKey = Flag::OfCalls(CallFactsHas::OverloadTypeKey),
        refuses_argument: RefusesArgument = Flag::OfCalls(CallFactsHas::RefusesArgument),
        handed_arguments: HandedArguments = Flag::OfCalls(CallFactsHas::HandedArguments),
        value_form: ValueFormOf = Flag::OfCalls(CallFactsHas::ValueForm),
        value_supertypes: ValueSupertypes = Flag::OfCalls(CallFactsHas::ValueSupertypes),
        library_ancestors: LibrarySupertypes = Flag::OfCalls(CallFactsHas::LibraryAncestors),
        is_function_type: TypeTest = Flag::OfCalls(CallFactsHas::IsFunctionType),
        empty_closure_picks: EmptyClosurePicks = Flag::OfCalls(CallFactsHas::EmptyClosurePicks),
        result_type_hint: ResultTypeHint = Flag::OfCalls(CallFactsHas::ResultTypeHint),
        braced_list_type: TypeTest = Flag::OfCalls(CallFactsHas::BracedListType),
        forwarded_parameter: ForwardedParameter = Flag::OfCalls(CallFactsHas::ForwardedParameter),
        misfit_checked_param: TypeTest = Flag::OfCalls(CallFactsHas::MisfitCheckedParam),
        parameter_binding: ParameterBindingOf = Flag::OfCalls(CallFactsHas::ParameterBinding),
        placeholder_type: TypeTest = Flag::OfCalls(CallFactsHas::PlaceholderType),
        pointee_const: PointeeConst = Flag::OfCalls(CallFactsHas::PointeeConst),
        template_argument_kind: TemplateArgumentKind = Flag::OfCalls(CallFactsHas::TemplateArgumentKind),
        known_foreign_type: TypeTest = Flag::OfCalls(CallFactsHas::KnownForeignType),
        // what a value or a member of a library is
        aliased_value: AliasedValueOf = Flag::OfCalls(CallFactsHas::AliasedValue),
        library_member_result: LibraryMemberResult = Flag::OfCalls(CallFactsHas::LibraryMemberResult),
        library_static_result: LibraryStaticResult = Flag::OfCalls(CallFactsHas::LibraryStaticResult),
        super_start_class: SuperStartClass = Flag::OfCalls(CallFactsHas::SuperStartClass),
    } groups {
        result_application: ResultApplication = Flag::ResultApplication,
    }
}

hooks! {
    /// The functions of a language that the linker calls. Its data is in the plugin table.
    Hooks at "" {
        // what an import names
        resolve_import: ResolveImport = Flag::Stated(ManifestFactsHas::ResolveImport),
        resolve_import_by_files: ResolveImportByFiles = Flag::Stated(ManifestFactsHas::ResolveImportByFiles),
        standard_import: StandardImport = Flag::Stated(ManifestFactsHas::StandardImport),
        imported_file: ImportedFileOf = Flag::Stated(ManifestFactsHas::ImportedFile),
        foreign_import_target: ForeignImportTarget = Flag::Stated(ManifestFactsHas::ForeignImportTarget),
        child_modules: ChildModules = Flag::Stated(ManifestFactsHas::ChildModules),
        import_binding_names: ImportBindingNames = Flag::Stated(ManifestFactsHas::ImportBindingNames),
        imported_item_name: ImportedItemName = Flag::Stated(ManifestFactsHas::ImportedItemName),
        import_confinement: ImportConfinement = Flag::Stated(ManifestFactsHas::ImportConfinement),
        package_directory: PackageDirectory = Flag::Stated(ManifestFactsHas::PackageDirectory),
        autoloaded_files: AutoloadedFiles = Flag::Stated(ManifestFactsHas::AutoloadedFiles),
        // names, members and types
        sees_restricted_member: SeesRestrictedMember = Flag::Stated(ManifestFactsHas::SeesRestrictedMember),
        directory_member_name: NameTest = Flag::Stated(ManifestFactsHas::DirectoryMemberName),
        type_named_by_receiver: TypeNamedByReceiver = Flag::Stated(ManifestFactsHas::TypeNamedByReceiver),
        bean_property_reads: PropertyGetters = Flag::Stated(ManifestFactsHas::BeanPropertyReads),
        collection_element_of: CollectionElementOf = Flag::Stated(ManifestFactsHas::CollectionElementOf),
        tuple_elements_of: TupleElementsOf = Flag::Loaded(LoadedFactsHasLoaded::TupleElementsOf),
        function_type_parameters: FunctionTypeParameters = Flag::Stated(ManifestFactsHas::FunctionTypeParameters),
        parameter_injector: ParameterInjector = Flag::Stated(ManifestFactsHas::ParameterInjector),
        library_property_type: LibraryPropertyType = Flag::Loaded(LoadedFactsHasLoaded::LibraryPropertyType),
        library_supertypes: LibrarySupertypes = Flag::Loaded(LoadedFactsHasLoaded::LibrarySupertypes),
        record_choice: RecordChoice = Flag::Loaded(LoadedFactsHasLoaded::RecordChoice),
        // routes and services
        grpc_service_of: GrpcServiceOf = Flag::Loaded(LoadedFactsHasLoaded::GrpcServiceOf),
        keep_uncalled_routes: KeepUncalledRoutes = Flag::Loaded(LoadedFactsHasLoaded::KeepUncalledRoutes),
    } groups {
        lexical_constants: Lexical = Flag::Stated(ManifestFactsHas::LexicalConstants),
        structural_match: StructuralMatch = Flag::StructuralMatch,
        value_out: ValueOut = Flag::ValueOut,
        calls: CallHooks = Flag::Calls,
    } rows {
        packages: PackageRules,
    }
}

/// How the names of one package registry compare, where the function for it is here. The linker asks by the registry and
/// not by a language, and the table says which registries have one (`ecosystems_with_import_key`).
#[derive(Clone, Copy)]
pub struct PackageRules {
    pub ecosystem: PackageEcosystem,
    pub import_key: ImportKey,
}

/// A rule that links a message to its handler (`DispatchResolver`).
pub struct Resolver {
    /// Not a name for it alone: two resolvers of two languages can have the same one.
    pub id: &'static str,
    /// The languages whose plugins have it. Several share it, and it then runs once.
    pub of: &'static [Language],
    /// The languages of the files it sees.
    pub languages: &'static [Language],
    /// Where its links come in the output: the resolvers run by this number, equal ones in the order of their list.
    pub priority: i32,
    /// `None`: not ported.
    pub resolve: Option<Unwritten>,
}

/// A language with a crate.
#[derive(Clone, Copy)]
pub struct Plugin {
    pub language: Language,
    pub hooks: &'static Hooks,
}
