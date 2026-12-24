PACKAGE         := RigolWFM

BLACK_TARGETS   := $(PACKAGE) tests scripts docs .github/scripts
PYLINT_TARGETS  := $(PACKAGE)/*.py tests/*.py scripts/*.py .github/scripts/*.py
# hundreds of tests start another process, so run three at a time
TEST_ARGS       := -n 3 tests --ignore=tests/test_all_notebooks.py
WHEEL_TEST_DEPS := pytest pytest-xdist pyyaml
# the viewer is JavaScript, so its tests run with the linters instead of in pytest
EXTRA_LINTS     := mypy-check ksy-check js-test
RCHECK_PREP     := parsers
REALCLEAN_PATHS := docs/tables/*_table.rst .generated_*_parsers.stamp .pylint.d .uv-cache
# gh-pages is the web viewer, so lite-deploy must not run
PAGES_TARGET    := web-deploy

include common.mk

KSC             ?= kaitai-struct-compiler
WEB_DIR         := wfmview
TABLES_DIR      := $(DOCS_DIR)/tables
PAGES_URL       := https://$(GITHUB_USER).github.io/$(PACKAGE)/
KSY_FILES       := $(wildcard ksy/*.ksy)
TABLE_RSTS      := $(patsubst ksy/%.ksy,$(TABLES_DIR)/%_table.rst,$(KSY_FILES))
PYTHON_STAMP    := .generated_python_parsers.stamp
JS_STAMP        := .generated_javascript_parsers.stamp
YAML_LINT_OPTS  := -d "{extends: default, rules: {document-start: disable, line-length: {max: 120}}}"

## all            - Generate the Python parsers from changed .ksy files
.PHONY: all
all: $(PYTHON_STAMP)

$(PYTHON_STAMP): $(KSY_FILES)
	$(KSC) -t python --outdir $(PACKAGE) $(KSY_FILES)
	@touch "$@"

## js             - Generate the JavaScript parsers from changed .ksy files
.PHONY: js
js: $(JS_STAMP)

$(JS_STAMP): $(KSY_FILES)
	$(KSC) -t javascript --outdir $(WEB_DIR) $(KSY_FILES)
	@touch "$@"

## parsers        - Generate every parser, even if no .ksy file has changed
.PHONY: parsers
parsers:
	@$(RM) $(PYTHON_STAMP) $(JS_STAMP)
	@$(MAKE) all js

## tables         - Generate the schema tables for the docs
.PHONY: tables
tables: $(TABLE_RSTS)

$(TABLES_DIR)/%_table.rst: ksy/%.ksy scripts/ksy_to_table.py
	@$(RUN_DOCS) python scripts/ksy_to_table.py --output "$@" "$<"

# the docs include the tables
html html-check: tables

## ksy-check      - Lint the .ksy files
.PHONY: ksy-check
ksy-check:
	@$(RUN) yamllint $(YAML_LINT_OPTS) $(KSY_FILES)

## mypy-check     - Check types
.PHONY: mypy-check
mypy-check:
	@$(RUN) mypy

## js-test        - Run the JavaScript tests of the web viewer
.PHONY: js-test
js-test:
	@if command -v node >/dev/null 2>&1; then node --test $(WEB_DIR)/tests/*.test.js; \
	else echo "node is not installed; skipping JavaScript tests"; fi

## web-check      - Regenerate the JavaScript parsers and test the web viewer
.PHONY: web-check
web-check: js
	@$(MAKE) js-test
	$(RUN) pytest $(PYTEST_OPTS) tests/test_wfmview.py

## web-deploy     - Test the web viewer and upload it to github
.PHONY: web-deploy
web-deploy: web-check
	@test -f "$(WEB_DIR)/index.html" || { echo "❌ Missing $(WEB_DIR)/index.html"; exit 1; }
	@if ! git diff --quiet HEAD -- "$(WEB_DIR)"; then \
	  echo "Warning: $(WEB_DIR) has uncommitted changes; deploying them anyway."; \
	fi
	@if ! git show-ref --verify --quiet refs/heads/$(PAGES_BRANCH); then \
	  CURRENT=$$(git branch --show-current); \
	  git switch --orphan $(PAGES_BRANCH); \
	  git commit --allow-empty -m "Initialize $(PAGES_BRANCH)"; \
	  git switch $$CURRENT; \
	fi
	@git worktree remove "$(WORKTREE)" --force 2>/dev/null || true
	@git worktree prune || true
	@$(RMR) "$(WORKTREE)"
	@git worktree add "$(WORKTREE)" "$(PAGES_BRANCH)"
	@git -C "$(WORKTREE)" pull "$(REMOTE)" "$(PAGES_BRANCH)" 2>/dev/null || true
	@rsync -a --delete --exclude ".git*" "$(WEB_DIR)/" "$(WORKTREE)/"
	@touch "$(WORKTREE)/.nojekyll"
	@date -u +"%Y-%m-%d %H:%M:%S UTC" > "$(WORKTREE)/.pages-ping"
	@cd "$(WORKTREE)" && \
	  git add -A && \
	  if git diff --quiet --cached; then \
	    echo "✅ No changes to deploy"; \
	  else \
	    git commit -m "Deploy web viewer $$(date -u +'%Y-%m-%d %H:%M:%S UTC')" && \
	    git push "$(REMOTE)" "$(PAGES_BRANCH)" && \
	    echo "✅ Deployed to $(PAGES_URL)"; \
	  fi
