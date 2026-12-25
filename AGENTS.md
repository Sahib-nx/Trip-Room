# Trip Room — Project Rules & Engineering Guidelines

Trip Room is a mobile-first application for organizing trips, treks, and camps with friends and family: shared checklist, shared expenses, contributions, balances, and payment settlements.

## Technology Stack

- **Framework:** Expo (latest stable SDK verified against official docs), React Native
- **Language:** TypeScript (`strict: true`)
- **Routing:** Expo Router
- **Backend / Auth / DB:** Supabase (`@supabase/supabase-js`, `react-native-url-polyfill/auto`, `expo-sqlite/localStorage/install`)
- **Server State / Caching:** TanStack Query v5 (`@tanstack/react-query`, `@tanstack/react-query-persist-client`, `@tanstack/query-async-storage-persister`), `@react-native-community/netinfo`
- **Styling / UI:** Uniwind + React Native Reusables (follow current official docs)

## Phase Numbering

- **Phase 0:** Initial project setup
- **Phase 1:** Authentication and profile
- **Phase 2:** Trips and invitations
- **Phase 3:** Checklist
- **Phase 4:** Expenses
- **Phase 5:** Balances and settlement
- **Phase 6:** Offline use
- **Phase 7:** Speed and polish
- **Phase 8:** AI features

## Core Workflow & Engineering Rules

- Do only the currently approved phase. Show a short plan first and wait for approval before implementation.
- Check current official documentation before choosing SDK versions, installing dependencies, or using a library. Verify compatibility between every major dependency and the selected Expo SDK.
- Use Expo-compatible installation commands (`npx expo install`) for native dependencies, and run `npx expo-doctor` to check dependency compatibility.
- Justify every new library; do not install unnecessary dependencies or build features ahead of their phase.
- Show cached data first, then refresh. Update the UI optimistically and roll back with a clear error message on error.
- No full-screen loading spinner when cached data exists. Every screen must have loading, empty, and error states.
- Select only necessary database columns, avoid request waterfalls, paginate long lists, and use virtualized lists.
- Store money as **integer paise**, never floating-point currency values.
- Every database table must have appropriate **Row Level Security (RLS)**.
- Never expose Supabase secret or service-role keys in the mobile application. Only use `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`.
- Large readable text, labelled buttons, and touch targets at least **48dp**.
- Keep heavy work off the JavaScript thread, avoid needless re-renders, and compress images.
- After each phase, run type checking (`npx tsc --noEmit`), linting (`npm run lint`), and relevant tests, then report actual results and device-testing instructions.
- Do not claim a test passed unless it was actually executed.

## Performance and Feedback Rules

A phase is not done until these pass:

- Every tap on a button, tab, row, or option gives visible feedback within **100 ms** (pressed state, spinner, progress, or the result itself).
- While an action runs, show progress on that control and block double taps. Never freeze the whole screen for an individual action.
- Tabs switch immediately. Show cached data or a skeleton while fresh data loads.
- No endless loading: requests time out after about **10 seconds**, then show a plain error with a **Retry** button.
- No dead buttons. Every visible control does something; hide unfinished features.
- Slow or no network must be handled and clearly shown.
- Targets on a **cheap Android phone, release build**:
  - Cached screen visible within **1 second**.
  - App startup within **2 seconds**.
  - Measure and report; if a target is missed, investigate and fix the cause before adding more features.

## Network, Timeout, Cancellation & Retry Rules

- Default **10-second** request timeout using `AbortController`.
- Correctly merge caller `AbortSignal` with timeout cancellation and clean up timers and event listeners.
- Normalize `aborted`, `offline`, `timeout`, `http`, `network`, and `unknown` errors with plain-language user messages.
- **No retries** for aborts, offline errors, or `4xx` responses.
- **At most 1 retry** for appropriate transient `5xx` server or network errors.
- Never silently hide important failures; show clear messages and a Retry action.

## Supabase Session Lifecycle & Security

- **Environment variables:** Use only `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`. Keep `.env` gitignored and validate env vars safely so missing credentials show a clear configuration state instead of crashing.
- **Persistent login:** Official Expo quickstart storage uses `expo-sqlite/localStorage/install` (`storage: localStorage`, `persistSession: true`, `autoRefreshToken: true`, `detectSessionInUrl: false`).
- **Foreground / background token refresh:** Wire React Native `AppState` so `supabase.auth.startAutoRefresh()` runs when the app is `active` and `supabase.auth.stopAutoRefresh()` runs when inactive/backgrounded.
- **Logout cleanup:** On logout (including offline logout), call `signOut()`, clear the previous user's in-memory query cache immediately, and delete their user-scoped persisted cache so another account can never restore it.
- **Unencrypted storage notice:** `expo-sqlite` `localStorage` is **NOT encrypted at rest**. Do not assume auth tokens or cached data are encrypted. Evaluate encrypted storage (e.g. `expo-secure-store` or encrypted DB options) separately if threat modeling requires it.

## TanStack Query & Account-Isolated Caching

- Use `@tanstack/react-query`, `@tanstack/react-query-persist-client`, and **`@tanstack/query-async-storage-persister`** (never the deprecated `@tanstack/query-sync-storage-persister`).
- Use `PersistQueryClientProvider` as the primary restoration mechanism; do not add a duplicate `PersistGate` without a demonstrated technical requirement.
- For larger persistent query-cache operations, use genuinely asynchronous `expo-sqlite` database APIs (`openDatabaseAsync`, `runAsync`, `getFirstAsync`). Do not assume an async wrapper around synchronous `localStorage` is non-blocking.
- Configure `onlineManager` with `@react-native-community/netinfo` and `focusManager` with `AppState`.
- Set `gcTime` to **24 hours**, use an appropriate persisted-cache `maxAge`, and maintain cache versioning/busting.
- **Account isolation:**
  - Never share private query caches between accounts.
  - Scope persisted cache keys per user (e.g. `triproom:rq:v1:<userId>`).
  - Never persist private/unauthenticated data under a shared key.
  - Clear previous-user in-memory data immediately on logout and account switch, clear the user's persisted cache, and prevent restoring one user's data into another user's session.
  - Handle offline logout safely and avoid persisting unnecessary sensitive information.

## Trail Theme & Contrast Rules

- Visual identity **Trail**: off-white background, near-black text, forest green primary, orange for money owed, plus consistent dark mode.
- Measure actual WCAG 2.1 contrast ratios with a script before claiming compliance — check text on backgrounds, text on cards, button text/backgrounds, muted text, input borders, interactive states, and disabled states across both light and dark modes.
- Connect theme tokens to Uniwind and React Navigation and prevent theme flashing during startup.

## UI/UX DESIGN RULE — TRIP ROOM

Use the installed **UI/UX Pro Max skill** whenever designing, creating, reviewing, improving, or modifying any user interface in Trip Room.

Before making UI/UX decisions, consult the skill's instructions and follow its recommendations where appropriate.

Apply these principles consistently:

- **Mobile-first design:** Prioritize Android phones, then tablets and larger screens.
- **Visual hierarchy:** Make every screen easy to understand, with clear headings, sections and actions.
- **Typography:** Use readable font sizes, appropriate font weights and consistent text hierarchy.
- **Spacing:** Maintain consistent spacing, padding, alignment and layout.
- **Colors:** Follow Trip Room's existing Trail theme and maintain readable contrast in both light and dark modes.
- **Components:** Design polished buttons, cards, forms, navigation, dialogs, bottom sheets and other interface elements.
- **Accessibility:** Use accessible labels, readable text, appropriate touch targets and font scaling.
- **Interaction feedback:** Every user interaction must provide clear, immediate visual feedback, following the existing project rules.
- **Consistency:** Keep the design language consistent across all Trip Room screens and phases.
- **Responsive layouts:** Ensure the interface works properly on different phone and tablet screen sizes.

### Important restrictions

1. Do not change application functionality, business logic, database structure, authentication, or existing features just to improve the design.
2. Do not introduce unnecessary dependencies or libraries.
3. Do not blindly redesign existing screens. First understand the current design system and improve it consistently.
4. Follow the original Trip Room phase prompts and all existing instructions in `AGENTS.md`.
5. UI/UX Pro Max recommendations must complement the existing project requirements, not override them.
6. If a design decision conflicts with an existing project requirement, preserve the existing requirement and explain the conflict.


## Approved Phase 0 Decisions

- **Permanent app identifiers:** App name `Trip Room`, slug `trip-room`, deep-link scheme `triproom`, Android `package` and iOS `bundleIdentifier`: `io.github.sahibnx.triproom`.
- **Visual design direction:** Direction A (**Field Ledger**) — flat warm paper surfaces, hairline dividers, crisp tabular numerals (`fontVariant: ['tabular-nums']`) for currency values, minimal shadows/gradients, system sans-serif for instant startup on cheap Android phones.
- **Dark mode input border:** `#66756D` (meets WCAG 3:1 UI contrast on both `#121614` background and `#1B211E` card surfaces).
- **Theme persistence:** Save user theme choice (`system` / `light` / `dark`) locally on device so restarts have no theme flash.
- **Navigation architecture:** **Trips** is the home screen. Inside a trip there are only three tabs: **Checklist**, **Expenses**, and **Balances**. Add a big, clearly labelled **`+ Add`** button on the Checklist and Expenses tabs when those phases are built.
- **Request timeouts:** 10-second default timeout for normal data requests; allow a longer configurable timeout for file uploads and update downloads.
- **Mutation retry safety:** Never auto-retry non-idempotent creates (such as adding an expense) unless an idempotency mechanism guarantees a repeat cannot create a duplicate.
- **Phase 0 debug UI:** The status cards on the Phase 0 home screen are temporary setup/debug UI and will be replaced as Trips/Auth phases land.


## Phase U1 Release Build Rules

- **GitHub Actions workflow:** `.github/workflows/android-release.yml` — do **NOT** rename this workflow file without preserving a strictly increasing `versionCode` strategy (`github.run_number` resets if the workflow file is renamed/recreated).
- **`versionCode` formula:** `github.run_number * 10 + 1` (`armeabi-v7a`) and `github.run_number * 10 + 2` (`arm64-v8a`).
- **Release stability:** Version tags (`v*.*.*`) publish **stable** releases; manual runs (`workflow_dispatch`) always publish **prereleases**.
- **Signing security:** Never commit `.jks`, `.keystore`, `key.properties`, or signing passwords. Never print secrets in CI logs. Keystore is decoded outside the repo and removed in an `if: always()` cleanup step.


## Phase U2 Update & Backwards-Compatibility Rules

- **OTA updates (`expo-updates` + EAS Update):** `runtimeVersion` uses `{ "policy": "fingerprint" }`. APKs are built with Gradle (not EAS Build), so the channel is hardcoded in `app.json` under `updates.requestHeaders["expo-channel-name"] = "production"` and verified inside the built APK manifest in CI.
- **OTA restart safety:** Background downloads show a bottom sheet with **Restart to update**. Never restart automatically while the user is typing or has unsaved work.
- **Fingerprint parity:** `android-release.yml` records the exact Android fingerprint in `update.json`; `eas-update.yml` compares against the latest published release fingerprint before publishing.
- **APK updates:** Check GitHub Releases `update.json` at most once every 6 hours on app open (silent offline failure). Manual **Check for updates** bypasses the 6-hour limit and always shows a result. Verify SHA-256 on a native background thread before launching Android's package installer. Forced updates (`minSupportedVersion`) must still show **Retry** on download failure and must never delete unsynced user data.
- **Shared public env vars:** Both `android-release.yml` and `eas-update.yml` must receive the exact same `EXPO_PUBLIC_*` secrets and fail fast if any is missing.
- **Database backwards compatibility (expand-then-contract):** Always keep database migrations compatible with older app versions still in the field. Add new nullable columns (or columns with defaults) first; never drop, rename, or tighten existing columns to `NOT NULL` without a default until older builds are forced out via `minSupportedVersion`.
