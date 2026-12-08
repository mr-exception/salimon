# Historical implementation evidence

Previous per-task reports, screenshots, traces and raw evidence were removed from the current checkout to keep the repository light. They are preserved unchanged at the [pre-cleanup reports tree](https://github.com/mr-exception/salimon/tree/3434c4b45a42539236d97e8d9298c758a9fddc3c/reports) and [archived native reports tree](https://github.com/mr-exception/salimon/tree/8f112bb6e6be9f813174efb47d706a8601930d04/reports). Use the actual revision and hardware context when citing results.

New work: put concise acceptance and validation results in the PR description (or one maintained review comment). Upload raw logs/screenshots/traces as Actions artifacts, normally 14-day retention; keep local evidence in ignored client/test-results/. Do not commit generated task-report archives here. Commit only intentionally maintained fixtures or approved reference baselines at their owning test/asset path.
