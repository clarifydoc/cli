/** Classes for the crates that read out of a class which service of a contract it serves. */

const classOf = (at, fields) => ({ name: `Class${at}`, extends: null, implements: [], properties: [], ...fields });

/** Supertypes that a contract's compiler makes for one language or another, and near misses of each. */
const BASES = [
  ...["TransfersGrpc.TransfersImplBase", "league.TransfersGrpc.TransfersImplBase", "TransfersGrpcKt.TransfersCoroutineImplBase", "TransfersGrpc.TransfersCoroutineImplBase", "TransfersGrpc.FixturesImplBase", "TransfersGrpc.TransfersBase", "TransfersGrpc.TransfersImplBase<Club>"],
  ...["TransfersGrpc.TransfersImplBase<Club>.Inner", "TransfersGrpc.TransfersImplBase\n<Club>", "Transfers<\nClub>.TransfersGrpc.TransfersImplBase", "GrpcGrpc.GrpcImplBase", "Transfers-Grpc.GrpcImplBase", "TransfersImplBase", "CoroutineGrpc.CoroutineImplBase", "CoroutineGrpc.CoroutineCoroutineImplBase"],
  ...["Transfers.TransfersBase", "league.Transfers.TransfersBase", "Transfers.FixturesBase", "Transfers.TransfersBase<Club>", "TransfersBase", ".Transfers.TransfersBase", "Base.BaseBase", "Transfers.TransfersBase "],
  ...["transfers_pb2_grpc.TransfersServicer", "TransfersServicer", "league.TransfersServicer", "transfersServicer", "Servicer", "transfers_pb2.TransfersServicer", "transfers_pb2_grpc.TransfersServicer[Club]", "TServicer"],
  ...["league::Transfers::Service", "Transfers::Service", "::Transfers::Service", "Transfers::Services", "Service", "::Service", "league::Transfers::Service<Club>", "league.Transfers::Service"],
  ...["Transfers.Iface", "Transfers.AsyncIface", "Transfers.IAsync", "league.Transfers.Iface", "league:Transfers.Iface", "transfers.Iface", "league-Transfers.Iface", "Transfers.Iface<Club>", "Transfers.Iface.Inner", "Iface", "Transfers.Iface\n", "Transfers<Club>.Iface"],
  ...["", "Transfers", "Tränsfers.Iface", "TränsfersGrpc.TränsfersImplBase"],
];

/** One class for each supertype alone, some with several, and some with a service that they are registered with. */
export const SERVICE_CLASSES = [
  ...BASES.map((base) => ({ extends: base })),
  { implements: ["Closeable", "Transfers.Iface"] },
  { extends: "Fixtures.Iface", implements: ["Transfers.Iface"] },
  { extends: "", implements: ["", "transfers_pb2_grpc.TransfersServicer"] },
  { extends: "Fixtures.Iface", implements: ["TransfersGrpc.TransfersImplBase", "Transfers.TransfersBase", "TransfersServicer", "Transfers::Service"] },
  { extends: "TransfersGrpc.FixturesImplBase", implements: ["ClubsGrpc.ClubsImplBase"] },
  { extends: "Transfers.FixturesBase", implements: ["Clubs.ClubsBase"] },
  { grpcService: "Transfers" },
  { grpcService: "" },
  { grpcService: "", extends: "Fixtures.Iface" },
  { grpcService: "Transfers", extends: "Fixtures.Iface" },
  { grpcService: "Transfers", implements: ["FixturesServicer"] },
].map((fields, at) => classOf(at, fields));

const field = (name, type, markers) => ({ name, type, visibility: null, isStatic: false, isReadonly: false, ...(markers && { markers }) });
const EMBEDDED = ["pb.UnimplementedTransfersServer", "UnimplementedTransfersServer", "*pb.UnimplementedTransfersServer", "**pb.UnimplementedTransfersServer", "pb.UnimplementedServer", "pb.UnsafeTransfersServer", "pb.UnimplementedTransfersServer2", "league/pb.UnimplementedTransfersServer", "pbUnimplementedTransfersServer"];

/** The same by the types that a struct embeds. */
export const SERVICE_STRUCTS = [
  ...EMBEDDED.map((type) => ({ properties: [field("server", type, ["embedded"])] })),
  { properties: [field("UnimplementedTransfersServer", null, ["embedded"])] },
  { properties: [field("*UnimplementedTransfersServer", null, ["exported", "embedded"])] },
  { properties: [field("UnimplementedTransfersServer", "", ["embedded"])] },
  { properties: [field("server", "pb.UnimplementedTransfersServer")] },
  { properties: [field("server", "pb.UnimplementedTransfersServer", ["exported"])] },
  { properties: [field("club", "Club", ["embedded"]), field("server", "pb.UnimplementedTransfersServer", ["embedded"]), field("other", "pb.UnimplementedFixturesServer", ["embedded"])] },
  { properties: [field("server", "pb.UnimplementedTransfersServer", ["embedded"])], grpcService: "Fixtures" },
  { properties: [field("club", "Club", ["embedded"])], grpcService: "Fixtures" },
  { extends: "Transfers.Iface" },
].map((fields, at) => classOf(at, fields));
