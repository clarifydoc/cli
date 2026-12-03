import type { DataSourceInfo } from "../../../types/analysis.js";

/**
 * A request spec or integration test requests the app in-process by path —
 *
 *   post "/league/clubs/#{club.id}/transfers", params: { fee: 3 }, as: :json
 *   expect { delete "/league/clubs/#{club.id}" }.to change(Club, :count)
 *
 * — and the request runs the route's action. Each such request is an `api-call` at that path, so
 * the route linker joins it to the route (a test's link) and test reach goes on to the action.
 * Only in a test: an RSpec file (a top-level group) or a Rails integration / controller test; a
 * path is a string starting with `/` (a controller spec's `get :index` names no path), and a
 * statement that opens a block or names a target (`get "/x" do`, `get "/x", to: …`) is a route.
 *
 * A request may name its route by a URL helper instead (`get room_messages_url(room)`,
 * `delete session_path`): the row carries `routeName` (`room_messages`) and no target, and core
 * joins it to the route registered under that name (`resolveRouteNameRequests`). A helper name
 * is a bare identifier: `get @url`, `get club.path` and `client.get(club_path)` are not read.
 */

/** An RSpec group at the top level, or a Rails test class that requests by path. */
const TEST_FILE = /^\s*(?:RSpec\s*\.\s*)?(?:describe|context|feature)\b|<\s*(?:ActionDispatch::IntegrationTest|ActionController::TestCase)\b/;

/** `get "/path"` at a statement's start, or first in a block or parentheses (`expect { post "/x" }`). */
const REQUEST = /(?:^|[{(;]|\bdo)\s*(get|post|put|patch|delete|head)\s*\(?\s*(["'])(\/(?:[^"'\\]|\\.)*)\2/g;

/** `get room_messages_url(room)` / `delete session_path`: the helper's name, without its `_url` / `_path`. */
const REQUEST_BY_HELPER = /(?:^|[{(;]|\bdo)\s*(get|post|put|patch|delete|head)\s*\(?\s*([a-z_]\w*?)_(?:url|path)\b(?!\s*[.:?!=]|\w)/g;

export function extractRubyTestRequests(lines: readonly string[]): DataSourceInfo[] {
  if (!lines.some((l) => TEST_FILE.test(l))) return [];
  const out: DataSourceInfo[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.trimStart().startsWith("#") || !/\b(?:get|post|put|patch|delete|head)\b/.test(line)) continue;
    for (const m of line.matchAll(REQUEST)) {
      const rest = line.slice(m.index! + m[0].length);
      if (/^\s*(?:,\s*to:|=>|,\s*:to\b)|\bdo\s*(?:\|[^|]*\|)?\s*$/.test(rest)) continue;
      out.push({ kind: "api-call", name: m[1]!, target: m[3]!, calls: [], line: i + 1, column: m.index! + m[0].indexOf(m[1]!) });
    }
    for (const m of line.matchAll(REQUEST_BY_HELPER)) {
      out.push({ kind: "api-call", name: m[1]!, target: null, routeName: m[2]!, calls: [], line: i + 1, column: m.index! + m[0].indexOf(m[1]!) });
    }
  }
  return out;
}
