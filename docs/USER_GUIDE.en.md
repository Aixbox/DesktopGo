# 🚀 DesktopGo User Guide

[简体中文](./USER_GUIDE.zh-CN.md) | [English](./USER_GUIDE.en.md)

Supported platforms: Windows 10 / Windows 11

DesktopGo is a Windows desktop launchpad that brings a personal icon library, quick app entry points, and Everything-powered file search into one focused entry point.

## 📦 1. Install and Launch

Download links:

- Latest release: <https://github.com/Aixbox/DesktopGo/releases/latest>
- All releases: <https://github.com/Aixbox/DesktopGo/releases>

Install steps:

1. Download and run the latest installer. A single installer ships both Simplified Chinese and English resources.
2. Every run of the installer starts with a language dialog. Pick "中文(简体)" or "English" and the rest of the wizard uses that language; cancelling the dialog exits without writing any files.
3. If Everything is not installed on your machine yet, keep the "Install Everything" option enabled.
4. After installation, press `Ctrl+Space` to open DesktopGo.

On first launch, use the tabs at the top to jump between seven steps.

1. **Appearance** — Choose a preset and preview its colors and wallpaper.
2. **Layout** — Set the grid mode, tile mode, icon size, Dock visibility, and drawer mode. Click the drawer icon in the upper right to browse all visible icons alphabetically.
3. **Icons** — Choose whether to move files when you drop them into the launchpad and select the destination folder. By default, DesktopGo adds shortcuts and leaves the files in place.
4. **Shortcut** — Record or type a shortcut, set launch on startup, and choose what gets focus when the launchpad opens.
5. **Search** — Set a shortcut for standalone search that differs from the launchpad shortcut. You can also enable search below standard Windows Open, Save As and Select Folder dialogs to switch folders quickly.
6. **AI Assistant** — Compare example layouts. Select **Configure model** for the built-in assistant, save in Settings, and close Settings to continue. For an external agent, install DesktopGo CLI. Both actions are optional and take effect immediately.
7. **Import** — Select **Save and choose apps** to open Quick import and pick the apps to add.

Unsaved choices carry over between steps. Select **Save and open** at any time to apply them or **Skip setup** to discard unsaved choices.

To run setup again, right-click an empty area of the launchpad, open **Settings**, and select **Reopen setup guide** at the top right of the first page.

Default values on first launch:

- 🌐 Language: Follows the language picked in the installer
- 🎨 Theme mode: Follow system
- 🧱 Icon size: Medium
- 🪟 Window mode: Medium window
- 🏷️ Title lines: Two lines
- 📌 Dock: Enabled
- Drawer mode: Enabled
- ⚡ Launch on startup: Enabled
- ⌨️ Launchpad shortcut: `Ctrl+Space`
- Standalone search shortcut: `Ctrl+Ctrl` (tap Ctrl twice quickly)
- Search in standard file dialogs: Disabled
- 🗂️ Icon library view: List

Notes:

- 💡 When **Keep window open** is off, the regular launchpad hides automatically when it loses focus.

## 🧭 2. Quick Start

### ⌨️ Open and Close

- Press `Ctrl+Space` to open the launchpad. If it is minimized or behind another window, the shortcut brings it to the front.
- Press the same shortcut again while the launchpad is in front. It minimizes to the taskbar when **Keep window open** is on and hides when it is off. Desktop tiles stay pinned to the desktop.
- Tap `Ctrl` twice quickly to open standalone search. Double-tap it again to close search, even with a query or results on screen. The next time you open it, the empty input is focused. Custom shortcuts work the same way.
- Press `Esc` to close the search panel, clear the current search, or close the launchpad when search is idle.
- You can also reopen it from the system tray icon.

### 🖼️ Icon Library

- A new installation starts with an empty icon library and does not scan the entire desktop automatically.
- Click **Import Icons** to choose apps, shortcuts, or files; drag folders directly into the launchpad.
- You can also drag items directly into the launchpad to import them.
- Drag icons to reorder them, organize pages, and manage folders and the Dock.
- In **Sidebar groups** mode, scroll down over an icon or empty space in the main grid to go to the next group, or up to return to the previous one. For long lists, scroll to the top or bottom, pause, then scroll again in the same direction. Scrolling over the sidebar only moves the group list.
- Right-click the empty launchpad background to adjust icon size, window size, title lines, or enter edit mode.

### 🔎 Search Files and Apps

- The top search box is the main search entry point.
- The default **All** tab searches shortcuts and local files together.
- Typing opens the search panel automatically.
- At the top of the search panel, select **Shortcuts** to find apps or **Files** to search files and folders with Everything.

## 🧠 3. Search Panel

### 🎛️ Basic Controls

- Type a keyword to show results in the panel below.
- `ArrowDown` / `ArrowUp`: move the current selection
- `Enter`: open the selected result
- Double-click a result: open it directly
- `Esc`: close the search panel; if the panel is already closed, keep pressing to clear the keyword or close the launchpad

### ⚙️ Search Features

- Search history
- Filters such as all, files, folders, apps, pictures, videos, and more
- Sorting
- Path match, case-sensitive match, regex, and whole-word match
- Right-side preview pane
- Virtualized result list for large result sets

### 🧾 Current Default Search Settings

- Live search: Enabled
- Auto-select first result: Enabled
- Enter opens result: Enabled
- Double-click opens result: Enabled
- Debounce: `120ms`
- Default filter: All
- Default sort: Path ascending
- Max results per page: `50`
- Remember last filter: Enabled
- Match path: Disabled
- Match case: Disabled
- Regex: Disabled
- Whole word: Disabled
- Auto-connect Everything runtime: Enabled

Note:

- 💡 "Remember last filter" is enabled by default, so the first run uses "All", but later sessions will prefer the filter you used most recently.

## 🧩 4. Icon Organization and Edit Mode

DesktopGo uses one icon library for apps, files, and folders explicitly imported by the user.

Available capabilities:

- Drag-and-drop sorting
- Paged organization
- Folder management
- Dock shortcuts
- Multi-select
- Hide icons
- Remove items from the icon library without deleting the originals

How to enter edit mode:

- Right-click the empty launchpad background and click "Edit Icons"
- Or long-press on the empty background

### 🗂️ Layout Library

Paged grid arrangements can be stored and swapped back in as a whole.

The "Layout" context menu has two entries:

- "Layout Library": opens a drawer from the bottom of the window; click a card and the grid rearranges immediately
- "Save Current Layout": names and stores the current arrangement

Clicking a card only previews it. Choose "Apply layout" to save your changes or "Cancel" to keep the original arrangement.

The drawer has two tabs:

- Saved: your named layouts. Hover a card to reveal rename and delete buttons in its top-right corner
- History: a snapshot is recorded after every layout change, keeping the latest 50

Each card carries a thumbnail of the first page: the current wallpaper underneath, with icons and folders drawn at their real positions and spans, so a folder visibly occupies its 2x2 or 1x2 footprint. Hovering a card pops up an enlarged copy of the same thumbnail, and the small thumbnails in Settings do the same. Old layouts do not match when the window size, icon size, or Dock switch has changed; those cards are marked "re-flow" and applying them keeps only the icon order.

While previewing a saved layout or an AI draft, you can open folders, change pages and drag icons. Choose "Apply layout" to update the live layout. Close any open folder, then press Esc to exit the preview. Collapse the drawer to a single strip to see the whole page.

The settings page has a matching "Layout library" page: save, rename, delete, plus a read-only history list.

### 🤖 AI Assistant

Right-click an empty area of the launchpad and choose **AI Assistant**. If you skipped model setup during onboarding, configure it later in Settings. External agents connect through DesktopGo CLI. Installing the CLI neither configures a chat model nor grants permission to write.

Check the scope first. Try “Organize just this group and leave the Dock alone.” Use suggestion mode for analysis or collaboration mode for drafts. Closing a preview does not undo an applied change. For reversible plans, review the version and differences in conversation history before undoing. If the baseline changed, preview again. System actions require separate confirmation.

Open **Settings → AI Assistant** for usage across conversations. `/usage` covers just the current conversation. Web classification is off by default and requires an optional component and separate permission. You can decline search and still classify locally; cloud chat is not offline.

In **Settings → AI Assistant → Model connection**, choose an OpenAI, Anthropic Claude or DeepSeek preset, or select **Custom provider** for another compatible API. The assistant works without the CLI. Leave token limits blank to use provider metadata, the built-in catalog or fallback estimates, or override them per model. Providers determine actual cache hits, and cached input still occupies context space.

For **Custom provider**, enter the base URL and API key from your provider. Select the protocol listed in its documentation: OpenAI Chat Completions (default), OpenAI Responses or Anthropic Messages. Choose **Fetch models** or enter a model ID manually, then select **Test connection** and **Save config**. AI organize requires a model that supports streaming and tool calls.

For **DeepSeek**, check that the base URL is `https://api.deepseek.com` or a compatible gateway you trust, then enter your own API key. Keep the default `deepseek-flash`, choose **Fetch models** to select an available model such as `deepseek-v4-pro`, or enter the ID of a model that supports tool calls. Select **Save config** to start using AI Assistant. DeepSeek uses streaming Chat Completions automatically. Enter a new key whenever you switch providers.

The AI button in the top-right corner of the launchpad is highlighted with a dot while chat is open. Click it to return to chat. Ask the assistant to move a specific icon, edit a folder or change the Dock. Each new plan is selected and previewed automatically. Dragging icons in the preview, editing groups and using layout shortcuts update the selected draft in the conversation. Choose **Apply layout** to update the live layout.

Each conversation keeps the latest 12 plans. The menu at the bottom lists versions and prompts, newest first. After exiting the preview or reopening the conversation, choose **Preview in launchpad** to view the latest version. To revisit an older version, select it from the menu or click **Preview** on its plan card. **Apply layout** becomes available once the launchpad confirms the preview. You can revisit compatible plans after applying a newer version. If the grid mode, icons or widgets no longer match, ask the assistant to generate a new plan.

In paged mode, the assistant can read names, tile sizes and occupied cells on each page, then position related shortcuts together and align their edges. Try “Keep my folders, put chat and the browser at the top left, and group development tools near office apps. Check for stray icons on the last page.” Expand **Read layout** to see the grid. Repeated keys mark a single tile spanning multiple cells. Dots mark empty cells. Expand **View icon library** to see the range and examples from each batch. The structured grid omits icon artwork and wallpaper colors.

When shortcut ranking is enabled, the layout uses repeated launches from search locally. Launch counts and timestamps are not sent to the model. Without history, it uses the existing order.

To rearrange an existing draft without regrouping, preview it, expand the plan and choose **Four zones** or **Folders only on page one**. The latter moves individual shortcuts and widgets to later pages and keeps the Dock intact. **Compact layout** puts folders first and fills gaps from page one. In scroll mode, **Smart layout** reorders each named grid separately. You can also ask the assistant to move a whole folder or check the contents of same-name folders before merging them. Open **Settings → AI Assistant → View system prompt** to inspect the model’s rules and your custom prompt. The assistant organizes launchpad entries, not the original files on disk.

| Command | Action |
| --- | --- |
| `/usage` | View conversation context, cumulative tokens, model calls and cache reads and writes. You can also click the percentage under the input. |
| `/compact` | Summarize older turns locally without deleting the transcript. |
| `/memory` | Edit layout rules, review past drafts and remove individual or all memories. Only applied layouts inform preferences. |
| `/retry` | Resume an interrupted task from its last validated draft. Regenerating a successful answer starts a branch. |
| `/clear` | Start a new conversation without deleting history or preferences. |

Each tick on the right represents one conversation turn. Hover to preview the prompt, then click to jump to it, or use the arrow keys and Enter. Scroll up to pause automatic scrolling. Scroll back to the bottom or click the down arrow to resume. The current action and elapsed time appear above the input. Expand **Reasoning summary** to read the text returned by the model provider. Some providers supply only short headings.

The assistant continues while the model requests tools. Icon count, tool rounds, cumulative tokens and total elapsed time do not stop a task. The model can correct invalid tool arguments. You can stop generation at any time. Valid layout edits are checkpointed and can be resumed after reopening the conversation.

Up to ten messages can wait in the queue. After a failure or cancellation, resume or clear the queue. Switching conversations clears it.

The **Context** bar at the top of `/usage` and the indicator below the input show the same conversation context. The bar shows tokens used, the model window and the percentage used. Hover for exact counts. The assistant carries questions, answers, tool calls and results from completed turns into the next turn. After compaction, it continues from the summary and retained messages.

For the same conversation and model window, the bar uses the highest complete count reported by the provider since the last compaction. It holds that value while requests are pending or reports are lower. Switching models or compacting history starts a new measurement. A dash means a complete count is unavailable. When the window size is unknown, the indicator shows only the token count. Older conversations can reuse saved tool records up to the point where the original data was truncated.

Usage accumulates across the conversation, including model calls, input, output, cache reads and writes, and automatic compactions. Each started user message counts as one turn. A turn can include several model calls. Totals survive compaction and archiving. Older archives that recorded only token totals contribute to the conversation token total.

The assistant checks context before each request. At 85% estimated usage it compacts older turns and tool results, aiming for about 65% while retaining your latest request and the most recent batch of tool results. If the provider reports an earlier overflow, it tries to reduce the context and retries once. Only reductions in input count as task compactions. Use `/compact` to summarize older turns manually. Each conversation keeps the latest 48 detailed messages. Earlier turns remain available as text after compaction. If the new request alone is too large, shorten it or switch models.

## ⚙️ 5. Settings Overview

The settings window is mainly divided into the following areas:

### 🌐 General Settings

- Interface language
- Theme mode
- Title line count
- Dock visibility
- Launch on startup
- Launchpad shortcut

Shortcut notes:

- The default shortcut is `Ctrl+Space` in DesktopGo and `Ctrl+Alt+Space` in DesktopGo Test.
- Standalone search defaults to `Ctrl+Ctrl`. Release Ctrl twice within 400 ms without pressing other keys in between. Upgrades keep your saved shortcut. To switch to the new default, go to **Settings → Shortcut and focus → Standalone search shortcut**, select **Restore default**, then **Save shortcut**.
- If multiple editions are running, the first to enable `Ctrl+Ctrl` handles the gesture. Other editions try their own fallback shortcuts for that session. Check Settings for the active shortcut.
- If the shortcut is in use, DesktopGo shows Launchpad with a single alert, even at sign-in. It keeps your custom shortcut and uses the default for this session if available.
- Click **Change shortcut** in the alert or open **Settings → Shortcut and focus** from the tray. Choose a new combination and click **Save shortcut**, or free the original combination and save it again.
- Some IMEs or system shortcuts may intercept this combination
- If it does not work reliably on your machine, change it in settings

### 🔍 Search Settings

You can adjust:

- Live search
- Default filter
- Default sort
- Max results per page
- Path / case / regex / whole-word matching
- Auto-connect Everything

### 🗂️ Icon Library

The Icon Library page imports and manages launchpad items.

Available actions:

- Every **Add / Import Icons** entry point opens the same add-icon dialog
- Enter a display name and target path in the dialog; the display name never changes the underlying filename
- Choose a file or folder to fill the name and path and preview the icon
- Expand **Advanced launch options** to set launch arguments, a working directory, or a custom icon
- Arguments and working directory are written to DesktopGo's managed shortcut; custom icons are cached separately
- Browse and search icons
- Switch between list and grid views
- Filter by visibility
- Hide, show, or remove library items
- Run AI organization or reset the layout

By default, dragging a local item into the Icon Library creates or copies a DesktopGo-managed Windows `.lnk` under `icon-library-entries` in the local app data directory. The source stays in its original location. The library lets you change the display icon, title, launch arguments, and working directory independently. With the default settings, removing an item from the library also keeps the source file.

To move dropped local items, enable **Move source files on drop** under **Settings → General**. The setting shows the destination, which defaults to `Imported Files` inside the installation directory. Shortcuts (`.lnk`, `.url`) and common documents such as Word, Excel, PowerPoint, and PDF files move when you submit the import. A shortcut's target stays in its original location. Programs, installers, scripts, folders, and other files that may depend on nearby resources require extra confirmation. You can also choose to keep the source in place and import it. After a successful move and import, DesktopGo tells Windows to refresh the source and destination folders.

**Drag files out:** Enable **Move source files on drop** first. While off, icons can only be rearranged inside the launchpad and the drag-out menu item is hidden. Outside multi-select mode, drag a single file or shortcut icon from the grid, the Dock, or an open folder past the window edge, then release it over the destination. In full screen, pause at the very edge of the display. You can also drag from **Hold and drag file out** or **Hold and drag shortcut out** in the icon's context menu.

Dropping on the desktop or in File Explorer moves the file by default. Hold `Ctrl` to copy instead. Files dropped into apps such as WeChat and QQ, or shared by multiple icons, are copied and the original icon stays in place. Dragging a shortcut transfers the shortcut itself. DesktopGo removes an icon only when Windows confirms the move and the original path is gone.

The launchpad stays open by default. If it covers your destination, enable **Hide launchpad when dragging icons out** under **Settings → General**. The window stays hidden after a successful drop and reappears if you press `Esc` or the target rejects the file.

### 📐 Layout Library

The Layout Library page manages paged grid layouts.

Available actions:

- Save the current layout under a name
- Rename a saved layout
- Delete a saved layout
- Review the snapshot history (read-only, for recovering an earlier arrangement)

Applying a layout does not happen here: go back to the launchpad, right-click "Layout → Layout Library", then preview and apply from the drawer at the bottom of the main window.

### 🔄 Updates

- The update page reads update information from GitHub Releases
- You can check for and install updates there

### ℹ️ About

- View the app version, identifier, and Tauri runtime version
- Open the GitHub repository, releases, and issues
- Copy diagnostic information for bug reports

### Backup and restore

1. Open **Settings → Backup and restore → Create full backup** and choose a location outside the installation and import folders. DesktopGo displays the ZIP path after verification. The file requires no password and includes saved AI keys and personal files, so keep it private.
2. Select **Restore from backup**, choose a trusted backup ZIP and check the version, date and counts. The release edition also reads manual 1.0.9 ZIPs. You can cancel before confirmation without changing your data.
3. **Restore and restart** first saves your current profile as a ZIP safety copy. DesktopGo restarts and replaces settings, icons, layouts, history, search data, AI keys, conversations and knowledge. The result shows the safety backup location; you can import it again. Icon IDs, folders, Dock, slots and coordinates for both grids are preserved. Different screen or grid sizes may still trigger layout adjustments.

Imported files go into a separate local `Imported Files/Restored-…` folder. Existing files remain in place. Future imports use the default folder. Backups include that default folder and managed items identifiable from icon sources, folder settings or move records in custom locations. Save unidentified files separately if old records were cleared. Ordinary external files and shortcut targets remain references. Avoid changes during backup and leave space for staging and a safety copy. Release, test and development profiles are separate.

## 💾 6. Data Storage

DesktopGo follows a local-first design.

Main persisted data:

- General settings: stored in `settings.json`
- Launchpad layout, search settings, and related state: stored in the local SQLite database `app_state.db`
- Saved layouts and history snapshots: the `layout_versions` table in the same `app_state.db`
- Icon library data and icon caches: stored in the local app data directory

Notes:

- DesktopGo does not depend on an account system.
- Most settings, layouts, and search configuration stay on the current machine only.

## 🛠️ 7. Common Issues

### ⌨️ 7.1 Shortcut Does Not Work

Check these first:

- Whether the shortcut is intercepted by your IME
- Whether it conflicts with a system shortcut
- Whether you already changed it in settings

Suggested fix:

- Go to `Settings -> Launchpad Shortcut` and change it to another combination, such as `Ctrl+Alt+Space`

### 🔎 7.2 Search Is Not Working

Check these first:

- Whether Everything is installed
- Whether Everything is running
- Whether DesktopGo and Everything are running at the same privilege level
- Whether the DesktopGo installer was allowed to install Everything

### 🪟 7.3 Defaults Did Not Change After an Upgrade

This is expected.

- Default values only affect first install or cases where no local setting exists yet
- If you already saved your own theme, window mode, or other preferences, upgrades will continue using your saved values

## 💬 8. Feedback and Support

- GitHub repository: <https://github.com/Aixbox/DesktopGo>
- Issue tracker: <https://github.com/Aixbox/DesktopGo/issues>
- Releases: <https://github.com/Aixbox/DesktopGo/releases>
