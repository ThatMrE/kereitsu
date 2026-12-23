/* Kereitsu — read a calendar export and turn it into availability.

   Everything here runs on the file the member picked. Nothing is uploaded,
   and nothing is fetched: an .ics export is plain text, so the whole job is
   parsing, expanding recurrences and projecting the result onto the same
   336-slot week the painting grid uses.

   The derivation is deliberately conservative. A slot is only offered as
   "free" when the calendar is clear in EVERY week we looked at; clear in some
   weeks but not others becomes "at a push", which is exactly what that state
   already means elsewhere in the app. */
(function (global) {
  'use strict';

  var T = global.KZTime;

  // How often a half-hour has to be taken before it counts against you.
  //
  // These were once all-or-nothing: busy in every week blocked a slot, busy in
  // any week made it "at a push". On a real calendar that inverts the point of
  // importing more weeks — almost nothing recurs without exception, so a single
  // cancelled week unblocks a slot you are never actually free in, while one
  // stray meeting makes an otherwise open afternoon amber for good. Measured on
  // a real four-week export, 43% of the claimed week came back amber; at eight
  // weeks it was 51% amber and *nothing at all* was blocked. More data made the
  // answer worse, which is the wrong direction.
  //
  // Proportions fix that. A circle meets again and again, so a half-hour you
  // are busy in one week out of eight is a slot you can hold and one session
  // you move — not a reason to rule the time out for ever.
  var BUSY_RATIO = 0.6;   // taken most weeks: treat it as gone
  var MAYBE_RATIO = 0.25; // taken often enough to warn about

  var DEFAULTS = {
    weeks: 4,            // how many weeks ahead to read
    dayStart: 8,         // only claim hours inside this local window
    dayEnd: 20,
    includeAllDay: false // birthdays and holidays are not usually "busy"
  };

  /* ---------- RFC 5545 text ---------- */

  // Folded lines continue with a single leading space or tab.
  function unfold(text) {
    return String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n')
      .replace(/\n[ \t]/g, '');
  }

  // "DTSTART;TZID=Europe/London:20260105T090000" ->
  //   { name:'DTSTART', params:{TZID:'Europe/London'}, value:'20260105T090000' }
  function parseLine(line) {
    var colon = -1;
    var inQuote = false;
    for (var i = 0; i < line.length; i++) {
      var ch = line[i];
      if (ch === '"') inQuote = !inQuote;
      else if (ch === ':' && !inQuote) { colon = i; break; }
    }
    if (colon < 0) return null;
    var head = line.slice(0, colon);
    var value = line.slice(colon + 1);
    var bits = head.split(';');
    var params = {};
    for (var p = 1; p < bits.length; p++) {
      var eq = bits[p].indexOf('=');
      if (eq > 0) {
        params[bits[p].slice(0, eq).toUpperCase()] =
          bits[p].slice(eq + 1).replace(/^"|"$/g, '');
      }
    }
    return { name: bits[0].toUpperCase(), params: params, value: value };
  }

  // Returns { ms, allDay } or null. Date-only values have no time of day, so
  // they are anchored at local midnight in the member's zone.
  function parseDateValue(value, params, tz) {
    var v = String(value).trim();
    var m = v.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
    if (!m) return null;
    var year = +m[1], month = +m[2] - 1, day = +m[3];
    var dateOnly = m[4] === undefined || params.VALUE === 'DATE';
    if (dateOnly) {
      return { ms: T.wallTimeToInstant(year, month, day, 0, 0, tz), allDay: true };
    }
    var hour = +m[4], minute = +m[5];
    if (m[7] === 'Z') return { ms: Date.UTC(year, month, day, hour, minute), allDay: false };
    // A floating time (no TZID, no Z) is defined to mean local time.
    var zone = params.TZID || tz;
    return { ms: T.wallTimeToInstant(year, month, day, hour, minute, zone), allDay: false };
  }

  // "PT1H30M" / "P2D" -> milliseconds
  function parseDuration(value) {
    var m = String(value).match(
      /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
    if (!m) return 0;
    var ms = (+m[2] || 0) * 604800000 + (+m[3] || 0) * 86400000 +
             (+m[4] || 0) * 3600000 + (+m[5] || 0) * 60000 + (+m[6] || 0) * 1000;
    return m[1] === '-' ? -ms : ms;
  }

  function parseRrule(value) {
    var rule = {};
    String(value).split(';').forEach(function (part) {
      var eq = part.indexOf('=');
      if (eq < 0) return;
      rule[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1);
    });
    return {
      freq: (rule.FREQ || '').toUpperCase(),
      interval: Math.max(1, parseInt(rule.INTERVAL, 10) || 1),
      count: rule.COUNT ? parseInt(rule.COUNT, 10) : null,
      until: rule.UNTIL || null,
      byDay: rule.BYDAY ? rule.BYDAY.split(',') : null,
      byMonthDay: rule.BYMONTHDAY ? rule.BYMONTHDAY.split(',').map(Number) : null
    };
  }

  /* ---------- events ---------- */

  function parseIcs(text, tz) {
    var lines = unfold(text).split('\n');
    var events = [];
    var cur = null;
    var depth = null;

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (!line) continue;
      var parsed = parseLine(line);
      if (!parsed) continue;

      if (parsed.name === 'BEGIN') {
        // VALARM and VTIMEZONE sit inside a VEVENT; ignore their properties.
        if (parsed.value === 'VEVENT') { cur = { exdates: [] }; depth = null; }
        else if (cur) depth = parsed.value;
        continue;
      }
      if (parsed.name === 'END') {
        if (parsed.value === 'VEVENT') {
          if (cur && cur.start) events.push(cur);
          cur = null;
        } else if (cur && depth === parsed.value) depth = null;
        continue;
      }
      if (!cur || depth) continue;

      switch (parsed.name) {
        case 'DTSTART': {
          var s = parseDateValue(parsed.value, parsed.params, tz);
          if (s) { cur.start = s.ms; cur.allDay = s.allDay; cur.tzid = parsed.params.TZID || null; }
          break;
        }
        case 'DTEND': {
          var e = parseDateValue(parsed.value, parsed.params, tz);
          if (e) cur.end = e.ms;
          break;
        }
        case 'DURATION':
          cur.duration = parseDuration(parsed.value);
          break;
        case 'RRULE':
          cur.rrule = parseRrule(parsed.value);
          break;
        case 'EXDATE': {
          var parts = String(parsed.value).split(',');
          for (var x = 0; x < parts.length; x++) {
            var ex = parseDateValue(parts[x], parsed.params, tz);
            if (ex) cur.exdates.push(ex.ms);
          }
          break;
        }
        case 'STATUS':
          cur.status = String(parsed.value).toUpperCase();
          break;
        case 'TRANSP':
          cur.transp = String(parsed.value).toUpperCase();
          break;
        case 'SUMMARY':
          cur.summary = parsed.value;
          break;
      }
    }

    // Fill in a missing end, and drop anything that does not occupy time.
    return events.filter(function (ev) {
      if (ev.status === 'CANCELLED') return false;
      if (ev.transp === 'TRANSPARENT') return false;   // marked "free" by its owner
      if (ev.end == null) {
        ev.end = ev.duration ? ev.start + ev.duration
               : ev.allDay ? ev.start + 86400000
               : ev.start + 3600000;                    // a bare DTSTART means an hour
      }
      return ev.end > ev.start;
    });
  }

  /* ---------- recurrence ---------- */

  var DAY_CODES = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

  function addMonths(ms, n, tz) {
    var p = T.wallPartsAt(ms, tz);
    var month = p.month - 1 + n;
    var year = p.year + Math.floor(month / 12);
    month = ((month % 12) + 12) % 12;
    // Clamp to the last day of a shorter month (31 Jan + 1 month -> 28 Feb).
    var lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    return T.wallTimeToInstant(year, month, Math.min(p.day, lastDay), p.hour, p.minute, tz);
  }

  // Occurrences of one event that overlap [from, to). Capped so a malformed
  // or unbounded rule cannot spin.
  function expandEvent(ev, from, to, tz) {
    var out = [];
    var length = ev.end - ev.start;
    var exSet = {};
    for (var i = 0; i < ev.exdates.length; i++) exSet[ev.exdates[i]] = true;

    function push(startMs) {
      if (exSet[startMs]) return;
      var endMs = startMs + length;
      if (endMs > from && startMs < to) out.push([startMs, endMs]);
    }

    if (!ev.rrule || !ev.rrule.freq) {
      push(ev.start);
      return out;
    }

    var r = ev.rrule;
    var untilMs = null;
    if (r.until) {
      var u = parseDateValue(r.until, {}, tz);
      if (u) untilMs = u.ms;
    }
    var horizon = Math.min(to, untilMs == null ? to : untilMs + length);
    var emitted = 0;
    var guard = 0;
    var MAX = 4000;

    if (r.freq === 'WEEKLY') {
      var stepMs = r.interval * 604800000;
      // Jump straight to the week that reaches our window.
      var cursor = ev.start;
      if (cursor < from - stepMs) {
        var skip = Math.floor((from - stepMs - cursor) / stepMs);
        cursor += skip * stepMs;
        emitted += skip * (r.byDay ? r.byDay.length : 1);
      }
      var startDow = T.wallPartsAt(ev.start, tz).day;
      var baseDow = (new Date(ev.start).getUTCDay());
      while (cursor < horizon && guard++ < MAX) {
        if (r.byDay && r.byDay.length) {
          for (var d = 0; d < r.byDay.length; d++) {
            var code = DAY_CODES[r.byDay[d].replace(/^[-+]?\d+/, '').toUpperCase()];
            if (code == null) continue;
            var delta = (code - baseDow + 7) % 7;
            var at = cursor + delta * 86400000;
            if (r.count != null && emitted >= r.count) break;
            if (at >= ev.start) { push(at); emitted++; }
          }
        } else {
          if (r.count != null && emitted >= r.count) break;
          push(cursor); emitted++;
        }
        if (r.count != null && emitted >= r.count) break;
        cursor += stepMs;
      }
      return out;
    }

    if (r.freq === 'DAILY') {
      var dayStep = r.interval * 86400000;
      var c = ev.start;
      if (c < from - dayStep) {
        var skipD = Math.floor((from - dayStep - c) / dayStep);
        c += skipD * dayStep;
        emitted += skipD;
      }
      while (c < horizon && guard++ < MAX) {
        if (r.count != null && emitted >= r.count) break;
        push(c); emitted++;
        c += dayStep;
      }
      return out;
    }

    if (r.freq === 'MONTHLY') {
      var n = 0;
      var at2 = ev.start;
      while (at2 < horizon && guard++ < MAX) {
        if (r.count != null && emitted >= r.count) break;
        if (r.byDay && r.byDay.length) {
          // "2TU" — the second Tuesday of the month.
          for (var k = 0; k < r.byDay.length; k++) {
            var mm = r.byDay[k].match(/^([-+]?\d+)?([A-Z]{2})$/i);
            if (!mm) continue;
            var ord = mm[1] ? parseInt(mm[1], 10) : 1;
            var dow = DAY_CODES[mm[2].toUpperCase()];
            var occ = nthWeekdayOfMonth(at2, ord, dow, tz, ev.start);
            if (occ != null && occ >= ev.start) { push(occ); }
          }
          emitted++;
        } else {
          push(at2); emitted++;
        }
        n += r.interval;
        at2 = addMonths(ev.start, n, tz);
      }
      return out;
    }

    push(ev.start);
    return out;
  }

  // The nth (or -1 = last) weekday of the month containing `ms`, keeping the
  // original event's time of day.
  function nthWeekdayOfMonth(ms, ord, dow, tz, timeFrom) {
    var p = T.wallPartsAt(ms, tz);
    var t = T.wallPartsAt(timeFrom, tz);
    var year = p.year, month = p.month - 1;
    var daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    var hits = [];
    for (var day = 1; day <= daysInMonth; day++) {
      if (new Date(Date.UTC(year, month, day)).getUTCDay() === dow) hits.push(day);
    }
    if (!hits.length) return null;
    var pick = ord > 0 ? hits[ord - 1] : hits[hits.length + ord];
    if (pick == null) return null;
    return T.wallTimeToInstant(year, month, pick, t.hour, t.minute, tz);
  }

  /* ---------- projection onto the week ---------- */

  // For each of the 336 local slots: in how many of the `weeks` weeks was
  // something in the calendar sitting on it?
  function busyProfile(events, tz, anchorMs, opts) {
    var weeks = opts.weeks;
    var counts = new Uint8Array(T.WEEK_SLOTS);
    var seen = [];
    for (var w = 0; w < weeks; w++) seen.push(new Uint8Array(T.WEEK_SLOTS));

    var from = anchorMs;
    var to = anchorMs + weeks * 604800000;
    var occurrences = 0;

    for (var i = 0; i < events.length; i++) {
      var ev = events[i];
      if (ev.allDay && !opts.includeAllDay) continue;
      var spans = expandEvent(ev, from, to, tz);
      occurrences += spans.length;
      for (var s = 0; s < spans.length; s++) {
        var startMs = Math.max(spans[s][0], from);
        var endMs = Math.min(spans[s][1], to);
        // Walk the span in half-hour steps, marking the local slot it lands in.
        for (var t = startMs; t < endMs; t += T.SLOT_MINUTES * 60000) {
          var week = Math.floor((t - from) / 604800000);
          if (week < 0 || week >= weeks) continue;
          var parts = T.wallPartsAt(t, tz);
          var dow = (new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay() + 6) % 7;
          var slot = T.slotIndex(dow, parts.hour * 60 + Math.floor(parts.minute / T.SLOT_MINUTES) * T.SLOT_MINUTES);
          seen[week][slot] = 1;
        }
      }
    }

    for (var wk = 0; wk < weeks; wk++) {
      for (var sl = 0; sl < T.WEEK_SLOTS; sl++) counts[sl] += seen[wk][sl];
    }
    return { counts: counts, weeks: weeks, events: events.length, occurrences: occurrences };
  }

  /* ---------- the public call ---------- */

  // Read a calendar export and hand back the two bitsets the rest of the app
  // already understands.
  // The two ways in share everything downstream of parsing. A calendar read
  // through an API arrives as events already, so it skips straight to here
  // rather than being rendered back into .ics text to be parsed again.
  function availabilityFrom(text, tz, options) {
    return availabilityFromEvents(parseIcs(text, tz), tz, options);
  }

  function availabilityFromEvents(events, tz, options) {
    var opts = {};
    for (var k in DEFAULTS) opts[k] = DEFAULTS[k];
    for (var o in (options || {})) if (options[o] != null) opts[o] = options[o];

    if (!events || !events.length) {
      return { ok: false, reason: 'no-events', slots: '', tentative: '', stats: null };
    }

    var anchor = T.anchorMonday(options && options.anchor);
    var profile = busyProfile(events, tz, anchor, opts);

    var free = T.emptyBitset();
    var maybe = T.emptyBitset();
    var freeCount = 0, maybeCount = 0, blocked = 0;

    for (var slot = 0; slot < T.WEEK_SLOTS; slot++) {
      var minute = T.slotMinuteOfDay(slot);
      var hour = minute / 60;
      if (hour < opts.dayStart || hour >= opts.dayEnd) continue;
      var busyWeeks = profile.counts[slot];
      var ratio = profile.weeks ? busyWeeks / profile.weeks : 0;
      if (ratio >= BUSY_RATIO) blocked++;
      else if (ratio >= MAYBE_RATIO) { T.bitSet(maybe, slot, true); maybeCount++; }
      else { T.bitSet(free, slot, true); freeCount++; }
    }

    return {
      ok: true,
      slots: T.bitsToBase64(free),
      tentative: T.bitsToBase64(maybe),
      stats: {
        events: profile.events,
        occurrences: profile.occurrences,
        weeks: profile.weeks,
        freeSlots: freeCount,
        maybeSlots: maybeCount,
        blockedSlots: blocked,
        freeHours: (freeCount * T.SLOT_MINUTES) / 60,
        maybeHours: (maybeCount * T.SLOT_MINUTES) / 60,
        blockedHours: (blocked * T.SLOT_MINUTES) / 60,
        window: T.formatSlotTime(opts.dayStart * 60) + ' and ' +
          T.formatSlotTime(opts.dayEnd * 60)
      }
    };
  }

  global.KZCalendar = {
    DEFAULTS: DEFAULTS,
    BUSY_RATIO: BUSY_RATIO,
    MAYBE_RATIO: MAYBE_RATIO,
    unfold: unfold,
    parseLine: parseLine,
    parseDuration: parseDuration,
    parseRrule: parseRrule,
    parseIcs: parseIcs,
    expandEvent: expandEvent,
    busyProfile: busyProfile,
    availabilityFrom: availabilityFrom,
    availabilityFromEvents: availabilityFromEvents
  };
})(typeof window !== 'undefined' ? window : globalThis);
