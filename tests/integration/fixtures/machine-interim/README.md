# Incompatible machine fixtures

These synthetic inputs exercise rejection in
`tests/native/cli/machine-compatibility.test.cjs`. Matching the request or
result schema version alone does not establish compatibility. The request
and result must carry the declared contract identifier and match its shape.

`destination-result.json` uses the declared result identifier and version.
The result schema rejects its `intended` field and missing metadata count.
