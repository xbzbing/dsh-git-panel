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
npm ci --prefix test/compat/dsh-baseline --ignore-scripts
npm ci --prefix test/compat/dsh-alpha4 --ignore-scripts --include=optional
npm ci --prefix test/compat/dsh-rc030 --ignore-scripts --include=optional
npm run test:compat:dsh
DSH_COMPAT_LANE=rc030 npm run test:compat:dsh
```

The baseline pins the real 0.1.7-rc.2 subprocess provider. The default `alpha4`
lane pins 0.2.3-alpha.4; `rc030` pins 0.3.0-rc.1. Both pin only the actual
platform packages needed by the plugin and fixture, not the full CLI. Static-store
dependencies reproduce the published Web seed. Optional prebuilt packages are
included, but installation scripts remain disabled. Never install these
dependencies into a user profile. CI and release run both Web lanes.

The gates compile all plugin source against the selected DSH/React 19
declarations, build the host source against the baseline and selected provider,
and check real process collection, spill recovery/overflow, cancellation,
Cordis activation and endpoint delegation.
The target type gate excludes the local cross-version primitives shim, verifies
the declarations actually used by imports, and rejects in-memory API regressions
and accidental shim reintroduction in its self-test. Legacy lanes retain the shim.
The release-module browser fixture uses the published module loader, React
provider and UI primitives, while Session, slots and RPC business data are test
substitutes. This is not a full installed-profile or packed-tarball acceptance
test, and does not by itself add a release compatibility claim to the manifest.
DSH's prerelease-aware matcher already admits 0.3.0-rc.1 under the current
`engines.dsh` range. The RC lane does not widen that range to stable 0.3.0.

`maxBytes` bounds the retained in-memory output tail. Stdout also permits a
complete spill up to 16 times that configured cap, then recovers its output;
stderr is tail-only and creates no spill. Stdout beyond the spill cap remains
marked lossy. Those are separate bounds,
not a promise that every recovered string is smaller than the in-memory cap.
