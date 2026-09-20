# Frontend — Hafflix Cinema v3 (`moviev3/frontend`)

Next.js 16 consumer player + admin console (serves port 3000, proxies
`/api/*` and `/media/*` to the backend on :8000).

## Layout

```text
app/
  page.tsx                 Home: masthead, spotlight hero, resume rail,
                           catalog grid, title-details modal (?title= deep-link)
  watch/[assetId]/         Watch route (?autoplay=1&t=<seconds> resume)
  player/[assetId]/        Alternate player route
  admin/                   Admin console (ingest, processing, library,
                           database tabs)
  media/[assetId]/[...path]/  Local media rewrite route
components/
  screenroom/              Catalog UI: PosterCard, Spotlight, TitleDialog
                           (play/metadata modal), rails, grids
  screenroom/primitives/   DialogShell, skeletons, toasts, buttons
  player/                  PlayerShell, OSD, seek timeline, subtitles,
                           quality menu, stats-for-nerds
  admin/                   IngestPanel, LiveProcessingDashboard,
                           LibraryManager, DatabaseManager, TMDB wizard…
  navigation/              CinemaHeader, AdminTopBar
core/playback/             PlaybackManager, HLS adapter, capability probe,
                           media-family selector (AV1 → DV/HEVC → H.264)
hooks/                     useLibraryData, useContinueWatching, useCatalog,
                           usePlayTitle, admin operation hooks…
lib/                       api-client, formatters, watch-handoff,
                           playback-cache, catalog-selectors
tests/e2e/                 Playwright specs (home, playback qualification)
```

## Run

```bash
npm install
npm run dev        # :3000 with backend proxy (backend must run on :8000)
npm run build      # production build
npm run start      # serve production build
npm run typecheck  # tsc --noEmit
npm run lint       # eslint
npm run test:unit  # vitest (lib/hooks/core)
npm run test:e2e   # playwright (needs running stack + fixtures)
```

## Conventions

- `"use client"` components; server components only where static.
- Playback capability is probed, never user-agent sniffed.
- Title modal deep-links via `?title=<assetId>` with skeleton loading
  while the library resolves; watch position persists via `?t=` + storage.
