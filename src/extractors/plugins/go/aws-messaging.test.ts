import { describe, it, expect } from "vitest";
import { extractGoDataSources } from "./data-sources.js";

const rows = (src: string) => extractGoDataSources(src.split("\n")).filter((d) => d.kind.startsWith("queue")).map((d) => `${d.kind} ${d.name} ${d.target}`);

describe("AWS SDK v2 SQS and SNS", () => {
  const imports = `import ("github.com/aws/aws-sdk-go-v2/service/sqs"; "github.com/aws/aws-sdk-go-v2/service/sns")`;
  it("reads the queue and topic the input struct names", () => {
    expect(rows(`${imports}
const fixtureQueue = "https://sqs.example/fixtures"
func a() {
	client.SendMessage(ctx, &sqs.SendMessageInput{ QueueUrl: aws.String(fixtureQueue), MessageBody: aws.String("x") })
	out, _ := client.ReceiveMessage(ctx, &sqs.ReceiveMessageInput{
		QueueUrl: aws.String("https://sqs.example/fixtures"),
	})
	c.Publish(ctx, &sns.PublishInput{ TopicArn: aws.String("arn:goals"), Message: aws.String("g") })
}`)).toEqual([
      "queue-publish AWS: SendMessage https://sqs.example/fixtures",
      "queue-consume AWS: ReceiveMessage https://sqs.example/fixtures",
      "queue-publish AWS: Publish arn:goals",
    ]);
  });
  it("reads an input built into a local, and ignores a file without the SDK", () => {
    expect(rows(`${imports}
func a() {
	in := &sqs.SendMessageInput{ QueueUrl: aws.String("q1") }
	client.SendMessage(ctx, in)
}`)).toEqual(["queue-publish AWS: SendMessage q1"]);
    expect(rows(`func a() { client.SendMessage(ctx, &sqs.SendMessageInput{ QueueUrl: aws.String("q1") }) }`)).toEqual([]);
  });
});

describe("Go MQTT clients (paho)", () => {
  it("marks Publish and Subscribe topics as MQTT, only in a file that imports paho", () => {
    const mqtt = extractGoDataSources(`import mqtt "github.com/eclipse/paho.mqtt.golang"
func a() {
	client.Subscribe("stadium/+/score", 0, onScore)
	client.Publish("stadium/home/score", 0, false, "2")
}`.split("\n")).filter((d) => d.kind.startsWith("queue")).map((d) => [d.kind, d.target, d.topicSyntax]);
    expect(mqtt).toEqual([["queue-consume", "stadium/+/score", "mqtt"], ["queue-publish", "stadium/home/score", "mqtt"]]);
    expect(rows(`func a() { client.Publish("stadium/home/score", 0, false, "2") }`)).toEqual([]);
  });
  it("reads a constant of the file, SubscribeMultiple's map keys, and leaves a lowercase variable out", () => {
    const rowsOf = (body: string) => extractGoDataSources(`import mqtt "github.com/eclipse/paho.mqtt.golang"\nconst scores = "league/scores"\n${body}`.split("\n")).filter((d) => d.kind.startsWith("queue")).map((d) => [d.kind, d.target, d.targetRef]);
    expect(rowsOf(`func a(topic string) {
	client.Publish(scores, 0, false, "2")
	client.Publish(topic, 0, false, "2")
	client.Publish(topics.Cards, 0, false, "2")
	client.SubscribeMultiple(map[string]byte{
		"league/a": 0,
		scores:     1,
	}, nil)
}`)).toEqual([
      ["queue-publish", "league/scores", undefined],
      ["queue-publish", null, "topics.Cards"],
      ["queue-consume", "league/a", undefined],
      ["queue-consume", "league/scores", undefined],
    ]);
  });
});

describe("Go: a hub beside the MQTT client", () => {
  it("leaves its own Publish and Subscribe, which take no quality of service", () => {
    const targets = (body: string) => extractGoDataSources(`import mqtt "github.com/eclipse/paho.mqtt.golang"\n${body}`.split("\n")).filter((d) => d.kind.startsWith("queue")).map((d) => d.target);
    expect(targets(`func a() {
	hub.Publish("score", msg)
	hub.Publish("kickoff")
	hub.Subscribe("score", onScore)
	hub.Publish(topics.Cards, msg); count(a, b, c)
	hub.Publish("kickoff", Event{Club: "a", Goals: 1})
	hub.Publish("kickoff", map[string]any{"club": "a", "goals": 1})
	hub.Publish("kickoff", []int{1, 2})
	hub.Publish("kickoff", "a,b,c")
	hub.Publish("kickoff",
		msg, // one, two
	)
	hub.Subscribe("kickoff", func(e Event) {
		count(e, 1, 2)
	})
	client.Publish("stadium/home/score", byte(1), false, msg)
	client.Publish("score/home", byte(cfg.QoS()), false, msg)
	client.Publish("score/away", byte(int(q)), false, msg)
	client.Subscribe("score/cards", byte(s.level(1)), onCard)
	client.Subscribe("stadium/home/cards", // yellow and red
		0, onCard)
	hub.Publish("kickoff", msg); client.Publish("score/late", 0, false, msg)
	client.Subscribe("score/long", 0, func(c mqtt.Client, m mqtt.Message) {
		one()
		two()
		three()
		four()
		five()
		six()
		seven()
		eight()
	})
}`)).toEqual(["stadium/home/score", "score/home", "score/away", "score/cards", "stadium/home/cards", "score/late", "score/long"]);
  });
});

describe("Go Dapr pub/sub (go-sdk)", () => {
  const dapr = (src: string) => extractGoDataSources(src.split("\n")).filter((d) => d.kind.startsWith("queue")).map((d) => `${d.kind} ${d.name} ${d.target} ${d.entity} ${d.line}`);
  it("reads PublishEvent and AddTopicEventHandler", () => {
    expect(dapr(`import (
	dapr "github.com/dapr/go-sdk/client"
	"github.com/dapr/go-sdk/service/common"
)
const playerTopic = "player-signed"
func create(ctx context.Context, client dapr.Client) {
	client.PublishEvent(ctx, "pubsub", "club-created", data)
	client.PublishEvent(ctx, "pubsub", playerTopic, data)
}
func serve(s common.Service) {
	s.AddTopicEventHandler(&common.Subscription{
		PubsubName: "pubsub",
		Topic:      "club-created",
		Route:      "/clubs",
	}, onClub)
}`)).toEqual([
      "queue-publish Dapr: PublishEvent club-created club-created 7",
      "queue-publish Dapr: PublishEvent player-signed player-signed 8",
      "queue-consume Dapr: AddTopicEventHandler club-created club-created 11",
    ]);
  });
  it("reads nothing without the go-sdk imported", () => {
    expect(dapr(`func f() { garage.PublishEvent(ctx, "pubsub", "car-parked", data) }`)).toEqual([]);
  });
});
