# mmake

An interactive terminal dashboard for running Make targets and npm scripts
across one or many repos. Each target runs in an isolated tmux session with a
live, filterable log panel and persistable favorites.

> Extracted from the Mattermost monorepo. Originally introduced as DevDash in
> [mattermost/mattermost#35380](https://github.com/mattermost/mattermost/pull/35380).

## Install

```bash
go install github.com/calebroseland/mmake@latest
```

Or download a prebuilt binary from the Releases page (macOS/Linux, amd64/arm64).

**Runtime dependency:** [tmux](https://github.com/tmux/tmux). Run `make init-cli-tools`
to install tmux + mise on macOS/Linux.

## Usage

```bash
mmake                 # scan the current directory
mmake --root ~/a --root ~/b   # scan multiple roots
mmake --preset mattermost     # Mattermost monorepo layout (server/+webapp/ + sibling plugins)
mmake --depth 2       # discover nested sub-packages 2 levels deep
mmake --version       # print version and exit
mmake --help          # show all flags and exit
```

## Configuration

Config lives at `~/.config/mmake/config.json` (honors `$XDG_CONFIG_HOME`). On
first run it migrates from the legacy `~/.config/devdash/config.json` if present.

```json
{
  "depth": 1,
  "preset": "",
  "roots": [
    { "path": "/Users/me/work/service-a", "kind": "internal" },
    { "path": "/Users/me/work/plugin-x", "kind": "plugin" }
  ],
  "favorites": ["service-a::service-a:build"]
}
```

Scan-root precedence: `--preset` flag > config `preset` > `--root` flags >
config `roots` > current working directory.

## License

MIT — see [LICENSE](./LICENSE).
