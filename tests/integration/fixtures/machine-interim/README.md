# Incompatible machine fixtures

These synthetic inputs exercise rejection in
`tests/native/cli/machine-compatibility.test.cjs`. Matching the request or
result schema version alone does not establish compatibility. The request
and result must carry the declared contract identifier and match its shape.

[`destination-result.json`](destination-result.json) is an incompatible result
envelope: it uses schema version 3 and `contract: "image-files-to-pdf/result/destination"`.
The [machine interface](../../../../HEADLESS.md#machine-interface)
documents the accepted result contract. Its document records require a target
and a source metadata count, and effective page settings include the minimum
margin.
