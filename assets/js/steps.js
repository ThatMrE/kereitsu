/* Kereitsu — the click-through.

   The page used to be one long scroll, which on a phone meant thumbing past
   four screens of explanation to reach the grid, and past the grid to find out
   whether anyone had answered. Here each step is its own screen and only one is
   ever in the document's flow, so the thing you are doing is the whole view.

   The step is deliberately NOT kept in the URL hash. The hash already carries
   share links (#m= and #me=), and writing a step into it would overwrite a link
   someone had just been sent. Position is remembered in localStorage instead. */
(function (global) {
  'use strict';

  var KEY = 'kereitsu.step.v1';

  // Old in-page anchors still appear in copy and in anything already shared.
  // Rather than hunt them down, map them onto the step that now holds them.
  var ANCHORS = {
    top: 'start',
    join: 'you',
    availability: 'week',
    schedule: 'circle',
    invite: 'invite',
    // The explainers are no longer in the flow at all; they live in the sheet.
    what: ':sheet', how: ':sheet', questions: ':sheet', faq: ':sheet'
  };

  var state = {
    ids: [],
    index: 0,
    els: {},
    sections: {},
    onChange: null,
    isDone: null,
    openSheet: null
  };

  function clamp(i) {
    return Math.max(0, Math.min(state.ids.length - 1, i));
  }

  function save() {
    try { localStorage.setItem(KEY, state.ids[state.index]); } catch (e) { /* fine */ }
  }

  function restore() {
    try {
      var id = localStorage.getItem(KEY);
      var at = state.ids.indexOf(id);
      return at < 0 ? 0 : at;
    } catch (e) { return 0; }
  }

  function render() {
    var id = state.ids[state.index];

    state.ids.forEach(function (sid, i) {
      var el = state.sections[sid];
      // `hidden` rather than a class: a hidden section is out of the flow, so
      // the page is only ever as tall as the step you are on, and nothing
      // offscreen can be reached by tabbing into it.
      el.hidden = i !== state.index;
      el.classList.toggle('is-active', i === state.index);
    });

    var first = state.index === 0;
    var last = state.index === state.ids.length - 1;

    if (state.els.stepbar) state.els.stepbar.hidden = first;
    if (state.els.back) {
      state.els.back.disabled = state.index <= 1;
      state.els.back.textContent = state.index <= 1 ? 'Back' : 'Back';
    }
    if (state.els.next) {
      state.els.next.hidden = last;
      var ahead = state.ids[state.index + 1];
      state.els.next.textContent = ahead ? nextLabel(ahead) : 'Done';
    }

    if (state.els.bar) {
      // The start screen reads as 0; the last step as full.
      var pct = state.ids.length < 2 ? 0 : (state.index / (state.ids.length - 1)) * 100;
      state.els.bar.style.width = pct.toFixed(1) + '%';
    }

    renderDots();

    if (state.onChange) state.onChange(id);
  }

  function nextLabel(id) {
    var el = state.sections[id];
    var label = el && el.getAttribute('data-label');
    return label ? label + ' \u2192' : 'Next \u2192';
  }

  function renderDots() {
    var list = state.els.dots;
    if (!list) return;
    list.textContent = '';
    state.ids.forEach(function (sid, i) {
      if (i === 0) return; // the start screen is not a step
      var li = document.createElement('li');
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dot';
      var el = state.sections[sid];
      var label = (el && el.getAttribute('data-label')) || sid;
      btn.setAttribute('aria-label', 'Step ' + i + ': ' + label);
      if (i === state.index) {
        btn.classList.add('is-current');
        btn.setAttribute('aria-current', 'step');
      }
      // A filled dot means that step has something in it — so you can see at a
      // glance what is still owed without walking back through every screen.
      if (state.isDone && state.isDone(sid)) btn.classList.add('is-done');
      btn.addEventListener('click', function () { go(sid); });
      li.appendChild(btn);
      list.appendChild(li);
    });
  }

  function go(idOrIndex, opts) {
    var i = typeof idOrIndex === 'number' ? idOrIndex : state.ids.indexOf(idOrIndex);
    if (i < 0) return false;
    var changed = i !== state.index;
    state.index = clamp(i);
    save();
    render();
    if (!(opts && opts.quiet) && changed) {
      // Land at the top of the new screen, not wherever the last one was
      // scrolled to.
      if (global.scrollTo) global.scrollTo({ top: 0, behavior: 'auto' });
      var h = state.sections[state.ids[state.index]].querySelector('h1, h2');
      if (h) {
        h.setAttribute('tabindex', '-1');
        try { h.focus({ preventScroll: true }); } catch (e) { /* older browsers */ }
      }
    }
    return true;
  }

  function next() { return go(state.index + 1); }
  function back() { return go(state.index - 1); }

  // Keeps old anchors working: returns true when the href was handled.
  function handleAnchor(href) {
    if (!href || href.charAt(0) !== '#') return false;
    var target = ANCHORS[href.slice(1)];
    if (!target) return false;
    if (target === ':sheet') {
      if (state.openSheet) state.openSheet();
      return true;
    }
    return go(target);
  }

  // Options arrive later, from app.js. Keeping them separate from init is the
  // point: the steps hide themselves the moment this file runs, so a stale or
  // failed app.js cannot leave the page stuck on a screen with no way forward.
  function configure(opts) {
    var options = opts || {};
    if (options.onChange) state.onChange = options.onChange;
    if (options.isDone) state.isDone = options.isDone;
    if (options.openSheet) state.openSheet = options.openSheet;
    if (options.start != null) {
      var at = state.ids.indexOf(options.start);
      if (at >= 0) state.index = at;
    }
    if (state.ids.length) render();
  }

  function init(opts) {
    var options = opts || {};
    state.onChange = options.onChange || null;
    state.isDone = options.isDone || null;
    state.openSheet = options.openSheet || null;

    var found = document.querySelectorAll('[data-step]');
    state.ids = [];
    for (var i = 0; i < found.length; i++) {
      var id = found[i].getAttribute('data-step');
      state.ids.push(id);
      state.sections[id] = found[i];
    }
    if (!state.ids.length) return;

    state.els = {
      stepbar: document.getElementById('stepbar'),
      back: document.getElementById('step-back'),
      next: document.getElementById('step-next'),
      dots: document.getElementById('step-dots'),
      bar: document.getElementById('progress-bar')
    };

    if (state.els.back) state.els.back.addEventListener('click', back);
    if (state.els.next) state.els.next.addEventListener('click', next);

    // Any in-page link anywhere on the page becomes step navigation.
    document.addEventListener('click', function (e) {
      var a = e.target.closest && e.target.closest('a[href^="#"]');
      if (!a) return;
      if (a.classList.contains('skip-link')) return;
      if (handleAnchor(a.getAttribute('href'))) e.preventDefault();
    });

    state.index = clamp(options.start != null
      ? Math.max(0, state.ids.indexOf(options.start))
      : restore());
    render();
  }

  // Run as soon as this file executes. It sits at the end of the body, so every
  // step is already parsed; hiding them here rather than in the markup means
  // the page without this file is the old long scroll — degraded, but whole.
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () { init({}); });
    } else {
      init({});
    }
  }

  global.KZSteps = {
    init: init,
    configure: configure,
    go: go,
    next: next,
    back: back,
    refresh: render,
    handleAnchor: handleAnchor,
    current: function () { return state.ids[state.index]; },
    ids: function () { return state.ids.slice(); }
  };
})(typeof window !== 'undefined' ? window : globalThis);
