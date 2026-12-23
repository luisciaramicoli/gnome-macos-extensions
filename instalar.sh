#!/usr/bin/env bash
# Instala todas as extensões, ou só as informadas. Ex.: ./instalar.sh dock spotlight
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)/extensions"
DEST="$HOME/.local/share/gnome-shell/extensions"
if (( $# == 0 )); then
  set -- $(cd "$DIR" && printf '%s\n' macos-* | sed 's/^macos-//; s/@.*//')
fi
for nome in "$@"; do
  [[ -d "$DIR/macos-$nome@luis.local" ]] || { echo "Extensão desconhecida: $nome" >&2; exit 1; }
done
mkdir -p "$DEST"
for nome in "$@"; do
  uuid="macos-$nome@luis.local"
  cp -r "$DIR/$uuid" "$DEST/"
  if [[ -d "$DEST/$uuid/schemas" ]]; then glib-compile-schemas "$DEST/$uuid/schemas"; fi
  echo "Instalada: $uuid"
done
echo
echo "Saia da sessão e entre de novo. Depois ative cada uma no app Extensões ou com:"
for nome in "$@"; do echo "  gnome-extensions enable macos-$nome@luis.local"; done
