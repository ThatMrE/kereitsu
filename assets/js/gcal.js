/* Kereitsu — reading a Google Calendar without a server.

   The rest of the site promises that nothing leaves your browser, and this
   keeps that promise. Google Identity Services hands a browser an access token
   directly, with no client secret and nothing to exchange server-side, so the
   page talks to Google and to nobody else — your events go Google -> this tab,
   and what leaves the tab afterwards is still only which half-hours you are
   free. The honest change is that the page now talks to Google at all, which
   it did not before; the .ics upload remains for anyone who would rather it
   did not.

   Set up, once, by whoever runs the site:
     1. In a Google Cloud project, enable the Google Calendar API.
     2. Create an OAuth client ID of type "Web application" and list the site's
        origin (https://kereitsu.org, and http://localhost:PORT to work on it)
        under Authorized JavaScript origins. There is no client secret here:
        the token flow does not use one, which is what makes this possible.
     3. Put the ID in index.html:  <meta name="google-client-id" content="...">

   Until that meta tag holds an ID, connecting is simply not offered. The site
   works exactly as it does today.

   One thing to know before turning it on: calendar.readonly is a "sensitive"
   scope, so until Google has verified the consent screen, people see an
   unverified-app warning and the project is capped at a hundred users. */
(function (global) {
  'use strict';

  var T = global.KZTime;
  var C = global.KZCalendar;

  var GIS_SRC = 'https://accounts.google.com/gsi/client';
  var SCOPE = 'https://www.googleapis.com/auth/calendar.readonly';
  var API = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';

  // Tokens come back short-lived and with no refresh token, which suits this:
  // the calendar is read once to fill the grid in, and nothing is kept.
  var token = null;
  var tokenClient = null;
  var gisPromise = null;

  function clientId() {
    var meta = document.querySelector('meta[name="google-client-id"]');
    var id = meta && meta.getAttribute('content');
    if (!id) return null;
    id = id.trim();
    // The placeholder must not count as configured.
    if (!id || id.indexOf('YOUR_') === 0) return null;
    return id;
  }

  function isConfigured() { return !!clientId(); }

  function loadGis() {
    if (gisPromise) return gisPromise;
    gisPromise = new Promise(function (resolve, reject) {
      if (global.google && global.google.accounts && global.google.accounts.oauth2) {
        resolve(global.google);
        return;
      }
      var s = document.createElement('script');
      s.src = GIS_SRC;
      s.async = true;
      s.defer = true;
      s.onload = function () {
        if (global.google && global.google.accounts && global.google.accounts.oauth2) {
          resolve(global.google);
        } else {
          reject(new Error('gis-unavailable'));
        }
      };
      s.onerror = function () { reject(new Error('gis-blocked')); };
      document.head.appendChild(s);
    });
    return gisPromise;
  }

  // Resolves with an access token, or rejects with a reason the caller can
  // show. Google's popup is opened by this call, so it has to run inside the
  // click that asked for it or the browser will block it.
  function connect() {
    var id = clientId();
    if (!id) return Promise.reject(new Error('not-configured'));

    return loadGis().then(function (google) {
      return new Promise(function (resolve, reject) {
        tokenClient = google.accounts.oauth2.initTokenClient({
          client_id: id,
          scope: SCOPE,
          callback: function (response) {
            if (response && response.access_token) {
              token = response.access_token;
              resolve(token);
            } else {
              reject(new Error((response && response.error) || 'no-token'));
            }
          },
          error_callback: function (err) {
            // Closing the popup lands here, and is not worth an error message.
            reject(new Error((err && err.type) === 'popup_closed' ? 'cancelled' : 'auth-failed'));
          }
        });
        tokenClient.requestAccessToken({ prompt: '' });
      });
    });
  }

  function disconnect() {
    var held = token;
    token = null;
    if (held && global.google && global.google.accounts && global.google.accounts.oauth2) {
      try { global.google.accounts.oauth2.revoke(held); } catch (e) { /* best effort */ }
    }
  }

  function isConnected() { return !!token; }

  /* ---------- reading the calendar ---------- */

  // singleEvents=true asks Google to expand recurrence for us, so every item
  // comes back as a concrete instance and none of the RRULE handling in
  // calendar.js has to run twice in two places.
  function fetchEvents(fromMs, toMs, fetchImpl) {
    var doFetch = fetchImpl || global.fetch.bind(global);
    var out = [];

    function page(pageToken) {
      var url = API +
        '?timeMin=' + encodeURIComponent(new Date(fromMs).toISOString()) +
        '&timeMax=' + encodeURIComponent(new Date(toMs).toISOString()) +
        '&singleEvents=true&orderBy=startTime&maxResults=2500' +
        (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : '');

      return doFetch(url, { headers: { Authorization: 'Bearer ' + token } })
        .then(function (res) {
          if (res.status === 401 || res.status === 403) {
            token = null;
            throw new Error('token-expired');
          }
          if (!res.ok) throw new Error('http-' + res.status);
          return res.json();
        })
        .then(function (body) {
          out = out.concat(body.items || []);
          // A long horizon on a busy calendar pages; follow it rather than
          // quietly reading a quarter of someone's month.
          if (body.nextPageToken && out.length < 10000) return page(body.nextPageToken);
          return out;
        });
    }

    return page(null);
  }

  // Google's item -> the event shape calendar.js already works in. Nothing
  // here is interpreted beyond its times: no title, no guests, no location,
  // because none of that is wanted and none of it should be in memory a moment
  // longer than the request that carried it.
  function toEvents(items, tz) {
    var events = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i] || {};
      if (it.status === 'cancelled') continue;
      // transparency "transparent" is Google's "free", the same marker the
      // .ics path honours.
      if (it.transparency === 'transparent') continue;

      var s = it.start || {}, e = it.end || {};
      var start, end, allDay;

      if (s.date) {
        allDay = true;
        start = dateOnlyToMs(s.date, tz);
        end = e.date ? dateOnlyToMs(e.date, tz) : start + 86400000;
      } else if (s.dateTime) {
        allDay = false;
        start = Date.parse(s.dateTime);
        end = e.dateTime ? Date.parse(e.dateTime) : start + 3600000;
      } else {
        continue;
      }
      if (!isFinite(start) || !isFinite(end) || end <= start) continue;

      events.push({
        start: start,
        end: end,
        allDay: allDay,
        rrule: null,      // singleEvents=true means these are already instances
        exdates: []
      });
    }
    return events;
  }

  function dateOnlyToMs(value, tz) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!m) return NaN;
    return T.wallTimeToInstant(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, tz);
  }

  // The whole read, in the same shape the .ics upload returns, so the UI and
  // everything downstream cannot tell the two apart.
  function availability(tz, options, deps) {
    var opts = options || {};
    var weeks = opts.weeks || C.DEFAULTS.weeks;
    var anchor = T.anchorMonday(opts.anchor);
    var impl = (deps && deps.fetch) || null;
    var items = (deps && deps.items) || null;

    var got = items
      ? Promise.resolve(items)
      : fetchEvents(anchor, anchor + weeks * 604800000, impl);

    return got.then(function (list) {
      var events = toEvents(list, tz);
      var result = C.availabilityFromEvents(events, tz, opts);
      if (result.ok) result.source = 'google';
      return result;
    });
  }

  global.KZGoogle = {
    SCOPE: SCOPE,
    clientId: clientId,
    isConfigured: isConfigured,
    isConnected: isConnected,
    connect: connect,
    disconnect: disconnect,
    fetchEvents: fetchEvents,
    toEvents: toEvents,
    availability: availability,
    // for tests
    _setToken: function (t) { token = t; }
  };
})(typeof window !== 'undefined' ? window : globalThis);
