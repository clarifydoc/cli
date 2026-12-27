import { FORMS, SHARED_TYPES, STEPS, USES } from "../../link-plugins/tests/written-types.mjs";

/** Wrappers of one value and of streams, with bounds and packages; near misses of each. */
const TYPES = [
  ...["Mono<Club>", "Flux<Club>", "CompletableFuture<Club>", "CompletionStage<Club>", "Optional<Club>", "Stream<Club>", "Deferred<Club>", "Flow<Club>", "Box<Club>", "reactor.core.publisher.Mono<Club>", ".Mono<Club>", "1x.Mono<Club>", " Mono <Club> ? ", "Mono<Club>??"],
  ...["Mono<? extends Club>", "Mono<?super Club>", "Mono<? extendsClub>", "Mono<?>", "Mono<out Club>", "Mono<outClub>", "Mono<out\nClub>", "Mono<in Club>", "Mono<List<Club>>", "Mono<Club?>", "Mono<Club, Boot>", "Mono<league.Club>", "Mono<>", "Mono< Club >", "List<? extends Club>", "MutableList<out Club>"],
];

export const worlds = [{ files: [{ path: "Kits.java" }, { path: "Kits.kt" }], ask: [["valueTakes", ["java", "kotlin"], STEPS, FORMS], ["collectionElementOf", ["java", "kotlin"], [...SHARED_TYPES, ...TYPES], USES]] }];
