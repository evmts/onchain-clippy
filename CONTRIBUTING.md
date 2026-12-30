# Contributing to Onchain Clippy

## Nix development environment

The project is configured
to use [Nix package manager](https://nix.dev) for managing core dependencies.

The minimal setup only requires [installing Nix](https://nix.dev/install-nix).
Then, activate Nix dev env by running
```bash
nix develop --extra-experimental-features nix-command --extra-experimental-features flakes
```

`--extra-experimental-features` can be omitted by adding the following entry to the [global nix.conf](https://nix.dev/manual/nix/2.25/command-ref/conf-file.html):
```
extra-experimental-features = nix-command flakes
```

### Automatic Nix environment activation

The Nix dev env can be activated automatically upon entering the project root directory.
Follow this [docs page](https://nix.dev/guides/recipes/direnv#automatic-direnv) for the instructions.

## Chrome extension development

Use Node from [`.nvmrc`](.nvmrc), pnpm 9.15.9 and Bun. Run these commands
from the repository root to reproduce the [CI build](.github/workflows/bun.yml).

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter @onchain-clippy/extension run build
```

In `chrome://extensions/`, enable **Developer mode**, click **Load unpacked**
and select **`app/extension/dist/build`**. This directory contains
`manifest.json`. The popup links to the Helios setup instructions.

To try the development build, run
`pnpm --filter @onchain-clippy/extension run dev` and load
**`app/extension/dist/dev`** instead. After editing `app/extension/src`,
rerun the same command and click **Reload** on the extension card.
The [package scripts](app/extension/package.json) set the build mode,
and [Vite](app/extension/vite.config.ts) selects the output directory.

### Testing simulation inputs

Run `bun test test/simulation-abi.test.ts` from the repository root.
The test stubs contract discovery and runs the extension's ABI conversion
offline. An anonymous event omits the signature topic from its logs.
Keep its flag on the original overload when normalizing event declarations.
