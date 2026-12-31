//! What is read of a file in a language with functions, types and calls: the part of `extractWithRegex`
//! (`src/core/regex-extractor.ts`) that is the same for each, with records that hold all that such a language says of them.
//!
//! A language gives a [`Language`] and a [`Program`]: how its lines are read, how a tree is had of the text where it has a grammar, and what only
//! it knows of its types, routes and data. It names no language here.

mod alias_flow;
mod analysis;
mod attributes;
mod body;
mod call;
mod class;
mod code;
mod core_type;
mod data;
mod declared;
mod entities;
mod flow;
mod forms;
mod function;
mod functions;
mod http_status;
mod import;
mod inflection;
mod made;
mod members;
mod messages;
mod metrics;
mod names;
mod parsed;
#[cfg(test)]
mod pieces;
mod program;
mod receivers;
mod recorder;
mod references;
mod registrations;
mod route;
pub mod sql_strings;
mod statements;
mod taint;
#[cfg(test)]
mod tests;
mod uses;
mod verbs;

pub use alias_flow::{AliasFlow, Flowed};
pub use analysis::read;
pub use attributes::attributes_above;
pub use body::{inline_body_column, Body};
pub use call::{ArgumentOrigin, ArgumentSource, Call, CallFacts, CallList, Handed, Origin, ReceiverSource};
pub use class::{Class, ClassKind, Field, Layout};
pub use code::Code;
pub use core_type::core_type;
pub use data::{BaseRef, DataSource, WhereField, WhereObject};
pub use declared::{Named, Variable};
pub use entities::{Entities, Relation, Said};
pub use flow::{Cell, Flow};
pub use forms::{blank_group_word, blank_range, blanked_text, character_literal, code_of, cover, cover_word, spans_of, Blankings, Forms, Lexicon, Quoted};
pub use function::{FieldUse, Function, Generic, Local, Param, RequestAccess, Response, Test};
pub use functions::{adopt_made, by_place, of_line, place_of_name, tell, tell_made};
pub use http_status::status_code;
pub use import::Import;
pub use inflection::underscore;
pub use made::{LiteralRules, Made};
pub use members::{members, Member};
pub use messages::dapr;
pub use metrics::{BlockStatement, Blocks, Kind, Labels, Tail};
pub use names::{add_once, is_called, member_calls, pair, uses};
pub use parsed::{decode, Span, Tree};
pub use program::{Declared, Draft, Head, Language, Program, Texts};
pub use receivers::receiver_type_name;
pub use recorder::{calls_between, calls_in, calls_of_lines, record, CallLine, FoundCall, Nearest, Receiver, Recorder, CHAIN_END, CHAIN_STEP};
pub use registrations::{begins_as_address, names_an_address, Binding, ClientBase, EmbeddedFile, Job, MessageHandler, PathCall};
pub use route::{Hole, Place, Route, RouteFact};
pub use statements::{matching_bracket, statements, without_comments, Statement};
pub use taint::{Sink, Steps, Taint, TaintedArgument, TaintedCall, TaintedFunction};
pub use uses::Uses;
pub use verbs::DbVerbs;
