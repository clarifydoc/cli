//! What a plugin puts in `RouteFact.data` for its own resolver. No type of the output states it, so the model holds it as JSON;
//! each shape has its reader in the crate of the language that reads it.

use link_api::{Res, Run, Stop, Text};
use model::{FileAnalysis, Kind, Opaque, Read, Reader, RouteFact, Writer};

/// The facts of one kind in a file, in their order.
pub fn facts_of<'m>(run: &Run<'m>, file: &'m FileAnalysis, kind: &'static str) -> impl Iterator<Item = &'m RouteFact> {
    let model = run.model();
    // A kind that no fact of the run has is no text of it.
    let kind = run.texts.find(kind);
    file.route_facts.unwrap_or_default().of(model).iter().filter(move |fact| Some(Text::from(fact.kind)) == kind)
}

/// Reads the data of a fact field by field. `field` reads the value of the field that it is given, and passes over
/// ([`Data::pass`]) those that nobody asks for. Data of another form than `field` reads is a stop: the TypeScript would go on with
/// a value that its own types deny.
pub fn read_data(run: &Run, fact: &RouteFact, field: &mut dyn FnMut(&mut Data, &str) -> Read<()>) -> Res<()> {
    let Opaque(json) = fact.data;
    let mut data = Data { reader: Reader::new(run.text(json)), run };
    data.record(field).map_err(|_| Stop::unknown_form("another form of RouteFact.data"))
}

/// A place in the data. The texts that are read become texts of the run, so that they compare with the names of the facts.
pub struct Data<'r, 'm> {
    reader: Reader<'r>,
    run: &'r Run<'m>,
}

impl Data<'_, '_> {
    pub fn text(&mut self) -> Read<Text> {
        self.reader.text().map(|text| self.run.texts.keep(&text))
    }

    /// `string | null`.
    pub fn text_or_null(&mut self) -> Read<Option<Text>> {
        if self.reader.kind()? == Kind::Null {
            return self.reader.null().map(|()| None);
        }
        self.text().map(Some)
    }

    pub fn boolean(&mut self) -> Read<bool> {
        self.reader.boolean()
    }

    /// The number of a line.
    pub fn line(&mut self) -> Read<u32> {
        self.reader.whole(0, u32::MAX.into()).map(|line| line as u32)
    }

    /// Whether a text comes next, for a field that holds one or a list.
    pub fn is_text(&mut self) -> Read<bool> {
        Ok(self.reader.kind()? == Kind::Text)
    }

    pub fn list<T>(&mut self, mut item: impl FnMut(&mut Self) -> Read<T>) -> Read<Vec<T>> {
        let mut items = Vec::new();
        self.reader.open(Kind::List)?;
        while self.reader.more(Kind::List)? {
            items.push(item(self)?);
        }
        Ok(items)
    }

    pub fn record(&mut self, field: &mut dyn FnMut(&mut Self, &str) -> Read<()>) -> Read<()> {
        self.reader.open(Kind::Object)?;
        while self.reader.more(Kind::Object)? {
            let key = self.reader.key()?;
            field(self, &key)?;
        }
        Ok(())
    }

    /// Leaves out the value that comes next.
    pub fn pass(&mut self) -> Read<()> {
        self.reader.copy(&mut Writer::default())
    }
}
