# Incompatible machine fixtures

These synthetic inputs exercise rejection in
`tests/native/cli/machine-compatibility.test.cjs`. Matching the request or
result schema version alone does not establish compatibility. The request
and result must carry the declared contract identifier and match its shape.

[`destination-result.json`](destination-result.json) is a historical v3
envelope with a retired contract identifier. The [machine interface](../../../../HEADLESS.md#machine-interface)
documents the current v4 identifier. Its document records require a target
and a source metadata count, and effective page settings include the minimum
margin.
