//! What a member holds: the tables of `crate::members`.

use super::lines::{alone, in_file, map, pair, Record};
use crate::{Cx, Point, PointId};
use link_api::Run;
use model::{Kind, Writer};

pub(super) fn lines(cx: Cx, name: &str) -> Option<String> {
    let Cx { run, tables, .. } = cx;
    let point = |line: &mut Writer, id: &PointId| record(run, tables.points.of(*id)).write(line);
    Some(match name {
        "injectionMap" => {
            let key = |(file, name)| format!("{}::{}", run.path(file), run.texts.get(name));
            tables.injection_map.rows().iter().map(|(at, id)| pair(&key(*at), |line| point(line, id))).collect()
        }
        "memberTypes" => {
            let members = tables.member_types.rows();
            let line = |((file, class), members): (_, &link_api::NumberTable<_, _>)| {
                pair(&in_file(run, file, class), |line| map(line, members.rows().iter().map(|(name, id)| (run.texts.get(*name), id)), point))
            };
            members.map(line).collect()
        }
        "ownNested" => {
            let line = |own: &crate::OwnNested| {
                alone(|line| {
                    line.open(Kind::List);
                    for text in [run.path(own.file), run.texts.get(own.owner), run.texts.get(own.name)] {
                        line.item();
                        line.text(text);
                    }
                    line.item();
                    point(line, &own.point);
                    line.close(Kind::List);
                })
            };
            tables.own_nested.iter().map(line).collect()
        }
        _ => return None,
    })
}

fn record<'r, 'm>(run: &'r Run<'m>, point: &Point) -> Record<'r, 'm> {
    let record = Record::new(run).text("typeName", point.type_name).file_or_null("typeFile", point.type_file).text("qualifier", point.qualifier);
    let record = record.text("written", point.written).file("writtenIn", point.written_in).text("member", point.member).text("consumer", point.consumer);
    let record = record.said("container", point.container).flag("classSide", point.class_side).flag("library", point.library);
    record.flag("byOwner", point.by_owner).flag("choice", point.choice)
}

#[cfg(test)]
mod tests {
    use crate::tests::{with_tables, Given};
    use crate::{table_lines, OwnNested, Point};
    use link_api::NumberTable;

    #[test]
    fn a_point_is_told_in_every_table_that_holds_it() {
        let add = |run: &link_api::Run, tables: &mut crate::Tables| {
            let [club, kit, badge] = ["Club", "Kit", "badge"].map(|name| run.texts.keep(name));
            let file = run.files()[0].file_path;
            let point = Point {
                type_name: kit,
                type_file: None,
                qualifier: None,
                written: Some(kit),
                written_in: Some(file),
                member: badge,
                consumer: club,
                container: Some(false),
                class_side: false,
                library: true,
                by_owner: false,
                choice: false,
            };
            let id = tables.points.add(point);
            let mut members = NumberTable::default();
            members.set(badge, id);
            let members = tables.member_types.add(members);
            tables.member_types.set(file, club, members);
            tables.injection_map.set((file, badge), id);
            tables.own_nested.push(OwnNested { point: id, file, owner: club, name: badge });
        };
        with_tables(Given { files: &[("club.go", "")], ..Given::default() }, add, |cx| {
            let point = concat!(
                r#"{"consumer":"Club","container":false,"library":true,"member":"badge","typeFile":null,"typeName":"Kit","#,
                r#""written":"Kit","writtenIn":"club.go"}"#
            );
            let rows = [
                format!("[\"club.go\\u0000Club\",{{\"$map\":[[\"badge\",{point}]]}}]\n"),
                format!("[\"club.go::badge\",{point}]\n"),
                format!("[\"club.go\",\"Club\",\"badge\",{point}]\n"),
            ];
            assert_eq!(["memberTypes", "injectionMap", "ownNested"].map(|name| table_lines(cx, name).unwrap()), rows);
        });
    }
}
