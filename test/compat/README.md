# Compatibility gates

The root development dependencies retain React 18.3.1. The isolated `react19/`
manifest and lock pin React 19.3.1 and its declarations; never install this lane
into the root dependency tree or a DSH user profile.

```sh
npm ci --prefix test/compat/react19 --ignore-scripts
node build.mjs
npm run test:compat:react
```

The gate typechecks all source files against each lane's real declarations, runs
the existing deterministic hook tests, and executes the same complete browser
runner list through `test/e2e/all.mjs`. Hook unit tests use a test-only dispatcher
shim, not a production renderer; the browser gates render with real React,
ReactDOM/client and JSX-runtime packages, bundled from ESM imports for file://.
The default production runtime matches the existing gate and shipped shell.
Set `E2E_REACT_MODE=development` for warning diagnosis. All five development-mode
runners share an unfiltered warning/error/page-exception guard in both runtime
modes, with a negative check against actual browser events. The runtime runner
also checks the shared inert helper's actual DOM state, focus exclusion, two
sibling subtrees and on/off transitions; multi-panel behavior is covered by
the shared checkout runner and the target release-module fixture.

Each lane snapshots the existing built artifacts and test sources into its own
temporary directory. There is no duplicated checked-in test suite, shared
fixture overwrite, or second build of the plugin. The temporary directory is
removed on completion. Run the build before this gate, and do not rebuild the
shared `lib/` while its snapshot is being taken.

For focused iteration without rebuilding shared artifacts:

```sh
node test/compat/react-matrix.mjs typecheck 19
node test/compat/react-matrix.mjs hooks 19
E2E_RUNNERS=react-runtime,commit-split,pill-follow node test/compat/react-matrix.mjs e2e 19
node test/compat/react-matrix.mjs dev 19
```

Omitting the lane runs both 18 and 19. Omitting `E2E_RUNNERS` runs every runner.
The `dev` mode runs the five warning-sensitive scenarios (runtime/inert,
cached image loading, commit split, shared checkout follow and file editing) in development mode.
CI and `npm run check` run that gate after the complete production suites.
These isolated tests do not certify DSH's real services or UI component module
table; the separate target-host smoke gate covers that integration.

## Pinned DSH host and release-module gates

```sh
npm ci --prefix test/compat/dsh-rc030 --ignore-scripts --include=optional
npm ci --prefix test/compat/dsh-alpha040 --ignore-scripts --include=optional
npm ci --prefix test/compat/dsh-alpha0402 --ignore-scripts --include=optional
npm ci --prefix test/compat/dsh-rc040 --ignore-scripts --include=optional
npm run test:compat:dsh
```

The `rc030` lane pins the minimum supported 0.3.0-rc.1 platform packages;
`alpha040` pins 0.4.0-alpha.1; `alpha0402` pins the layout threshold
0.4.0-alpha.2; `rc040` pins 0.4.0-rc.1. They are the packages
needed by the plugin and fixture, not the full CLI.
The root devDependencies pin the same minimum platform version for ordinary
typechecking; they are not shipped to plugin consumers.
Static-store dependencies reproduce the published Web seed. Optional prebuilt
packages are included, but installation scripts remain disabled. Never install
these dependencies into a user profile. CI and release run the same gate.

The gates compile all plugin source against each selected DSH/React 19
declarations, build the host source against each pinned provider,
and check real process collection, spill recovery/overflow, cancellation,
Cordis activation and endpoint delegation.
The target type gate has no local cross-version primitives shim to exclude: the
client half module-imports no `@deepseek-ai/*` package, so there is nothing a
shim could re-export on its behalf. It verifies the declarations actually used
by imports, and rejects every way of naming a banned package — in `src/client`
any `@deepseek-ai/*` bare specifier, in the other halves a Harness Client
package — spelled as a static `import`, an `export … from`, `require(…)`, a
dynamic `import(…)`, an `import x = require(…)`, or any of those inside a
`src/client` declaration file, which `skipLibCheck` would otherwise let compile
green without a diagnostic. Its self-test pins every one of those branches
against a parsed synthetic file, replays each import form again by mutating it
into a real client source file of the lane under test, and compiles an injected
`src/client/*.d.ts` — served in memory, never written to disk — to prove the
declaration scope is covered while third-party declarations stay out of the
scan. Neither the gate nor the ordinary build carries a shim.
`theme-tokens.mjs` derives the host design tokens `src/client/css/controls.ts`
references and checks every one of them appears in each pinned lane's official
platform CSS, so a token a host does not ship cannot silently drop a colour,
radius or shadow from the local UI sheet.
The release-module browser fixture uses the published module loader, React
provider and UI primitives, while Session, slots and RPC business data are test
substitutes. This is not a full installed-profile or packed-tarball acceptance
test, and does not add entries to the manifest's per-release compatibility table.
`conversation-layout.mjs` additionally compiles each lane's real
`ConversationRoot.module.css` and mounts the plugin inside a fixture that
mirrors that DOM contract (including the layout-neutral slot wrappers):
old hosts still constrain the `data-conversation-composer-overlay` view, while
0.4.0-alpha.2+ requires the view-owned sticky-composer layout. The
`alpha0402` and `rc040` lanes now cover that new contract on both sides of the
0.4.x line, while `alpha040` covers the legacy contract immediately before the
threshold. The gate checks the bounded commit list, wheel scrolling, hidden
width handles, in-place fullscreen-overlay stacking above the composer, the
sidebar mount, composer hiding/blocking, and the font-step reserve in all four
lanes. Every pinned lane's `@deepseek-ai/dsh-client-modules` publishes
`release` in each boot graph; the client reads `release.version` and falls
back to the legacy layout when it is absent or malformed (older hosts).
`host-runtime.mjs` pins that fact for every lane by instantiating the pinned
package's real `ClientModuleRegistry` and asserting its composed graph carries
`release.version` equal to the lane's package version, even though the boot
graph type keeps the field optional.

DSH evaluates `engines.dsh` with `includePrerelease: true`. The lower bound
`>=0.3.0-rc.1` excludes earlier 0.3.0 prereleases and 0.2.x. The `<0.5.0-0`
upper bound admits the `0.4.x` line but excludes all `0.5.0` prereleases; a plain
`<0.5.0` would admit those prereleases. The admission unit test checks the
range and its catalog mirror separately from the pinned runtime gates.

`maxBytes` bounds the retained in-memory output tail. Stdout also permits a
complete spill up to 16 times that configured cap, then recovers its output;
stderr is tail-only and creates no spill. Stdout beyond the spill cap remains
marked lossy. Those are separate bounds,
not a promise that every recovered string is smaller than the in-memory cap.
