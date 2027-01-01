#!/data/data/com.termux/files/usr/bin/bash
# Puts the fisherman in Termux, from nothing, and starts it. Running it again brings its latest version.
#
#   curl -fsSL <address of this file> | bash -s -- <address of Bagracho>
#
# All of it is in a function, so that nothing starts until the whole file is here.
set -eu

FROM="${BAGRACHO_DESDE:-https://raw.githubusercontent.com/dantopa/AI-mixer-tube/ccr-f6e68cc7-xs37nk/web/plugins/youtube}"
HOUSE="$HOME/.bagracho"

main() {
  case "${PREFIX:-}" in
    *com.termux*) ;;
    *)
      echo "Esto es para Termux, en un teléfono. En una computadora alcanza con correr pescador.py con Python."
      exit 1
      ;;
  esac

  echo "Instalando el pescador. Baja unos 60 MB: dale un par de minutos."
  log="$(mktemp)"
  trap 'echo; echo "Algo falló. Lo último que dijo:"; tail -n 15 "$log"' ERR
  set -E
  # Termux wants everything of the same age: a new program with an old library does not start.
  export DEBIAN_FRONTEND=noninteractive
  step "Poniendo Termux al día" pkg upgrade -y -o Dpkg::Options::=--force-confold
  step "Trayendo Python y Deno" pkg install -y --no-install-recommends python python-pip deno

  mkdir -p "$HOUSE"
  for file in pescador.py plugin.json plugin.js; do
    curl -fsSL "$FROM/$file" -o "$HOUSE/$file.new" 2>> "$log"
    mv "$HOUSE/$file.new" "$HOUSE/$file"
  done
  printf '#!%s/bin/sh\nexec python "%s/pescador.py" "$@"\n' "$PREFIX" "$HOUSE" > "$PREFIX/bin/bagre"
  chmod 700 "$PREFIX/bin/bagre"
  pkg clean >> "$log" 2>&1
  trap - ERR
  rm "$log"

  echo "Listo. De ahora en más, para prenderlo: abrí Termux y escribí bagre"
  if [ $# -gt 0 ]; then exec bagre --app "$1"; else exec bagre; fi
}

step() {
  echo "  $1"
  shift
  "$@" >> "$log" 2>&1
}

main "$@" < /dev/null
