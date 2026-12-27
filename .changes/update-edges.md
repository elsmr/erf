---
kind: fixes
---
{box} stops the download of an update that is far too large or never ends, instead of filling up. An app that is busy just before an update, for instance with its backup, counts as working, so an update that breaks it is undone. And after two updates in a row that can't start, {box} always finds its way back to the last version that did.
