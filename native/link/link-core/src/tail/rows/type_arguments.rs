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

#[cfg(test)]
mod tests {
    use crate::tail::{Links, Made};
    use crate::tests::{class, classes, fields, function, functions, method, params, typed, with_run, Given};
    use crate::Link;

    #[test]
    fn a_link_into_a_generic_class_says_what_it_is_closed_with() {
        let garage = classes(&[class("Garage", [1, 9], &[method("park", 2)], r#""typeParameters":["T"]"#), class("Kit", [20, 29], &[method("park", 21)], "")]);
        let club = fields(&[
            &functions(&[function("play", [1, 9], &params(&[typed("bay", "Garage<Car>"), typed("kit", "Kit")]))]),
            &classes(&[class("Car", [20, 21], &[], "")]),
        ]);
        with_run(Given { language: "typescript", files: &[("club.ts", &club), ("garage.ts", &garage)], ..Given::default() }, |cx| {
            let bay = Link {
                source_symbol: cx.name("play"),
                source_line: 5,
                call_name: cx.name("bay.park"),
                target_file: cx.file_of("garage.ts"),
                target_symbol: cx.name("Garage.park"),
                target_line: 2,
                ..Link::blank(cx.file_of("club.ts"))
            };
            let known = cx.caches.calls.keep_type_arguments([None].into());
            let rows = [
                bay,
                Link { call_name: cx.name("kit.park"), target_symbol: cx.name("Kit.park"), ..bay },
                Link { call_name: cx.name("other.park"), ..bay },
                Link { navigational: true, ..bay },
                Link { type_args: Some(known), ..bay },
                Link { target_symbol: cx.name("park"), ..bay },
            ];
            let mut links = Links::from_made(rows.map(|link| Made { link, call: None }).to_vec());
            super::annotate_type_arguments(cx, &mut links).unwrap();
            let told = links.iter().map(|(_, link)| {
                let types = cx.caches.calls.type_arguments_of(link.type_args?);
                Some(types.iter().map(|of| of.map_or("-", |of| cx.run.texts.get(of))).collect::<Vec<_>>().join(", "))
            });
            assert_eq!(told.collect::<Vec<_>>(), [Some("Car".to_string()), None, None, None, Some("-".to_string()), None]);
        });
    }
}
