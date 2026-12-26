//! Each form of type, on a store of its own beside the one of the crate: what is read, what it is read as, and what is
//! refused.

use model::{read, write, Dict, Entry, HasArenas, HasModel, Id, List, Model, Num, Opaque, Set, Str, True};

#[derive(Default)]
struct League {
    model: Model,
    arenas: LeagueArenas,
}

impl HasModel for League {
    fn model(&self) -> &Model {
        &self.model
    }
    fn model_mut(&mut self) -> &mut Model {
        &mut self.model
    }
}

impl HasArenas<LeagueArenas> for League {
    fn arenas(&self) -> &LeagueArenas {
        &self.arenas
    }
    fn arenas_mut(&mut self) -> &mut LeagueArenas {
        &mut self.arenas
    }
}

model::literals! {
    Position { Keeper = Text("keeper"), Winger = Text("winger"), Any = Boolean(true), }
    Half { First = Number(1), Second = Number(2), }
}
model::open_literals! {
    Shirt { Home = "home", } open { NumberOf = "number:", }
}
model::records! { [] League;
    Player {
        required { name: Str = "name", age: u32 = "age", position: Position = "position", agent: Option<Str> = "agent", }
        optional { shirt: Shirt = "shirt", goals: Num = "goals", club: Option<Str> = "club", form: f64 = "form", captain: True = "captain", }
    }
    Match {
        only { "kind": "match", }
        required { players: List<Player> = "players", best: Id<Player> = "best", }
        rare(model::Rare) {
            referee: Str = "referee",
            r#type: Half = "type",
            scores: Dict<u32> = "scores",
            shift: i32 = "shift",
            abandoned: True = "abandoned",
            notes: Opaque = "notes",
            seat: Seat = "seat",
            played: Option<f64> = "played",
            colours: Set<Str> = "colours",
        }
        memory { seen: u32 = "seen", }
    }
    Goal { only { "event": "goal", } required { minute: u32 = "minute", } }
    Card { only { "event": "card", } required { player: Str = "player", } }
    Stand { required { row: u32 = "row", } }
    Lounge { required { table: u32 = "table", } }
}
model::choices! { [] League;
    Seat { Number(u32) = Number, Name(Str) = Text, Row(List<Str>) = List, Player(Id<Player>) = Object, }
}
model::variants! { [] League;
    Event by "event" { Goal(Goal) = "goal", Card(Card) = "card", }
    Place by field { Stand(Stand) = "row", Lounge(Lounge) = "table", }
}
model::tuples! { [] League;
    Row { required { name: Str = "name", points_won: u32 = "pointsWon", } optional { lost: Num = "lost", drawn_late: Num = "drawnLate", } }
    Cup { required { name: Str = "name", } rest { all_rounds: Num = "allRounds", } }
}
model::arenas! { [] League; LeagueArenas {
    player: Player,
    goal: Goal,
    card: Card,
    stand: Stand,
    lounge: Lounge,
    score: Entry<Str, u32>,
    half: Entry<Half2, Num>,
    round: Num,
} }
model::literals! { Half2 { Early = Text("early"), Late = Text("late"), } }

#[test]
fn what_is_read_is_written_back() {
    let mut league = League::default();
    fn same<T: model::Value<League>>(league: &mut League, json: &str) {
        let value = read::<_, T>(league, json).unwrap_or_else(|error| panic!("{json}: {error}"));
        assert_eq!(write(league, &value), json);
    }
    let player = r#"{"name":"Ada","age":31,"position":"keeper","agent":null,"shirt":"number:12","goals":0,"club":null,"form":0.1,"captain":true}"#;
    same::<Player>(&mut league, player);
    same::<Player>(&mut league, r#"{"name":"","age":0,"position":true,"agent":"Bo","shirt":"home","club":"Rovers"}"#);
    same::<Match>(&mut league, &format!(r#"{{"kind":"match","players":[{player},{player}],"best":{player}}}"#));
    let rare = [
        r#""referee":"Cy""#,
        r#""type":2"#,
        r#""scores":{"2":1,"10":0,"home":3}"#,
        r#""shift":-1"#,
        r#""abandoned":true"#,
        r#""notes":{"rain":[1.5,null,"\n"]}"#,
        r#""seat":["a","b"]"#,
        r#""played":null"#,
        r#""colours":["blue","navy","red"]"#,
    ];
    let head = format!(r#"{{"kind":"match","players":[],"best":{player}"#);
    for field in rare {
        same::<Match>(&mut league, &format!("{head},{field}}}"));
    }
    same::<Match>(&mut league, &format!("{head},{}}}", rare.join(",")));
    for seat in ["7", r#""north""#, "[]", player] {
        same::<Seat>(&mut league, seat);
    }
    same::<Event>(&mut league, r#"{"event":"card","player":"Di"}"#);
    same::<Place>(&mut league, r#"{"table":4}"#);
    for row in [r#"["Rovers",3]"#, r#"["Rovers",3,1]"#, r#"["Rovers",3,1,0]"#, r#"["Rovers",3,null,2]"#] {
        same::<Row>(&mut league, row);
    }
    same::<Cup>(&mut league, r#"["Cup"]"#);
    same::<Cup>(&mut league, r#"["Cup",1,2,3]"#);
    same::<Dict<Num, Half2>>(&mut league, r#"{"late":1,"early":2}"#);
}

#[test]
fn a_required_field_that_is_not_there_says_nothing() {
    let mut league = League::default();
    let player: Player = read(&mut league, r#"{"position":"winger"}"#).unwrap();
    assert_eq!((player.name, player.age, player.agent), (Str::EMPTY, 0, None));
    // A union of texts has no value for nothing.
    let error = read::<_, Player>(&mut league, "{}").unwrap_err().to_string();
    assert_eq!(error, "Player.position: a required field that is not there (at byte 2)");
}

#[test]
fn a_set_is_asked_what_it_has() {
    let mut league = League::default();
    // The order is JavaScript's, by UTF-16 unit: U+1F3C6 is written as two that come before U+FF21.
    let colours: Set<Str> = read(&mut league, r#"["","Navy","blue","\ud83c\udfc6","\uff21"]"#).unwrap();
    let has = |league: &mut League, colour: &str| {
        let colour = league.model.strings.intern(colour);
        colours.has(league, colour)
    };
    let found: Vec<bool> = ["", "Navy", "blue", "\u{1f3c6}", "\u{ff21}", "navy", "red"].map(|colour| has(&mut league, colour)).to_vec();
    assert_eq!(found, [true, true, true, true, true, false, false]);
    assert!(!Set::EMPTY.has(&league, Str::EMPTY));
}

#[test]
fn the_last_of_two_fields_with_one_name_counts() {
    let mut league = League::default();
    let player: Player = read(&mut league, r#"{"position":"winger","age":30,"position":"keeper","age":31}"#).unwrap();
    assert_eq!((player.position, player.age), (Position::Keeper, 31));
    let table: Dict<u32> = read(&mut league, r#"{"home":1,"away":2,"home":3}"#).unwrap();
    assert_eq!(write(&league, &table), r#"{"home":3,"away":2}"#);
}

#[test]
fn a_rare_field_is_read_through_the_store() {
    let mut league = League::default();
    let json = r#"{"kind":"match","best":{"name":"Ada","position":"keeper"},"type":1,"scores":{"away":2}}"#;
    let game: Match = read(&mut league, json).unwrap();
    assert_eq!(game.r#type(&league), Some(Half::First));
    assert_eq!(game.referee(&league), None);
    let away = league.model.strings.find("away").unwrap();
    assert_eq!(game.scores(&league).unwrap().get(&league, away), Some(&2));
    assert_eq!(game.seen, None);
    assert_eq!(league.model.strings.get(game.best.of(&league).name), "Ada");
}

#[test]
fn what_the_types_do_not_state_is_refused() {
    fn refused<T: model::Value<League>>(json: &str, why: &str) {
        match read::<_, T>(&mut League::default(), json) {
            Ok(_) => panic!("{json} was read"),
            Err(error) => assert_eq!(error.to_string(), why, "{json}"),
        }
    }
    refused::<Player>(r#"{"position":"keeper","height":2}"#, "Player.height: a field the types do not state (at byte 30)");
    refused::<Player>(r#"{"position":"keeper","name":"\ud83d"}"#, r#"Player.name: half a character (\ud83d), which no text can hold (at byte 29)"#);
    refused::<Player>(r#"{"position":"keeper","name":3}"#, "Player.name: Number where the types say Text (at byte 28)");
    refused::<Player>(r#"{"position":"keeper","age":1.5}"#, "Player.age: 1.5 where the types say a whole number from 0 to 4294967295 (at byte 27)");
    refused::<Player>(r#"{"position":"keeper","age":-1}"#, "Player.age: -1 where the types say a whole number from 0 to 4294967295 (at byte 27)");
    refused::<Player>(
        r#"{"position":"keeper","age":4294967296}"#,
        "Player.age: 4294967296 where the types say a whole number from 0 to 4294967295 (at byte 27)",
    );
    refused::<Player>(r#"{"position":"striker"}"#, r#"Player.position: "striker", which its type does not list (at byte 12)"#);
    refused::<Player>(r#"{"position":false}"#, "Player.position: false, which its type does not list (at byte 12)");
    refused::<Player>(r#"{"position":"keeper","captain":false}"#, "Player.captain: false, which its type does not list (at byte 31)");
    refused::<Player>(r#"{"position":"keeper","shirt":"away"}"#, r#"Player.shirt: "away", which its type does not list (at byte 29)"#);
    refused::<Player>(r#"{"position":"keeper"} 1"#, "something after the value (at byte 22)");
    refused::<Player>(r#"{"position":"keeper""#, "Player: no comma and no end after an item (at byte 20)");
    refused::<Player>("[]", "Player: List where the types say Object (at byte 0)");
    refused::<Match>(r#"{"kind":"club"}"#, r#"Match.kind: "club", which its type does not list (at byte 8)"#);
    refused::<Match>(&format!(r#"{{"best":{}}}"#, r#"{"position":"keeper"}"#), "Match.kind: a required field that is not there (at byte 30)");
    refused::<Match>(r#"{"seat":true}"#, "Match.seat: true, which its type does not list (at byte 8)");
    refused::<Match>(r#"{"players":[{"position":"keeper"},{"position":"keeper","goals":null}]}"#, "Player.goals: Null where the types say Number (at byte 63)");
    refused::<Match>(r#"{"scores":{"home":1,"away":"2"}}"#, "Match.scores: Text where the types say Number (at byte 27)");
    refused::<Match>(r#"{"kind":"match"}"#, "Match.best: a required field that is not there (at byte 16)");
    refused::<Match>(r#"{"seen":2}"#, "Match.seen: a field the types do not state (at byte 8)");
    refused::<Event>(r#"{"event":"corner"}"#, r#"{"event":"corner"}, which its type does not list (at byte 0)"#);
    refused::<Event>(r#"{"minute":4}"#, r#"{"minute":4}, which its type does not list (at byte 0)"#);
    refused::<Place>(r#"{"bench":4}"#, r#"{"bench":4}, which its type does not list (at byte 0)"#);
    refused::<Row>(r#"["Rovers"]"#, "Row.pointsWon: a list that ends before this item (at byte 10)");
    refused::<Row>(r#"["Rovers",1,2,3,4]"#, "Row: a list with more items than its type has (at byte 16)");
    refused::<Row>(r#"["Rovers",1,2,"3"]"#, "Row.drawnLate: Text where the types say Number (at byte 14)");
    refused::<Cup>(r#"["Cup",1,"2"]"#, "Cup.allRounds: Text where the types say Number (at byte 9)");
    refused::<Set<Str>>(r#"["red","blue"]"#, "a text of a set that does not come after the one before it (at byte 7)");
    refused::<Set<Str>>(r#"["red","red"]"#, "a text of a set that does not come after the one before it (at byte 7)");
    refused::<Dict<Num, Half2>>(r#"{"noon":4}"#, r#"the key "noon", which its type does not list (at byte 8)"#);
}
