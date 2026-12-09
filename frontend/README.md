# Lexora Frontend

React/Vite frontend for Lexora.

Source lives in `src/`.

## Local Commands

```bash
npm ci
npm run dev
npm test
npm run lint
npm run build
```

Use Node 22.22.2+, 24.15.0+, or 26+; the Docker builder uses Node 26.
TypeScript stays on 6.0.3 because typescript-eslint 8.72.1 requires TypeScript
below 6.1. Upgrade it when the lint adapter supports TypeScript 7.
The minimatch override supplies the patched 11.x release to ESLint and its
TypeScript adapter while their dependency ranges still select vulnerable 10.x.

## iPhone app

Capacitor packages the same React app in [`ios/`](ios/) using Swift Package
Manager. The app connects to `https://lexora.zuf.uk` by default. A build can
select a different HTTPS API through `VITE_API_BASE_URL`. Sign-in uses the
existing owner session and CSRF checks. Capacitor provides the native HTTP
transport so the packaged app can use the API from its local WebView origin.

From this directory, install the locked dependencies and sync the web build:

```sh
npm ci
npm run ios:sync
```

Open the synced project on a Mac with Xcode 26 or newer using `npx cap open ios`.
The iPhone needs iOS 16.4 or newer to match the Vite build's WebKit target.
In **Signing & Capabilities**, pick your own development team, select your
connected iPhone, and run the App target. The bundle ID is `uk.zuf.lexora`.
Keep signing credentials outside Git. Run `npm run ios:sync` again after changing
the frontend or Capacitor configuration.

First-device checks: sign in, relaunch to check session persistence, load words,
change a level and check it on the website, then test Daily Mix, pronunciation,
scrolling and sign-out. Export a workbook and select **Save to Files** in the
share sheet, then open or import that workbook to verify the file. The app
already has the web assets bundled, so offline saving only
downloads library data. It uses the existing device storage where the WebView
supports it. Open **Offline** from the iPhone menu and tap **Save all offline**
before going offline. Test saving, relaunching in airplane mode and syncing after
reconnect on the actual device.

Offline mode is available in production builds: `npm run build`, then
`npm run preview` (with a same-origin API proxy/server), or the frontend web server.
The Vite development server does not install the service worker. Test with a full
saved library, stop the API/web server, reload a saved route, make edits, then
reconnect and verify the outbox clears without duplicated entries. See
`../docs/ai/api-surface.md` for the offline API and supported behavior.

For AI-agent guidance, read `../AGENTS.md`, `../docs/ai/request-routing-guide.md`, and `AGENTS.md` in this directory. Keep repo-wide policy out of this module README.

Main-screen regression checks cover Next/Previous during loading and failed page
requests, all page sizes (50/100/200), and resetting scroll when the size changes.
Previous page totals stay available while loading; placeholder rows are hidden
until the requested page arrives. Knowledge updates track every pending word,
including overlapping saves. Swipes save the new knowledge level directly,
without an Undo popup. Failed saves still roll back and show an error.

Swipe checks also cover diagonal direction locking, accurate release hints,
cancellation by the active pointer, keyboard activation after cancellation,
and stopping card movement during a pending save. Vertical scrolling and
screen-edge navigation remain available.

Cards also handle native Touch Events with non-passive move/end listeners, so
iPhone Safari and the Capacitor WebView do not depend on pointer capture alone.
Horizontal intent locks after 8 CSS pixels and a 1.25 direction ratio; release
commits at 44 pixels with a 1.15 ratio. Vertical-first list gestures stay native.
The initiating finger, final release position, pinch/cancel paths and duplicate
compatibility pointer events are checked explicitly. Accidental pointer clicks
are suppressed for 450 ms after a drag; ordinary taps and keyboard activation
remain available. Existing Strong/Parked ratings and Daily Mix vertical actions
are preserved, including native scrolling in long examples.

Regular list swipes start on reading text; speaker, Favorite, level and menu
controls are excluded. Open dialogs are excluded. Daily Mix accepts gestures across its reading content,
not only the word heading. Long examples keep native vertical scrolling and
horizontal rating gestures; the heading retains four-way review gestures.
When the content fits again after a resize, four-way gestures resume across it.
Pinch zoom is preserved, and adding a second finger cancels a pending gesture.
Drag previews are updated once per frame. Swiping in single-card review shows
the next word while the previous rating and progress save. The next rating
unlocks when the save finishes. A failure returns to the previous card for retry.

The document root disables vertical pull-to-refresh. Word lists and the main
content scroller contain vertical overscroll, so reaching either end does not
hand the gesture to the page. This uses native CSS scrolling; vertical touch
scrolling, momentum and pinch zoom remain available without a blocking touchmove
handler. Mobile browser checks should cover both directions, list boundaries,
short/empty lists, and starting a scroll on a word's text or action buttons.
The card still highlights on touch and focus. The mobile list controls use solid
backgrounds to keep the scrolling surface free of backdrop blur.

The navigation drawer locks each touch gesture to its initial direction: a
vertical scroll cannot later dismiss it. Deliberate left drags follow the finger
without transition lag; short/diagonal drags, text fields, popup dialogs and
multi-touch gestures do not close it. Long confirmation dialogs scroll within
the viewport, with wrapped actions on narrow screens. Check drawers, nested
topic pickers, filter sheets, word editing and account screens using native
touch input, including short viewports and long topic names.
On mobile, the word editor scrolls its heading and form together so a short
viewport does not squeeze the form into a narrow strip. The Sort menu is capped
to the visible space below its trigger and adapts to viewport/keyboard resizing.
Export topic choices use their own scrollable body inside the fieldset, so a
drag in a gap between rows scrolls the choices rather than the account page.

Interrupted drags are discarded when a card becomes disabled, and mouse drags
stop if the primary button is no longer held. Unlocking the card requires a new
gesture rather than resuming the interrupted one.
Swipes started while saving also stay on the list without opening word details;
ordinary taps still work.
The release position also handles fast flicks without intermediate movement
events; short drags do not open the word, and reversing direction commits once.

Word details opened from a list keep its filtered order for Prev/Next and its
original page and scroll position for Back. Server-paged lists load only the
neighbouring page at a boundary; topics and Daily Word Mix keep their loaded
filtered sequence. A failed neighbouring-page request can be retried without
hiding the current word. Direct word links retain topic navigation.

## Browser diagnostics

Set `VITE_FARO_URL` at build time to enable optional, self-hosted Faro telemetry.
The SDK loads separately after startup and collects error types/script locations,
Core Web Vitals and numeric outcomes for failed or slow requests. It does not
collect error message text, request URLs, headers, bodies, form values, user IDs
or session IDs. Each page has a 60-signal/minute limit; telemetry failures do
not change application requests. Server routing, ingestion limits and dashboard
configuration belong to Vault.

## Compact dictionary cards

WordCardList uses the shared compact dictionary renderer by default. Home All
words (`/`), the alternate `/words` page, Favorites, topic/subtopic lists and the
Daily Word Mix list all use the same style; WordCollectionView has no per-screen
opt-in. Existing desktop tables and focused single-word practice have separate
layouts and retain their screen-specific controls.

On phones/tablets the language flag and Lexora brand remain in the app header.
Every collection keeps its title/breadcrumb, count, progress and sort/filter/search
controls in one rounded surface below it. Progress still follows the summary
preference. Search focus expands the field and temporarily hides bottom controls.
The pagination panel uses the full row for Previous, page count, Next and the
native page-size picker. The purple Add word button floats 12 px above that panel
on routes that support quick add, without reducing pagination width. Scroll
padding keeps the last word's actions reachable; empty collections retain quick
add above the safe area. The alternate library page keeps the same scroll owner
with its controls sticky and pagination fixed at the bottom on narrow screens.

Cards use one flat surface with 9 px row padding and dividers in both themes.
There is no spacer strip below the collection controls. Strong (level 4) cards
have a green surface in both collapsed and expanded states, following the same
cached level as their dot/dropdown. Turning off word colours keeps rows neutral.
The collapsed row contains a wrapping bold term, existing pronunciation, one
Russian meaning (or the existing translation fallback), speaker and an accessible
informational level dot. One keyboard-accessible disclosure opens the stored
meanings/examples/notes, lexical badges, Favorite/menu actions and LevelDropdown.
At most one stable word ID is expanded. The level pill and dot follow the same
cached word, retaining pending locks, save errors and rollback.

The separate same-tab Open word page link preserves the collection's original
route, filters, page, scroll, expanded ID and topic slug. Both the word page's
Back control and browser Back restore that context. Expansion clears when its ID
leaves the loaded page; toggling a row does not replay an older scroll position.

Regular list mappings remain right = Strong (4), left = Parked (5), with Classic
or Slide feedback. The Daily Word Mix list keeps its review behaviour, including
recording the current level again and completing an uncompleted queue item once.
Its existing Classic feedback remains. Actions are outside disclosure/swipe
controls, drag-generated clicks are suppressed, and vertical scroll/pinch zoom
remain native. No vocabulary content is invented or changed to populate cards.

Regression coverage uses the production router for both All words routes,
Favorites, parent/child/subtopic lists and Daily Word Mix list. It covers inline
expansion, word-page return context, topic metadata, action isolation, save
success/error, per-word pending locks and same-level review completion.
