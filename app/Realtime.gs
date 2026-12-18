/**
 * Real-time delivery without a socket.
 *
 * Apps Script cannot hold a WebSocket open, so a subscription is a long poll:
 * the client sends the cursor it last saw and the call blocks (up to 25s) until
 * a change lands or the window closes. The console and the SDK wrap it in an
 * async iterator, so application code looks the same as with Supabase's
 * `on('postgres_changes')`.
 */

var RT_MAX_WAIT = 25;
var RT_TICK_MS = 600;

function rtReadCursor_(pid, p) {
  return Number(p.since || p.cursor || 0);
}

function rtFilter_(events, tables) {
  if (!tables || !tables.length) return events;
  var want = {};
  tables.forEach(function (t) { want[String(t).trim()] = 1; });
  return events.filter(function (e) { return want[e.table]; });
}

/** One non-blocking read: everything that happened after `since`. */
function rtChanges_(pid, p, ctx) {
  var since = rtReadCursor_(pid, p);
  var box = eventsSince_(pid, since);
  var events = rtFilter_(box.events || [], p.tables ? String(p.tables).split(',') : null);
  return { events: events, cursor: box.cursor || box.seq || 0, now: now_(), more: !!box.more };
}

/**
 * Long poll: blocks until at least one matching event arrives, or `wait`
 * seconds pass. Always returns the cursor to send next time.
 */
function rtPoll_(pid, p, ctx) {
  var since = rtReadCursor_(pid, p);
  var waitMs = Math.min(Math.max(Number(p.wait || 20), 1), RT_MAX_WAIT) * 1000;
  var tables = p.tables ? String(p.tables).split(',') : null;
  var t0 = Date.now();
  for (;;) {
    var box = eventsSince_(pid, since);
    var events = rtFilter_(box.events || [], tables);
    if (events.length) {
      return { events: events, cursor: box.cursor || box.seq || 0, waited: Date.now() - t0, timedOut: false };
    }
    if (Date.now() - t0 >= waitMs) {
      return { events: [], cursor: box.cursor || box.seq || 0, waited: Date.now() - t0, timedOut: true };
    }
    Utilities.sleep(RT_TICK_MS);
  }
}

/**
 * Bootstrap for a subscription: current rows of the tables the client cares
 * about plus the cursor to poll from, so nothing is lost between the two.
 */
function rtSnapshot_(pid, p, ctx) {
  var names = p.tables ? String(p.tables).split(',').map(function (s) { return s.trim(); }).filter(Boolean) : null;
  if (!names) names = tablesAll_(pid).map(function (t) { return t.name; });
  var cursor = eventsSince_(pid, 0).cursor;
  var out = {};
  names.forEach(function (name) {
    if (!canRead_(pid, name, ctx)) return;
    var q = rowsQuery_(pid, name, { limit: Number(p.limit || 500) });
    out[name] = q.rows;
  });
  return { tables: out, cursor: cursor, at: now_() };
}

/** Recent history, for a UI that just opened and wants to catch up. */
function rtHistory_(pid, p, ctx) {
  var box = eventsSince_(pid, Math.max(0, Number(p.since || 0)));
  var events = rtFilter_(box.events || [], p.tables ? String(p.tables).split(',') : null);
  return { events: events, cursor: box.cursor };
}
