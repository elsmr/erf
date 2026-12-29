// Notes, the app of the stories: a small one that keeps what is in /data.
import { onBox } from "./box.ts";

export const SERVE = "exec httpd -f -p 9991 -h /etc";
export const note = () => onBox("in_app notes cat /data/note");
export const writeNote = (text: string) => onBox(`in_app notes sh -c "echo ${text} > /data/note"; sync`);
