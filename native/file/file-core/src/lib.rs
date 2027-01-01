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
pub mod facts;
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
mod references;
mod routes;
mod security;
mod source;
mod spawns;
mod spec;
mod type_names;

pub use analysis::{read, Answer, File, OtherFile};
pub use arguments::arguments_at;
pub use blanked_text::{line_without_comments_and_strings, one_space_a_unit, without_comments, without_comments_and_strings};
pub use blocks::{brace_end, indent_end, inline_body};
pub use calls::{is_keyword, is_keyword_as_written, is_noise, is_type_shaped, Calls, LineCalls};
pub use code::{keep_interpolations, Blanked};
pub use document::{Document, Node, TooDeep};
pub use facts::{Call, CallList, Class, DataSource, Field, Function, Import, Param, Reaches, Relation, Test, SETUP};
pub use flags::head;
pub use frameworks::FrameworkHints;
pub use http_verbs::is_http_verb;
pub use lines::{has, Line, Texts};
pub use marks::{Mark, Word};
pub use measures::{called_types, complexity, is_logical_word};
pub use of_text::{is_test, OfText};
pub use params::{list_from, param_list, split_list};
pub use path_params::{inferred_param, joined_path, path_param_names};
pub use records::{call_head, write_export, write_record, Facts, Record};
pub use references::{encloses, References};
pub use routes::{disables_filter, Auth, Guard, RouteHead, RouteMeta, RouteParam};
pub use security::{is_secret_constant, Finding, Holds, Judgement, Reads, Rule, Search, Tainted, CREDENTIAL_CONTEXT};
pub use source::Source;
pub use spawns::spawned_scripts;
pub use spec::{CallPattern, Claim, ImportPattern, Pattern, ReadFile, Reading, Spec};
pub use type_names::{type_names, undecorated, TypeName};
