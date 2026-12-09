# Global Update Set Studio (GUSS)

GUSS is a Manifest V3 browser extension for working with local ServiceNow update sets. Its side panel shows the files in your current update set, grouped by artifact type. Click a file to open its record in ServiceNow.

## Install locally

1. Open `chrome://extensions` in Chrome 116 or later. To try the same extension in Microsoft Edge, open `edge://extensions`.
2. Turn on **Developer mode**, choose **Load unpacked**, and select the folder containing `manifest.json`.
3. Sign in to your instance on `*.service-now.com`. With that tab active, click the GUSS toolbar icon to open the side panel. Refresh the ServiceNow tab if it was already open when you loaded the extension.

Press **Ctrl+Shift+.** on a ServiceNow tab to toggle the GUSS sidebar. You can change the shortcut at `chrome://extensions/shortcuts`.

Load the project folder directly. There is no build step. Edge supports the sidebar API used by GUSS, but the extension has not been tested in Edge. [Microsoft Edge sidebar documentation](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/sidebar)

## Use the side panel

- **Browse files.** Expand an artifact group and select a file to open its underlying ServiceNow record. The arrow beside the update set name opens the update set record itself.
- **Search the current update set.** Type in **Search files…**, then press Enter or click the magnifying glass. The dialog searches by file name or artifact type. Select **File contents** and enter at least three characters to search the stored update XML, including script text. Matching results can show a snippet.
- **Switch update sets.** Choose **Change update set** from the hamburger menu for a quick picker of in-progress, top-level Global update sets.
- **Browse other update sets.** Choose **Update set manager** from the hamburger menu to filter by scope, state, or creator, and to inspect record counts, details, and customer updates. Use **Make current** to switch to an in-progress set in your current application scope. Use **Use default set** to switch to that scope’s default set.
- **Create an update set.** Choose **Create new update set** from the hamburger menu or **New update set** in the manager. Complete and save the new record in ServiceNow’s native form.

GUSS uses your signed-in ServiceNow session and inherits its permissions. If the panel cannot find the session, use **Open ServiceNow home** when it appears, then sign in or refresh the ServiceNow tab. The file tree and its search exclude deleted artifacts. The manager’s **Contents** view includes customer updates for deletions.

## Development

Run the automated tests with Node.js and npm from the project folder.

```sh
npm test
```

- `manifest.json` defines the extension, its permissions, and the side panel entry point.
- `src/sidepanel/` contains the panel, search dialog, update set picker, and manager.
- `src/background.js` coordinates tabs and routes requests to the ServiceNow session.
- `src/content/` contains the signed-in page probe and request bridge.
- `src/lib/` contains the ServiceNow queries, record URLs, and artifact tree logic.
- `reference/` contains the original ServiceNow UI page scripts and markup.
