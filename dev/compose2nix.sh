#!/usr/bin/env bash
# Regenerates apps/<id>/compose.nix from apps/<id>/compose.yml inside the Lima box (no nix on the Mac).
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
compose2nix=github:aksiksi/compose2nix/507fae305db957cb33feefab4a443958c72dfcf6

for dir in "$repo"/apps/*/; do
  id=$(basename "$dir")
  # The repo mount is read-only in the box, so generate in /var/tmp and stream the result back.
  limactl shell --workdir /var/tmp erf -- bash -c "
    set -euo pipefail
    out=\$(mktemp -d)
    nix shell nixpkgs#nixfmt $compose2nix -c compose2nix -inputs $dir/compose.yml -output \$out/compose.nix \
      -root_path /data/apps/$id -write_nix_setup=false -create_root_target=false -auto_format >&2
    cat \$out/compose.nix; rm -r \$out
  " > "$dir/compose.nix.tmp"
  mv "$dir/compose.nix.tmp" "$dir/compose.nix"
done
