//! The linker: which definition a call means. It names no language; what differs between languages it asks through the
//! [`link_api::Run`].
//!
//! One function here is one function of the TypeScript, under its name, and says which by a `// port:` mark. The tests in
//! it stand in the order of the TypeScript. What is not ported ends a question with a [`Stop`] and never with an answer.

#[macro_use]
extern crate link_api;

mod basics;
mod body;
mod calls;
mod catalogs;
mod classes;
mod context;
mod contracts;
mod dispatch;
mod dump;
mod flow;
mod groups;
mod imports;
mod languages;
mod link;
mod lookup;
mod markers;
mod members;
mod name_set;
mod packages;
mod patches;
mod routes;
mod rules;
mod scopes;
mod shape;
mod tables;
mod tail;
#[cfg(test)]
mod tests;
mod type_files;
mod visible;
pub mod written;

pub use basics::names::before_brackets;
pub use calls::{link_files, Looped};
pub use calls::{AlsoAt, AlsoCall, Columns};
pub use calls::{AttributeWrite, CallAt, CallRef, Calls, ChainSite, Dropped, Made, Place, Site, TwinKey, TypeArguments, Usage, Usages};
pub use calls::{Entry, Fit, Initializer, Literals, Segment};
pub use catalogs::LineTwins;
pub use classes::declaration::declared_supertypes;
pub use classes::Hit;
pub(crate) use classes::MemberSide;
pub use context::{Caches, ClassIndex, Cx, ProjectWide, Told};
pub use contracts::ArityTwins;
pub use dispatch::{link_dispatch, Dispatch};
pub use dump::{answer, question, site, table_lines};
pub use dump::{Answer, Arg, Params, Question};
pub use languages::same_type_space;
pub use link::{Link, LinkForm};
pub use link_api::{Res, Stop};
pub use link_shared::dispatch::{DispatchLink, Resolver, Spot};
pub use lookup::pick::closest_by_dir;
pub use packages::{ImportDirectory, OutsidePackages, PackageKeys};
pub use patches::with_patches;
pub use shape::{declared_leaf_names, family_holds_maps, DeclaredLeaves, MapFamilies};
pub use tables::*;
pub use tail::{folded_links, link_tail, Step, Tail, APPENDED, LAST, TAIL_STEPS};
pub use tail::{pick_overloads, OverloadQuestions, ProjectGroups, RankedParams, Ties, VariadicTail};
pub use tail::{solve_value_flow, FlowHost, FlowLink, FlowQuestions, SolveOptions};
pub use tail::{CallSiteKey, HandedNeed, Instances, LinkId, LinkSet, Links, LoneBody, NeedSite};
