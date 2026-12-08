# Incompatible machine fixtures

These schemas and exact-file examples use synthetic paths. The current
machine interface refuses the incompatible v2 request and v3 result shapes.

`destination-result.json` uses the current contract identifier and version.
It also uses `intended` and omits the metadata count, so the current schema
refuses it.
