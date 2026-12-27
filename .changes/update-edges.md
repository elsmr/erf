---
kind: fixes
---
When the file of a new version is far too large or never ends, {box} stops that download instead of filling up. An app that is busy just before an update, for instance with its backup, counts as working, so an update that breaks it is undone. And after two updates in a row that can't start, {box} finds its way back to the last version that did, also when apps were changed in between.
