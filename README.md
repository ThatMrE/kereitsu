# Kereitsu

Live at [kereitsu.org](https://kereitsu.org).

A static site for starting and scheduling a mastermind circle. It covers the
whole path from "we should do this" to a recurring event in everyone's
calendar:

- **An explainer** — what a keiretsu is, where the idea comes from, and what a
  modern mastermind borrows from it.
- **Signup** — name, email, timezone, what you're building, and the one
  question the circle ever asks: *what are you struggling with right now?*
- **Calendar import** — drop in an `.ics` export and the page reads your week
  off it, in the browser, instead of you painting a grid by hand.
- **A schedule overlap tool** — every member's free half-hours in their own
  local time; the site projects all of it onto one timeline and shows where the
  week actually overlaps.
- **A scheduling agent** — reads all five schedules, commits to one 30-minute
  slot, and says whether the circle can hold a weekly slot or should go monthly.
- **A sharer rota** — two people share every session, drawn in advance so every
  browser agrees without a server.
- **Cadence** — weekly, fortnightly or monthly, with a session length.
- **A calendar invite** — a standard recurring `.ics` with attendees attached,
  plus a Google Calendar link and a copyable summary.

## Running it

There is no build step and no dependencies. From this directory:

```sh
python3 -m http.server 8000
```

Then open [http://localhost:8000](http://localhost:8000). Opening `index.html`
directly in a browser works too.

The same files deploy as-is to Netlify, GitHub Pages, or any static host.
`netlify.toml` only sets security headers. It does not change the publish
directory or any redirects.

## How it works without a server

Everything lives in the browser. There is no backend, no account and no
database.

A member fills in their profile and availability, and the page compresses it
into a link carrying only their name, email, timezone and availability bitset.
Group state is kept in `localStorage` under `kereitsu.*` keys, and the footer
has a reset that clears it.

There are two kinds of link, because they mean opposite things on arrival:

| Link | Sent by | On opening |
| --- | --- | --- |
| `#m=…` | a member, to the organiser | adds that person to your circle |
| `#me=…` | the organiser, back to a member | loads it as *your own* profile |

The organiser pastes a `#m=` link into *Add a member*, or just opens it. The
`#me=` direction is what *Email everyone their link* sends: it puts someone
back in front of their own answers on any device, so they can adjust the hours
they marked and send a fresh `#m=` link back.

The trade-off is deliberate: no data leaves the device, and the cost is that
the organiser holds the canonical copy of the circle.

## The click-through

The page is a wizard, not a scroll: a start screen and then five steps, one on
screen at a time, with the controls fixed at the bottom where a thumb is.

```
start  →  1 You  →  2 Your week  →  3 Circle  →  4 The time  →  5 Invite
```

A step that is not current is `hidden`, so it is out of the document's flow —
the page is never taller than the screen you are on, and nothing offscreen can
be reached by tabbing into it. The explainers (what a keiretsu is, the session
format, the FAQ) are out of the flow entirely, behind **How it works**.

The step is deliberately *not* in the URL. The hash already carries share links
(`#m=` and `#me=`), and writing a step into it would overwrite a link someone
had just been sent. Position lives in `localStorage` instead, so you come back
where you left off, and an arriving share link picks the step for you — `#me=`
lands on your own week, `#m=` on the circle.

On a phone the week grid drops its time gutter so all seven days fit without a
sideways scroll inside a vertical one. Cells are `touch-action: pan-y` there, so
a finger can still scroll past a grid that is taller than the screen: a touch
commits nothing until the gesture proves itself — straight down scrolls,
sideways paints, and going nowhere is a tap that toggles one cell. A mouse
paints from the moment it goes down, as before.

## The format

The site is opinionated about the meeting itself, because an unstructured
mastermind is the one that dies:

- **Five people at most.** Enforced on every path that adds someone. Two
  sharers at twelve minutes each does not fit into half an hour with six.
- **One question.** "What are you struggling with right now?" It is the signup
  field and the only thing on the agenda.
- **Thirty minutes.** The default session length, and what the agent books.
- **Two people share, drawn in advance.** Nobody volunteers and nobody hides.

## Importing a calendar

`assets/js/calendar.js` parses an `.ics` export in the browser: line
unfolding, `VEVENT`, `DTSTART`/`DTEND`/`DURATION`, `RRULE` (`FREQ`,
`INTERVAL`, `BYDAY` including monthly ordinals like `2TH`, `COUNT`, `UNTIL`),
`EXDATE`, and the two "not really busy" markers, `STATUS:CANCELLED` and
`TRANSP:TRANSPARENT`.

A file upload was chosen over the Google Calendar API or an iCal URL for one
reason: an `.ics` is plain text, so it needs no fetch, no OAuth and no CORS —
and the file never leaves the tab, which is the promise the rest of the site
makes.

Occurrences are expanded across the next few weeks and turned into the same
two bitsets the grid uses, conservatively:

| Busy in… | Marked |
| --- | --- |
| no week | free |
| some weeks | at a push |
| every week | blocked |

Only half-hours inside the chosen day window (08:00–20:00 by default) are
claimed at all, and all-day events are ignored unless you ask for them —
a birthday is not a meeting.

## Connecting a Google Calendar

Off by default, and the site is unchanged until it is switched on. When it is,
"Connect Google Calendar" sits beside the file upload and fills the same grid.

It keeps the no-server promise. Google Identity Services hands a browser an
access token directly, with **no client secret and nothing to exchange
server-side** — see Google's [JavaScript quickstart][gq], which notes that
client secrets are not used for Web applications. Events go Google &rarr; the
tab, and what leaves the tab is still only which half-hours you are free. The
honest change is that the page now talks to Google at all, which it did not
before; the `.ics` upload stays for anyone who would rather it did not.

[gq]: https://developers.google.com/workspace/calendar/api/quickstart/js

To switch it on:

1. In a Google Cloud project, enable the Google Calendar API.
2. Create an OAuth client ID of type **Web application** and list the site's
   origin (and `http://localhost:PORT` for local work) under *Authorized
   JavaScript origins*. There is no secret to store.
3. Put the ID in `index.html`:

   ```html
   <meta name="google-client-id" content="....apps.googleusercontent.com">
   ```

Until that holds an ID, `KZGoogle.isConfigured()` is false and the button is
not rendered at all, rather than rendered and broken.

Two things to know before turning it on. `calendar.readonly` is a **sensitive
scope**, so until Google has verified the consent screen people see an
unverified-app warning and the project is capped at about a hundred users. And
tokens are short-lived with no refresh token, so people reconnect each session
— which suits a calendar that is read once to fill a grid and then forgotten.

Sending email is deliberately *not* done this way: Gmail's send scope is
*restricted* and needs a third-party security assessment, which is out of
proportion here. The invite still goes out through `mailto:`.

Both ways in share everything downstream of parsing. `availabilityFrom` reads
`.ics` text; `availabilityFromEvents` takes events that are already expanded,
which is what the API returns with `singleEvents=true`. Google's items are
mapped to the same event shape and nothing but their times is carried over —
no title, no guests, no location.

## The agent

`assets/js/agent.js` does two jobs, both deliberately deterministic.

**Picking the time.** It ranks windows with the same function the heat map
uses, so the recommendation and the grid can never disagree, then chooses a
cadence from what it found:

| What it sees | What it says |
| --- | --- |
| everyone free, and spare slots | weekly — safe to commit to |
| everyone free, one slot only | weekly, with the fragility flagged |
| everyone can make it, someone stretching | monthly — a stretch survives monthly, not weekly |
| not everyone reachable | monthly — meet less often, protect the one that works |

**Picking who shares.** Five browsers with no server between them have to
agree on the same two names, so the draw is seeded rather than rolled: FNV-1a
over the circle's *sorted* member ids, then mulberry32 and a Fisher–Yates
shuffle. Sorting first is load-bearing — the organiser's list and a member's
list hold the same people in a different order, and a seeded shuffle of a
differently ordered array is a different shuffle.

People come out of a bag, so nobody shares twice before everyone has shared
once. A round of five does not divide into pairs evenly, so the leftover
carries into the next round, and each new round is rotated to avoid putting
the same person — or the same pair — on two sessions running. A circle of
three or four has too few people for that rule to be satisfiable, so there it
is relaxed rather than faked.

## Timezones

Availability is stored per member as a 336-bit set — 7 days × 48 half-hour
slots — in their **own local wall-clock time**. To compare members, every set
is projected onto a common UTC week (the upcoming Monday, used as an anchor)
using `Intl` offsets, so half-hour zones like `Asia/Kolkata` and cross-midnight
wraps like `Australia/Sydney` land correctly.

Meeting windows are ranked by how many members can attend the *whole* session,
then by how civil the local hour is for everyone (08:00–20:00 scores best),
then by how early in the week they fall.

The anchor week follows the circle's chosen start date, so offsets are read at
the time of year the circle actually begins. Changing that date re-reads every
offset and remaps the chosen slot, holding the wall-clock time rather than the
UTC index.

The `.ics` pins the series to the organiser's timezone with `DTSTART;TZID=` and
a generated `VTIMEZONE`, so a meeting set for 14:00 stays at 14:00 when the
clocks change — rather than sliding an hour, which is what a UTC `DTSTART`
would do.

## Layout

```
index.html              markup for every section
favicon.svg             tab icon
netlify.toml            security headers
assets/og.png           social share image
assets/css/styles.css   all styling
assets/js/time.js       timezone maths, week slots, bitsets
assets/js/group.js      group state, share links, overlap ranking
assets/js/steps.js      the click-through: which step is showing
assets/js/calendar.js   .ics parsing, recurrence expansion, availability
assets/js/gcal.js       Google Calendar over OAuth, in the browser
assets/js/agent.js      slot and cadence recommendation, the sharer rota
assets/js/invite.js     .ics generation, RRULEs, Google Calendar links
assets/js/app.js        UI wiring
```

`steps.js` owns only which section is visible; everything else is unchanged by
it. The five logic modules have no DOM dependencies and attach to `window`, so
they can be exercised directly in Node with a small shim:

```js
global.window = global;
['time', 'group', 'calendar', 'agent', 'invite']
  .forEach(f => require(`./assets/js/${f}.js`));

KZAgent.rota(members, 0, 6);          // the next six sessions
KZCalendar.availabilityFrom(ics, tz); // a week, read off a calendar
```

Released under the [MIT license](LICENSE).
