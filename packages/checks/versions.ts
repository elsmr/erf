// Versions of erf that are made on the box, from its own copy, with Notes in their catalog.
import { onBox } from "./box.ts";

const MADE = "/var/lib/check-update";
export type Image = "busybox" | "older";

/** `serve`: the command of Notes in it. `changed`: files that only get another text, so that what they make stays the same. */
export async function makeVersion(version: string, image: Image, serve: string, changed: string[] = []) {
  await onBox(`dir=/tmp/erf-${version}; rm -rf $dir; cp -r /var/lib/erf-src $dir; mkdir -p ${MADE}
    write_app $dir/apps/notes 9991 $(image ${image}) "${serve}"
    echo '{ environment.etc.check-version.text = "${version}"; }' > $dir/modules/check.nix
    echo ${version} > $dir/VERSION
    for file in ${changed.join(" ")}; do [ ! -e $dir/$file ] || echo "// ${version}" >> $dir/$file; done
    sed -i "s|^    ./apply.nix|&\\n    ./check.nix|" $dir/modules/erf.nix
    nix hash path $dir > ${MADE}/${version}.hash; tar -czf ${MADE}/${version}.tar.gz -C /tmp erf-${version}; rm -r $dir; sync`);
}

/** For the shell: tells the box to go there, as it does itself once it found it in the list. Doesn't wait. */
export const goTo = (version: string) => `settled; ask_update ${version} "file://${MADE}/${version}.tar.gz" "$(cat ${MADE}/${version}.hash)"`;
export const update = (version: string) => onBox(`${goTo(version)}; settled`);
