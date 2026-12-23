/* Kereitsu — UI wiring. */
(function (global) {
  'use strict';

  var T = global.KZTime;
  var G = global.KZGroup;
  var I = global.KZInvite;
  var C = global.KZCalendar;
  var A = global.KZAgent;
  var GC = global.KZGoogle;
  var S = global.KZSteps;

  var PREFS_KEY = 'kereitsu.prefs.v1';

  var state = {
    group: G.loadGroup(),
    myId: G.loadMyId(),
    anchor: T.anchorMonday(),
    projections: null,
    myBits: T.emptyBitset(),
    myTentative: T.emptyBitset(),
    paintMode: 'free',
    prefs: { allHours: false, use12h: false }
  };

  var els = {};
  var drag = { active: false, value: 0 };

  function $(id) { return document.getElementById(id); }

  function me() {
    if (!state.myId) return null;
    for (var i = 0; i < state.group.members.length; i++) {
      if (state.group.members[i].id === state.myId) return state.group.members[i];
    }
    return null;
  }

  function viewerTz() {
    var m = me();
    return (m && m.tz) || T.localTimezone();
  }

  function persist() { G.saveGroup(state.group); }

  // Availability is compared on one anchor week. Pinning it to the week the
  // circle actually starts means offsets are read at that time of year — a
  // circle formed in February and starting in April converts against April.
  function computeAnchor() {
    var from = I.parseStartDate(state.group.startDate);
    return T.anchorMonday(from == null ? Date.now() : from);
  }

  // Moving the anchor re-reads every offset, so the same UTC slot can mean a
  // different local hour. Hold the wall-clock time the organiser picked and
  // let the UTC index move instead.
  function reanchor() {
    var previous = state.anchor;
    var next = computeAnchor();
    if (next === previous) return false;
    if (state.group.chosenUtcSlot != null) {
      var tz = viewerTz();
      var localSlot = T.utcToLocalMap(tz, previous)[state.group.chosenUtcSlot];
      state.group.chosenUtcSlot = T.localToUtcMap(tz, next)[localSlot];
    }
    state.anchor = next;
    return true;
  }

  // Someone counts as having answered once they've marked at least one hour.
  // Everyone else is still owed a reply, including people the organiser added
  // by hand while waiting for their link.
  function hasResponded(member) {
    return T.bitCount(G.memberBits(member)) + T.bitCount(G.memberTentativeBits(member)) > 0;
  }

  function waitingOn() {
    return state.group.members.filter(function (m) { return !hasResponded(m); });
  }

  function nameOf(member) {
    return member.name || member.email || 'someone';
  }

  function nameOrYou(member) {
    return member.id === state.myId ? 'you' : nameOf(member);
  }

  // "Ana", "Ana and Bo", "Ana, Bo and Cy"
  function listNames(members, personal) {
    var names = members.map(personal ? nameOrYou : nameOf);
    if (names.length <= 1) return names.join('');
    return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
  }

  function loadPrefs() {
    try {
      var raw = localStorage.getItem(PREFS_KEY);
      if (raw) state.prefs = Object.assign(state.prefs, JSON.parse(raw));
    } catch (e) { /* defaults are fine */ }
  }

  function savePrefs() {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(state.prefs)); } catch (e) { /* ignore */ }
  }

  function status(el, message, isError) {
    if (!el) return;
    el.textContent = message || '';
    el.classList.toggle('error', !!isError);
    if (message) {
      clearTimeout(el._timer);
      el._timer = setTimeout(function () { el.textContent = ''; el.classList.remove('error'); }, 5000);
    }
  }

  function prefersReducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  // The page is a click-through now, so "go to the availability section" means
  // "show that step". Falls back to scrolling if a target is still inline.
  function scrollToSection(id) {
    if (S && S.handleAnchor('#' + id)) return;
    var el = document.getElementById(id);
    if (!el) return;
    el.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }

  /* ───────────────────── the click-through ───────────────────── */

  // What counts as "this step has something in it", for the progress dots.
  function stepIsDone(stepId) {
    var m = me();
    if (stepId === 'you') return !!(m && m.name);
    if (stepId === 'week') return T.bitCount(state.myBits) + T.bitCount(state.myTentative) > 0;
    if (stepId === 'circle') return state.group.members.length >= 2;
    if (stepId === 'time' || stepId === 'invite') return state.group.chosenUtcSlot != null;
    return false;
  }

  function openSheet() {
    if (!els.sheet) return;
    els.sheet.hidden = false;
    document.body.classList.add('sheet-open');
    if (els.closeSheet) els.closeSheet.focus();
  }

  function closeSheet() {
    if (!els.sheet) return;
    els.sheet.hidden = true;
    document.body.classList.remove('sheet-open');
    if (els.openSheet) els.openSheet.focus();
  }

  function copyText(value) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(value);
    }
    return new Promise(function (resolve, reject) {
      var ta = document.createElement('textarea');
      ta.value = value;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      ok ? resolve() : reject(new Error('copy failed'));
    });
  }

  /* ───────────────────────── signup ───────────────────────── */

  function populateTimezones() {
    var zones = T.timezoneList();
    var frag = document.createDocumentFragment();
    for (var i = 0; i < zones.length; i++) {
      var opt = document.createElement('option');
      opt.value = zones[i];
      opt.textContent = zones[i].replace(/_/g, ' ');
      frag.appendChild(opt);
    }
    els.tz.appendChild(frag);
    setTimezone(T.localTimezone());
  }

  // Browsers disagree about which timezone names are canonical — Chrome lists
  // Asia/Calcutta where others list Asia/Kolkata, and a name arriving from a
  // share link may be missing from the list entirely. Add it rather than let
  // the select silently fall back and rewrite someone's timezone on save.
  function setTimezone(tz) {
    if (!tz) return;
    if (!els.tz.querySelector('option[value="' + (global.CSS && CSS.escape ? CSS.escape(tz) : tz) + '"]')) {
      var known = false;
      for (var i = 0; i < els.tz.options.length; i++) {
        if (els.tz.options[i].value === tz) { known = true; break; }
      }
      if (!known) {
        var opt = document.createElement('option');
        opt.value = tz;
        opt.textContent = tz.replace(/_/g, ' ');
        els.tz.insertBefore(opt, els.tz.firstChild);
      }
    }
    els.tz.value = tz;
  }

  function fillFormFromMe() {
    var m = me();
    if (!m) {
      setTimezone(T.localTimezone());
      updateTzHint();
      return;
    }
    els.name.value = m.name;
    els.email.value = m.email;
    setTimezone(m.tz);
    els.focus.value = m.focus;
    els.ask.value = m.ask;
    state.myBits = G.memberBits(m);
    state.myTentative = G.memberTentativeBits(m);
    updateTzHint();
  }

  function updateTzHint() {
    var tz = els.tz.value || T.localTimezone();
    els.tzHint.textContent = 'Currently ' + T.offsetLabel(tz) + ' — ' +
      new Date().toLocaleTimeString([], { timeZone: tz, hour: '2-digit', minute: '2-digit' }) + ' there now.';
    els.gridTzLabel.textContent = tz.replace(/_/g, ' ');
  }

  function saveProfile(event) {
    if (event) event.preventDefault();
    var name = els.name.value.trim();
    if (!name) {
      status(els.signupStatus, 'What should we call you?', true);
      els.name.focus();
      return;
    }
    var email = els.email.value.trim();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      status(els.signupStatus, "That email doesn't look right.", true);
      els.email.focus();
      return;
    }

    var existing = me();
    var fields = {
      id: existing ? existing.id : undefined,
      name: name,
      email: email,
      tz: els.tz.value || (existing && existing.tz) || T.localTimezone(),
      focus: els.focus.value,
      ask: els.ask.value,
      slots: T.bitsToBase64(state.myBits),
      tentative: T.bitsToBase64(state.myTentative)
    };

    if (existing) {
      Object.assign(existing, G.makeMember(fields));
    } else {
      var member = G.makeMember(fields);
      state.group.members.push(member);
      state.myId = member.id;
      G.saveMyId(member.id);
    }
    persist();
    renderAll();
    // Saving is how you finish this step, so take them to the next one rather
    // than leaving them on a form they are done with. Only from the step the
    // form lives on: saving from anywhere else is an edit, not a hand-off.
    if (S && S.current() === 'you') {
      S.go('week');
      status(els.calStatus, 'Saved. Now: when are you free?');
    } else {
      status(els.signupStatus, 'Saved.');
    }
  }

  function syncMySlots() {
    var m = me();
    if (!m) return;
    m.slots = T.bitsToBase64(state.myBits);
    m.tentative = T.bitsToBase64(state.myTentative);
    persist();
  }

  /* ───────────────────── availability grid ───────────────────── */

  function visibleRows() {
    var startMinute = state.prefs.allHours ? 0 : 6 * 60;
    var endMinute = state.prefs.allHours ? 24 * 60 : 23 * 60;
    var rows = [];
    for (var m = startMinute; m < endMinute; m += T.SLOT_MINUTES) rows.push(m);
    return rows;
  }

  function buildGridSkeleton(container, interactive) {
    container.textContent = '';
    var frag = document.createDocumentFragment();

    var corner = document.createElement('div');
    corner.className = 'grid-head';
    frag.appendChild(corner);
    for (var d = 0; d < T.DAYS; d++) {
      var head = document.createElement('div');
      head.className = 'grid-head';
      head.textContent = T.DAY_SHORT[d];
      frag.appendChild(head);
    }

    var rows = visibleRows();
    for (var r = 0; r < rows.length; r++) {
      var minute = rows[r];
      var isHour = minute % 60 === 0;
      var time = document.createElement('div');
      time.className = 'grid-time' + (isHour ? '' : ' minor');
      time.textContent = T.formatSlotTime(minute, state.prefs.use12h);
      // Half-hour labels are painted at opacity 0. Keep them for alignment,
      // but don't announce invisible text.
      if (!isHour) time.setAttribute('aria-hidden', 'true');
      frag.appendChild(time);

      for (var day = 0; day < T.DAYS; day++) {
        var cell = document.createElement('button');
        cell.type = 'button';
        cell.className = 'cell' + (isHour ? ' hour-start' : '');
        cell.dataset.slot = String(T.slotIndex(day, minute));
        cell.dataset.when = T.DAY_NAMES[day] + ' ' + T.formatSlotTime(minute, state.prefs.use12h);
        if (interactive) {
          cell.setAttribute('aria-pressed', 'false');
          cell.setAttribute('aria-label', cell.dataset.when);
        }
        frag.appendChild(cell);
      }
    }
    container.appendChild(frag);
  }

  function hoursOf(bits) { return (T.bitCount(bits) * T.SLOT_MINUTES) / 60; }

  function formatHours(h) { return h.toFixed(h % 1 ? 1 : 0); }

  function paintMyGrid() {
    var cells = els.myGrid.querySelectorAll('.cell');
    for (var i = 0; i < cells.length; i++) {
      paintCell(cells[i], Number(cells[i].dataset.slot));
    }
    var free = hoursOf(state.myBits);
    var maybe = hoursOf(state.myTentative);
    if (!free && !maybe) {
      els.mySummary.textContent = 'Nothing yet. Drag across the grid, or use a quick fill.';
      return;
    }
    var parts = ['<strong>' + formatHours(free) + (free === 1 ? ' hour' : ' hours') +
      '</strong> free'];
    if (maybe) parts.push('<strong>' + formatHours(maybe) + '</strong> at a push');
    els.mySummary.innerHTML = parts.join(', ') + ', in ' + viewerTz().replace(/_/g, ' ') + '.';
  }

  // 0 can't, 1 at a push, 2 free.
  function slotState(slot) {
    if (T.bitGet(state.myBits, slot)) return 2;
    if (T.bitGet(state.myTentative, slot)) return 1;
    return 0;
  }

  function setSlot(slot, value) {
    if (slot < 0 || slot >= T.WEEK_SLOTS) return;
    T.bitSet(state.myBits, slot, value === 2 ? 1 : 0);
    T.bitSet(state.myTentative, slot, value === 1 ? 1 : 0);
  }

  var STATE_LABEL = { 0: "can't", 1: 'at a push', 2: 'free' };

  function paintValue() { return state.paintMode === 'maybe' ? 1 : 2; }

  function cellFromPoint(x, y) {
    var el = document.elementFromPoint(x, y);
    if (!el || !el.classList.contains('cell')) return null;
    return els.myGrid.contains(el) ? el : null;
  }

  function applyToCell(cell) {
    if (!cell) return;
    var slot = Number(cell.dataset.slot);
    if (slotState(slot) === drag.value) return;
    setSlot(slot, drag.value);
    paintCell(cell, slot);
  }

  function paintCell(cell, slot) {
    var value = slotState(slot);
    cell.dataset.state = String(value);
    cell.setAttribute('aria-pressed', value ? 'true' : 'false');
    var base = cell.dataset.when || '';
    cell.setAttribute('aria-label', base + ' — ' + STATE_LABEL[value]);
  }

  function bindGridDragging() {
    // On a phone the grid is taller than the screen and its cells cover almost
    // all of it, so a finger that starts on a cell has to be able to scroll the
    // page. Cells are therefore pan-y on touch, and a touch commits nothing
    // until the gesture proves itself: straight down is a scroll, sideways is
    // painting, and going nowhere is a tap that toggles the one cell. A mouse
    // keeps painting from the moment it goes down.
    var SLOP = 8;

    els.myGrid.addEventListener('pointerdown', function (e) {
      var cell = e.target.closest ? e.target.closest('.cell') : null;
      if (!cell || !els.myGrid.contains(cell)) return;

      var slot = Number(cell.dataset.slot);
      drag.active = true;
      drag.touch = e.pointerType === 'touch';
      drag.settled = !drag.touch;
      drag.startX = e.clientX;
      drag.startY = e.clientY;
      drag.cell = cell;
      // Dragging from a cell that already holds the painting state erases,
      // exactly as it did when there were only two states.
      drag.value = slotState(slot) === paintValue() ? 0 : paintValue();

      if (drag.settled) {
        e.preventDefault();
        applyToCell(cell);
      }
    });

    document.addEventListener('pointermove', function (e) {
      if (!drag.active) return;

      if (!drag.settled) {
        var dx = Math.abs(e.clientX - drag.startX);
        var dy = Math.abs(e.clientY - drag.startY);
        if (dx < SLOP && dy < SLOP) return;   // still could be either
        if (dy > dx) { drag.active = false; return; }  // a scroll: let it go
        drag.settled = true;
        applyToCell(drag.cell);
      }

      e.preventDefault();
      applyToCell(cellFromPoint(e.clientX, e.clientY));
    }, { passive: false });

    function endDrag(e, tapCounts) {
      if (!drag.active) return;
      drag.active = false;
      // A touch that never became a drag is a tap on the cell it started on.
      if (drag.touch && !drag.settled) {
        if (!tapCounts) return;
        applyToCell(drag.cell);
      }
      drag.settled = false;
      syncMySlots();
      paintMyGrid();
      renderGroupViews();
    }
    document.addEventListener('pointerup', function (e) { endDrag(e, true); });
    document.addEventListener('pointercancel', function (e) { endDrag(e, false); });

    // Keyboard: the cells are real buttons, so Enter/Space toggles.
    els.myGrid.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      var cell = e.target.closest ? e.target.closest('.cell') : null;
      if (!cell) return;
      e.preventDefault();
      var slot = Number(cell.dataset.slot);
      setSlot(slot, slotState(slot) === paintValue() ? 0 : paintValue());
      syncMySlots();
      paintMyGrid();
      renderGroupViews();
    });
  }

  var FILLS = {
    'weekday-morning': { days: [0, 1, 2, 3, 4], from: 8 * 60, to: 11 * 60 },
    'weekday-lunch': { days: [0, 1, 2, 3, 4], from: 12 * 60, to: 14 * 60 },
    'weekday-evening': { days: [0, 1, 2, 3, 4], from: 18 * 60, to: 21 * 60 },
    'weekend': { days: [5, 6], from: 10 * 60, to: 16 * 60 }
  };

  function applyFill(kind) {
    if (kind === 'clear') {
      state.myBits = T.emptyBitset();
      state.myTentative = T.emptyBitset();
    } else {
      var spec = FILLS[kind];
      if (!spec) return;
      for (var i = 0; i < spec.days.length; i++) {
        for (var m = spec.from; m < spec.to; m += T.SLOT_MINUTES) {
          setSlot(T.slotIndex(spec.days[i], m), paintValue());
        }
      }
    }
    syncMySlots();
    paintMyGrid();
    renderGroupViews();
  }

  /* ───────────────────────── members ───────────────────────── */

  // Five is the format, not a soft suggestion: two people share for twelve
  // minutes each, and a sixth person makes that arithmetic impossible inside
  // half an hour. The cap is enforced on every path that adds someone.
  function atCapacity() {
    return state.group.members.length >= A.MAX_MEMBERS;
  }

  function capacityMessage() {
    return 'This circle is full at ' + A.MAX_MEMBERS +
      '. Remove someone, or start a second circle — two circles of five beat one of ten.';
  }

  function renderCapacityHint() {
    var left = A.MAX_MEMBERS - state.group.members.length;
    if (!els.capacityHint) return;
    if (left > 0) {
      els.capacityHint.textContent = left === 1
        ? 'Room for one more.'
        : 'Room for ' + left + ' more.';
      els.capacityHint.classList.remove('is-full');
    } else {
      els.capacityHint.textContent = 'Full. ' + A.MAX_MEMBERS + ' people is the format.';
      els.capacityHint.classList.add('is-full');
    }
    els.addMember.disabled = left <= 0;
    els.addInvitee.disabled = left <= 0;
  }

  function addMemberFromToken(raw) {
    var parsed = G.decodeMember(raw);
    if (!parsed) {
      status(els.addStatus, "That link couldn't be read. Paste the whole thing, including the #m= part.", true);
      return null;
    }
    var existing = null;
    for (var i = 0; i < state.group.members.length; i++) {
      var m = state.group.members[i];
      var sameEmail = m.email && parsed.email && m.email.toLowerCase() === parsed.email.toLowerCase();
      // Someone noted down by name alone has no email to match on, so fall back
      // to the name — otherwise their reply arrives as a second person.
      var sameName = !m.email && m.name && parsed.name &&
        m.name.toLowerCase() === parsed.name.toLowerCase();
      if (sameEmail || sameName) { existing = m; break; }
    }
    if (existing) {
      parsed.id = existing.id;
      Object.assign(existing, parsed);
      status(els.addStatus, 'Updated ' + (parsed.name || 'that member') + "'s availability.");
    } else {
      // Updating someone already in the circle is always allowed; only a new
      // person can push it past five.
      if (atCapacity()) {
        status(els.addStatus, capacityMessage(), true);
        return null;
      }
      state.group.members.push(parsed);
      status(els.addStatus, 'Added ' + (parsed.name || 'a member') + ' to the circle.');
    }
    persist();
    renderAll();
    return parsed;
  }

  function addInvitee() {
    var name = els.inviteeName.value.trim();
    var email = els.inviteeEmail.value.trim();
    if (!name && !email) {
      status(els.inviteeStatus, 'A name or an email, so you know who you mean.', true);
      return;
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      status(els.inviteeStatus, "That email doesn't look right.", true);
      return;
    }
    for (var i = 0; i < state.group.members.length; i++) {
      var m = state.group.members[i];
      var sameEmail = m.email && email && m.email.toLowerCase() === email.toLowerCase();
      var sameName = !email && name && m.name.toLowerCase() === name.toLowerCase();
      if (sameEmail || sameName) {
        status(els.inviteeStatus, nameOf(m) + ' is already in the circle.', true);
        return;
      }
    }
    if (atCapacity()) {
      status(els.inviteeStatus, capacityMessage(), true);
      return;
    }
    var member = G.makeMember({ name: name, email: email, tz: viewerTz() });
    state.group.members.push(member);
    persist();
    els.inviteeName.value = '';
    els.inviteeEmail.value = '';
    renderGroupViews();
    status(els.inviteeStatus, 'Added ' + nameOf(member) + '. Waiting on their week.');
  }

  function removeMember(id) {
    state.group.members = state.group.members.filter(function (m) { return m.id !== id; });
    if (state.myId === id) {
      state.myId = null;
      G.saveMyId(null);
    }
    persist();
    renderAll();
  }

  function renderResponseSummary() {
    var total = state.group.members.length;
    var waiting = waitingOn();
    var answered = total - waiting.length;

    if (!total) {
      els.responseSummary.textContent = '';
      els.chaseWaiting.hidden = true;
      return;
    }
    if (!waiting.length) {
      els.responseSummary.innerHTML = total === 1
        ? '<strong>You\'re in.</strong> Add the others as their links arrive.'
        : '<strong>Everyone\'s in.</strong> All ' + total + ' have marked their week.';
      els.responseSummary.classList.remove('is-waiting');
      els.chaseWaiting.hidden = true;
      return;
    }

    els.responseSummary.innerHTML = '<strong>' + answered + ' of ' + total +
      '</strong> have sent their week. Still waiting on ' + listNames(waiting, true) + '.';
    els.responseSummary.classList.add('is-waiting');

    var chaseable = waiting.filter(function (m) { return m.email && m.id !== state.myId; });
    els.chaseWaiting.hidden = !chaseable.length;
    els.chaseWaiting.textContent = chaseable.length === 1
      ? 'Chase ' + nameOf(chaseable[0])
      : 'Chase the ' + chaseable.length + ' still to answer';
  }

  function renderMembers() {
    var list = els.members;
    list.textContent = '';
    if (!state.group.members.length) {
      var note = document.createElement('p');
      note.className = 'empty-note';
      note.textContent = 'Nobody yet. Save your profile, then paste in the links people send you.';
      list.appendChild(note);
      return;
    }
    state.group.members.forEach(function (m) {
      var waiting = !hasResponded(m);
      var card = document.createElement('div');
      card.className = 'member' + (m.id === state.myId ? ' is-me' : '') +
        (waiting ? ' is-waiting' : '');

      var name = document.createElement('div');
      name.className = 'member-name';
      name.textContent = m.name || 'Unnamed';
      if (m.id === state.myId) {
        var badge = document.createElement('span');
        badge.className = 'badge';
        badge.textContent = 'you';
        name.appendChild(badge);
      }
      if (waiting) {
        var pending = document.createElement('span');
        pending.className = 'badge badge-waiting';
        pending.textContent = m.id === state.myId ? 'your turn' : 'waiting';
        name.appendChild(pending);
      }
      card.appendChild(name);

      var meta = document.createElement('div');
      meta.className = 'member-meta';
      var hours = hoursOf(G.memberBits(m));
      var maybeHours = hoursOf(G.memberTentativeBits(m));
      var bits = [];
      if (m.focus) bits.push(m.focus);
      bits.push(m.tz.replace(/_/g, ' ') + ' (' + T.offsetLabel(m.tz) + ')');
      if (hours || maybeHours) {
        bits.push(formatHours(hours) + 'h free' +
          (maybeHours ? ' · ' + formatHours(maybeHours) + 'h at a push' : ''));
      } else {
        bits.push("hasn't answered yet");
      }
      meta.textContent = bits.join(' · ');
      card.appendChild(meta);

      if (m.ask) {
        var ask = document.createElement('p');
        ask.className = 'member-ask';
        ask.textContent = '“' + m.ask + '”';
        card.appendChild(ask);
      }

      if (m.email && m.id !== state.myId) {
        var mail = document.createElement('button');
        mail.type = 'button';
        mail.className = 'member-mail';
        mail.textContent = 'Email their link';
        mail.addEventListener('click', function () {
          openMail(mailtoForMember(m));
          status(els.mailStatus, 'Opened an email to ' + (m.name || m.email) + '.');
        });
        card.appendChild(mail);
      }

      var remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'member-remove';
      remove.innerHTML = '&times;';
      remove.title = 'Remove ' + (m.name || 'member');
      remove.setAttribute('aria-label', 'Remove ' + (m.name || 'member'));
      remove.addEventListener('click', function () { removeMember(m.id); });
      card.appendChild(remove);

      list.appendChild(card);
    });
  }

  /* ───────────────────── overlap heatmap ───────────────────── */

  function renderOverlapGrid() {
    var tz = viewerTz();
    els.overlapTzLabel.textContent = tz.replace(/_/g, ' ');
    buildGridSkeleton(els.overlapGrid, false);

    var members = state.group.members;
    var total = members.length;
    var counts = G.overlapCounts(members, state.anchor);
    var projections = members.map(function (m) { return G.projectMember(m, state.anchor); });
    state.projections = projections;
    var fwd = T.localToUtcMap(tz, state.anchor);
    var slotsNeeded = Math.max(1, Math.ceil(state.group.duration / T.SLOT_MINUTES));

    var chosenSlots = {};
    if (state.group.chosenUtcSlot != null) {
      for (var k = 0; k < slotsNeeded; k++) {
        chosenSlots[(state.group.chosenUtcSlot + k) % T.WEEK_SLOTS] = true;
      }
    }

    var cells = els.overlapGrid.querySelectorAll('.cell');
    for (var i = 0; i < cells.length; i++) {
      var cell = cells[i];
      var localSlot = Number(cell.dataset.slot);
      var utcSlot = fwd[localSlot];
      var freeCount = counts.free[utcSlot];
      var maybeCount = counts.tentative[utcSlot];
      cell.dataset.utcSlot = String(utcSlot);

      // A slot someone can only manage at a push counts for half, so it still
      // reads as warmer than nothing without pretending to be a yes.
      if (total && (freeCount || maybeCount)) {
        var ratio = (freeCount + maybeCount * 0.5) / total;
        cell.style.background = 'rgba(56, 189, 248, ' + (0.14 + ratio * 0.78).toFixed(3) + ')';
        if (maybeCount) cell.classList.add('has-maybe');
      }
      if (chosenSlots[utcSlot]) cell.classList.add('selected-window');

      cell.setAttribute('aria-label', cell.dataset.when + ' — ' + freeCount + ' free, ' +
        maybeCount + ' at a push, of ' + total);
      cell.addEventListener('click', onOverlapCellClick);
      cell.addEventListener('mouseenter', onOverlapCellPeek);
      cell.addEventListener('focus', onOverlapCellPeek);
    }

    renderLegend(total);
    renderReadout(state.group.chosenUtcSlot);
  }

  // When2meet hides this in a tooltip, which is invisible on a phone. A named
  // readout under the grid says exactly who is behind the slot you're pointing
  // at, in all three states.
  function onOverlapCellPeek(e) {
    renderReadout(Number(e.currentTarget.dataset.utcSlot));
  }

  function renderReadout(utcSlot) {
    var panel = els.readout;
    panel.textContent = '';
    var members = state.group.members;
    if (utcSlot == null || !members.length || !state.projections) {
      panel.textContent = 'Point at a block to see who is behind it.';
      return;
    }

    var buckets = { 2: [], 1: [], 0: [] };
    for (var i = 0; i < members.length; i++) {
      buckets[state.projections[i][utcSlot]].push(members[i]);
    }

    var inv = T.utcToLocalMap(viewerTz(), state.anchor);
    var localSlot = inv[utcSlot];
    var heading = document.createElement('div');
    heading.className = 'readout-when';
    heading.textContent = T.DAY_NAMES[T.slotDay(localSlot)] + ' ' +
      T.formatSlotTime(T.slotMinuteOfDay(localSlot), state.prefs.use12h) +
      ' · ' + viewerTz().replace(/_/g, ' ');
    panel.appendChild(heading);

    [['2', 'Free'], ['1', 'At a push'], ['0', "Can't"]].forEach(function (pair) {
      var group = buckets[pair[0]];
      if (!group.length) return;
      var row = document.createElement('div');
      row.className = 'readout-row state-' + pair[0];
      var key = document.createElement('span');
      key.className = 'readout-key';
      key.textContent = pair[1];
      var val = document.createElement('span');
      val.textContent = group.map(function (m) { return nameOrYou(m); }).join(', ');
      row.appendChild(key);
      row.appendChild(val);
      panel.appendChild(row);
    });
  }

  function onOverlapCellClick(e) {
    var utcSlot = Number(e.currentTarget.dataset.utcSlot);
    renderReadout(utcSlot);
    state.group.chosenUtcSlot = utcSlot;
    persist();
    renderGroupViews();
    status(els.inviteStatus, 'Meeting time set. The invite is ready.');
  }

  function renderLegend(total) {
    els.legend.textContent = '';
    if (!total) {
      els.legend.textContent = 'Add members to see where the week overlaps.';
      return;
    }
    var steps = [0, Math.ceil(total / 2), total];
    var seen = {};
    steps.forEach(function (n) {
      if (seen[n]) return;
      seen[n] = true;
      var item = document.createElement('span');
      item.className = 'legend-item';
      var swatch = document.createElement('span');
      swatch.className = 'legend-swatch';
      swatch.style.background = n ? 'rgba(56, 189, 248, ' + (0.14 + (n / total) * 0.78).toFixed(3) + ')' : '#12132a';
      item.appendChild(swatch);
      item.appendChild(document.createTextNode(n + ' of ' + total + ' free'));
      els.legend.appendChild(item);
    });
    var maybe = document.createElement('span');
    maybe.className = 'legend-item';
    var maybeSwatch = document.createElement('span');
    maybeSwatch.className = 'legend-swatch has-maybe';
    maybeSwatch.style.background = 'rgba(56, 189, 248, 0.4)';
    maybe.appendChild(maybeSwatch);
    maybe.appendChild(document.createTextNode('dashed: someone is stretching'));
    els.legend.appendChild(maybe);
  }

  /* ───────────────────────── windows ───────────────────────── */

  function renderWindows() {
    var container = els.windows;
    container.textContent = '';
    var members = state.group.members;
    var withAvailability = members.filter(hasResponded);

    if (withAvailability.length < 1) {
      els.windowsNote.textContent = 'Paint a week and the best windows turn up here.';
      return;
    }

    var windows = G.rankWindows(withAvailability, state.anchor, state.group.duration, { limit: 6 });
    if (!windows.length) {
      els.windowsNote.textContent = 'Nothing long enough for a ' + state.group.duration +
        '-minute session yet. Try a shorter one, or ask for more hours.';
      return;
    }

    var who = withAvailability.length === 1
      ? 'Only one week painted so far, so these are just your own free hours.'
      : 'Ranked by how many of the ' + withAvailability.length +
        ' are genuinely free for the whole session — someone stretching only breaks a tie.';
    var pendingVoices = waitingOn();
    if (pendingVoices.length) {
      who += ' ' + listNames(pendingVoices) +
        (pendingVoices.length === 1 ? " hasn't answered yet, so isn't counted." : " haven't answered yet, so aren't counted.");
    }
    els.windowsNote.textContent = who;

    var tz = viewerTz();
    windows.forEach(function (w) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'window' + (state.group.chosenUtcSlot === w.utcSlot ? ' is-chosen' : '');

      var main = document.createElement('div');
      main.className = 'window-main';

      var time = document.createElement('div');
      time.className = 'window-time';
      time.textContent = G.localWindowLabel(w.utcSlot, state.group.duration, tz, state.anchor, state.prefs.use12h) +
        ' · ' + tz.split('/').pop().replace(/_/g, ' ');
      main.appendChild(time);

      var others = withAvailability.filter(function (m) { return m.tz !== tz; });
      if (others.length) {
        var sub = document.createElement('div');
        sub.className = 'window-sub';
        sub.textContent = others.slice(0, 4).map(function (m) {
          return (m.name || 'Member') + ' ' +
            G.localWindowLabel(w.utcSlot, state.group.duration, m.tz, state.anchor, state.prefs.use12h);
        }).join('  ·  ');
        main.appendChild(sub);
      }

      if (w.stretching.length) {
        var push = document.createElement('div');
        push.className = 'window-sub window-push';
        push.textContent = 'At a push for ' +
          listNames(withAvailability.filter(function (m) { return w.stretching.indexOf(m.id) > -1; }), true);
        main.appendChild(push);
      }

      var missing = withAvailability.filter(function (m) { return w.attendees.indexOf(m.id) === -1; });
      if (missing.length) {
        var miss = document.createElement('div');
        miss.className = 'window-sub window-missing';
        miss.textContent = 'Misses ' + listNames(missing, true);
        main.appendChild(miss);
      }

      btn.appendChild(main);

      var score = document.createElement('div');
      score.className = 'window-score';
      score.innerHTML = '<strong>' + w.freeCount + '/' + withAvailability.length + '</strong>' +
        (w.stretching.length ? '+' + w.stretching.length + ' at a push' : 'free');
      btn.appendChild(score);

      btn.addEventListener('click', function () {
        state.group.chosenUtcSlot = w.utcSlot;
        persist();
        renderGroupViews();
        status(els.inviteStatus, 'Meeting time set. The invite is ready.');
      });

      container.appendChild(btn);
    });
  }

  /* ───────────────────────── invite ───────────────────────── */

  function currentPlan() {
    if (state.group.chosenUtcSlot == null) return null;
    return I.buildPlan(state.group, state.anchor, viewerTz());
  }

  function renderInvite() {
    var panel = els.invitePreview;
    panel.textContent = '';
    var heading = document.createElement('h3');
    heading.textContent = 'The invite';
    panel.appendChild(heading);

    var plan = currentPlan();
    if (!plan) {
      var empty = document.createElement('p');
      empty.className = 'invite-empty';
      empty.textContent = 'Pick a meeting time and the invite builds itself here.';
      panel.appendChild(empty);
      setInviteEnabled(false);
      return;
    }

    var tz = viewerTz();
    var first = new Date(plan.start).toLocaleString([], {
      timeZone: tz, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
      hour: '2-digit', minute: '2-digit'
    });
    var attendees = state.group.members.filter(function (m) { return m.email; });

    var zones = [];
    var seenZone = {};
    state.group.members.forEach(function (m) {
      if (!m.tz || seenZone[m.tz]) return;
      seenZone[m.tz] = true;
      var who = state.group.members.filter(function (o) { return o.tz === m.tz; })
        .map(nameOrYou).join(', ');
      zones.push(who + ': ' +
        G.localWindowLabel(state.group.chosenUtcSlot, state.group.duration, m.tz,
          state.anchor, state.prefs.use12h));
    });

    var lines = [
      ['Event', state.group.name || 'Mastermind circle'],
      ['Repeats', plan.label],
      ['First one', first + ' (' + tz.replace(/_/g, ' ') + ')'],
      ['Length', state.group.duration + ' minutes'],
      ['Pinned to', tz.replace(/_/g, ' ') + ' — it keeps this hour when the clocks change'],
      ['Everyone', zones.length ? zones.join(' · ') : '—'],
      ['Where', state.group.location || '—'],
      ['Invitees', attendees.length
        ? attendees.map(function (m) { return (m.name || m.email) + ' <' + m.email + '>'; }).join(', ')
        : 'No emails yet. Add them and the invite carries attendees.']
    ];

    lines.forEach(function (pair) {
      var row = document.createElement('div');
      row.className = 'invite-line';
      var key = document.createElement('span');
      key.className = 'invite-key';
      key.textContent = pair[0];
      var val = document.createElement('span');
      val.className = 'invite-val';
      val.textContent = pair[1];
      row.appendChild(key);
      row.appendChild(val);
      panel.appendChild(row);
    });

    setInviteEnabled(true, plan);
  }

  function setInviteEnabled(enabled, plan) {
    els.downloadIcs.disabled = !enabled;
    els.copySummary.disabled = !enabled;
    els.googleLink.setAttribute('aria-disabled', enabled ? 'false' : 'true');
    els.emailLink.setAttribute('aria-disabled', enabled ? 'false' : 'true');
    if (!enabled || !plan) {
      els.googleLink.removeAttribute('href');
      els.emailLink.removeAttribute('href');
      return;
    }
    els.googleLink.href = I.googleCalendarUrl(state.group, plan);
    var emails = state.group.members.map(function (m) { return m.email; }).filter(Boolean);
    els.emailLink.href = 'mailto:' + encodeURIComponent(emails.join(',')) +
      '?subject=' + encodeURIComponent(state.group.name || 'Our mastermind circle') +
      '&body=' + encodeURIComponent(inviteSummary(plan));
  }

  function inviteSummary(plan) {
    var tz = viewerTz();
    var first = new Date(plan.start).toLocaleString([], {
      timeZone: tz, weekday: 'long', month: 'long', day: 'numeric',
      hour: '2-digit', minute: '2-digit'
    });
    var perTz = {};
    state.group.members.forEach(function (m) { perTz[m.tz] = true; });
    var localLines = Object.keys(perTz).map(function (zone) {
      return '  ' + zone.replace(/_/g, ' ') + ': ' +
        G.localWindowLabel(state.group.chosenUtcSlot, state.group.duration, zone, state.anchor, state.prefs.use12h);
    });
    return [
      state.group.name || 'Our mastermind circle',
      '',
      plan.label + ', ' + state.group.duration + ' minutes.',
      'First session: ' + first + ' (' + tz.replace(/_/g, ' ') + ').',
      state.group.location ? 'Where: ' + state.group.location : '',
      '',
      'Local times:',
      localLines.join('\n'),
      '',
      I.buildDescription(state.group, plan)
    ].filter(function (line) { return line !== ''; }).join('\n');
  }

  function downloadICS() {
    var plan = currentPlan();
    if (!plan) return;

    // Keep the UID and advance the sequence before building, so a second
    // download updates the event already in people's calendars.
    var issue = I.nextIssue(state.group, plan);
    var isUpdate = issue.sequence > 0 && issue.sequence !== state.group.sequence;
    state.group.uid = issue.uid;
    state.group.sequence = issue.sequence;
    state.group.icsSignature = issue.signature;
    persist();

    var ics = I.buildICS(state.group, plan, me());
    var blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = I.filename(state.group);
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    status(els.inviteStatus, isUpdate
      ? 'Downloaded an update. Opening it moves the existing event rather than adding a second one.'
      : 'Downloaded ' + I.filename(state.group) + '. Open it to add every session.');
  }

  /* ───────────────────────── share ───────────────────────── */

  function renderShareLink() {
    var m = me();
    if (!m) {
      els.shareLink.value = '';
      els.shareLink.placeholder = 'Save your profile to generate a link';
      return;
    }
    els.shareLink.value = G.shareUrl(m);
  }

  // A self-link restores someone's own answers rather than adding them as
  // somebody else in their own circle.
  function claimProfileFromToken(token) {
    var parsed = G.decodeMember(token);
    if (!parsed) return null;
    var existing = null;
    for (var i = 0; i < state.group.members.length; i++) {
      var m = state.group.members[i];
      if (m.email && parsed.email && m.email.toLowerCase() === parsed.email.toLowerCase()) {
        existing = m;
        break;
      }
    }
    if (existing) {
      parsed.id = existing.id;
      Object.assign(existing, parsed);
    } else {
      state.group.members.push(parsed);
    }
    state.myId = parsed.id;
    G.saveMyId(parsed.id);
    state.myBits = G.memberBits(parsed);
    state.myTentative = G.memberTentativeBits(parsed);
    persist();
    fillFormFromMe();
    renderAll();
    return parsed;
  }

  function consumeIncomingLink() {
    var hash = location.hash || '';

    if (hash.indexOf('#me=') === 0) {
      var selfToken = hash.slice(4);
      history.replaceState(null, '', location.pathname + location.search);
      var mine = claimProfileFromToken(selfToken);
      if (mine) {
        status(els.signupStatus, 'Welcome back, ' + (mine.name || 'you') +
          '. Your answers are loaded — change what you need and send your link back.');
        scrollToSection('availability');
      }
      return;
    }

    if (hash.indexOf('#m=') !== 0) return;
    var token = hash.slice(3);
    history.replaceState(null, '', location.pathname + location.search);
    var added = addMemberFromToken(token);
    if (added) {
      status(els.addStatus, (added.name || 'A member') + ' joined from a shared link.');
      scrollToSection('schedule');
    }
  }

  /* ───────────────────── mailing links out ───────────────────── */

  function mailtoForMember(member) {
    var circle = state.group.name || 'our mastermind circle';
    var from = me();
    var firstName = (member.name || '').split(' ')[0];
    var greeting = 'Hi' + (firstName ? ' ' + firstName : '') + ',';
    var body = hasResponded(member)
      ? [
        greeting,
        '',
        'This link opens your place in ' + circle + ' — your details and the hours you marked free:',
        '',
        G.selfUrl(member),
        '',
        'Change whatever is out of date, then copy your share link underneath the grid and send it',
        'back to me so I can update the circle.'
      ]
      : [
        greeting,
        '',
        "We're working out when " + circle + ' can meet, and yours is the week still missing.',
        'This link already has your details — drag across the hours you could make, then copy',
        'your share link and send it back:',
        '',
        G.selfUrl(member),
        '',
        'Takes a minute, and nothing gets booked until you have.'
      ];
    if (from && from.name && from.id !== member.id) body.push('', '— ' + from.name);
    return 'mailto:' + encodeURIComponent(member.email) +
      '?subject=' + encodeURIComponent('Your link for ' + circle) +
      '&body=' + encodeURIComponent(body.join('\n'));
  }

  function openMail(url) {
    var a = document.createElement('a');
    a.href = url;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  // Mail apps only open one compose window per click, so walk the circle one
  // person at a time instead of firing a burst the browser would swallow.
  var mailQueue = [];

  function mailableMembers(onlyWaiting) {
    return state.group.members.filter(function (m) {
      if (!m.email || m.id === state.myId) return false;
      return onlyWaiting ? !hasResponded(m) : true;
    });
  }

  function updateMailButton() {
    var pending = mailQueue.length;
    var total = mailableMembers(false).length;
    els.chaseWaiting.disabled = pending > 0;
    if (!total) {
      els.mailNext.disabled = true;
      els.mailNext.textContent = 'Email everyone their link';
      return;
    }
    els.mailNext.disabled = false;
    els.mailNext.textContent = pending
      ? 'Next: ' + nameOf(mailQueue[0])
      : 'Email everyone their link';
  }

  function sendNextLink(onlyWaiting) {
    if (!mailQueue.length) {
      mailQueue = mailableMembers(onlyWaiting === true);
      if (!mailQueue.length) {
        status(els.mailStatus, onlyWaiting === true
          ? 'Everyone still waiting is missing an email address.'
          : 'Nobody in the circle has an email address yet.', true);
        return;
      }
    }
    var member = mailQueue.shift();
    openMail(mailtoForMember(member));
    var left = mailQueue.length;
    status(els.mailStatus, left
      ? 'Opened an email to ' + nameOf(member) + '. ' + left + ' to go.'
      : 'Opened the last one — that\'s everybody.');
    updateMailButton();
  }

  /* ──────────────────── calendar import ──────────────────── */

  // An .ics export is plain text, so the whole thing can be read here without a
  // server, an OAuth round trip, or the file ever leaving the tab. That is the
  // only import design consistent with the promise at the top of the page.

  function populateHourSelects() {
    if (!els.calStart || !els.calEnd) return;
    for (var h = 0; h <= 24; h++) {
      var label = T.formatSlotTime(h === 24 ? 23 * 60 + 59 : h * 60, state.prefs.use12h);
      if (h === 24) label = 'midnight';
      if (h < 24) {
        var a = document.createElement('option');
        a.value = String(h);
        a.textContent = label;
        els.calStart.appendChild(a);
      }
      if (h > 0) {
        var b = document.createElement('option');
        b.value = String(h);
        b.textContent = label;
        els.calEnd.appendChild(b);
      }
    }
    els.calStart.value = String(C.DEFAULTS.dayStart);
    els.calEnd.value = String(C.DEFAULTS.dayEnd);
  }

  function calendarOptions() {
    var start = parseInt(els.calStart.value, 10);
    var end = parseInt(els.calEnd.value, 10);
    if (!(end > start)) { start = C.DEFAULTS.dayStart; end = C.DEFAULTS.dayEnd; }
    return {
      weeks: parseInt(els.calWeeks.value, 10) || C.DEFAULTS.weeks,
      dayStart: start,
      dayEnd: end,
      includeAllDay: !!els.calAllDay.checked
    };
  }

  function handleCalendarFile(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onerror = function () {
      status(els.calStatus, "That file couldn't be read. Try exporting it again.", true);
    };
    reader.onload = function () {
      var text = String(reader.result || '');
      var opts = calendarOptions();
      var tz = els.tz.value || T.localTimezone();
      var result;
      try {
        result = C.availabilityFrom(text, tz, opts);
      } catch (e) {
        status(els.calStatus, "That doesn't look like a calendar export. Look for a file ending in .ics.", true);
        return;
      }
      if (!result.ok) {
        status(els.calStatus, result.reason === 'no-events'
          ? 'No events found in the next ' + opts.weeks + ' weeks, so there is nothing to go on. Paint your week by hand instead.'
          : "That doesn't look like a calendar export.", true);
        return;
      }

      state.myBits = T.bitsFromBase64(result.slots);
      state.myTentative = T.bitsFromBase64(result.tentative);

      var m = me();
      if (m) {
        syncMySlots();
      } else {
        // Nobody can be saved without a name, so hold the painted week and let
        // the signup form carry it in.
        status(els.calStatus, 'Read ' + result.stats.events + ' events. Go back a step, put your name in, and save to keep this.');
      }
      renderAll();

      var st = result.stats;
      if (m) {
        status(els.calStatus, 'Read ' + st.events + ' events across ' + st.weeks + ' weeks: ' +
          st.freeHours + 'h free, ' + st.maybeHours + 'h at a push, between ' + st.window + '.');
      }
    };
    reader.readAsText(file);
  }

  /* ─────────────────── Google Calendar ─────────────────── */

  // Offered only when a client ID is configured. Without one the button is not
  // there at all, rather than there and broken.
  function setUpGoogle() {
    if (!GC || !els.connectRow || !GC.isConfigured()) return;
    els.connectRow.hidden = false;
    els.calFileLabel.textContent = 'Or upload a calendar file';

    els.gcalConnect.addEventListener('click', function () {
      els.gcalConnect.disabled = true;
      status(els.gcalStatus, 'Opening Google\u2026');
      // connect() has to run inside the click, or the popup is blocked.
      GC.connect()
        .then(readGoogleCalendar)
        .catch(function (err) { reportGoogleError(err); })
        .then(function () { els.gcalConnect.disabled = false; });
    });

    els.gcalDisconnect.addEventListener('click', function () {
      GC.disconnect();
      els.gcalDisconnect.hidden = true;
      els.gcalConnect.textContent = 'Connect Google Calendar';
      status(els.gcalStatus, 'Disconnected. The hours you already marked are kept.');
    });
  }

  function readGoogleCalendar() {
    status(els.gcalStatus, 'Reading your calendar\u2026');
    var tz = els.tz.value || T.localTimezone();
    return GC.availability(tz, calendarOptions()).then(function (result) {
      if (!result.ok) {
        status(els.gcalStatus, 'Nothing in the next ' + calendarOptions().weeks +
          ' weeks, so there is nothing to go on. Mark your week by hand instead.', true);
        return;
      }
      applyImported(result, 'Google Calendar');
      els.gcalDisconnect.hidden = false;
      els.gcalConnect.textContent = 'Read it again';
    });
  }

  function reportGoogleError(err) {
    var reason = (err && err.message) || 'auth-failed';
    if (reason === 'cancelled') { status(els.gcalStatus, ''); return; }
    var words = {
      'not-configured': 'Google isn\u2019t set up for this site yet. Upload a calendar file instead.',
      'gis-blocked': 'Google\u2019s sign-in script didn\u2019t load \u2014 an extension may be blocking it. Upload a calendar file instead.',
      'gis-unavailable': 'Google\u2019s sign-in script didn\u2019t load. Upload a calendar file instead.',
      'token-expired': 'That connection expired. Connect again.',
      'no-token': 'Google didn\u2019t grant access. Nothing has changed.'
    };
    status(els.gcalStatus, words[reason] ||
      'Couldn\u2019t read your calendar. Upload a file instead.', true);
  }

  // One place where a read becomes your week, whichever way it arrived.
  function applyImported(result, sourceLabel) {
    state.myBits = T.bitsFromBase64(result.slots);
    state.myTentative = T.bitsFromBase64(result.tentative);
    var m = me();
    if (m) syncMySlots();
    renderAll();

    var st = result.stats;
    var where = m ? els.gcalStatus : els.gcalStatus;
    if (!m) {
      status(where, 'Read ' + st.events + ' events from ' + sourceLabel +
        '. Go back a step, put your name in, and save to keep this.');
      return;
    }
    status(where, 'Read ' + st.events + ' events across ' + st.weeks + ' weeks: ' +
      st.freeHours + 'h free, ' + st.maybeHours + 'h at a push, between ' + st.window + '.');
  }

  function clearImported() {
    state.myBits = T.emptyBitset();
    state.myTentative = T.emptyBitset();
    syncMySlots();
    renderAll();
    if (els.calFile) els.calFile.value = '';
    status(els.calStatus, 'Cleared. Paint your week, or import again.');
  }

  /* ─────────────────────── the agent ─────────────────────── */

  function renderAgentButton() {
    if (!els.agentRun) return;
    var responded = state.group.members.filter(hasResponded).length;
    els.agentRun.disabled = responded < 2;
    els.agentRun.textContent = responded < 2
      ? 'Waiting on two schedules'
      : 'Check the ' + responded + ' schedules';
  }

  function runAgent() {
    var rec = A.recommend(state.group.members, state.anchor, { duration: A.SESSION_MINUTES });
    if (!rec.ok) {
      els.agentResult.hidden = true;
      status(els.agentStatus, rec.reason === 'not-enough'
        ? 'Two schedules at least, or there is no overlap to find.'
        : 'No half-hour works for everyone who has answered. Ask someone to widen their week, or split into two circles.', true);
      return;
    }

    // The agent sets the time, the cadence and the length together — they are
    // one decision, and leaving the old 60-minute length behind would silently
    // break the run of show.
    state.group.chosenUtcSlot = rec.utcSlot;
    state.group.cadence = rec.cadence;
    state.group.duration = rec.duration;
    persist();
    syncGroupInputs();
    renderGroupViews();
    renderAgentResult(rec);
    status(els.agentStatus, 'Set. Next: the invite.');
  }

  function renderAgentResult(rec) {
    var box = els.agentResult;
    if (!box) return;
    box.hidden = false;
    box.textContent = '';
    var tz = viewerTz();

    var verdict = document.createElement('p');
    verdict.className = 'agent-verdict';
    verdict.innerHTML = '<strong>' +
      (rec.cadence === 'weekly' ? 'Weekly' : rec.cadence === 'biweekly' ? 'Fortnightly' : 'Monthly') +
      ', ' + rec.duration + ' minutes</strong> — ' +
      G.localWindowLabel(rec.utcSlot, rec.duration, tz, state.anchor, state.prefs.use12h) +
      ' <span class="muted">(' + tz.replace(/_/g, ' ') + ')</span>';
    box.appendChild(verdict);

    var why = document.createElement('p');
    why.className = 'agent-because';
    why.textContent = rec.because;
    box.appendChild(why);

    var lines = [];
    if (rec.free.length) {
      lines.push('<strong>Clear:</strong> ' + listNames(rec.free, true));
    }
    if (rec.stretching.length) {
      lines.push('<strong>At a push:</strong> ' + listNames(rec.stretching, true) +
        ' — worth asking before you send the invite.');
    }
    if (rec.missing.length) {
      lines.push('<strong>Can\'t make it:</strong> ' + listNames(rec.missing, true) +
        '. No half-hour reaches everyone, so this is the best of what is left.');
    }
    if (rec.waiting.length) {
      lines.push('<strong>Not counted:</strong> ' + listNames(rec.waiting, true) +
        ' — no week marked yet. Run this again once they answer.');
    }
    if (lines.length) {
      var ul = document.createElement('ul');
      ul.className = 'agent-lines';
      lines.forEach(function (line) {
        var li = document.createElement('li');
        li.innerHTML = line;
        ul.appendChild(li);
      });
      box.appendChild(ul);
    }

    if (rec.alternatives.length) {
      var alt = document.createElement('p');
      alt.className = 'muted agent-alt';
      alt.innerHTML = '<strong>Fallbacks:</strong> ' + rec.alternatives.map(function (w) {
        return G.localWindowLabel(w.utcSlot, rec.duration, tz, state.anchor, state.prefs.use12h);
      }).join(' · ');
      box.appendChild(alt);
    }
  }

  /* ─────────────────────── the rota ─────────────────────── */

  // Who shares is settled by the circle's membership, not by a roll of the dice
  // on the night, so every member's browser draws the same pairs with no server
  // between them.

  function renderRota() {
    var list = els.rota;
    if (!list) return;
    list.textContent = '';
    var members = state.group.members;

    if (members.length < 2) {
      els.rotaNote.textContent = 'Two people in the circle and the rota appears here.';
      return;
    }

    var sessions = A.rota(members, 0, Math.min(6, members.length * 2));
    var dates = I.sessionDates(state.group, state.anchor, sessions.length, viewerTz());

    sessions.forEach(function (session, i) {
      var li = document.createElement('li');
      var when = document.createElement('span');
      when.className = 'rota-when';
      when.textContent = dates && dates[i] ? dates[i] : 'Session ' + (i + 1);
      li.appendChild(when);

      var who = document.createElement('span');
      who.className = 'rota-who';
      who.textContent = listNames(session.sharers, true);
      li.appendChild(who);

      list.appendChild(li);
    });

    var turns = Math.ceil(members.length / A.SHARERS_PER_SESSION);
    els.rotaNote.textContent = members.length <= A.SHARERS_PER_SESSION
      ? 'With ' + members.length + ' in the circle, everyone shares every time.'
      : 'Everyone has shared after ' + turns + ' sessions, then it starts again in a new order.';
  }

  /* ───────────────────────── render ───────────────────────── */

  function renderGroupViews() {
    if (S) S.refresh();
    renderShareLink();
    renderMembers();
    renderResponseSummary();
    renderCapacityHint();
    updateMailButton();
    renderOverlapGrid();
    renderWindows();
    renderAgentButton();
    renderRota();
    renderInvite();
  }

  function renderAll() {
    buildGridSkeleton(els.myGrid, true);
    paintMyGrid();
    renderGroupViews();
  }

  function updatePaintButtons() {
    document.querySelectorAll('[data-paint]').forEach(function (btn) {
      var on = btn.dataset.paint === state.paintMode;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function syncGroupInputs() {
    els.gName.value = state.group.name;
    els.gDuration.value = String(state.group.duration);
    els.gStart.value = state.group.startDate;
    els.gLocation.value = state.group.location;
    var radios = document.querySelectorAll('input[name="cadence"]');
    for (var i = 0; i < radios.length; i++) radios[i].checked = radios[i].value === state.group.cadence;
    els.showAllHours.checked = state.prefs.allHours;
    els.use12h.checked = state.prefs.use12h;
  }

  /* ───────────────────────── boot ───────────────────────── */

  function bindEvents() {
    els.signupForm.addEventListener('submit', saveProfile);
    els.tz.addEventListener('change', function () {
      updateTzHint();
      var m = me();
      if (m) { m.tz = els.tz.value; persist(); renderGroupViews(); }
    });

    document.querySelectorAll('[data-fill]').forEach(function (btn) {
      btn.addEventListener('click', function () { applyFill(btn.dataset.fill); });
    });

    els.calFile.addEventListener('change', function () {
      handleCalendarFile(els.calFile.files && els.calFile.files[0]);
    });
    // Re-reading on an option change saves people hunting for the file again.
    [els.calWeeks, els.calStart, els.calEnd, els.calAllDay].forEach(function (el) {
      el.addEventListener('change', function () {
        var file = els.calFile.files && els.calFile.files[0];
        if (file) handleCalendarFile(file);
      });
    });
    els.calClear.addEventListener('click', clearImported);
    setUpGoogle();

    els.agentRun.addEventListener('click', runAgent);

    els.showAllHours.addEventListener('change', function () {
      state.prefs.allHours = els.showAllHours.checked;
      savePrefs();
      renderAll();
    });
    els.use12h.addEventListener('change', function () {
      state.prefs.use12h = els.use12h.checked;
      savePrefs();
      renderAll();
    });

    els.copyLink.addEventListener('click', function () {
      if (!els.shareLink.value) {
        status(els.shareStatus, 'Save your profile first.', true);
        return;
      }
      copyText(els.shareLink.value).then(function () {
        status(els.shareStatus, "Copied. Send it to whoever's organising.");
      }, function () {
        els.shareLink.select();
        status(els.shareStatus, 'Press ⌘/Ctrl+C to copy.', true);
      });
    });

    els.addMember.addEventListener('click', function () {
      var value = els.memberToken.value.trim();
      if (!value) {
        status(els.addStatus, 'Paste a share link first.', true);
        return;
      }
      if (addMemberFromToken(value)) els.memberToken.value = '';
    });
    els.memberToken.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); els.addMember.click(); }
    });

    els.gName.addEventListener('input', function () {
      state.group.name = els.gName.value;
      persist();
      renderInvite();
    });
    els.gDuration.addEventListener('change', function () {
      state.group.duration = Number(els.gDuration.value);
      persist();
      renderGroupViews();
    });
    els.gStart.addEventListener('change', function () {
      state.group.startDate = els.gStart.value;
      var moved = reanchor();
      persist();
      // A new anchor re-reads every offset, so the heatmap and the rankings
      // have to be rebuilt, not just the invite.
      if (moved) renderGroupViews();
      else renderInvite();
    });
    els.gLocation.addEventListener('input', function () {
      state.group.location = els.gLocation.value;
      persist();
      renderInvite();
    });
    document.querySelectorAll('input[name="cadence"]').forEach(function (radio) {
      radio.addEventListener('change', function () {
        if (!radio.checked) return;
        state.group.cadence = radio.value;
        persist();
        renderInvite();
      });
    });

    document.querySelectorAll('[data-paint]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.paintMode = btn.dataset.paint;
        updatePaintButtons();
      });
    });

    els.mailNext.addEventListener('click', function () { sendNextLink(false); });
    els.chaseWaiting.addEventListener('click', function () { sendNextLink(true); });
    els.addInvitee.addEventListener('click', addInvitee);
    [els.inviteeName, els.inviteeEmail].forEach(function (input) {
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); addInvitee(); }
      });
    });

    els.downloadIcs.addEventListener('click', downloadICS);
    els.copySummary.addEventListener('click', function () {
      var plan = currentPlan();
      if (!plan) return;
      copyText(inviteSummary(plan)).then(function () {
        status(els.inviteStatus, 'Copied. Paste it into the group chat.');
      }, function () {
        status(els.inviteStatus, 'Copying failed; your browser blocked it.', true);
      });
    });

    els.resetAll.addEventListener('click', function () {
      if (!confirm('Delete your profile and your circle from this device?')) return;
      try {
        localStorage.removeItem(G.STORAGE_KEY);
        localStorage.removeItem('kereitsu.me.v1');
        localStorage.removeItem(PREFS_KEY);
      } catch (e) { /* nothing to clean up */ }
      location.hash = '';
      location.reload();
    });
  }

  function init() {
    els = {
      signupForm: $('signup-form'), name: $('f-name'), email: $('f-email'), tz: $('f-tz'),
      focus: $('f-focus'), ask: $('f-ask'), tzHint: $('tz-hint'), signupStatus: $('signup-status'),
      gridTzLabel: $('grid-tz-label'), myGrid: $('my-grid'), mySummary: $('my-summary'),
      showAllHours: $('show-all-hours'), use12h: $('use-12h'),
      shareLink: $('share-link'), copyLink: $('copy-link'), shareStatus: $('share-status'),
      gName: $('g-name'), memberToken: $('member-token'), addMember: $('add-member'),
      addStatus: $('add-status'), members: $('members'),
      mailNext: $('mail-next'), mailStatus: $('mail-status'),
      inviteeName: $('invitee-name'), inviteeEmail: $('invitee-email'),
      addInvitee: $('add-invitee'), inviteeStatus: $('invitee-status'),
      responseSummary: $('response-summary'), chaseWaiting: $('chase-waiting'),
      overlapGrid: $('overlap-grid'), overlapTzLabel: $('overlap-tz-label'), legend: $('legend'),
      windows: $('windows'), windowsNote: $('windows-note'), readout: $('readout'),
      gDuration: $('g-duration'), gStart: $('g-start'), gLocation: $('g-location'),
      invitePreview: $('invite-preview'), downloadIcs: $('download-ics'),
      googleLink: $('google-link'), emailLink: $('email-link'), copySummary: $('copy-summary'),
      inviteStatus: $('invite-status'), resetAll: $('reset-all'),
      calFile: $('cal-file'), calWeeks: $('cal-weeks'), calStart: $('cal-start'),
      calEnd: $('cal-end'), calAllDay: $('cal-allday'), calClear: $('cal-clear'),
      calStatus: $('cal-status'), capacityHint: $('capacity-hint'),
      connectRow: $('connect-row'), gcalConnect: $('gcal-connect'),
      gcalDisconnect: $('gcal-disconnect'), gcalStatus: $('gcal-status'),
      calFileLabel: $('cal-file-label'),
      agentRun: $('agent-run'), agentStatus: $('agent-status'), agentResult: $('agent-result'),
      rota: $('rota'), rotaNote: $('rota-note'),
      sheet: $('sheet'), openSheet: $('open-sheet'), closeSheet: $('close-sheet')
    };

    if (els.openSheet) els.openSheet.addEventListener('click', openSheet);
    if (els.closeSheet) els.closeSheet.addEventListener('click', closeSheet);
    if (els.sheet) {
      els.sheet.addEventListener('click', function (e) {
        if (e.target === els.sheet) closeSheet();
      });
    }
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && els.sheet && !els.sheet.hidden) closeSheet();
    });

    if (S) S.configure({ isDone: stepIsDone, openSheet: openSheet });

    // Opening a share link while the page is already open changes the hash
    // without reloading, so the link would otherwise be swallowed. The page is
    // a single screen now, which makes that a likely way to arrive.
    global.addEventListener('hashchange', consumeIncomingLink);

    loadPrefs();
    state.anchor = computeAnchor();
    updatePaintButtons();
    populateTimezones();
    populateHourSelects();
    fillFormFromMe();
    syncGroupInputs();
    bindEvents();
    bindGridDragging();
    renderAll();
    consumeIncomingLink();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);
