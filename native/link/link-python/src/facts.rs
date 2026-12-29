//! What the extraction of Django puts in the facts that only the resolvers of the Django REST framework read. Both kinds have the name
//! of their class in `RouteFact.owner`.

use link_api::{Res, Run, Text};
use link_shared::dispatch::read_data;
use model::RouteFact;

/// The kind of the facts that [`serializer_class`] reads (`DJ_VIEW_CLASS`).
pub const VIEW_CLASS: &str = "dj:view-class";

/// The kind of the facts that [`SerializerFields`] reads (`DRF_SERIALIZER_FIELDS`).
pub const SERIALIZER_FIELDS: &str = "drf:serializer-fields";

/// Of the attributes of a view (`DjViewClassFact`) the one that a resolver asks for: `serializer_class = ClubSerializer`, the last part
/// of its name.
pub fn serializer_class(run: &Run, fact: &RouteFact) -> Res<Option<Text>> {
    let mut class = None;
    read_data(run, fact, &mut |data, field| {
        match field {
            "serializerClass" => class = Some(data.text()?),
            _ => data.pass()?,
        }
        Ok(())
    })?;
    Ok(class)
}

/// The body of a serializer (`DrfSerializerFieldsFact`). A field that is not there is an empty list.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SerializerFields {
    /// `Meta.model`, the last part of its name.
    pub meta_model: Option<Text>,
    /// The methods that compute a field: `size = SerializerMethodField()` has `get_size`.
    pub method_fields: Vec<Text>,
    /// The classes of the fields that are serializers themselves.
    pub nested: Vec<Text>,
    pub fields: Vec<Text>,
    pub meta_fields: Option<MetaFields>,
    /// The functions that its fields run on their value, as written.
    pub validators: Vec<Text>,
}

/// `Meta.fields`. None where it is no literal.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MetaFields {
    /// `"__all__"`: those of the model.
    All,
    Of(Vec<Text>),
}

impl SerializerFields {
    pub fn read(run: &Run, fact: &RouteFact) -> Res<Self> {
        let mut read = SerializerFields::default();
        read_data(run, fact, &mut |data, field| {
            match field {
                "metaModel" => read.meta_model = Some(data.text()?),
                "methodFields" => {
                    read.method_fields = data.list(|data| {
                        let mut method = Text::EMPTY;
                        data.record(&mut |data, field| {
                            match field {
                                "method" => method = data.text()?,
                                _ => data.pass()?,
                            }
                            Ok(())
                        })?;
                        Ok(method)
                    })?;
                }
                "nested" => read.nested = data.list(|data| data.text())?,
                "fields" => read.fields = data.list(|data| data.text())?,
                "metaFields" if data.is_text()? => {
                    data.pass()?;
                    read.meta_fields = Some(MetaFields::All);
                }
                "metaFields" => read.meta_fields = Some(MetaFields::Of(data.list(|data| data.text())?)),
                "validators" => read.validators = data.list(|data| data.text())?,
                _ => data.pass()?,
            }
            Ok(())
        })?;
        Ok(read)
    }
}
