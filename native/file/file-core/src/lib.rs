//! What is read of one file, whatever its language: the text and its lines, and what stands in them.
//!
//! A language gives what only it knows in its own crate (`file-<folder>`) as a [`Spec`]; this one names none.

mod analysis;
mod arguments;
mod blanked_text;
mod blocks;
mod calls;
mod code;
pub mod docs;
mod document;
mod facts;
mod flags;
mod frameworks;
mod functions;
mod http_verbs;
mod lines;
mod marks;
mod measures;
mod of_text;
mod params;
mod path_params;
#[cfg(any(test, feature = "testing"))]
pub mod pieces;
pub mod queries;
mod records;
mod routes;
mod security;
mod source;
mod spawns;
mod spec;
mod type_names;

pub use analysis::{read, Answer, File, OtherFile};
pub use arguments::arguments_at;
pub use blanked_text::{line_without_comments_and_strings, one_space_a_unit, without_comments_and_strings};
pub use blocks::{brace_end, indent_end, inline_body};
pub use calls::{is_keyword, is_keyword_as_written, is_noise, is_type_shaped, Calls, LineCalls};
pub use code::Blanked;
pub use document::{Document, Node, TooDeep};
pub use facts::{Call, Function, Import, Param, Reaches, Runs, TestCase, SETUP};
pub use flags::head;
pub use frameworks::FrameworkHints;
pub use http_verbs::is_http_verb;
pub use lines::{has, Line, Texts};
pub use marks::{Mark, Word};
pub use measures::{complexity, type_references};
pub use of_text::{is_test, OfText};
pub use params::{param_list, split_list, split_list_with, string_length, PARAM_LINES};
pub use path_params::{inferred_param, joined_path, path_param_names};
pub use records::{
    call_head, is_column, stands_for_another, write_export, write_record, Class, DataSource, Facts, Field, Record, Relation, SaidBy, TypeReference,
};
pub use routes::{Auth, Guard, RouteHead, RouteMeta, RouteParam};
pub use security::{is_secret_constant, Finding, Reads, Rule, Search, Tainted, CREDENTIAL_CONTEXT};
pub use source::Source;
pub use spawns::spawned_scripts;
pub use spec::{CallPattern, Claim, ImportPattern, Pattern, ReadFile, Reading, Spec};
pub use type_names::{type_names, undecorated, TypeName};
