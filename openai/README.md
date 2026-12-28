# OpenAI directory package

This package connects ChatGPT and Codex to the hosted Globalping MCP endpoint over OAuth with Dynamic Client Registration. The package version in `.codex-plugin/plugin.json` tracks listing and package updates independently of the Worker version.

## Build the ZIP

Run the builder from the repository root with Python 3.

```sh
python3 scripts/package-openai.py
```

On Windows, run `python scripts/package-openai.py`. The builder creates `dist/globalping-openai-<version>.zip` with `.codex-plugin/plugin.json`, `.mcp.json`, and the listing icon at their package-relative paths. The Tests workflow uploads the versioned ZIP directly for pull requests and pushes to `master`.

## First submission

1. Open the [OpenAI Plugins dashboard](https://platform.openai.com/plugins), choose the verified publishing identity, and upload the ZIP.
2. Deploy the reviewed Worker revision, then connect it in **MCPs**. If the dashboard requests domain verification on the MCP host, set the exact challenge value in the deployed Worker's `OPENAI_APPS_CHALLENGE` secret. Complete OAuth and verify that the scan shows the new measurement descriptions.
3. Run the manifest's five positive and three negative cases in ChatGPT and Codex with a dedicated reviewer account. Add sign-in details and a reviewer-accessible walkthrough URL in **Review details**.
4. Submit the draft for review. Publish the approved version from the dashboard.

## Updates

- For listing, icon, or bundled review-case changes, bump the package version and update the release notes in the manifest. Build a full ZIP, upload it to the existing plugin, complete the applicable review steps, and publish the approved version.
- For hosted tool changes, deploy the Worker through the usual process. OpenAI scans the server daily after publication. Use **MCPs → Issues → Rescan** to request a scan after a deployment. Keep the Worker compatible with the approved tool schemas until the dashboard shows the updated definitions live.
- For MCP URL or OAuth changes, update `.mcp.json` and keep the `globalping` server key. Upload a new package version to the existing plugin and select [Stage Update](https://developers.openai.com/plugins/deploy/submission#stage-an-mcp-update) under **MCP**. Verify the connection and review the tool scan before publishing the staged update. Users will need to reconnect.

[OpenAI submission and update guide](https://developers.openai.com/plugins/deploy/submission)
