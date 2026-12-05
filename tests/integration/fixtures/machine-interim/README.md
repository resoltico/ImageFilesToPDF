# Interim machine fixtures

The schemas are the bytes emitted by commit `1154c90c3b7614b097125d95107ae5d496f7a174`.
The example request and receipt are the exact-file conversion from the
independent compatibility audit. The file paths were replaced with relative
synthetic paths. These fixtures freeze the incompatible interim v2 request
and v3 result as rejection controls.

`destination-result.json` captures the later, pre-field-fix conversion at
`d017be8`, with synthetic paths. It has the current contract identifier and
version but still uses `intended` and omits the metadata count. The current
schema must refuse that combination too.
