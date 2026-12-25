# datrix.dev

Website and documentation of Datrix. Built with Vite and React Router, all pages are prerendered.

```bash
pnpm install
pnpm dev       # http://localhost:5173
pnpm build     # static files in build/client, with sitemap.xml and 404.html
pnpm preview
```

- The documentation is in `src/docs/**/*.mdx`.
- `src/data/playground.json` holds the examples of the playground. Run `pnpm generate-playground` in the root of the repository to create it again.
