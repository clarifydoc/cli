//! The types that the caller of a generic class's method closes the class with.

use crate::tail::Links;
use crate::{Cx, Res, TypeRef};
use link_api::Text;

/// Binds each link into a method of a generic class to the type arguments that its caller closes the class with: a call on a
/// member, a parameter or a local whose declared type names them, or a call on itself from a subclass that closes its base. A
/// call on itself inside of the class binds nothing: the parameters stay its own.
// port: src/core/symbol-linker.ts#annotateTypeArguments@2ce7b90bb90d
pub(super) fn annotate_type_arguments(cx: Cx, links: &mut Links) -> Res<()> {
    let run = cx.run;
    for at in links.order().to_vec() {
        let link = links.get(at);
        if link.type_args.is_some() || link.navigational {
            continue;
        }
        let class = run.texts.get(link.target_symbol).rsplit_once('.').filter(|(class, _)| !class.is_empty()).and_then(|(class, _)| run.texts.find(class));
        let class = class.and_then(|name| cx.class_info(TypeRef { name, file: link.target_file }));
        if class.and_then(|class| class.type_parameters(run.model())).is_none_or(|letters| letters.is_empty()) {
            continue;
        }
        let Some(written) = cx.written_receiver_type(link)?.and_then(Text::said) else { continue };
        if let Some(types) = cx.type_arguments_at(run.texts.get(written), link.source_file, link.target_file, link.target_symbol)? {
            links.change(at).type_args = Some(cx.caches.calls.keep_type_arguments(types.into()));
        }
    }
    Ok(())
}
