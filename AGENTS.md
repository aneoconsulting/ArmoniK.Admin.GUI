# AGENTS.md

Guidance for AI coding agents working in this repository.

## Project

ArmoniK Admin GUI: an Angular 20 (standalone components, zoneless change detection, Angular Material) front-end for the ArmoniK orchestrator. It talks to the ArmoniK control plane over **gRPC-web** using the generated clients from `@aneoconsultingfr/armonik.api.angular` (via `@ngx-grpc`). Package manager is **pnpm**.

## Commands

```sh
pnpm install
pnpm start              # ng serve on http://localhost:4200 (needs src/proxy.conf.json, see below)
pnpm start:fr           # serve the French locale
pnpm build              # ng build (en + fr localized builds)
pnpm lint               # eslint (CI runs this)
pnpm lint:fix
pnpm test               # jest (CI runs this)
pnpm test-coverage
pnpm localize           # ng extract-i18n → merges new strings into src/locale/messages*.xlf

npx jest src/app/sessions/services/sessions-index.service.spec.ts   # single file
npx jest -t 'name of test'                                           # single test by name
```

Local dev proxies the backend through `src/proxy.conf.json`, which maps `/armonik.api.grpc.v1` and `/static` to the ArmoniK endpoint (`http://armonik_url:armonik_port`).

## Architecture

**Feature folders.** Each ArmoniK resource (`applications`, `partitions`, `sessions`, `tasks`, `results`) plus `dashboard`, `profile`, `settings`, `healthcheck` lives in `src/app/<feature>/`, lazily loaded from `app.routes.ts` through its own `routes.ts`. A resource folder typically has `index.component` (list page), `show.component` (detail page), `components/table.component`, `types.ts`, and a `services/` set that follows one naming scheme:

- `<x>-grpc.service` extends `GrpcTableService` (`types/services/grpcService.ts`): builds list/get/cancel requests with the generated client
- `<x>-data.service` extends `AbstractTableDataService` (`types/services/table-data.service.ts`): holds `loading`/`total`/`data` signals, `filters`, `options`, and a `refresh$` subject that triggers the gRPC list call (with cache from `CacheService`)
- `<x>-index.service`: available/default columns (`TableColumn`), default options, refresh interval
- `<x>-filters.service` implements `DataFilterService`: filter field definitions
- `<x>-statuses.service`, `<x>-inspection.service`, `<x>-grpc-actions.service`: status labels/colors, show-page fields, row actions

When you add behavior to one resource, check the sibling resources. They usually need the same change, since they share these abstractions.

**Component-scoped DI.** Most services are `@Injectable()` without `providedIn` and are listed in each page component's `providers` array (see `sessions/index.component.ts`). Generic components depend on abstract tokens (`DataFilterService`, `StatusService`, `GrpcActionsService`, …) that each page binds with `useExisting`/`useClass`. Only the app-wide services in `app.config.ts` are root singletons. A new service used by a page must be added to that page's providers, and specs must provide it too.

**Shared code.** `src/app/components/` holds generic UI (table, filters, inspection/show pages, dialogs, auto-refresh, graph). `src/app/services/` holds cross-cutting services: storage/localStorage config, query params and share URL, filters, table state, theme, navigation, auto-refresh. `src/app/types/` holds shared types and the abstract service/component base classes.

**Configuration & startup.** `DefaultConfigService` holds every default (columns, options, dashboard lines, theme, sidebar). User customizations are stored in localStorage through `StorageService`/`TableStorageService`. At startup (`initialisation/startup.ts`), only `/static/gui_configuration` (server-provided config imported into storage) blocks the bootstrap, bounded by a timeout. Versions and the current user load in the background, with a timeout and retries on transient errors, so the GUI renders even when the control plane does not answer: `UserService.state` tells `loading` from `unavailable`, and code needing the user waits on `UserService.settled$` rather than assuming it is there. `GrpcHostInterceptor` rewrites the gRPC host when the user configured a custom endpoint.

**Session graph.** `components/graph/` draws the graph of a session from its events (`services/graph-data.service.ts`), and must keep up with hundreds of thousands of tasks while events keep coming:

- `graph-layout.ts`, run in a worker: a layout of our own, by families. Each task sits on top of its subtree, and a task goes below the siblings whose outputs it reads, so an aggregation lands under the subtasks it gathers. It is linear and never recurses. Between two layouts, `graph.component.ts` puts new nodes in their families itself (`incrementalCoordinates`).
- `graph-renderer.ts`: a WebGL2 renderer of our own. Positions live in a texture that nodes and links read by index, a status change writes 4 bytes, and panning or zooming only changes the camera (`graph-view.ts`, which also picks the node under the pointer through a grid). Keep changes incremental: anything that redraws or reprocesses the whole graph on every frame or every event makes a running session unusable. force-graph and sigma.js were dropped for that reason.

**Path aliases:** `@app/*`, `@components/*`, `@services/*`, `@pipes/*`. They are mapped in tsconfig and in `jest.config.ts`.

**Deployment.** The Docker image builds with `--base-href=/admin/` and nginx serves it on port 1080. Asset and route paths must stay relative to the base href. Pushing to `main` publishes an edge image, and tags publish semver images (`release.yml`).

## Conventions

- **Angular idioms:** there is no zone.js (`provideZonelessChangeDetection`), so view state must live in signals, otherwise the template does not update. Use `inject()` rather than constructor injection, `input()` for inputs, and `@if`/`@for` control flow in templates.
- **Icons:** templates use `getIcon('<name>')` / `IconsService`. A new icon name has to be registered in `services/icons.service.ts`.
- **Persisted settings:** every localStorage key is part of the `Key` union in `types/config.ts`. That union is also the export/import format and the shape of the server's `/static/gui_configuration`. A new setting needs a key there and a default in `DefaultConfigService`.
- **Filters:** a resource's `filtersDefinitions` drives the filter dialog users see. `UtilsService.recoverFilterDefinition` throws on any field missing from it. If you need gRPC filters that should not show up in the UI, build them directly with the builders in `services/grpc-build-request.service.ts` rather than adding definitions.
- **i18n:** user-facing strings use `$localize` in TS and `i18n` attributes in templates. `pnpm localize` regenerates both catalogs with a large pre-existing drift (thousands of lines, stale ids), so only insert the new `<trans-unit>`s into `src/locale/messages.xlf` and `messages.fr.xlf`, French translations included, to keep diffs reviewable.
- **Lint rules that bite:** single quotes, semicolons, 2-space indent, component selectors `app-kebab-case`, directive selectors `appCamelCase`, and `import/order` (alphabetized, case-insensitive, no blank lines between groups: external → internal aliases → relative).
- **Tests:** Jest with `jest-preset-angular` (zoneless setup in `setup-jest.ts`), colocated `*.spec.ts`. The usual pattern is `TestBed.configureTestingModule({ providers: [TheComponent, ...mocks] }).inject(TheComponent)`. It instantiates the class without rendering the template and **does not catch a service missing from the component's own `providers`**, so when you add a dependency to a page, also add a test that creates the component through its real providers. jsdom has no canvas and no WebGL, so `chart.js` is replaced by the mock in `test/` through `moduleNameMapper`, and the session graph's spec mocks its renderer with `jest.mock('./graph-renderer')`. A new canvas library needs the same treatment.
- **PRs:** the title must follow Conventional Commits with a lowercase subject (for example `fix(sessions): ...`), which CI enforces. The body uses the sections Motivation / Description / Testing / Impact / Additional Information / Checklist.
- User documentation (Sphinx/ReadTheDocs) lives in `.docs/content/`. Update it when a user-visible feature changes.
