package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"time"

	"github.com/calebroseland/mmake/config"
	"github.com/calebroseland/mmake/listener"
	"github.com/calebroseland/mmake/process"
	"github.com/calebroseland/mmake/scanenv"
	"github.com/calebroseland/mmake/tui"
)

var version = "dev"

const usage = `mmake - interactive dev dashboard for Make targets and npm scripts

Usage:
  mmake [flags]

Flags:
  --root PATH      Scan PATH (repeatable). Overrides config roots.
  --preset NAME    Use a named preset (e.g. "mattermost").
  --depth N        Sub-package discovery depth (overrides config).
  --version        Print version and exit.
  --help, -h       Show this help.

With no flags, mmake scans the current working directory. Config lives at
~/.config/mmake/config.json (falls back to ~/.config/devdash on first run).`

func parseArgs(argv []string) (opts scanenv.Options, showHelp bool, showVersion bool) {
	for i := 0; i < len(argv); i++ {
		switch argv[i] {
		case "--help", "-h":
			showHelp = true
		case "--version":
			showVersion = true
		case "--preset":
			if i+1 < len(argv) {
				i++
				opts.Preset = argv[i]
			}
		case "--depth":
			if i+1 < len(argv) {
				i++
				fmt.Sscanf(argv[i], "%d", &opts.Depth)
			}
		case "--root":
			if i+1 < len(argv) {
				i++
				opts.Roots = append(opts.Roots, argv[i])
			}
		}
	}
	return opts, showHelp, showVersion
}

func main() {
	opts, showHelp, showVersion := parseArgs(os.Args[1:])
	if showHelp {
		fmt.Println(usage)
		return
	}
	if showVersion {
		fmt.Printf("mmake %s\n", version)
		return
	}

	if _, err := exec.LookPath("tmux"); err != nil {
		fmt.Fprintln(os.Stderr, "error: tmux is required but not found in PATH")
		fmt.Fprintln(os.Stderr, "install with: make init-cli-tools")
		os.Exit(1)
	}

	cwd, err := os.Getwd()
	if err != nil {
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		os.Exit(1)
	}
	opts.CWD = cwd

	cfg := config.Load("")
	if opts.Depth == 0 {
		opts.Depth = cfg.Depth
	}

	env := scanenv.Resolve(cfg, opts)
	for _, w := range env.Warnings {
		fmt.Fprintln(os.Stderr, "warning:", w)
	}

	repos, err := env.Rescan(opts.Depth)
	if err != nil {
		fmt.Fprintf(os.Stderr, "scan error: %v\n", err)
		os.Exit(1)
	}
	if len(repos) == 0 {
		fmt.Fprintf(os.Stderr, "no repos discovered (looked under: %s)\n", cwd)
		os.Exit(1)
	}

	tmuxClient := process.NewTmuxClient("mmake")
	_ = tmuxClient.CleanStaleSessions()
	mgr := process.NewManager(tmuxClient)

	lis := listener.New(mgr, repos, cfg)
	lis.SetVersion(version)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if info, err := lis.Start(ctx); err != nil {
		fmt.Fprintf(os.Stderr, "warning: listener disabled: %v\n", err)
	} else {
		fmt.Fprintf(os.Stderr, "listener: %s (token in %s/listener.json)\n", info.URL, config.Dir())
		defer func() {
			shCtx, shCancel := context.WithTimeout(context.Background(), 2*time.Second)
			defer shCancel()
			_ = lis.Shutdown(shCtx)
		}()
	}

	if err := tui.Run(repos, mgr, env.Base, opts.Depth, env.Rescan); err != nil {
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		os.Exit(1)
	}
}
