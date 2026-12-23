// The pages of the box's own Wi-Fi, <box>-setup, where someone picks the network it should use. Shown by whatever a phone
// opens when it connects, so: one file, no scripts, nothing to load. Not the dashboard, and nothing of it can be reached here.

import type { WifiNetwork } from "./request.ts";

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// The phone's own colours, in light and dark.
const STYLE = `
:root{color-scheme:light dark}
*{box-sizing:border-box}
body{font:17px/1.5 system-ui,sans-serif;max-width:26rem;margin:0 auto;padding:2.5rem 1.25rem;background:Canvas;color:CanvasText}
h1{font-size:1.5rem;font-weight:500;line-height:1.25;letter-spacing:-.02em;margin:0 0 1.5rem}
p{margin:1rem 0}
fieldset{border:0;margin:0;padding:0}
.choice{display:flex;gap:.75rem;align-items:center;padding:.8rem 0;border-bottom:1px solid;border-color:color-mix(in srgb,CanvasText 15%,Canvas)}
.choice:first-of-type{border-top:1px solid;border-color:color-mix(in srgb,CanvasText 15%,Canvas)}
.choice span{flex:1;overflow-wrap:anywhere}
small{opacity:.75}
input[type=radio]{width:1.2rem;height:1.2rem;margin:0;accent-color:CanvasText;flex:none}
input[type=text],input[type=password]{font:inherit;width:100%;height:2.75rem;padding:0 .75rem;border:1px solid GrayText;border-radius:.5rem;background:Canvas;color:CanvasText}
.field{display:block;margin:1.5rem 0;font-weight:500}
.field input{display:block;margin-top:.4rem;font-weight:400}
button{font:inherit;font-weight:500;width:100%;height:2.75rem;border:0;border-radius:.5rem;background:CanvasText;color:Canvas}
.problem{padding:.8rem 1rem;border-radius:.5rem;border:1px solid;font-weight:500}`;

const page = (title: string, body: string) => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style>${STYLE}</style>
<main>
<h1>${escape(title)}</h1>
${body}
</main>
</html>`;

const strength = (signal: number) => (signal >= 3 ? "Strong" : signal === 2 ? "Good" : "Weak here");

/** Posts `name`, `other` (when `name` is empty) and `password` to "/". */
export function pickPage(boxName: string, networks: WifiNetwork[], problem: string | null): string {
  const choices = networks.flatMap(({ name, signal, secured }) =>
    signal === null
      ? []
      : [
          `<label class="choice"><input type="radio" name="name" value="${escape(name)}" required><span>${escape(name)}<br><small>${strength(signal)}${secured ? "" : ", without a password"}</small></span></label>`,
        ],
  );
  return page(
    `Which Wi-Fi should ${boxName} use?`,
    `${problem ? `<p class="problem" role="alert">${escape(problem)}</p>` : ""}
<form method="post" action="/">
<fieldset aria-label="Wi-Fi">${choices.join("\n")}
<label class="choice"><input type="radio" name="name" value="" required><span>Another one<br><small>Type its name below</small></span></label></fieldset>
<label class="field">Name, if it is another one<input type="text" name="other" maxlength="32" autocapitalize="none" autocomplete="off" spellcheck="false"></label>
<label class="field">Password of that Wi-Fi<input type="password" name="password" maxlength="63" autocomplete="off"></label>
<button>Connect ${escape(boxName)}</button>
</form>`,
  );
}

/** The last one this phone sees: the network it came through goes away. */
export const connectingPage = (boxName: string, address: string, setupName: string, network: string): string =>
  page(
    `${boxName} is connecting`,
    `<p>It takes about a minute, and the Wi-Fi “${escape(setupName)}” disappears.</p>
<p>Put this phone back on <b>${escape(network)}</b>, then open <b>${escape(address)}</b></p>
<p>Did “${escape(setupName)}” come back? Then it didn’t work. Connect to it again and check the password.</p>`,
  );
