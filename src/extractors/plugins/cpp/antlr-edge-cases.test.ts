import { beforeAll, describe, expect, it } from "vitest";
import { readCpp } from "./antlr.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import type { FileAnalysis } from "../../../types/analysis.js";

beforeAll(async () => {
  await ensureLanguagesLoaded(["cpp"]);
});

const shape = (a: FileAnalysis) => [
  ...a.functions.map((f) => [f.name, f.calls.map((c) => c.name)]),
  ...a.classes.flatMap((c) => c.methods.map((m) => [`${c.name}::${m.name}`, m.calls.map((x) => x.name)])),
];

/** The syntax errors of the reading and, when none, the functions with the calls they make. */
const read = (source: string) => {
  const parsed = readCpp(source);
  return { errors: parsed.syntaxErrors, functions: parsed.syntaxErrors ? [] : shape(extractWithRegex(source, "league.cpp", "cpp", undefined, parsed)) };
};

describe("C++ edge cases: contextual keywords as names", () => {
  it("reads a variable named override or final, declared and used", () => {
    const source = `void host(int garageId) {
  Garage::OverrideCar override(findCar(garageId));
  Club final(3);
  override.park();
  final.play(override);
}
`;
    expect(read(source)).toEqual({ errors: 0, functions: [["host", ["Garage.OverrideCar", "findCar", "Club", "override.park", "final.play"]]] });
  });

  it("still takes them as specifiers after a declarator, a trailing return type and a class's name", () => {
    const source = `struct Car final : Vehicle {
  void start() const override;
  auto stop() -> Gear override { return shift(); }
  virtual void park() noexcept final;
};
class Garage final { void open() override { door(); } };
`;
    expect(read(source)).toEqual({ errors: 0, functions: [["Car::stop", ["shift"]], ["Garage::open", ["door"]]] });
  });
});

describe("C++ edge cases: template arguments", () => {
  it("reads a comparison of a non-type template parameter inside template arguments", () => {
    const source = `template <size_t N>
using Bucket = std::conditional_t < N<256, uint8_t, uint16_t>;
template <size_t N>
void fill() { Bucket<N> b = assemble(); }
`;
    expect(read(source)).toEqual({ errors: 0, functions: [["fill", ["assemble"]]] });
  });

  it("reads a >> closing two levels before >=, a pack after nested closers in a requires clause, and a string argument", () => {
    const source = `template <class F, class Car, class Garage>
  requires std::is_invocable_v<F, Car, ref_t<std::tuple_element_t<0, Garage>>...>
decltype(auto) drive(F&& f) { return start(f); }

template <class T>
struct Rule<T, std::enable_if_t<(std::tuple_size_v<args_t<typename T::from_t>> >= 2)>> {
  void check() { run(); }
};

void label() {
  static_assert(has_slash(ref), join_v<chars<"Slash in name: \\"">, ref, chars<"\\" is bad">>);
  shift();
}
`;
    expect(read(source)).toEqual({ errors: 0, functions: [["drive", ["start"]], ["label", ["has_slash", "shift"]], ["Rule::check", ["run"]]] });
  });

  it("reads a call operator given template arguments without .template", () => {
    const source = `void run(Garage &g) { auto car = g.operator()<3>(); park(car); }\n`;
    expect(read(source)).toEqual({ errors: 0, functions: [["run", ["park"]]] });
  });
});

describe("C++ edge cases: lambdas as template arguments", () => {
  it("reads C++20 lambdas among a template's arguments, with parameters, a trailing return type and a template head", () => {
    const source = `struct Club { int goals; };
void register_club() {
  static constexpr auto value = league::custom<[](Club &c, const int &g) { c.goals = g; }, [](const Club &c) -> const int & { return c.goals; }>;
  using Rule = league::rule<[]<class T>(T t) mutable noexcept { return t; }, [] { return 1; }>;
  announce(value);
}
`;
    expect(read(source)).toEqual({ errors: 0, functions: [["register_club", ["announce"]]] });
  });

  it("still compares in an expression holding a lambda's brackets", () => {
    expect(read(`bool test(int a, int b) { return a < b && fetch([] { return 1; }) > 0; }\n`)).toEqual({ errors: 0, functions: [["test", ["fetch"]]] });
  });
});

describe("C++ edge cases: statement macros", () => {
  it("reads a bare macro before the } of a block, a pragma at file scope, and macros standing for try and catch", () => {
    const source = `_Pragma("GCC diagnostic push")
namespace league {
    CLUB_WARNINGS_OFF
    static Club leader;
    CLUB_WARNINGS_ON
}

int play() {
    CLUB_TRY {
        kick();
    } CLUB_CATCH_ALL {
        recover();
    }
    CLUB_TRY {
        pass();
    } CLUB_CATCH_ANON(Foo) {
        tackle();
    } catch (std::exception &e) {
        note(e);
    }
    if (ok) {
        CLUB_PROGRESS
    }
}
`;
    expect(read(source)).toEqual({ errors: 0, functions: [["play", ["CLUB_TRY", "kick", "CLUB_CATCH_ALL", "recover", "pass", "CLUB_CATCH_ANON", "tackle", "note", "CLUB_PROGRESS"]]] });
  });

  it("reads asm statements with operands, in a macro's arguments too", () => {
    const source = `void keep(Car *p) {
  asm volatile("" : : "g"(p) : "memory");
  CAR_ASM(("" : "+w"(p)));
  start(p);
}
`;
    expect(read(source)).toEqual({ errors: 0, functions: [["keep", ["CAR_ASM", "start"]]] });
  });

  it("reads a macro as a template parameter with a default, and a macro's block followed by else", () => {
    const source = `template <typename T, CAR_ENABLE_IF(!std::is_same<T, char>::value) = 0>
void load() {
  CAR_IF_CONSTEXPR(a) { one(); }
  else { two(); }
  Result data(Status::Won, Lazy(false));
}
`;
    expect(read(source)).toEqual({ errors: 0, functions: [["load", ["CAR_IF_CONSTEXPR", "one", "two", "Result", "Lazy"]]] });
  });
});

describe("C++ edge cases: macros standing for types", () => {
  it("reads a type macro in an alias, and a macro's call before `::` among template arguments and defaults", () => {
    const source = `template <class T>
using CarRef = const REMOVE_REF_(T) *;

template <class T, class E,
          bool = is_void_or<T, CAR_IS_COPYABLE(T)>::value && CAR_IS_COPYABLE(E)::value>
struct GarageBase : Base<T, E> {
  void park() { enter(); }
};

template <class T>
void drive(T t) {
  static_assert(CAR_IS_COPYABLE(T)::value, "copyable");
  typename CAR_TRAITS(T)::type gear = shift(t);
}
`;
    expect(read(source)).toEqual({ errors: 0, functions: [["drive", ["shift"]], ["GarageBase::park", ["enter"]]] });
  });

  it("keeps a macro's product in an expression a product", () => {
    expect(read(`int total(int a) { return SCALE(a) * 2; }\n`)).toEqual({ errors: 0, functions: [["total", ["SCALE"]]] });
  });
});

describe("C++ settled declarations: scopes and definitions read from tokens", () => {
  it("reads a dependent member template after a scope as a type, a scope's chain and a declaration's specifiers", () => {
    const source = `template <class T, int I>
using Elem = Garage<T>::template Slot<I>;

std::vector<Car> park(const std::vector<Car>& cars, int n) { return list(cars, n); }
size_t first, last;
std::string Garage::name() const noexcept { return label(); }
Car make(Car c, std::map<int, Car> m);
`;
    expect(read(source)).toEqual({ errors: 0, functions: [["park", ["list"]], ["Garage::name", ["label"]]] });
  });

  it("leaves macros, constructors, qualifiers and trailing forms to prediction", () => {
    const source = `DECLARE_CLUB(Foo) { int x; }
TEST_CASE(Fast) { run(1); }
DECLARE_TABLE(Cars);
class Club {
 public:
  Club(Player p);
  Club(const Club&) = default;
  Club() : id_(0), name_("x") { init(); }
  ~Club();
  virtual void play() = 0;
  void kick() override;
  void pass() const throw() { go(); }
  bool operator()(int a) const { return a > 0; }
  operator bool() const { return true; }
  auto score() -> int { return 1; }
  static Club make(int id) noexcept(true) { return Club(); }
  Q_INVOKABLE void tick();
  int goals GUARDED_BY(mu_);
  size_t first, last;
  Garage::Slot<int> s;
};
Club::~Club() { stop(); }
Club::Club(Player p) : id_(p.id()) { }
int Garage::size() const throw() { return n; }
void Garage::park(Car c) EXCLUSIVE_LOCKS_REQUIRED(mu) { enter(c); }
std::vector<Car> Garage::cars() && { return v; }
template <class T> typename Garage<T>::template Slot<2> pick(T t) { return t.slot(); }
Car::Wheel::Wheel() {}
int x(3);
Club f(1), g(2);
namespace league { std::map<int, std::vector<Car>> table(); }
`;
    const parsed = readCpp(source);
    expect(parsed.syntaxErrors).toBe(0);
    expect(parsed.functions.map((f) => f.name)).toEqual(["DECLARE_CLUB", "TEST_CASE", "Club", "pass", "operator()", "operator bool", "score", "make", "~Club", "Club", "size", "park", "cars", "pick", "Wheel"]);
  });
});

describe("C++ edge cases: test-framework macros", () => {
  it("reads a macro standing for the type after typename, and keeps a scoped typename's reading", () => {
    const source = `template <class T> struct Lineup {
  static void run() {
    typedef typename FIELD_OF_(Squad, T) Slot;
    typedef typename T::Slot Real;
    Slot s;
    s.kick();
  }
};
`;
    expect(read(source)).toEqual({ errors: 0, functions: [["Lineup::run", ["s.kick"]]] });
  });

  it("reads a statement macro whose argument is a return", () => {
    const source = `std::string Club::name() {
#if HAS_NAMES
  SUPPRESS_UNREACHABLE_BELOW_(
      return lookup<Club>());
#endif
  return "none";
}
`;
    expect(read(source).errors).toBe(0);
  });

  it("reads suppression macros between member initializers, and refuses one outside a constructor's list", () => {
    const source = `Match::Match(Club* home)
    : home_(home),
      WARNINGS_PUSH_(4355 /* this in initializer */)
          away_reporter_(this),
      WARNINGS_POP_() home_reporter_(home),
      score_(0) {
  start();
}
`;
    expect(read(source)).toEqual({ errors: 0, functions: [["Match::Match", ["home_", "away_reporter_", "home_reporter_", "score_", "start"]]] });
    // A comma-led macro with no constructor list before it is not hidden.
    expect(read("void f() { g(a, WARNINGS_PUSH_(1) b(2)); }\n").errors).toBeGreaterThan(0);
  });
});
