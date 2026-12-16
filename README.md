# Global Update Set Studio (GUSS)

GUSS is a Manifest V3 browser extension for working with local ServiceNow update sets. Its file tree window shows the files in your current update set, grouped by artifact type. Click a file to open its record in ServiceNow. The file tree follows the active ServiceNow tab in the Chrome window it was opened from.

## Install locally

1. Open `chrome://extensions` in Chrome 116 or later. To try the same extension in Microsoft Edge, open `edge://extensions`.
2. Turn on **Developer mode**, choose **Load unpacked**, and select the folder containing `manifest.json`.
3. Sign in to your instance on `*.service-now.com`. With that tab active, click the GUSS toolbar icon to open the file tree in a separate window. Refresh the ServiceNow tab if it was already open when you loaded the extension.

Press **Ctrl+Shift+8** on a ServiceNow tab to open or focus the GUSS window. You can change the shortcut at `chrome://extensions/shortcuts`.

Load the project folder directly. There is no build step. The extension has not been tested in Edge.

## Use the file tree

GUSS creates or reuses a **GUSS** tab group in each Chrome window for files you open or create. If a file is already open, GUSS moves its tab into that window’s GUSS group, even if it belonged to another group. Pinned tabs and update set pages stay where they are.

- **Browse files.** Expand an artifact group and select a file to open its underlying ServiceNow record. The arrow beside the update set name opens the update set record itself.
- **Search the current update set.** Type in **Search files…**, then press Enter or click the magnifying glass. The dialog searches by file name or artifact type. Select **File contents** and enter at least three characters to search the stored update XML, including script text. Matching results can show a snippet.
- **Create a file.** Choose **New file…** from the hamburger menu, then pick a type. A blank form for it opens in a new tab, and ServiceNow saves the record to your current update set when you submit it. GUSS warns you if your current application isn't Global, since the record would go to that application's update set. Choose **Edit types** to add a type (a label and a table name), remove or reorder types, or reset to the built-in list. Your list is saved to your Chrome profile and is the same on every instance.
- **Browse Global update sets.** Choose **Global Update Set Manager** from the hamburger menu to view Global sets in any state. Filter by state or creator, inspect customer updates, or make an in-progress Global set current.
- **Create an update set.** Choose **New update set** in the Global Update Set Manager. Complete and save the new record in ServiceNow’s native form.

GUSS uses your signed-in ServiceNow session and inherits its permissions. If the panel cannot find the session, use **Open ServiceNow home** when it appears, then sign in or refresh the ServiceNow tab. The file tree and its search exclude deleted artifacts. The manager’s **Contents** view includes customer updates for deletions.

## Development

Run the automated tests with Node.js and npm from the project folder.

```sh
npm test
```

- `manifest.json` defines the extension, its permissions, and the toolbar action and shortcut.
- `src/ui/` contains the file tree window, search dialog, update set picker, and manager.
- `src/background.js` coordinates tabs and routes requests to the ServiceNow session.
- `src/content/` contains the signed-in page probe and request bridge.
- `src/lib/` contains the ServiceNow queries, record URLs, and artifact tree logic.
- `reference/` contains the original ServiceNow UI page scripts and markup.
