use crate::testkit::with_tree;

/// The rows of a text but those of the environment: name, target, topic or entity, read or write.
fn rows(text: &str) -> Vec<String> {
    with_tree(text, |index| {
        let (sources, _) = crate::data_sources::visit::extract_data_access(index);
        sources
            .iter()
            .filter(|row| row.kind != "env")
            .map(|row| {
                let more = row.topic.as_deref().or(row.entity.as_deref());
                [Some(&*row.name), row.target.as_deref(), more, row.access].into_iter().flatten().collect::<Vec<_>>().join(" | ")
            })
            .collect()
    })
}

#[test]
fn a_topic_is_what_the_text_or_a_name_of_the_file_says() {
    let text = "import mqtt from 'mqtt'; import { TOPIC } from './topics';
const LEAGUE = 'league/news'; const TOPICS = { goals: 'goals', cards: `cards/${1}` } as const; let moved = 'a'; const twice = 'a'; { const twice = 'b'; }
const client = mqtt.connect('mqtt://stadium');
client.subscribe(['stadium/+/light', LEAGUE, `c/${LEAGUE}/d`]); client.publish(`stadium/${id}/light`, 'on');
client.publish(TOPIC, 'x'); client.publish(TOPICS.goals); client.publish(TOPICS.cards); client.publish(moved); client.publish(twice); client.publish(a.b.c);
client.on('message', (topic, message) => { light(message); });
class Hub { static T = 'a/b'; send() { this.client.subscribe('own/é', () => {}); client.publish(Hub.T); } }";
    assert_eq!(
        rows(text),
        [
            "MQTT: subscribe | stadium/+/light",
            "MQTT: subscribe | league/news",
            "MQTT: subscribe | c/league/news/d",
            "MQTT: publish | stadium/${id}/light",
            "MQTT: publish",
            "MQTT: publish | goals",
            "MQTT: publish",
            "client.publish",
            "client.publish",
            "client.publish",
            "MQTT: message | stadium/+/light",
            "MQTT: message | league/news",
            "MQTT: message | c/${LEAGUE}/d",
            "MQTT: message | own/é",
            "MQTT: subscribe | own/é",
            "MQTT: publish"
        ]
    );
}

#[test]
fn a_push_goes_to_the_topic_of_its_channel() {
    let text = "import { Socket } from 'phoenix';
const chan = socket.channel('club:lobby', {}); let match = this.socket.channel(`match:${id}`); const lost = s.channel(name); let two = s.channel('a'); two = s.channel('b');
chan.push('new_goal', { a: 1 }); chan.on('goal', (p) => { add(p); }); match.push('kick'); lost.push('x', 1); two.push('q'); list.push('x'); chan.on('phx_reply', f);";
    assert_eq!(
        rows(text),
        [
            "Phoenix.Channel: push | new_goal | club:lobby",
            "Phoenix.Channel: on | goal | club:lobby",
            "Phoenix.Channel: push | kick | match:*",
            "Phoenix.Channel: push | x",
            "Phoenix.Channel: push | q"
        ]
    );
}

#[test]
fn a_room_is_no_event_and_a_wrapper_names_its_parameter() {
    let text = "import { Server } from 'socket.io';
socket.on('goal', paint).on(`card`, show); io.to(room).emit('all', 1); io.of('/cup').in(room).emit('whistle'); io.emit('end'); socket.off('goal'); emitter.emit('n');
class Hub { send(event: string, room) { this.server.to(room).emit(event, 1); } deep(event) { return () => socket.emit(event); } }";
    assert_eq!(
        rows(text),
        [
            "Socket.IO: on | card",
            "Socket.IO: on | goal",
            "Socket.IO: emit | all",
            "Socket.IO: emit | whistle",
            "Socket.IO: emit | end",
            "EventEmitter: emit | n",
            "Socket.IO: emit"
        ]
    );
}

#[test]
fn an_emitter_of_the_file_says_what_it_sends() {
    let text = "import { EventEmitter2 } from '@nestjs/event-emitter';
class Bus extends EventEmitter { go() { this.emit('own', 1); this.on('own', () => { a(); }); } }
const x = mitt(); x.emit('kick'); x.on('kick', f); x.once(name, f);
events.on({ ClubUpdate: refresh, 'club:out': () => 1, late, ...rest }); process.on('exit', f); res.on('end', f);";
    assert_eq!(
        rows(text),
        [
            "EventEmitter: emit | own",
            "EventEmitter: on | own",
            "EventEmitter: emit | kick",
            "EventEmitter: on | kick",
            "EventEmitter: on | ClubUpdate",
            "EventEmitter: on | club:out",
            "EventEmitter: on | late"
        ]
    );
}

#[test]
fn a_queue_has_its_name_where_it_is_made() {
    let text = "import Queue from 'bull'; import amqp from 'amqplib';
const a = new Queue('transfers'); class K { constructor(@InjectQueue('seats') private readonly seats: Queue) {} go() { this.seats.add('go', {}); this.seats.add({}); } }
a.add('sign', { id: 1 }); a.process('sign', async (job) => { run(job); }); a.process(5, h); a.addBulk([{ name: 'x' }]); unknown.add('x'); new Worker('transfers', async (job) => { play(job); });
channel.assertQueue('seats'); channel.sendToQueue('seats', b); channel.publish('cup', 'round.one', b); channel.publish('', 'direct', b); channel.consume('seats', (m) => { read(m); }); channel.consume(q.queue, f);";
    assert_eq!(
        rows(text),
        [
            "BullMQ: add | seats | go",
            "BullMQ: add | seats",
            "BullMQ: add | transfers | sign",
            "BullMQ: process | transfers",
            "BullMQ: process | transfers",
            "BullMQ: addBulk | transfers",
            "BullMQ: Worker | transfers",
            "AMQP: sendToQueue | seats",
            "AMQP: publish | cup | round.one",
            "AMQP: publish |  | direct",
            "AMQP: consume | seats",
            "AMQP: consume"
        ]
    );
}

#[test]
fn every_topic_of_a_list_has_a_row() {
    let text = "import { Kafka } from 'kafkajs';
producer.send({ topic: 'goals' }); producer.send({ topic: T }); producer.sendBatch({ topicMessages: [{ topic: 'cards' }] }); consumer.subscribe({ topics: ['a', L, 'é'] }); consumer.subscribe({ topic: 'goals' }); producer.send(record);";
    assert_eq!(rows(text), ["Kafka: send | goals", "Kafka: subscribe | a", "Kafka: subscribe | é", "Kafka: subscribe | goals"]);
}

#[test]
fn a_queue_of_the_cloud_is_the_end_of_its_address() {
    let text = "import { SQSClient } from '@aws-sdk/client-sqs'; import { createClient } from 'redis';
sqs.sendMessage({ QueueUrl: 'https://sqs.example/1/seats' }); sqs.sendMessage({ QueueUrl: process.env.SEATS_URL }); sqs.receiveMessage({ QueueUrl: this.config.url }); sqs.sendMessage({});
Consumer.create({ queueUrl: 'https://sqs.example/é', handleMessage: async (m) => { take(m); } });
const sub = createClient(); sub.subscribe('news', (m) => { show(m); }); sub.pSubscribe('news:*', cb); sub.publish(`n:${x}`, 'x'); sub.publish(name, 1);";
    assert_eq!(
        rows(text),
        ["SQS: send | seats", "SQS: send | SEATS_URL", "SQS: receive | url", "SQS: consumer | é", "Redis: subscribe | news", "Redis: publish | n:${x}"]
    );
}

#[test]
fn a_collection_of_vectors_is_a_table() {
    let text = "import { QdrantClient } from '@qdrant/js-client-rest'; import { ChromaClient } from 'chromadb'; import OpenAI from 'openai';
const q = new QdrantClient({}); const openai = new OpenAI(); class V { private store = new ChromaClient(); go() { this.store.getCollection({ name: 'cards' }); } }
q.search('clubs', { v }); q.upsert('é b', {}); q.delete({ collection_name: 'seats' }); q.scroll(name); q.getCollections(); openai.files.create({});";
    assert_eq!(
        rows(text),
        [
            "this.store.getCollection | cards | cards | read",
            "q.search | clubs | clubs | read",
            "q.upsert | write",
            "q.delete | seats | seats | write",
            "q.scroll | read"
        ]
    );
}

#[test]
fn a_named_query_is_no_table() {
    let text = "import { Kysely } from 'kysely'; import postgres from 'postgres';
q.with('recent', (d) => d.selectFrom('matches').selectAll()).selectFrom('recent').innerJoin('clubs as c', 'a', 'b'); q.insertInto('league.players'); q.updateTable(name); q.deleteFrom(['seats', 'cards']);
const pg = postgres(url); await pg`SELECT * FROM clubs c LEFT JOIN players p ON 1 = 1 WHERE c.id = ${id}`; await pg<Club[]>`SELECT a FROM typed`; css`from clubs`; await pg`select 1`;";
    assert_eq!(
        rows(text),
        [
            "d.selectFrom | matches | matches | read",
            "q.insertInto | players | players | write",
            "pg | clubs | clubs | read",
            "pg | players | players | read",
            "pg | typed | typed | read"
        ]
    );
}

#[test]
fn a_component_says_its_state() {
    let text = r#"export function P() { defineProps<{ title: string; "b-c"?: number }>(); defineProps({ ...x, a: 1, [k]: 2 }); defineProps(['kit', b]); }
export default defineComponent({ props: ['club', x], data: () => ({ open: 1 }), computed: { goals() {}, ...mapGetters(['league/table', 'z']), ...mapState({ n: (s) => s.n, m: 'mm' }), ...mapState('cup', { r: 'rr' }) }, methods: { ...mapActions('club', ['load']), ...mapMutations(['set']), ...mapActions({ go: 'club/go' }) } });"#;
    assert_eq!(
        rows(text),
        [
            "title",
            "b-c",
            "a",
            "kit",
            "club",
            "data | open",
            "mapGetters | league/table",
            "mapGetters | z",
            "mapState | n",
            "mapState | mm",
            "mapState | cup/rr"
        ]
    );
}

#[test]
fn each_call_of_a_long_chain_is_asked() {
    let links = ".then((club) => club)".repeat(20_000);
    assert_eq!(rows(&format!("fetch('/clubs'){links}; load('https://club.example/'){links};")).len(), 1);
}

#[test]
fn a_handle_is_known_by_the_head_of_its_chain() {
    let text = "db.close(); load(/* a. b */clubRepository.all).close(); clubs.close(); clubRepository.load();";
    assert_eq!(rows(text), ["db.close", "load(clubRepository.all).close", "clubRepository.load"]);
}
