/* Kereitsu — the scheduling agent, and the rota for who takes the hot seat.

   Two jobs, both deliberately deterministic:

   1. Read every member's week and commit to ONE 30-minute slot, with a
      recommended cadence and the reasoning that produced it. The organiser can
      still override it; the point is that nobody has to squint at a heat map.

   2. Decide which two people share at each session. This has to agree across
      five browsers with no server between them, so it is seeded from the
      circle itself rather than rolled at the time. Everyone computes the same
      draw independently. */
(function (global) {
  'use strict';

  var T = global.KZTime;
  var G = global.KZGroup;

  var SESSION_MINUTES = 30;
  var MAX_MEMBERS = 5;
  var SHARERS_PER_SESSION = 2;

  /* ---------- deterministic randomness ---------- */

  function hashString(str) {
    var h = 2166136261 >>> 0;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }

  // mulberry32 — small, fast, and stable across engines, which is the only
  // property that matters here.
  function rng(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffled(list, seed) {
    var out = list.slice();
    var rand = rng(seed);
    for (var i = out.length - 1; i > 0; i--) {
      var j = Math.floor(rand() * (i + 1));
      var tmp = out[i]; out[i] = out[j]; out[j] = tmp;
    }
    return out;
  }

  // A circle's seed must not change when the organiser renames it or when
  // someone's availability shifts, so it comes from the member ids alone.
  function circleSeed(members) {
    var ids = members.map(function (m) { return m.id; }).sort();
    return hashString(ids.join('|'));
  }

  /* ---------- who shares ---------- */

  // Members are drawn from a bag: each round is a fresh shuffle of everyone,
  // and rounds are laid end to end. Within any run of N positions each person
  // appears exactly once, so nobody shares twice before everyone has shared.
  function canonicalOrder(members) {
    // The organiser's list and a member's list hold the same people in
    // different orders, and a seeded shuffle of a differently ordered array is
    // a different shuffle — so sort before shuffling, or the five browsers
    // disagree about who is sharing.
    return members.slice().sort(function (a, b) {
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
  }

  function hasDuplicate(list) {
    for (var i = 0; i < list.length; i++) {
      for (var j = i + 1; j < list.length; j++) {
        if (list[i].id === list[j].id) return true;
      }
    }
    return false;
  }

  function rotateBy(list, by) {
    var k = ((by % list.length) + list.length) % list.length;
    return list.slice(k).concat(list.slice(0, k));
  }

  function samePeople(a, b) {
    if (a.length !== b.length) return false;
    var ids = b.map(function (m) { return m.id; }).sort();
    var mine = a.map(function (m) { return m.id; }).sort();
    for (var i = 0; i < ids.length; i++) if (ids[i] !== mine[i]) return false;
    return true;
  }

  function sharesAnyone(a, b) {
    for (var i = 0; i < a.length; i++) {
      for (var j = 0; j < b.length; j++) {
        if (a[i].id === b[j].id) return true;
      }
    }
    return false;
  }

  // The draw, session by session.
  //
  // People are drawn from a bag: a round is a shuffle of the whole circle, and
  // the bag is refilled only once it runs dry, so nobody shares twice before
  // everyone has shared once. Five people and two sharers means a round of five
  // does not divide into sessions evenly, and the leftover carries over — which
  // is what lets a round boundary put the same person, or the same pair, on
  // two sessions running. So when a fresh round is drawn it is rotated until
  // its first sharers are strangers to the session just gone. With three or
  // four people there is no rotation that can manage that, and the rotation is
  // then skipped rather than faked.
  function drawSessions(members, seed, count, n) {
    var canonical = canonicalOrder(members);
    var sessions = [];
    var pool = [];
    var round = 0;
    var previous = [];

    while (sessions.length < count && round <= 2000) {
      if (pool.length < n) {
        var drawn = shuffled(canonical, seed + round * 7919);
        round++;
        var carried = pool.length;
        var head = n - carried;
        // Keeping consecutive sessions free of a shared face needs more people
        // than two sessions use. A circle of four has exactly four, so the rule
        // would force every session to be the complement of the one before and
        // the rota would alternate between the same two pairings for ever.
        // Below that threshold, only "never with yourself" and "not the same
        // pairing twice" apply, and the pairings are free to vary.
        var spacious = canonical.length > 2 * n;

        // Score every rotation of the new round and take the best.
        //
        // Rule 1 is not negotiable: the leftover from the last round must not
        // be paired with itself at the head of this one. The other two are
        // preferences, because a circle of three or four has too few people to
        // keep consecutive sessions apart at all — there, the draw takes the
        // best it can rather than pretending.
        var best = drawn;
        var bestScore = -1;
        for (var r = 0; r < drawn.length; r++) {
          var candidate = rotateBy(drawn, r);
          var upcoming = pool.concat(candidate.slice(0, head));
          var following = candidate.slice(head, head + n);
          var score = 0;
          if (!hasDuplicate(upcoming)) score += 8;            // never share with yourself
          if (!spacious || !sharesAnyone(upcoming, previous)) score += 4;
          if (!spacious || !sharesAnyone(following, upcoming)) score += 2;
          if (!samePeople(upcoming, previous)) score += 1;    // at least not the same pairing
          if (score > bestScore) { bestScore = score; best = candidate; }
          if (score === 15) break;
        }

        // A rotation alone can't always keep the session after the handover
        // clear as well. When it can't, push the offender deeper into the same
        // round — it still shares in this round, so the bag is untouched.
        if (bestScore < 15) {
          best = best.slice();
          var upcomingNow = pool.concat(best.slice(0, head));
          for (var i = head; i < head + n && i < best.length; i++) {
            if (!sharesAnyone([best[i]], upcomingNow)) continue;
            for (var j = head + n; j < best.length; j++) {
              var trial = best.slice();
              var hold = trial[i]; trial[i] = trial[j]; trial[j] = hold;
              var tryUpcoming = pool.concat(trial.slice(0, head));
              if (!hasDuplicate(tryUpcoming) &&
                  !samePeople(tryUpcoming, previous) &&
                  (!spacious || (!sharesAnyone(tryUpcoming, previous) &&
                    !sharesAnyone(trial.slice(head, head + n), tryUpcoming)))) {
                best = trial;
                break;
              }
            }
          }
        }

        pool = pool.concat(best);
      }
      var sharers = pool.slice(0, n);
      pool = pool.slice(n);
      sessions.push(sharers);
      previous = sharers;
    }
    return sessions;
  }

  // The people sharing at session `index` (0 = the first session).
  function sharersFor(members, index, options) {
    var opts = options || {};
    var n = opts.count || SHARERS_PER_SESSION;
    if (!members.length) return [];
    if (members.length <= n) return members.slice();
    var seed = opts.seed != null ? opts.seed : circleSeed(members);
    var sessions = drawSessions(members, seed, index + 1, n);
    return sessions[index] || [];
  }

  // The next few sessions, so the circle can see its own rota. Drawn in one
  // pass, because each session depends on the one before it.
  function rota(members, startIndex, howMany, options) {
    var opts = options || {};
    var n = opts.count || SHARERS_PER_SESSION;
    var out = [];
    if (!members.length) return out;
    if (members.length <= n) {
      for (var k = 0; k < howMany; k++) {
        out.push({ index: startIndex + k, sharers: members.slice() });
      }
      return out;
    }
    var seed = opts.seed != null ? opts.seed : circleSeed(members);
    var sessions = drawSessions(members, seed, startIndex + howMany, n);
    for (var i = 0; i < howMany; i++) {
      out.push({ index: startIndex + i, sharers: sessions[startIndex + i] || [] });
    }
    return out;
  }

  /* ---------- when to meet ---------- */

  function byId(members) {
    var map = {};
    for (var i = 0; i < members.length; i++) map[members[i].id] = members[i];
    return map;
  }

  // Pick one slot and say why. Everything it reports is read off the same
  // ranking the overlap grid uses, so the recommendation and the heat map can
  // never disagree.
  function recommend(members, anchor, options) {
    var opts = options || {};
    var duration = opts.duration || SESSION_MINUTES;
    // Someone counts as having answered once they have marked a half-hour —
    // the same test the members list uses. Testing m.slots.length instead
    // asks whether the base64 string is non-empty, and an empty 336-bit set
    // still encodes to 56 characters, so everybody passed: people the
    // organiser had only noted down were counted as full participants and
    // then reported as unable to make every slot.
    function answered(m) {
      return T.bitCount(G.memberBits(m)) + T.bitCount(G.memberTentativeBits(m)) > 0;
    }
    var responded = members.filter(answered);
    var waiting = members.filter(function (m) { return !answered(m); });

    if (responded.length < 2) {
      return {
        ok: false,
        reason: 'not-enough',
        waiting: waiting,
        responded: responded.length
      };
    }

    var windows = G.rankWindows(responded, anchor, duration, { limit: 12 });
    if (!windows.length) {
      return {
        ok: false,
        reason: 'no-overlap',
        waiting: waiting,
        responded: responded.length
      };
    }

    var best = windows[0];
    var everyoneFree = best.freeCount === responded.length;
    var everyoneSomehow = best.count === responded.length;

    // How much room is there? A single viable slot is a fragile weekly
    // commitment — one person's new recurring meeting and the circle is stuck.
    var cleanWindows = windows.filter(function (w) {
      return w.freeCount === responded.length;
    });

    var cadence;
    // "All 2 are genuinely free" reads like a bug report.
    function everyone(n) { return n === 2 ? 'Both of you' : 'All ' + n; }

    var because;
    if (everyoneFree && cleanWindows.length >= 2) {
      cadence = 'weekly';
      because = everyone(responded.length) + ' are genuinely free then, and there ' +
        (cleanWindows.length === 2 ? 'is one other slot' : 'are ' + (cleanWindows.length - 1) + ' other slots') +
        ' that would also work. Weekly is safe to commit to.';
    } else if (everyoneFree) {
      cadence = 'weekly';
      because = everyone(responded.length) + ' are free then — but it is the only slot where that is true, ' +
        'so the circle has no fallback if one person picks up a recurring conflict.';
    } else if (everyoneSomehow) {
      cadence = 'monthly';
      because = 'Everyone can make it, but ' + best.stretching.length +
        (best.stretching.length === 1 ? ' person is' : ' people are') +
        ' stretching to be there. A stretch survives once a month; it rarely survives every week.';
    } else {
      cadence = 'monthly';
      because = 'No slot gets all ' + responded.length + ' of you. The best on offer reaches ' +
        best.count + ', so meet less often and protect the one that works.';
    }

    var map = byId(responded);
    var missing = responded.filter(function (m) {
      return best.attendees.indexOf(m.id) === -1;
    });

    return {
      ok: true,
      utcSlot: best.utcSlot,
      duration: duration,
      cadence: cadence,
      because: because,
      window: best,
      alternatives: windows.slice(1, 4),
      cleanWindowCount: cleanWindows.length,
      responded: responded.length,
      waiting: waiting,
      free: best.free.map(function (id) { return map[id]; }),
      stretching: best.stretching.map(function (id) { return map[id]; }),
      missing: missing
    };
  }

  global.KZAgent = {
    SESSION_MINUTES: SESSION_MINUTES,
    MAX_MEMBERS: MAX_MEMBERS,
    SHARERS_PER_SESSION: SHARERS_PER_SESSION,
    hashString: hashString,
    rng: rng,
    shuffled: shuffled,
    circleSeed: circleSeed,
    drawSessions: drawSessions,
    sharersFor: sharersFor,
    rota: rota,
    recommend: recommend
  };
})(typeof window !== 'undefined' ? window : globalThis);
