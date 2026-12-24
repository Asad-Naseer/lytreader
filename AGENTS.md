# AGENTS.md

Project-level guidance for AI coding agents working in this repo.
Keep this file short and factual; update it when conventions change.

## Project

- Name: lytreader
- Stack: Vite + TypeScript + Bun (see `package.json`, `vite.config.ts`)

## Browser / MCP preferences

- Always use the **browse MCP** (`tools.browse.*`) for browser automation (Chrome).
- Do **not** use the built-in experimental `browser.*` tools — they fail here with a
  browser-engine revision mismatch and surface as a "Script failed" toast.
- Prefer the already-connected Chrome (`chrome-cachyos-x8664`); close tabs you open
  when finished.

## Communication

- Keep responses succinct and to the point.

## UI changes

- When fixing a shared UI pattern (modals, sidebars, menus, buttons), apply the fix to every instance, not only the one mentioned.

## Commands

- Install: `bun install`
- Dev: `bun run dev`
- Build: `bun run build`
- Lint: `bun run lint`
- Preview: `bun run preview`
- Deploy: `bun run deploy` (`predeploy` runs build)
