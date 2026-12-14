.PHONY: pack check

pack:
	mkdir -p dist
	gnome-extensions pack --force --out-dir=dist \
		--extra-source=probes.js --extra-source=routes.js --extra-source=sites.js \
		--extra-source=../LICENSE src

check:
	glib-compile-schemas --strict --dry-run src/schemas
	gjs -m tests/selection.js
	gjs -m tests/routes.js
