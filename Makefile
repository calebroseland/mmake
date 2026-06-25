# mmake - interactive dev dashboard
# Run 'make' to build & launch. Run 'make help' for all targets.

BIN         := bin/mmake
INSTALL_DIR := $(HOME)/.local/bin
CONFIG_DIR  := $(HOME)/.config/mmake
VERSION     := $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
LDFLAGS     := -X main.version=$(VERSION)
GO_FILES    := $(shell find . -name '*.go' -not -path './vendor/*')

.PHONY: default build run test lint install uninstall clean init-cli-tools edit-config help

default: run

build: $(BIN) ## Build the mmake binary

$(BIN): $(GO_FILES) go.mod
	@echo "Building mmake $(VERSION)..."
	@go build -ldflags '$(LDFLAGS)' -o $(BIN) .

run: build ## Build and launch the dashboard
	@./$(BIN)

test: ## Run all tests
	@go test ./...

lint: ## Run go vet
	@go vet ./...

install: build ## Install mmake to ~/.local/bin
	@mkdir -p $(INSTALL_DIR)
	@echo "==> Installing mmake to $(INSTALL_DIR)/mmake..."
	@cp $(BIN) $(INSTALL_DIR)/mmake
	@if [ "$$(uname -s)" = "Darwin" ]; then \
		xattr -cr $(INSTALL_DIR)/mmake 2>/dev/null || true; \
		codesign --force --sign - $(INSTALL_DIR)/mmake 2>/dev/null || true; \
	fi
	@echo "==> Installed: $(INSTALL_DIR)/mmake"
	@echo "    Config:    $(CONFIG_DIR)/config.json"
	@if ! echo "$$PATH" | tr ':' '\n' | grep -qx "$(INSTALL_DIR)"; then \
		echo ""; \
		echo "    NOTE: $(INSTALL_DIR) is not on your PATH."; \
		echo "    Add to your shell rc: export PATH=\"$(INSTALL_DIR):\$$PATH\""; \
	fi

uninstall: ## Remove the installed mmake binary
	@rm -f $(INSTALL_DIR)/mmake
	@echo "==> Removed."

clean: ## Remove build artifacts
	@rm -rf bin dist

init-cli-tools: ## Install tmux + mise and generate a starter mise config
	@OS=$$(uname -s); \
	echo "==> Detected OS: $$OS"; \
	echo "==> Installing tmux (if missing)..."; \
	if ! command -v tmux >/dev/null 2>&1; then \
		if [ "$$OS" = "Darwin" ]; then \
			command -v brew >/dev/null 2>&1 || { echo "Error: Homebrew is required on macOS. Install from https://brew.sh"; exit 1; }; \
			brew install tmux; \
		elif [ "$$OS" = "Linux" ]; then \
			if command -v apt-get >/dev/null 2>&1; then sudo apt-get update && sudo apt-get install -y tmux; \
			elif command -v dnf >/dev/null 2>&1; then sudo dnf install -y tmux; \
			elif command -v pacman >/dev/null 2>&1; then sudo pacman -S --noconfirm tmux; \
			else echo "Error: No supported package manager found. Install tmux manually."; exit 1; fi; \
		else echo "Error: Unsupported OS '$$OS'. Install tmux manually."; exit 1; fi; \
	else echo "    tmux already installed."; fi; \
	echo "==> Installing mise (if missing)..."; \
	if ! command -v mise >/dev/null 2>&1; then \
		if [ "$$OS" = "Darwin" ] && command -v brew >/dev/null 2>&1; then brew install mise; \
		else curl https://mise.run | sh; fi; \
	else echo "    mise already installed."; fi
	@MISE_GLOBAL="$${XDG_CONFIG_HOME:-$$HOME/.config}/mise/config.toml"; \
	if [ ! -f mise.toml ] && [ ! -f "$$MISE_GLOBAL" ]; then \
		echo "==> Creating mise config..."; ./scripts/init-mise.sh; \
	else echo "==> mise config already exists, skipping."; fi
	@mise trust --yes 2>/dev/null || true
	@mise install

edit-config: ## Open mise config in your editor
	@mise edit

help: ## Show this help
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | sort | awk 'BEGIN {FS = ":.*?## "}; {printf "\033[36m%-18s\033[0m %s\n", $$1, $$2}'
