/** What imports write, for the rules by which one names a package: the shapes of each language, near misses of each, and capitals outside ASCII. */
export const IMPORT_SOURCES = [
  ...["", ".", "..", "/", "-", "_", ":", "league", "League", "LEAGUE_KIT", "League_Kit_pads", "_league", "-league", "9league", "league kit", "league-kit", " league", "league\n", "@league/kit"],
  ...["league/kit", "League/Kit/Pads", "./league", "../League", ".../league", "/league/kit", "league/", "league//kit", "pkg/league/kit", "pkg/League", "pkg/pkg/league", "pkg/", "pkg", "Pkg/league", "pkg/std/league", "pkg/9league"],
  ...["league.kit", "League.Kit.Pads", ".league", "league.", "league..kit", "League.Kit/Pads", "league/kit.pads", "league.kit.*", "9.league", "_league.kit", "league-kit.pads"],
  ...["League::Kit", "League::Kit::Pads", "::League", "League::", "League\\Kit\\Pads", "\\League\\Kit", "League:kit"],
  ...["league.h", "League.HPP", "League/Kit.h", "league.hxx", "league.hh", "league.hpp.h", "league.h/kit", "league.m", "League.mm", "league.M", "league.c", ".h", "vector", "h", "mm", "league-kit.h"],
  ...["league.zig", "League.Zig", ".zig", "zig", "kit/league.zig", "std", "Std", "std/league", "std.league", "standard", "builtin", "root", "roots", "system", "system/league", "systems", "core", "core.league", "etc.league", "object", "objects.league"],
  ...["league.r", "League.R", ".R", "r", "league.R.kit", "League.Rd", "kit/league.R"],
  ...["haxe", "sys", "js", "python", "php", "cpp", "cs", "java", "lua", "hl", "neko", "flash", "eval"].flatMap((name) => [name, `${name}.Kit`, `${name}s.Kit`]),
  ...["Haxe.Kit", "haxe_kit.Pads", "haxe/Kit"],
  // Capitals that have one small letter, two of them, and the one that is written differently at the end of a word.
  ...["KÜCHE", "Küche.Pfanne", "KÜCHE/PFANNE", "Küche::Pfanne", "Küche_Pfanne", "Über.kit", "İzmir", "İzmir.Kit", "Liga/İzmir", "Kit.İzmir", "ΛΙΓΚΑΣ", "ΛΙΓΚΑΣ/Σ", "ΛΙΓΚΑΣ.Σ", "Kit.ΛΙΓΚΑΣ", "ΣΣ.h", "KÜCHE.HPP", "L\u212Aeague", "LİGA_KIT"],
];
