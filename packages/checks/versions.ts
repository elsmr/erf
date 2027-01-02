// Versions of erf that are made on the box, from its own copy, with Notes in their catalog.
import { onBox } from "./box.ts";

export const MADE = "/var/lib/check-update";
export type Image = "busybox" | "older";
export type More = {
  /** Files that only get another text, so that what they make stays the same. */
  changed?: string[];
  /** Added to its NixOS module. No single quotes. */
  nix?: string;
  /** What Docker runs in Notes, instead of asking its port, to see whether it works. */
  health?: string;
  /** For the shell, in which $dir is that version. */
  also?: string;
};

/** `serve`: the command of Notes in it. */
export async function makeVersion(version: string, image: Image, serve: string, { changed = [], nix = "", health = "", also = "" }: More = {}) {
  await onBox(`dir=/tmp/erf-${version}; rm -rf $dir; cp -r /var/lib/erf-src $dir; mkdir -p ${MADE}
    write_app $dir/apps/notes 9991 $(image ${image}) "${serve}"
    ${health && `sed -i 's#"CMD", "nc".*\\], int#"CMD-SHELL", "${health}"], int#' $dir/apps/notes/compose.yml; grep -qF '${health}' $dir/apps/notes/compose.yml`}
    echo '{ lib, pkgs, ... }: { environment.etc.check-version.text = "${version}"; ${nix} }' > $dir/modules/check.nix
    echo ${version} > $dir/VERSION
    ${also}
    for file in ${changed.join(" ")}; do [ ! -e $dir/$file ] || echo "// ${version}" >> $dir/$file; done
    sed -i "s|^    ./apply.nix|&\\n    ./check.nix|" $dir/modules/erf.nix
    nix hash path $dir > ${MADE}/${version}.hash; tar -czf ${MADE}/${version}.tar.gz -C /tmp erf-${version}; rm -r $dir; sync`);
}

export const hashOf = (version: string) => onBox(`cat ${MADE}/${version}.hash`);
export const urlOf = (version: string) => `file://${MADE}/${version}.tar.gz`;
/** For the shell: tells the box to go there, as it does itself once it found it in the list. Doesn't wait. */
export const ask = (version: string) => `ask_update ${version} "${urlOf(version)}" "$(cat ${MADE}/${version}.hash)"`;
/** The same, once nothing else is going on. */
export const goTo = (version: string) => `settled; ${ask(version)}`;
export const update = (version: string) => onBox(`${goTo(version)}; settled`);

/** A box that always had that version, with those apps of it: in one switch, where an update and installs take one each. */
export async function startsAt(version: string, apps: string[]) {
  await onBox(`cd /etc/nixos; nix flake lock --override-input erf "${urlOf(version)}" 2> /dev/null
    jq '${apps.map((app) => `.apps.${app}.enabled = true`).join(" | ")}' state.json > /tmp/state.json; cp /tmp/state.json state.json
    git add -A; git -c user.name=erf -c user.email=erf@localhost commit -qm "box: a check"
    # Apps can fail to start in it, without their images; erf-apply gets those.
    nixos-rebuild switch --flake /etc/nixos#box > /tmp/switch.log 2>&1 || tail -n 1 /tmp/switch.log
    [ "$(cat /etc/check-version)" = ${version} ] || { tail -n 30 /tmp/switch.log; fail "the switch failed"; }
    systemctl start erf-apply`);
}
