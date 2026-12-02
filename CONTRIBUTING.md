# Contributing to tedi

`tedi` is proprietary software (see [LICENSE](./LICENSE)) and does not accept
outside contributions. Bug reports and feature requests are welcome as issues.
This file is for maintainers.

## The one hard rule: no licensed X12 data, ever

**Never commit licensed X12 reference data to this repository.** This includes
test fixtures, recorded API responses, and snapshot output. Tests must use
synthetic or mocked data only.

A CI tripwire (`npm run check:licensed-data`) scans tracked files for content
that looks like real reference data and fails the build if it finds any. If you
are adding a genuinely synthetic data file that trips the heuristic, add the
marker `tedi:synthetic-data-ok` to the file. The marker bypasses the density
heuristic but never the publisher/copyright check.

Committing licensed data to a public repo is the single largest licensing risk
this project carries — larger than any code exposure. When in doubt, leave it out.

## Keeping the client thin

`tedi` is a thin client over the Tediware API. Proprietary logic and licensed
data live server-side, behind the API. Please keep new commands thin: relay to
the API rather than embedding platform logic or reference data in the client.

## Development

Node.js 22 or newer. `.nvmrc` pins 22, the supported minimum, so development
runs on the oldest Node users can have; CI also tests 24. npm 11.10 or newer
(see [below](#npm-1110-or-newer)); Node 22's bundled npm 10 is refused.

```bash
npm install
npm run hooks:install  # once per clone: turn on the pre-push audit gate
npm run build          # compile TypeScript to dist/
./bin/run.js --help    # run the built CLI
./bin/dev.js --help    # run straight from TypeScript source (no build step)
npm run lint           # type-check
npm test               # build, then run tests
```

### npm runs no scripts

The repo's `.npmrc` sets `ignore-scripts=true`, so `npm install` and `npm ci`
run no dependency's install scripts, and npm runs none of this package's own
`pre*`/`post*` lifecycle scripts either. There are none to run: each step that
used to be one is an explicit script.

| Was | Now |
| --- | --- |
| `pretest` built `dist/` | `npm test` builds as part of the script itself |
| `prepare` installed the git hooks | `npm run hooks:install`, once per clone |
| `prepack` built and wrote `oclif.manifest.json` | `npm run release:build` |
| `postpack` removed `oclif.manifest.json` | `npm run release:clean` |

`npm run release:pack` does build, pack and clean in one go. A bare `npm pack`
or `npm publish` now packs whatever `dist/` happens to exist and **no
manifest**, so don't use them directly.

The two dependencies with install scripts, `esbuild` (via `tsx`) and `fsevents`
(optional, macOS only), work without them: esbuild's platform binary arrives as
an optional dependency, and fsevents ships prebuilt.

The same `.npmrc` sets `engine-strict` (an install on Node older than 22 fails
rather than warns), `min-release-age=3`, `audit-level=high` and `fund=false`.

`min-release-age=3` stops `npm install <pkg>`, `npm update` and `npm audit fix`
from choosing a version published less than three days ago, the window in
which a compromised release is usually caught and pulled. They pick an older
version instead, or fail with `notarget` if only a newer one fits. `npm ci`
installs the lockfile as-is and is unaffected. Dependabot gets the same three
days from its `cooldown` setting in `.github/dependabot.yml`.

### npm 11.10 or newer

Only npm 11.10 and newer know `min-release-age`. Older npm, including the npm
10 that ships with Node 22, skips it without a warning. So `package.json`
declares `devEngines.packageManager` `npm >=11.10.0` with `onFail: error`, and an
older npm refuses every command in this repo (`install`, `run`, `test`,
`audit`, even `npx`) with `EBADDEVENGINES`. Upgrade once:

```bash
npm install -g npm@12   # works from inside the repo too; -g is not checked
```

CI and the release workflow install the same pinned npm major before anything
else.

### Pre-push audit gate

`npm run hooks:install` points this clone's `core.hooksPath` at the tracked
`.githooks/` directory. `npm install` no longer does this for you (see above),
so run it once in a fresh clone. Its `pre-push` hook runs
`npm audit --audit-level=info` and **blocks the push while any advisory is
open**, at any severity, in runtime or dev dependencies. The explicit level
overrides `.npmrc`'s `audit-level=high`, which governs a bare `npm audit`. It
also blocks if the audit cannot run (no `npm` on PATH, registry unreachable).

To clear it, use `npm audit fix` when the fix is non-breaking. Otherwise upgrade
the parent dependency yourself. Don't run `npm audit fix --force` blind: it
picks whatever version clears the advisory, and that can be a *downgrade*.

If you already had a custom `core.hooksPath`, the installer leaves it alone and
says so. Run `git config core.hooksPath .githooks` to opt in by hand.

CI runs the same `npm audit` as its own job, so `git push --no-verify` skips
only the local check.

### Running `tedi` as a command locally

`npm link` symlinks the `tedi` command to this repo so you can invoke it by name:

```bash
npm link                       # create the global `tedi` symlink
tedi --help
npm rm -g @tediware/tedi       # remove the link when done
```

Two things to know:

- The linked `tedi` runs the built `dist/`, **not** live TypeScript — run
  `npm run build` after editing, or use `./bin/dev.js <args>` to run from source.
- `dist/` is gitignored and (re)built by `npm run build`, `npm test`, and
  `npm run release:build`.

### Trying it out

By default the CLI talks to the real Tediware API (`api.baseUrl` defaults to the
production host `https://tediware.com`; see [`API.md`](API.md) for the contract).
Every command needs a key — provide one and try a lookup:

```bash
export TEDI_API_KEY=<your-key>     # or `tedi auth login`; never pass keys as flags
tedi x12 releases
tedi x12 seg N1
tedi x12 ele 235 --format markdown
```

For development without a live server or a real key, opt into the synthetic mock
backend with `TEDI_API_MOCK=1` (any non-empty key works as a token there):

```bash
export TEDI_API_MOCK=1
printf 'sk-dev-test\n' | tedi auth login   # or just `tedi auth login` and paste
tedi x12 releases
tedi x12 seg N1
```

Use a throwaway config dir with `TEDI_CONFIG_DIR=/tmp/tedi-scratch tedi <cmd>` to
avoid touching real state.

## Releasing (maintainers)

Releases are tag-driven:

```bash
npm version <patch|minor|major>
git push --follow-tags
```

A `v*` tag runs `.github/workflows/release.yml`, which tests, creates the
GitHub Release, runs `npm run release:build` (build plus `oclif.manifest.json`;
`npm publish` no longer does this itself) and publishes to npm with provenance.

To build the tarball locally and look inside it, run `npm run release:pack`: it
builds, writes the manifest, packs `tediware-tedi-<version>.tgz`, and removes
the manifest again, also when the pack fails. `node scripts/release-preflight.mjs`
checks the same file list without leaving a tarball.

Publishing uses **npm trusted publishing (OIDC)** — there is no `NPM_TOKEN`
secret. One-time setup, done once the package exists on npm:

1. On npmjs.com → the `@tediware/tedi` package → Settings → Trusted Publisher,
   add the GitHub repo `tediware/tedicli` and the workflow file `release.yml`.
2. **Bootstrap the first publish.** OIDC generally cannot publish a brand-new
   package name, so do the very first publish once (locally or with a temporary
   automation token), then rely on the workflow thereafter:
   `npm run release:build && npm publish --access public; npm run release:clean`.
   Don't pass `--provenance` for this manual publish — provenance is CI-only and
   would fail locally; the release workflow adds it automatically.
