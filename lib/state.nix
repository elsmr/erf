# state.json from any version of erf, as this one knows it. steps."1" makes version 2 of version 1, and so on. They stay
# forever, for boxes that were off for years. Nothing writes the result back to the file yet: no step before that.
{
  lib,
  steps ? { },
}:
let
  newest = 1 + lib.length (lib.attrNames steps);
  upgrade =
    state:
    let
      version = state.version or (throw "erf: state.json does not say its version");
    in
    if version == newest then
      state
    else if version > newest then
      throw "erf: state.json is from a newer erf: it has version ${toString version}, and this one knows ${toString newest}"
    else
      upgrade (steps.${toString version} state // { version = version + 1; });
in
upgrade
