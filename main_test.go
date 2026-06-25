package main

import "testing"

func TestParseArgs(t *testing.T) {
	opts, help, ver := parseArgs([]string{"--preset", "mattermost", "--depth", "2", "--root", "/a", "--root", "/b"})
	if help || ver {
		t.Fatalf("unexpected help/version flags")
	}
	if opts.Preset != "mattermost" || opts.Depth != 2 {
		t.Fatalf("bad opts: %+v", opts)
	}
	if len(opts.Roots) != 2 || opts.Roots[0] != "/a" || opts.Roots[1] != "/b" {
		t.Fatalf("bad roots: %+v", opts.Roots)
	}
	if _, h, _ := parseArgs([]string{"--help"}); !h {
		t.Fatal("--help not detected")
	}
	if _, h, _ := parseArgs([]string{"-h"}); !h {
		t.Fatal("-h not detected")
	}
	if _, _, v := parseArgs([]string{"--version"}); !v {
		t.Fatal("--version not detected")
	}
}
