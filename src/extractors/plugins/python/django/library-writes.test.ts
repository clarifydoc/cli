import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../../core/analyzer.js";
import { loadReportSummary } from "../../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../../types/analysis.js";

/**
 * What DRF's library code does that no project line says (real-repo FP: a ModelViewSet's POST / PUT / DELETE routes
 * reached no table they write, a `serializer.data` ran no `get_<field>` method, a `serializer.save()` wrote nothing).
 */
const FILES: Record<string, string> = {
  "requirements.txt": "django==5.0\ndjangorestframework==3.15\n",
  "config/settings.py": `ROOT_URLCONF = "config.urls"\nINSTALLED_APPS = ["league"]\n`,
  "config/urls.py": `from django.urls import include, path
from rest_framework.routers import DefaultRouter
from league.views import CarViewSet, ClubViewSet, GarageViewSet, ShedViewSet, MixedViewSet, LeagueView, NewPlayerView, SquadView, SignupView, BadgeView, TableView

router = DefaultRouter()
router.register(r"cars", CarViewSet)
router.register(r"clubs", ClubViewSet)
router.register(r"garages", GarageViewSet)
router.register(r"sheds", ShedViewSet, basename="shed")
router.register(r"mixed", MixedViewSet, basename="mixed")

urlpatterns = [
    path("api/", include(router.urls)),
    path("players/", NewPlayerView.as_view()),
    path("squad/", SquadView.as_view()),
    path("signup/", SignupView.as_view()),
    path("badges/", BadgeView.as_view()),
    path("table/", TableView.as_view()),
    path("league/", LeagueView.as_view()),
]
`,
  "league/models.py": `from django.db import models


class Club(models.Model):
    name = models.CharField(max_length=100)


class Player(models.Model):
    club = models.ForeignKey(Club, related_name="players", on_delete=models.CASCADE)


class Car(models.Model):
    name = models.CharField(max_length=100)


class Garage(models.Model):
    name = models.CharField(max_length=100)


class Badge(models.Model):
    label = models.CharField(max_length=100)


class Standing(models.Model):
    points = models.IntegerField()
`,
  "league/serializers.py": `from rest_framework import serializers
from league.models import Badge, Car, Club, Garage, Player, Standing


class ClubSerializer(serializers.ModelSerializer):
    size = serializers.SerializerMethodField()
    rank = serializers.SerializerMethodField(method_name="current_rank")

    class Meta:
        model = Club
        fields = "__all__"

    def get_size(self, obj):
        return Player.objects.filter(club=obj).count()

    def current_rank(self, obj):
        return Standing.objects.filter(points__gt=0).count()

    def get_unused(self, obj):
        return Garage.objects.count()


class CarSerializer(serializers.ModelSerializer):
    class Meta:
        model = Car
        fields = "__all__"


class PlayerSerializer(serializers.ModelSerializer):
    class Meta:
        model = Player
        fields = "__all__"


class BadgeSerializer(serializers.ModelSerializer):
    class Meta:
        model = Badge
        fields = "__all__"

    def create(self, validated_data):
        return validated_data


class LeagueSerializer(serializers.Serializer):
    clubs = ClubSerializer(many=True)
    label = serializers.CharField()


class PlainSerializer(serializers.Serializer):
    label = serializers.CharField()

    class Meta:
        model = Garage
`,
  "league/views.py": `from rest_framework import generics, viewsets
from rest_framework.response import Response
from rest_framework.views import APIView
from league.models import Car, Club, Garage, Player
from league.serializers import BadgeSerializer, CarSerializer, ClubSerializer, LeagueSerializer, PlainSerializer, PlayerSerializer


class CarViewSet(viewsets.ModelViewSet):
    queryset = Car.objects.all()
    serializer_class = CarSerializer


class ClubViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = Club.objects.all()
    serializer_class = ClubSerializer


class GarageViewSet(viewsets.ModelViewSet):
    queryset = Garage.objects.all()

    def create(self, request):
        return Response({"made": True})


class ShedViewSet(viewsets.ModelViewSet):
    def get_queryset(self):
        return Garage.objects.filter(name="x")


class MixedViewSet(viewsets.ModelViewSet):
    def get_queryset(self):
        return Car.objects.filter(pk__in=Garage.objects.values("pk"))


class LeagueView(APIView):
    def get(self, request):
        return Response(LeagueSerializer({"clubs": [], "label": "x"}).data)


class NewPlayerView(generics.CreateAPIView):
    queryset = Player.objects.all()
    serializer_class = PlayerSerializer


class SquadView(APIView):
    def get(self, request):
        club = Club.objects.first()
        return Response(ClubSerializer(club).data)


class SignupView(APIView):
    def post(self, request):
        serializer = ClubSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response({"ok": True})


class BadgeView(APIView):
    def post(self, request):
        serializer = BadgeSerializer(data=request.data)
        serializer.is_valid()
        serializer.save()
        plain = PlainSerializer(data=request.data)
        plain.save()
        return Response(plain.data)


class TableView(APIView):
    def get(self, request):
        result = Response({"a": 1})
        return Response(result.data)
`,
};

describe("DRF library effects", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-drf-library-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
      await writeFile(join(dir, "app", rel), text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 180_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const flows = (effect: string) =>
    (summary.dataFlows ?? []).filter((f) => f.entryKind === "route" && f.effect === effect).map((f) => `${f.entryLabel} ${f.resource}`).sort();

  it("a viewset action the project does not write saves into its queryset's model", () => {
    const writes = flows("db-write");
    expect(writes).toContain("POST /api/cars/ Car");
    expect(writes).toContain("PUT /api/cars/{pk}/ Car");
    expect(writes).toContain("PATCH /api/cars/{pk}/ Car");
    expect(writes).toContain("DELETE /api/cars/{pk}/ Car");
    // A read-only viewset, a list and a create the project replaced write nothing.
    expect(writes.filter((w) => w.includes("/api/clubs/"))).toEqual([]);
    expect(writes).not.toContain("GET /api/cars/ Car");
    expect(writes).not.toContain("POST /api/garages/ Garage");
    expect(writes).toContain("DELETE /api/garages/{pk}/ Garage");
  });

  it("a generic view's verb writes its queryset's model", () => {
    expect(flows("db-write")).toContain("POST /players/ Player");
  });

  it("serializer.save() writes Meta.model unless the project's create runs instead", () => {
    const writes = flows("db-write");
    expect(writes).toContain("POST /signup/ Club");
    // BadgeSerializer's own `create` runs; a plain Serializer has no Meta.model table.
    expect(writes).not.toContain("POST /badges/ Badge");
    expect(writes).not.toContain("POST /badges/ Garage");
  });

  it("serializer.data runs the method fields' methods", () => {
    const reads = flows("db-read");
    // `size` → get_size, `rank` → current_rank (method_name=); `get_unused` names no field.
    expect(reads).toContain("GET /squad/ Player");
    expect(reads).toContain("GET /squad/ Standing");
    expect(reads.filter((r) => r.endsWith(" Garage") && r.includes("/squad/"))).toEqual([]);
    // A read-only viewset's list serializes through its serializer_class.
    expect(reads).toContain("GET /api/clubs/ Player");
    // `.data` of a response is no serializer's.
    expect(reads.filter((r) => r.startsWith("GET /table/"))).toEqual([]);
  });

  it("a viewset whose model only get_queryset names writes that model; two models are no model", () => {
    const writes = flows("db-write");
    expect(writes).toContain("POST /api/sheds/ Garage");
    expect(writes).toContain("DELETE /api/sheds/{pk}/ Garage");
    expect(writes.filter((w) => w.includes("/api/mixed/"))).toEqual([]);
  });

  it("a nested serializer field runs the child's method fields", () => {
    const reads = flows("db-read");
    expect(reads).toContain("GET /league/ Player");
    expect(reads).toContain("GET /league/ Standing");
  });
});

/** A ModelSerializer over `Club` with the given body, and the ViewSet and generic view that save through it. */
const CLUB_SAVES: Record<string, string> = {
  Plain: "",
  // Bodies that write another table and nothing of the view's model.
  Signing: `
    def create(self, validated_data):
        return Player.objects.create(**validated_data)`,
  Transfer: `
    def update(self, instance, validated_data):
        Player.objects.filter(club=instance).update(**validated_data)
        return instance`,
  Loan: `
    def save(self, **kwargs):
        return Player.objects.create(**self.validated_data)`,
  Checked: `
    def create(self, validated_data):
        names = [str(n) for n in validated_data.pop("names", [])]
        club = Club.objects.filter(name__in=names).first()
        if club is None:
            raise serializers.ValidationError("no club")
        with transaction.atomic():
            player = Player(name=names[0], club=club)
            player.save()
        return player`,
  // Bodies that still save the view's model, or may.
  Super: `
    def create(self, validated_data):
        club = super().create(validated_data)
        Player.objects.create(club=club)
        return club`,
  Retry: `
    def create(self, validated_data):
        def run():
            return super(RetrySerializer, self).create(validated_data)
        Player.objects.create()
        return retry(run)`,
  Meta: `
    def create(self, validated_data):
        Player.objects.create()
        club = self.Meta.model(**validated_data)
        club.save()
        return club`,
  Helper: `
    def create(self, validated_data):
        Player.objects.create()
        return self._keep(validated_data)

    def _keep(self, data):
        return super().create(data)`,
  Rename: `
    def update(self, instance, validated_data):
        Player.objects.create()
        instance.name = validated_data["name"]
        instance.save()
        return instance`,
  Service: `
    def create(self, validated_data):
        Player.objects.create()
        return register(validated_data)`,
  Alias: `
    def create(self, validated_data):
        return Side.objects.create(**validated_data)`,
  Child: `
    def create(self, validated_data):
        return YouthClub.objects.create(**validated_data)`,
  Manager: `
    def create(self, validated_data):
        club = Club.objects.register(name=validated_data["name"])
        return Player.objects.create(club=club)`,
  Chain: `
    def create(self, validated_data):
        club = Club.objects.opened(validated_data["name"]).first()
        return Player.objects.create(club=club)`,
  Second: `
    def create(self, validated_data):
        club = Club.published.create(name=validated_data["name"])
        return Player.objects.create(club=club)`,
  Build: `
    def create(self, validated_data):
        club = Club.build(validated_data["name"])
        return Player.objects.create(club=club)`,
  Local: `
    def create(self, validated_data):
        name = validated_data.pop("name")
        Player.objects.create()
        return register(name)`,
  Data: `
    def save(self, **kwargs):
        data = self.validated_data
        Player.objects.create()
        return register(data)`,
  Other: `
    def create(self, validated_data):
        saver = PlainSerializer(data={})
        saver.save()
        return Player.objects.create()`,
  After: `
    def create(self, validated_data):
        return Player.objects.create()

    def save(self, **kwargs):
        saved = super().save(**kwargs)
        Club.published.create(name=saved.name)
        return saved`,
};
const CLUB_SAVE_NAMES = Object.keys(CLUB_SAVES);

const OWN_CODE_FILES: Record<string, string> = {
  "requirements.txt": "django==5.0\ndjangorestframework==3.15\n",
  "config/settings.py": `ROOT_URLCONF = "config.urls"\nINSTALLED_APPS = ["league"]\n`,
  "config/urls.py": `from django.urls import include, path
from rest_framework.routers import DefaultRouter
from league import views

router = DefaultRouter()
${CLUB_SAVE_NAMES.map((n) => `router.register(r"${n.toLowerCase()}", views.${n}ViewSet)`).join("\n")}

urlpatterns = [
    path("api/", include(router.urls)),
${CLUB_SAVE_NAMES.map((n) => `    path("new/${n.toLowerCase()}/", views.${n}CreateView.as_view()),`).join("\n")}
${["Helper", "Shared", "Nested", "Spare", "Idle", "OwnList", "Make", "Hooks", "Handed", "Silent", "Builder", "Same", "Pair", "Wrapped"].map((n) => `    path("view/${n.toLowerCase()}/", views.${n}View.as_view()),`).join("\n")}
]
`,
  "league/models.py": `${FILES["league/models.py"]!}\n\nclass YouthClub(Club):\n    age = models.IntegerField()\n\n\nclass Side(models.Model):\n    name = models.TextField()\n`,
  "league/serializers.py": `from django.db import transaction
from rest_framework import serializers
from league.models import Club, Player, YouthClub
from league.models import Club as Side
from league.office import register, retry
${CLUB_SAVE_NAMES.map((n) => `

class ${n}Serializer(serializers.ModelSerializer):
    class Meta:
        model = Club
        fields = "__all__"
${CLUB_SAVES[n]}
`).join("")}`,
  "league/office.py": `def register(data):\n    return data\n\n\ndef retry(run):\n    return run()\n`,
  "league/views.py": `from rest_framework import generics, mixins, viewsets
from rest_framework.response import Response
from league import serializers
from league.base import UpdateAPIView as OfficeUpdateView
from league.models import Badge, Car, Club, Garage
${CLUB_SAVE_NAMES.map((n) => `

class ${n}ViewSet(viewsets.ModelViewSet):
    queryset = Club.objects.all()
    serializer_class = serializers.${n}Serializer


class ${n}CreateView(generics.CreateAPIView):
    queryset = Club.objects.all()
    serializer_class = serializers.${n}Serializer
`).join("")}

class PageMixin:
    def _shared(self, request):
        return self.list(request)


class HelperView(mixins.ListModelMixin, generics.GenericAPIView):
    queryset = Badge.objects.all()

    def get(self, request):
        return self._first(request)

    def _first(self, request):
        return self._second(request)

    def _second(self, request):
        return self._first(request) or self.list(request)


class SharedView(PageMixin, mixins.ListModelMixin, generics.GenericAPIView):
    queryset = Badge.objects.all()

    def get(self, request):
        return self._shared(request)


class NestedView(mixins.ListModelMixin, generics.GenericAPIView):
    queryset = Badge.objects.all()

    def get(self, request):
        def run():
            return self.list(request)
        return run()


class SpareView(mixins.ListModelMixin, generics.GenericAPIView):
    queryset = Badge.objects.all()

    def get(self, request):
        def spare():
            return self.list(request)
        return Response({})


class IdleView(mixins.ListModelMixin, generics.GenericAPIView):
    queryset = Badge.objects.all()

    def get(self, request):
        return Response({})

    def _page(self, request):
        return self.list(request)


class OwnListView(mixins.ListModelMixin, generics.GenericAPIView):
    queryset = Badge.objects.all()

    def get(self, request):
        return self._page(request)

    def _page(self, request):
        return self.list(request)

    def list(self, request):
        return Response({})


class MakeView(mixins.CreateModelMixin, generics.GenericAPIView):
    queryset = Badge.objects.all()

    def post(self, request):
        return self._make(request)

    def _make(self, request):
        return self.create(request)


class HooksView(generics.ListCreateAPIView):
    def get_queryset(self):
        return Garage.objects.filter(name="x")

    def perform_create(self, serializer):
        Car.objects.create(name="x")


class HandedView(generics.CreateAPIView):
    queryset = Garage.objects.all()

    def post(self, request):
        return super().post(request)


class SilentView(generics.CreateAPIView):
    queryset = Garage.objects.all()

    def post(self, request):
        return Response({})


class BuilderView(generics.CreateAPIView):
    queryset = Club.objects.all()
    serializer_class = serializers.SigningSerializer

    def get_serializer(self, *args, **kwargs):
        return serializers.PlainSerializer(*args, **kwargs)


class SameView(generics.CreateAPIView):
    queryset = Club.objects.all()
    serializer_class = serializers.SigningSerializer

    def get_serializer(self, *args, **kwargs):
        return serializers.SigningSerializer(*args, **kwargs)


class PairView(generics.CreateAPIView):
    queryset = Club.objects.all()
    serializer_class = serializers.SigningSerializer

    def get_serializer(self, *args, **kwargs):
        build, extra = self.serializer_class, {}
        return build(*args, **extra, **kwargs)


class WrappedView(OfficeUpdateView):
    queryset = Garage.objects.all()

    def put(self, request):
        return self.update(request)
`,
  "league/compat.py": "from rest_framework.generics import UpdateAPIView\n",
  "league/base.py": `from league.compat import UpdateAPIView as LibraryUpdateView


class UpdateAPIView(LibraryUpdateView):
    pass
`,
};

describe("DRF actions behind a view's own code, and a serializer's own create", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-drf-own-code-"));
    for (const [rel, text] of Object.entries(OWN_CODE_FILES)) {
      await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
      await writeFile(join(dir, "app", rel), text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 180_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const data = (route: string) =>
    [...new Set((summary.dataFlows ?? []).filter((f) => f.entryKind === "route" && f.entryLabel === route).map((f) => `${f.effect} ${f.resource}`))].sort();
  const writes = (route: string) => data(route).filter((d) => d.startsWith("db-write")).map((d) => d.slice("db-write ".length));

  it("a serializer whose own create writes another table does not write the view's model", () => {
    for (const route of ["POST /api/signing/", "POST /new/signing/", "POST /api/loan/", "POST /api/checked/", "PUT /api/transfer/{pk}/", "PATCH /api/transfer/{pk}/"]) {
      expect([route, writes(route)]).toEqual([route, ["Player"]]);
    }
    // The step it does not write is the library's.
    expect(writes("PUT /api/signing/{pk}/")).toEqual(["Club"]);
    expect(writes("POST /api/transfer/")).toEqual(["Club"]);
    expect(writes("DELETE /api/loan/{pk}/")).toEqual(["Club"]);
  });

  it("a create that hands on to super(), or may save the view's model, still writes it", () => {
    const kept = ["POST /api/plain/", "POST /api/super/", "POST /new/super/", "POST /api/retry/", "POST /api/meta/", "POST /api/helper/", "PUT /api/rename/{pk}/", "POST /api/service/", "POST /api/alias/", "POST /api/child/", ...["manager", "chain", "second", "build", "local", "data", "other", "after"].map((n) => `POST /api/${n}/`)];
    expect(kept.filter((route) => !writes(route).includes("Club"))).toEqual([]);
  });

  it("a library action is reached through the view's own methods and the functions nested in them", () => {
    expect(data("GET /view/helper/")).toEqual(["db-read Badge"]);
    expect(data("GET /view/shared/")).toEqual(["db-read Badge"]);
    expect(data("GET /view/nested/")).toEqual(["db-read Badge"]);
    expect(writes("POST /view/make/")).toEqual(["Badge"]);
  });

  it("runs no action behind a method or nested function nothing calls, nor one the project wrote itself", () => {
    const dispatched = (route: string) => (summary.symbolLinks ?? []).filter((l) => l.sourceSymbol === `route:${route}` && l.strategy === "dispatch:drf-action").map((l) => l.targetSymbol);
    expect(dispatched("GET /view/helper/")).toEqual(["HelperView"]);
    for (const route of ["GET /view/spare/", "GET /view/idle/", "GET /view/ownlist/"]) expect([route, dispatched(route)]).toEqual([route, []]);
  });

  it("a generic view's verb runs the hooks the project overrides, also behind its own verb's super()", () => {
    expect(data("GET /view/hooks/")).toEqual(["db-read Garage"]);
    expect(writes("POST /view/hooks/")).toEqual(["Car"]);
    expect(writes("POST /view/handed/")).toEqual(["Garage"]);
    expect(writes("POST /view/silent/")).toEqual([]);
  });

  it("a view building another serializer than its serializer_class does not run that class's create", () => {
    expect(writes("POST /view/builder/")).toEqual(["Club"]);
  });

  it("a view building its serializer_class in its own way still runs that class's create", () => {
    for (const route of ["POST /view/same/", "POST /view/pair/"]) expect([route, writes(route)]).toEqual([route, ["Club", "Player"]]);
  });

  it("a project class named like the library class it wraps keeps that class as its base", () => {
    expect(writes("PUT /view/wrapped/")).toEqual(["Garage"]);
  });
});

const ALLAUTH_FILES: Record<string, string> = {
  "requirements.txt": "django==5.0\ndjango-allauth==65.0\n",
  "config/settings.py": `ROOT_URLCONF = "config.urls"\nINSTALLED_APPS = ["league"]\n`,
  "config/urls.py": `from allauth.account import views as allauth_account_views
from allauth.account.views import SignupView, PasswordChangeView as ChangePassword
from django.urls import path

from league import account_views
from league import views as league_views

urlpatterns = [
    path("accounts/login/", allauth_account_views.login),
    path("accounts/signup/", SignupView.as_view()),
    path("accounts/password/change/", ChangePassword.as_view()),
    path("accounts/logout/", allauth_account_views.logout),
    path("clubs/login/", league_views.login),
    path("clubs/signup/", account_views.SignupView.as_view()),
]
`,
  "league/views.py": `def login(request):\n    return None\n`,
  "league/account_views.py": `from django.views import View


class SignupView(View):
    def post(self, request):
        return None
`,
};

describe("django-allauth views the project does not write", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-allauth-"));
    for (const [rel, text] of Object.entries(ALLAUTH_FILES)) {
      await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
      await writeFile(join(dir, "app", rel), text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 180_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("act on the user model by what the library does, and a project view of the same name does not", () => {
    const flows = (summary.dataFlows ?? []).filter((f) => f.entryKind === "route").map((f) => `${f.entryLabel} ${f.effect} ${f.resource}`).sort();
    expect(flows).toEqual([
      "/accounts/login/ db-read User",
      "/accounts/password/change/ db-write User",
      "/accounts/signup/ db-write User",
    ]);
  });
});

const ALLAUTH_INCLUDE_FILES: Record<string, string> = {
  "requirements.txt": "django==5.0\ndjango-allauth==65.0\n",
  "config/settings.py": `ROOT_URLCONF = "config.urls"\nINSTALLED_APPS = ["league", "allauth", "allauth.account"]\n`,
  "config/urls.py": `from django.urls import include, path

from league import views as league_views

urlpatterns = [
    path("accounts/", include("allauth.urls")),
    path("club-accounts/", include("allauth.account.urls")),
    path("clubs/login/", league_views.login),
    path("garage/", include("league.urls")),
]
`,
  "league/urls.py": `from django.urls import path

from . import views

urlpatterns = [
    path("login/", views.login),
]
`,
  "league/views.py": `def login(request):
    return None
`,
};

describe("django-allauth include(\"allauth.urls\")", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-allauth-include-"));
    for (const [rel, text] of Object.entries(ALLAUTH_INCLUDE_FILES)) {
      await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
      await writeFile(join(dir, "app", rel), text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 180_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("mounts the account routes that act on the user model, and a project view of the same name does not", () => {
    const flows = (summary.dataFlows ?? []).filter((f) => f.entryKind === "route").map((f) => `${f.entryLabel} ${f.effect} ${f.resource}`).sort();
    expect(flows).toEqual([
      "/accounts/login/ db-read User",
      "/accounts/password/change/ db-write User",
      "/accounts/password/reset/ db-read User",
      "/accounts/password/reset/key/{uidb36}-{key}/ db-write User",
      "/accounts/password/set/ db-write User",
      "/accounts/signup/ db-write User",
      "/club-accounts/login/ db-read User",
      "/club-accounts/password/change/ db-write User",
      "/club-accounts/password/reset/ db-read User",
      "/club-accounts/password/reset/key/{uidb36}-{key}/ db-write User",
      "/club-accounts/password/set/ db-write User",
      "/club-accounts/signup/ db-write User",
    ]);
    const routes = (summary.routeMap ?? []).map((r) => r.path);
    expect(routes).toContain("/clubs/login/");
    expect(routes).toContain("/garage/login/");
    expect(flows.some((f) => f.startsWith("/clubs/login/") || f.startsWith("/garage/login/"))).toBe(false);
  });
});
