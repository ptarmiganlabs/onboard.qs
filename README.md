<p align="center"><img src="docs/logo/onboard-qs-logo-256.png" alt="Onboard.qs logo" width="140"></p>

<h1 align="center">Onboard.qs</h1>

<p align="center"><strong>Interactive onboarding tours for Qlik Sense apps, no coding required</strong></p>

<p align="center">
<a href="https://github.com/ptarmiganlabs/onboard.qs/releases"><img src="https://img.shields.io/github/v/release/ptarmiganlabs/onboard.qs?include_prereleases" alt="Latest release"></a>
<a href="https://github.com/ptarmiganlabs/onboard.qs/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MIT-green" alt="License: MIT"></a>
<a href="https://github.com/sponsors/ptarmiganlabs"><img src="https://img.shields.io/badge/Sponsor-%E2%9D%A4-db61a2?logo=githubsponsors" alt="Sponsor Ptarmigan Labs on GitHub"></a>
</p>

<p align="center">
<a href="#getting-started">Getting started</a> ·
<a href="https://github.com/ptarmiganlabs/onboard.qs/discussions">Questions</a> ·
<a href="https://github.com/ptarmiganlabs/onboard.qs/issues">Report a bug</a> ·
<a href="https://github.com/sponsors/ptarmiganlabs">❤️ Sponsor</a>
</p>

<p align="center">
  <img src="docs/screenshots/onboard-qs_readme.webp" alt="Onboard.qs in a Qlik Sense app: a welcome tour that starts by itself, a data story whose figures are Qlik expressions, a step that follows selections on a map, and the tour editor" width="900" />
</p>

Interactive onboarding tours for Qlik Sense apps — no coding required.  
Works with both **Qlik Sense Cloud** and **Qlik Sense Enterprise on Windows** (client-managed).

Drop this extension onto any Qlik Sense sheet to create guided, step-by-step walkthroughs that highlight objects, explain visualisations, and help new users find their way around your apps.

## ❤️ Support the project

Onboard.qs is free and open source, under the MIT licence. If you use it, please consider sponsoring its development: sponsorships pay for maintenance, bug fixes and new features, and keep the project going.

**[❤️ Sponsor Ptarmigan Labs on GitHub](https://github.com/sponsors/ptarmiganlabs)**

Other ways to help:

- ⭐ **Star the repository**: it helps others find the project.
- 💬 **Share your feedback** in [Discussions](https://github.com/ptarmiganlabs/onboard.qs/discussions): tell us how you use it.
- 🐛 **Report issues** in [Issues](https://github.com/ptarmiganlabs/onboard.qs/issues).
- 🍴 **Contribute**: pull requests are welcome.

_Maintained by [Göran Sander](https://github.com/mountaindude) and supported by [Ptarmigan Labs](https://ptarmiganlabs.com)._

---

## Features

- **Visual tour builder** — full-screen modal editor with three-panel layout (tours / steps / details). No need to leave the Sense app to configure tours.
- **Multiple tours per sheet** — define intro tours, advanced walkthroughs, or feature announcements, each with independent settings.
- **Sheet object targeting** — select any object on the current sheet from a dropdown. The extension resolves the correct DOM element at runtime.
- **Custom CSS selector targeting** — target any DOM element (toolbar buttons, header items, other extensions) with a raw CSS selector.
- **Markdown descriptions** — step descriptions support Markdown: **bold**, _italic_, [links](url), ![images](url), lists, blockquotes, inline code, and more.
- **Step actions** — a step can set Qlik variables, make or clear selections, or apply a bookmark before it is shown, for example to switch the measure in a chart or to show one region, and wait for the chart to redraw. The variables and selections are put back when the tour ends. See [Step Actions](#step-actions).
- **Tour state variables** — expressions in the app can follow the running tour, for example to show a chart, or switch its measure, on one step only. See [Tour State Variables](#tour-state-variables).
- **Auto-start with show-once** — tours can launch automatically when the sheet loads and remember whether the user has already seen them.
- **Theme presets & color pickers** — choose from four built-in presets (Default, The Lean Green Machine, Corporate Blue, Corporate Gold) or override every color individually. Font sizes, border radii, font weight, and font family are all configurable.
- **Configurable appearance** — button label, style (primary/secondary/minimal/outlined/pill), horizontal & vertical alignment, progress indicator, keyboard navigation, overlay colour, stage padding/radius, popover button text.
- **Hide hover & context menus** — per-object toggles to hide the Qlik Sense hover menu (three-dot / expand) and right-click context menu, overriding app-level settings.
- **Toolbar button** — optionally inject a "Start Tour" button into the Qlik Sense app toolbar (top-right area). Coexists with [HelpButton.qs](https://github.com/ptarmiganlabs/help-button.qs) without visual overlap. The in-sheet widget can be hidden when the toolbar button is the only trigger.
- **Tour import / export** — export all tours (plus theme and widget settings) to a JSON file, and import them back with three merge modes. Great for sharing tours across apps or backing up configurations.
- **Qlik property panel integration** — everything is also accessible from the standard Qlik Sense property panel in edit mode (tours, steps, settings).
- **Lightweight** — small footprint with only two runtime dependencies: [driver.js](https://driverjs.com/) (~5 KB gzip) for tour rendering and [DOMPurify](https://github.com/cure53/DOMPurify) (~7 KB gzip) for HTML sanitisation.

|                                                                                                                                                                                                                                                    |                                                                                                                                                                                                                                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| <img src="docs/screenshots/onboard-qs_developer-ux_tour-editor.png" alt="The tour editor: the coffee demo app's three tours, the one step of Origin profiles, and that tour's settings with Update expressions at each step ticked" width="400" /> | <img src="docs/screenshots/onboard-qs_enduser-ux_step-on-object.png" alt="A tour step beside a bar chart of green coffee by origin. The step lists the top five origins, with bars and tonnes worked out by Qlik expressions" width="400" /> |
| _Tour editor — build tours without leaving the app_                                                                                                                                                                                                | _A tour step on a chart, its figures worked out by Qlik expressions_                                                                                                                                                                         |

---

## Getting Started

### Prerequisites

- **Qlik Sense Cloud**, or
- **Qlik Sense Enterprise on Windows** (client-managed) — November 2025 or later. May work on older versions but not tested - your mileage may vary.

### Download

1. Go to [**Releases**](https://github.com/ptarmiganlabs/onboard.qs/releases) and download the latest release ZIP file (e.g. `onboard-qs-v1.3.0.zip`).
2. Extract the downloaded ZIP file. Inside you will find:
    - `readme.txt` — brief release notes
    - `LICENSE` — the MIT license
    - **`onboard-qs.zip`** — **this is the actual extension file** that you upload to Qlik Sense

> **Note:** The downloaded file is an outer ZIP that wraps the deployable extension ZIP. You need to extract the outer ZIP first, then use the inner `onboard-qs.zip` for installation.

### Install in Qlik Sense

**Qlik Cloud:**

1. Open the **Management Console** → Extensions.
2. Click **Add**, upload `onboard-qs.zip` (the inner ZIP from the release package).
3. Open any app, enter edit mode, and drag **Onboard.qs** from the custom objects panel onto a sheet.

**Client-managed (QSEoW):**

1. Open the **Qlik Management Console (QMC)** → Extensions.
2. Click **Import**, select `onboard-qs.zip` (the inner ZIP from the release package).
3. Open any app in the Sense hub, enter edit mode, and drag the **Onboard.qs** extension from the custom objects panel onto a sheet.

### Create Your First Tour

1. With the extension on a sheet, click **Edit Tours** on the object, or **Open tour editor** at the top of the property panel's **Tours** section. The panel button also works when the object is too small to show its own.
2. Click **+ Add Tour**, give it a name.
3. Click **+ Add Step**, select a target object from the dropdown (or switch to **Custom CSS Selector** for non-object elements).
4. Enter a title and description (Markdown supported).
5. Click **Save**. Switch to analysis mode and click **Start Tour**.

To change the order of the steps, drag a step to another place in the list. A line shows where it lands, and **Esc** cancels. The **Move up** and **Move down** buttons on each step do the same, one place at a time.

The numbers in the pictures match the steps. Step 1 is in edit mode:

<p align="center">
  <img src="docs/screenshots/onboard-qs_developer-ux_edit-tours-button_annotated.png" alt="Sense in edit mode with the Onboard.qs object selected: badge 1 on the object's Edit Tours button, and badge 1 on Open tour editor at the top of the property panel's Tours section" width="560" />
</p>

Steps 2 to 5 are in the tour editor:

<p align="center">
  <img src="docs/screenshots/onboard-qs_developer-ux_first-tour_annotated.png" alt="The tour editor with a step open: badge 2 on + Add Tour, badge 3 on + Add Step and on the Target Type list, badge 4 on the Popover Title and Popover Description fields, badge 5 on Save" width="800" />
</p>

---

## Platform Support

| Platform                                          | Status    |
| ------------------------------------------------- | --------- |
| Qlik Sense Cloud                                  | Supported |
| Qlik Sense Enterprise on Windows (client-managed) | Supported |

Platform detection is automatic — the extension identifies the environment and adapts accordingly.

---

## Toolbar Coexistence with HelpButton.qs

Onboard.qs is designed to work alongside [HelpButton.qs](https://github.com/ptarmiganlabs/help-button.qs) when both extensions inject buttons into the Qlik Sense app toolbar.

### Button ordering

When both extensions are present on a sheet:

1. **HelpButton.qs** always occupies the **leftmost** position (inserted as `firstChild` of the toolbar anchor).
2. **Onboard.qs** detects the HelpButton container (`#hbqs-container`) and automatically positions its "Start Tour" button **immediately after** the Help button.
3. If HelpButton.qs is **not** present, Onboard.qs takes the leftmost position instead.

This ordering is stable regardless of which extension was added to the sheet first — HelpButton.qs always takes `firstChild` and Onboard.qs always checks for it before deciding where to insert.

### Multiple instances on the same sheet

It is valid to place several Onboard.qs extension objects on the same sheet (e.g. different objects defining different tours). All visible tours are **merged** into a single toolbar button / dropdown. Duplicate tours (the same tour ID, or the same name for a tour without an ID) are shown only once. When an object is removed or its "Show toolbar button" toggle is turned off, its tours are unregistered and the button rebuilds from the remaining objects.

```mermaid
flowchart LR
    A[Onboard.qs object A] -- its visible tours --> L[One list, in the order<br/>the objects registered]
    B[Onboard.qs object B] -- its visible tours --> L
    L --> D[A tour already in the list is left out:<br/>the same tour ID, or the same name<br/>for a tour without an ID]
    D --> N{How many tours?}
    N -- one --> S[The toolbar button starts it]
    N -- more --> M[The toolbar button opens a menu]
```

Only objects with **Show toolbar button** on take part. The button's text and colours come from the first object in the list.

### Copied objects

An Onboard.qs object pasted with **Copy** and **Paste**, or copied with its sheet by **Duplicate**, gets new tour IDs the first time it is shown in edit mode, while the object it was copied from is still in the app. Its tours are then separate from the original's: the toolbar lists both, each starts by itself, and each has its own "seen" flag. One **Undo** takes the new IDs back off. The object copied from must have been shown in edit mode with version 1.11.0 or later before it was copied: that is when it records its own ID. The first such visit saves that record once, as a change of its own, so the first **Undo** after it takes the record off. An object moved with **Cut** and **Paste**, or pasted from another app, keeps its tour IDs, unless this app holds an object with the same ID, as a duplicated app does. So does a master item made from an object with **Add to master items**. To show one tour on several sheets, use a master visualization: its linked copies share their tours and tour IDs.

Objects copied with version 1.10.2 or earlier, or copied from an object not yet shown in edit mode with 1.11.0, still share their tour IDs with the original. To separate such a copy, open its **Edit Tours**, **Export** all its tours, and import the file again with **Replace All**, which gives every tour a new ID. Users then see its auto-start tours once more, as new tours.

---

## Configuration Reference

### Widget Appearance

| Property             | Type     | Default      | Description                                                                                                                                                                                |
| -------------------- | -------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Show start button    | Boolean  | `true`       | Display a "Start Tour" button in analysis mode                                                                                                                                             |
| Button text          | String   | `Start Tour` | Label on the start button (expression-enabled). Starts in the Sense UI language, see [Tour Overlay & Navigation](#tour-overlay--navigation)                                                |
| Button style         | Dropdown | `Primary`    | `Primary`, `Secondary`, `Minimal`, `Outlined`, `Pill`                                                                                                                                      |
| Horizontal alignment | Dropdown | `Center`     | `Left`, `Center`, `Right`                                                                                                                                                                  |
| Vertical alignment   | Dropdown | `Center`     | `Top`, `Center`, `Bottom`                                                                                                                                                                  |
| Button width (%)     | String   | Auto         | Width of the button as a percentage (1–100) of the extension object. Leave empty for auto (content-based) sizing. (expression-enabled)                                                     |
| Button height (%)    | String   | Auto         | Height of the button as a percentage (1–100) of the extension object. Leave empty for auto (content-based) sizing. (expression-enabled)                                                    |
| Fill entire widget   | Boolean  | `false`      | Expand the button to cover the entire extension object area edge-to-edge, removing all internal spacing and border radius                                                                  |
| Hide hover menu      | Boolean  | `false`      | Hide the object hover menu (three-dot menu and expand button). Overrides the app-level setting                                                                                             |
| Hide context menu    | Boolean  | `false`      | Hide the right-click context menu on this extension object. Overrides the app-level setting                                                                                                |
| Show toolbar button  | Boolean  | `false`      | Inject a "Start Tour" button into the Qlik Sense app toolbar (top-right area)                                                                                                              |
| Toolbar button text  | String   | `Start Tour` | Label on the toolbar button (expression-enabled). Only visible when toolbar button is enabled. Starts in the Sense UI language, see [Tour Overlay & Navigation](#tour-overlay--navigation) |
| Hide sheet widget    | Boolean  | `false`      | Completely hide the extension object on the sheet in analysis mode. Only visible when toolbar button is enabled                                                                            |

> **Note on Button Sizing**: By default, the button sizes itself to its contents. You can use **Button width (%)** and **Button height (%)** to set a relative size within the available space. If you want the button to completely fill the Qlik Sense object area (edge-to-edge), enable **Fill entire widget**. When "Fill" is enabled, the alignment and width/height percentage properties are ignored.

### Theme & Styling

| Property              | Type          | Default                  | Description                                                             |
| --------------------- | ------------- | ------------------------ | ----------------------------------------------------------------------- |
| Theme preset          | Dropdown      | `The Lean Green Machine` | `Default`, `The Lean Green Machine`, `Corporate Blue`, `Corporate Gold` |
| Font family           | String        | (from preset)            | CSS font-family value (expression-enabled)                              |
| Button colors         | Color pickers | (from preset)            | Background, text, hover background, border color                        |
| Button font size      | String (px)   | (from preset)            | Font size in pixels (expression-enabled)                                |
| Button border radius  | String (px)   | (from preset)            | Border radius in pixels (expression-enabled)                            |
| Button font weight    | Dropdown      | (from preset)            | `Normal (400)`, `Medium (500)`, `Semibold (600)`, `Bold (700)`          |
| Popover colors        | Color pickers | (from preset)            | Background, text, title, button bg/text/hover, progress bar             |
| Popover font size     | String (px)   | (from preset)            | Font size in pixels (expression-enabled)                                |
| Popover border radius | String (px)   | (from preset)            | Border radius in pixels (expression-enabled)                            |
| Menu colors           | Color pickers | (from preset)            | Background, text, hover background for the multi-tour dropdown menu     |

All color properties use the native Qlik color-picker component. When you switch presets, all pickers update to the preset's defaults. Individual overrides take precedence over the preset.

The popover settings belong to each Onboard.qs object: a tour's dialogs use the colors, fonts and radii of the object the tour belongs to, also when several objects with different themes are on one sheet.

### Tour Settings

| Property                        | Type    | Default    | Description                                                                                                                                                                                                                                                                    |
| ------------------------------- | ------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Tour name                       | String  | `New Tour` | Display name shown in multi-tour dropdown (expression-enabled)                                                                                                                                                                                                                 |
| Show condition                  | String  | —          | Controls visibility of this tour. Supports expressions (1 = show, 0 = hide).                                                                                                                                                                                                   |
| Auto-start                      | Boolean | `false`    | Start the tour automatically on sheet load                                                                                                                                                                                                                                     |
| Show only once                  | Boolean | `true`     | Skip auto-start if user has already seen this tour version (uses `localStorage`)                                                                                                                                                                                               |
| Remember "seen" for             | Choice  | This sheet | _This sheet_ or _The whole app_. With _The whole app_, a tour seen on one sheet doesn't start by itself on any other. Shown when Auto-start and Show only once are on                                                                                                          |
| Version (increment to reset)    | Integer | `1`        | Increment to reset the "seen" flag for all users (expression-enabled)                                                                                                                                                                                                          |
| Show progress                   | Boolean | `true`     | Display an "X of Y" progress counter in popovers; its wording is set by Progress text                                                                                                                                                                                          |
| Allow keyboard                  | Boolean | `true`     | Enable arrow-key / Escape navigation                                                                                                                                                                                                                                           |
| Update expressions at each step | Boolean | `false`    | Evaluate step titles, descriptions, show conditions and the button and progress texts again during the tour, so they follow selections made during it: in the step on screen, and at each move to another step. When off, expressions are evaluated once, when the tour starts |
| When the tour ends              | Choice  | Put back   | _Put back everything the tour changed_ or _Keep the changes_, see [When the tour ends](#when-the-tour-ends). Shown when a step has actions                                                                                                                                     |

#### When a tour starts by itself

A tour with **Auto-start** on starts half a second after its sheet has loaded in analysis mode, unless one of these stops it:

```mermaid
flowchart TD
    A([Sheet loads in analysis mode]) --> B(Tour's show condition not 0?)
    B -- yes --> C(Auto-start on?)
    C -- yes --> E(Show only once on?)
    E -- yes --> E2(Seen in this tour version?)
    E -- no --> F(After 500 ms: another tour running?)
    E2 -- no --> F
    F -- no --> R[Tour runs]
    R --> T[(Seen flag stored when it ends)]
    B -- no --> N[Doesn't start by itself]
    C -- no --> N
    E2 -- yes --> N
    F -- yes --> N
```

The seen flag is stored when the tour ends, by **Done**, the close button, Esc, a click on the dimmed area, or leaving the sheet. It is kept in the browser's `localStorage`, under `onboard-qs:<appId>:<sheetId>:<tourId>:v<version>`. Raising **Version (increment to reset)** gives the tour a new key, so it starts by itself again for everyone. A tour started from the button is marked as seen when it ends, too. A tour starts by itself at most once per visit to the sheet. When more than one tour on a sheet would, the first to start runs and the others don't start on that visit.

With **Remember "seen" for** set to _The whole app_, the key has `app` in place of the sheet ID, so a tour seen on one sheet doesn't start by itself on any other. That needs the same tour, with the same tour ID, on each sheet: linked copies of one master visualization. An object pasted with **Copy** and **Paste** gets tour IDs of its own, so its tours are separate from the original's (see [Copied objects](#copied-objects)). A linked copy's tours are edited on the master item (**Master items**, select it, **Edit**, then **Edit Tours**); on the copy itself, **Edit Tours** shows them read-only. [docs/CHANGELOG-RECIPE.md](docs/CHANGELOG-RECIPE.md) uses it for a "What's new" dialog that shows once per release.

#### Update expressions at each step

With **Update expressions at each step** on, a step's title and description follow the selections made during the tour. In the coffee demo app, the tour _Origin profiles_ is one step on the map. Click an origin, and the step becomes that origin's profile:

|                                                                                                                                                                                                                      |                                                                                                                                                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| <img src="docs/screenshots/onboard-qs_enduser-ux_update-expressions_1.png" alt="The Origin profiles step with nothing selected: it asks you to click an origin on the map, and lists the ten origins" width="400" /> | <img src="docs/screenshots/onboard-qs_enduser-ux_update-expressions_2.png" alt="The same step after clicking Ethiopia: Ethiopia's flavour notes, altitude, process, cupping score, share of the coffee, price and shipping" width="400" /> |
| _Nothing selected_                                                                                                                                                                                                   | _After clicking Ethiopia on the map_                                                                                                                                                                                                       |

When the expressions are evaluated, with the setting off and on:

```mermaid
sequenceDiagram
    actor User
    participant Tour as Onboard.qs tour
    participant Engine as Qlik engine

    User->>Tour: Start the tour
    Tour->>Engine: Evaluate titles, descriptions,<br/>show conditions and texts
    Engine-->>Tour: The values for every step
    Tour->>User: First step
    alt Update expressions at each step: off
        User->>Engine: Make a selection
        Note over Tour: The step on screen stays as it is
        User->>Tour: Next
        Tour->>User: Next step, with the values from the start
    else Update expressions at each step: on
        User->>Engine: Make a selection
        Engine-->>Tour: New values for the Onboard.qs object
        Tour->>User: Step on screen redrawn, if its<br/>title or description changed
        User->>Tour: Next
        Tour->>Engine: Read the values again
        Engine-->>Tour: Current values and show conditions
        Tour->>User: Next step whose show condition is not 0
    end
```

Some settings stay as they were when the tour started, with the setting on too: the tour's own show condition, the overlay and stage settings, and whether keyboard navigation and the progress counter are on.

### Step Settings

| Property            | Type              | Default        | Description                                                                               |
| ------------------- | ----------------- | -------------- | ----------------------------------------------------------------------------------------- |
| Show condition      | String            | —              | Controls visibility of this step. Supports expressions (1 = show, 0 = hide).              |
| Target type         | Dropdown          | `Sheet Object` | `Sheet Object`, `Custom CSS Selector`, or `Standalone Dialog (no target)`                 |
| Target object       | Dropdown          | —              | Select a visualisation from the current sheet (shown when Target type = Sheet Object)     |
| CSS selector        | String            | —              | Any valid CSS selector (expression-enabled); shown when Target type = Custom CSS Selector |
| Popover title       | String            | —              | Heading text (expression-enabled)                                                         |
| Popover description | String (Markdown) | —              | Body text with Markdown support (expression-enabled)                                      |
| Popover side        | Dropdown          | `Bottom`       | `Top`, `Bottom`, `Left`, `Right`                                                          |
| Popover align       | Dropdown          | `Center`       | `Start`, `Center`, `End`                                                                  |
| Disable interaction | Boolean           | `true`         | Prevent clicks on the highlighted element during this step                                |
| Step actions        | List              | —              | What the tour does before it shows the step, see [Step Actions](#step-actions)            |

### Step Actions

A step can change the app just before it is shown: set Qlik variables, make or clear selections, or apply a bookmark. So each step can show the same chart in another way, for example with another measure, or for one region only.

Add the actions in the tour editor, under **Step actions** at the end of the step's details. The property panel lists a step's actions, and its **Edit in tour editor** button opens the editor at that step.

| Type                       | Fill in         | What it does                                                                                         |
| -------------------------- | --------------- | ---------------------------------------------------------------------------------------------------- |
| `Set variable`             | Variable, value | Sets the variable                                                                                    |
| `Select values in a field` | Field, values   | Selects the values, instead of what was selected in the field                                        |
| `Select matching values`   | Field, search   | Selects the values that the search finds, instead of what was selected in the field                  |
| `Clear a field`            | Field           | Clears the selections in the field                                                                   |
| `Clear all selections`     | —               | Clears the selections in all fields                                                                  |
| `Apply bookmark`           | Bookmark        | Replaces all selections with those of the bookmark, and sets its variables if it was saved with them |

Some examples:

| To get                                                 | Type                                           | Variable or field | Value                 |
| ------------------------------------------------------ | ---------------------------------------------- | ----------------- | --------------------- |
| The margin, in a chart whose measure is `=$(vMeasure)` | `Set variable`                                 | `vMeasure`        | `Sum(Margin)`         |
| The last year, in a measure that uses `vYear`          | `Set variable`                                 | `vYear`           | `=Max({1} Year)`      |
| Two regions                                            | `Select values in a field`                     | `Region`          | `North; South`        |
| The last day with orders                               | `Select values in a field`                     | `OrderDate`       | `=Max({1} OrderDate)` |
| The products that start with A                         | `Select matching values`                       | `Product`         | `A*`                  |
| The year 2025 and later                                | `Select matching values`                       | `Year`            | `>=2025`              |
| Two regions, by a search                               | `Select matching values`                       | `Region`          | `(North\|South)`      |
| The regions that sold for more than 1000               | `Clear a field`, then `Select matching values` | `Region`          | `='=Sum(Sales)>1000'` |

How to fill them in:

- **The name of a variable or field:** the editor suggests those the app has, and takes any other name too. A field can also be one from a date's calendar, such as `OrderDate.autoCalendar.Year`.
- **A value that starts with `=` is a formula**, evaluated when the step is about to be shown. Any other value is used as written.
- **Separate several values with `;`**, also in the result of a formula, such as `=Concat({1} distinct Region, ';')`. To select a value that has a `;` in it, or a space first or last, use `Select matching values` with the value in single quotes, such as `'A; B'`.
- **A value is found by its text**, exactly as the field shows it, upper and lower case included. If no value has that text, it is found by the number behind it: `2000` finds `2 000.00`. Write the number with digits only, and a point for decimals. A formula that gives a date finds it, whatever the date's format.
- **A search has to match the whole value**, so write `A*` rather than `A`. Upper and lower case make no difference. To search for one exact text, for example one that has a `*` or `?` in it, or that is in parentheses, put it in single quotes: `'x*y'` finds only that value, upper and lower case included. A search that starts with `~`, such as `~Apple`, doesn't work here: in a filter pane it finds similar values, but a step selects all values in the field.
- **A search by expression is written as a formula that returns it**, as in the last example. It is calculated with the current selections, also those in the field itself. So put a `Clear a field` for the same field before it. Otherwise a search like that one looks only among the values already selected.
- **A variable gets the result of a formula as text**, formatted as the app formats numbers: in an app with a decimal comma, `=1/2` can become `0,5`. Qlik's own button does the same. Where that matters, use `Num()` to choose the format.

How the actions run:

- **In order, one at a time**, before the step's popover appears. A step hidden by its show condition runs none.
- **Selections are made in the default state.** Only `Clear all selections` and `Apply bookmark` change the selections in alternate states too.
- **A selection that the user has open in a chart is confirmed first**, when an action changes selections.
- **Each time the user moves forward to the step.** **Previous** undoes what the step being left changed instead, so the earlier step is shown with the variables and selections as they were on it. If the step being left changed selections, what the user has selected since then goes too. It doesn't run the earlier step's actions again.
- **A step stays in the tour once its actions have run**, also if they make its own show condition 0. **Previous** can then go back to it, and undo it. With [Update expressions at each step](#update-expressions-at-each-step) on, an earlier step without actions leaves the tour while its show condition is 0, also when the step being shown caused that. If it was the only earlier step, **Previous** is disabled.
- **Wait for the target object to redraw before showing the popover** is a setting for steps with a sheet object as target. The popover is shown once the object has its new values and has been drawn, or after 5 seconds. It is turned on when you add a step's first action.
- **Preview This Step runs the actions too**, and closing the preview puts everything back, whatever the tour does when it ends.
- **On Qlik Cloud, a step with actions can take a second or more longer to show.** Each action needs several answers from Qlik, one after another, and each has to come over the internet. The actions are tested there as the owner of an app, but not yet as a user who can only view it.

A step's own title and description are evaluated before its actions run. For them to use the new values and selections, turn on the tour's [Update expressions at each step](#update-expressions-at-each-step).

#### When an action can't be carried out

The tour carries on, and a warning in the browser's console names the tour, the step and the action. The app's users see nothing of it, so try each step with **Preview This Step** and the console open.

| Problem                                                                                 | What happens                                                                                                                                                                                                                     |
| --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The app doesn't have the variable or field, or the user can't see the bookmark          | The action is skipped                                                                                                                                                                                                            |
| A formula isn't valid, or uses a field the app doesn't have                             | The action is skipped. A misspelt field inside a set modifier, or in a formula with a `$(…)`, isn't noticed: the action uses whatever Qlik makes of the formula                                                                  |
| The field has none of the values, the search finds nothing, or a formula gives no value | The action is skipped, and the selections stay as they were                                                                                                                                                                      |
| The field has only some of the values                                                   | Those are selected                                                                                                                                                                                                               |
| The field is locked                                                                     | Qlik refuses to select in it or clear it, and to select something in another field that excludes the locked value. `Clear all selections` clears the other fields. `Apply bookmark` replaces the selections in locked fields too |
| The field always has one selected value                                                 | Qlik refuses to clear it, or to select more than one value in it. `Clear all selections` clears the other fields                                                                                                                 |
| More than 100,000 values are selected in one field                                      | Actions that change selections are skipped, as the tour couldn't put that many back                                                                                                                                              |
| Qlik hasn't answered after 5 seconds                                                    | The action and the rest of the step's actions are skipped                                                                                                                                                                        |

#### Bookmarks in step actions

- **In a published app, a private bookmark works for its owner only.** Use one that the tour's users can see.
- **Variables saved with the bookmark** are set too, except those that hold a formula, now or when the bookmark was saved. They are put back like the others.
- **Chart layout saved with the bookmark**, such as sorting or the position of a cyclic dimension, is applied too, but the tour can't put it back. So use a bookmark that was saved without it.
- **The sheet saved with the bookmark** is ignored. The tour stays on its sheet.

#### When the tour ends

A tour puts back what its step actions changed, however it ends: with **Done**, the close button or Esc, when the user leaves the sheet, or when the tour can't start after all.

| Changed by the tour         | What it gets back                                                                                                               |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Variables                   | Each one gets the value or formula it had before the tour, also if the user has changed it during the tour                      |
| Selections                  | All fields, in all alternate states, get the selected values and locks they had right before the tour first changed a selection |
| Chart layout, by a bookmark | Nothing: it stays as the bookmark made it                                                                                       |

- **What the user selects after the tour's first change of selections goes too.** Selections are put back as a whole, because selecting in one field can change what is selected in another. That includes a selection made by the button that the user leaves the tour's sheet with, and a bookmark that the user applies while the tour is on screen: if it opens another sheet, the tour ends there, and the bookmark's selections are put back too. What a sheet itself selects when it opens stays, because Sense selects it after the tour has ended. Variables that the tour didn't set are left alone, and so are the selections if none of its actions changed them.
- **To leave everything as the tour made it**, set the tour's **When the tour ends** to _Keep the changes_. That suits a tour that ends with "now try it yourself". **Previous** still undoes the step being left.
- **A field that was selected with a search gets the same values back, not the search.** The selections bar then shows `A, AB` instead of `A*`.
- **A browser tab that is closed or refreshed during a tour puts nothing back.** The variables and selections stay as the tour made them until the user's session in the app ends.
- **If something can't be put back**, for example because the engine doesn't answer within 5 seconds, the browser's console says what. That can also happen in two cases that only a bookmark can bring about: two fields that always have one selected value get values that exclude the old ones, or a field like that and a locked field had values that exclude each other.
- **If the app is reloaded with new data during a tour**, the selections that are put back can be other values than before.
- **Sense's own Back button goes through the tour's changes.** Each action that is carried out is one more step for the **Back** button in the selections bar. Putting back adds one for each variable, and for the selections one, plus one for each field that had a selection and one for each lock. A user who clicks it right after a tour goes through all of these before their own last selection is undone. Qlik keeps the last 100 steps. The [tour state variables](#tour-state-variables) add steps too.

### Tour State Variables

An Onboard.qs object can keep a few variables up to date while one of its tours runs. Expressions anywhere in the app can then follow the tour: a chart can switch its measure on one step, or be shown on that step only.

Turn on **Publish the running tour in variables** under **Tour state variables** in the property panel. It is off by default.

| Variable              | While a tour runs                                              | Otherwise  |
| --------------------- | -------------------------------------------------------------- | ---------- |
| `vOnboardTourName`    | The tour's name                                                | Empty text |
| `vOnboardTourId`      | The tour's ID, which stays the same when the tour gets renamed | Empty text |
| `vOnboardStepIndex`   | The step's place in the tour, from 1                           | `0`        |
| `vOnboardStepCount`   | How many steps the tour has                                    | `0`        |
| `vOnboardTourRunning` | `1`                                                            | `0`        |

For example, a chart can show the margin in percent on the second step of one tour, and the sales the rest of the time:

```
If(vOnboardTourName = 'Coffee by the cup' and vOnboardStepIndex = 2, Sum(Margin)/Sum(Sales), Sum(Sales))
```

As a show condition, `vOnboardStepIndex = 3` shows a chart on the third step only.

How to use them:

- **Write the variable's name as it is,** not as `$(vOnboardStepIndex)`. The variables exist from the moment the user opens a sheet with the Onboard.qs object. Until then `vOnboardStepIndex = 2` is simply false, but `$(vOnboardStepIndex) = 2` is an error.
- **The step index and count are those of the tour editor,** also when show conditions hide some of the steps. So the popover can say "2 of 3" while the step index is 3.
- **A step can point at a chart that is shown on that step only,** also one in a tab or a container. The tour waits up to 2 seconds for it to appear. If the chart takes longer, turn on **Wait for the target object to redraw before showing the popover** in the tour editor. With the variables published, it is offered for steps without actions too.
- **Don't use them in the show condition of a step.** It is evaluated before the tour has moved to the step, so it sees the step being left.
- **For a step's title or description to use them,** turn on the tour's [Update expressions at each step](#update-expressions-at-each-step).
- **Preview This Step publishes the step too,** until the preview closes.
- **A [copied object](#copied-objects) gets new tour IDs,** so an expression that compares `vOnboardTourId` doesn't follow the copy.

About the names:

- **Variable prefix** sets what the names start with. It can have letters, digits and `_`, and can't start with a digit. The property panel lists the names it gives.
- **A name that the app already uses,** for a variable, a field or a master measure, is left alone. Nothing is then published with that prefix, and the browser's console says which name it was.
- **Objects with the same prefix share the variables.** Only one tour runs at a time, so that works. Give an object another prefix to tell its tours apart by the variables' names.

Good to know:

- **They are session variables.** Each user has their own, and they aren't saved in the app. If a user isn't allowed to have them, the tours run as usual, and the browser's console says that nothing is published.
- **The first Onboard.qs object a user opens empties the Back and Forward history of their selections,** once per session. That is what Qlik does when a variable is created. The selections themselves stay.
- **A browser tab that is closed during a tour leaves the state as it was,** until a sheet with an Onboard.qs object is opened in the same session.
- **Two browser tabs with the same app can share a session, and so the variables.** Opening the app in a second tab during a tour then makes the variables say that no tour is running, until the tour moves to another step.
- **A bookmark that is saved with variable values during a tour** holds the state too, and brings it back when it is applied. The next tour puts it right. If a [step action](#step-actions) applies the bookmark, the tour publishes its own state again at once.
- **On Qlik Cloud, the setting is tested as the owner of an app,** but not yet as a user who can only view it. If the variables can't be created, the tours run as usual.

### Step Dialog Size

Every step type has a dialog size: standalone dialogs and popovers attached to an object or CSS selector alike.

| Size        | Dimensions                           |
| ----------- | ------------------------------------ |
| Dynamic     | Fit content                          |
| Small       | 320 × 220 px                         |
| Medium      | 480 × 320 px (default for new steps) |
| Large       | 640 × 420 px                         |
| Extra Large | 800 × 520 px                         |
| Custom      | User-specified width × height        |

A step saved without a size renders as **Medium** if it is a standalone dialog and **Dynamic** if it is attached to a target, as it did before sizes applied to attached steps.

The height is a minimum. A dialog never grows bigger than the browser window, though: in a narrower window it gets narrower, and when its content doesn't fit, the description scrolls and the title and buttons stay in view.

When **Custom** is selected, two additional fields appear: **Custom width (px)** (default `500`) and **Custom height (px)** (default `350`). Both take an expression.

### Tour Overlay & Navigation

The button and progress texts, and the start buttons' **Button text** and **Toolbar button text**, start in the language of the developer's Sense UI when the object or tour is created: English, Swedish, German, French or Spanish, and English for any other language. A text left empty shows in the viewer's Sense UI language. The tables give the English defaults.

The following per-tour properties are configured in both the **property panel** and the **tour editor modal**. They control the driver.js overlay, the navigation buttons and the progress counter. Each of them takes an expression in both places, so one tour can switch language with a variable, or change its overlay with the selections:

| Property             | Type    | Default                    | Description                                                                                                                                              |
| -------------------- | ------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overlay color        | String  | `rgba(0, 0, 0, 0.6)`       | Background color behind the highlighted area (expression-enabled)                                                                                        |
| Overlay opacity      | Integer | `60`                       | Opacity percentage, 0–100 (expression-enabled)                                                                                                           |
| Stage padding        | Integer | `8`                        | Padding around the highlighted element, in px (expression-enabled)                                                                                       |
| Stage border radius  | Integer | `5`                        | Border radius of the highlight cutout, in px (expression-enabled)                                                                                        |
| Next button text     | String  | `Next`                     | Label for the “Next” navigation button (expression-enabled)                                                                                              |
| Previous button text | String  | `Previous`                 | Label for the “Previous” navigation button (expression-enabled). Not shown when the tour has only one step to show                                       |
| Done button text     | String  | `Done`                     | Label for the final step's navigation button (expression-enabled)                                                                                        |
| Progress text        | String  | `{{current}} of {{total}}` | Progress counter in each popover. `{{current}}` becomes the step number and `{{total}}` the number of steps; each is filled in once (expression-enabled) |

<p align="center">
  <img src="docs/screenshots/onboard-qs_enduser-ux_overlay-and-navigation_annotated.png" alt="A tour step on a bar chart, with five numbered badges: 1 on the darkened sheet, 2 on the gap around the chart, 3 on a corner of the highlight, 4 on the step counter, 5 on the Previous and Next buttons" width="720" />
</p>

1. **Overlay color** and **Overlay opacity**: the shade over everything but the highlighted object
2. **Stage padding**: the space between the object and the edge of the highlight
3. **Stage border radius**: how round the highlight's corners are
4. **Progress text**: the step counter, here `{{current}} of {{total}}`
5. **Previous button text**, **Next button text** and, on the last step, **Done button text**

---

## Markdown & HTML in Step Descriptions

Step descriptions support **Markdown**, **raw HTML**, and **a mix of both**. The text you enter is processed by a built-in mini Markdown-to-HTML converter ([src/util/markdown.js](src/util/markdown.js)) before being injected into the driver.js popover. Since driver.js renders description content as HTML, raw HTML tags pass through and render natively.

|                                                                                                                                                                                                                 |                                                                                                                                                                                       |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| <img src="docs/screenshots/onboard-qs_developer-ux_markdown-source.png" alt="The tour editor's Popover Description field, holding a line with bold text and a numbered list written in Markdown" width="540" /> | <img src="docs/screenshots/onboard-qs_enduser-ux_markdown-rendered.png" alt="The step that description gives: the bold words in bold, and the list as a numbered list" width="222" /> |
| _A description as typed in the tour editor..._                                                                                                                                                                  | _...and the step it gives_                                                                                                                                                            |

### Supported Markdown Syntax

#### Text Formatting

```markdown
**Bold text** or **also bold**
_Italic text_ or _also italic_
**Bold and _nested italic_ together**
`inline code`
```

Renders as: **Bold text**, _Italic text_, `inline code`.

As in [CommonMark](https://spec.commonmark.org/0.31.2/#emphasis-and-strong-emphasis), a `*` or `_` only starts or ends formatting when it touches the text it formats. So `price * quantity * 12` stays as it is, and so does the `_` in `snake_case`. Code in backticks shows exactly as typed, HTML tags included.

#### Links

```markdown
[Visit Qlik Community](https://community.qlik.com)
[Open documentation](https://ptarmiganlabs.com/docs)
```

Links open in a new tab (`target="_blank"`) automatically.

#### Images

```markdown
![Sales dashboard overview](https://example.com/screenshot.png)
![Chart explanation](https://example.com/chart.png 'Optional tooltip title')
```

Images are automatically constrained to `max-width: 100%` so they fit within the popover.

##### Embedded Images (Base64)

For self-contained apps with no external image hosting, embed images directly as base64 data URIs:

```markdown
![Screenshot](data:image/png;base64,iVBORw0KGgoAAAANSUhEUg...)
```

To create a base64 data URI: open an image in a browser, use browser DevTools console:

```js
// Drag image to browser tab, then in console:
document.querySelector('img').src; // Copy the data:image/... string
```

Or convert from the command line:

```bash
base64 -i screenshot.png | pbcopy   # macOS — copies to clipboard
```

Then paste as: `![Alt](data:image/png;base64,<pasted string>)`

> **Note:** Base64 images are stored inside the Qlik object properties (in the `.qvf` file). A 100 KB image becomes ~133 KB of text. This is fine for small/medium images but avoid very large files to keep the app responsive.

#### Lists

```markdown
- First item
- Second item
- Third item

1. Step one
2. Step two
3. Step three
```

An ordered list starts at its first item's number, so `2024.` and `2025.` render as 2024. and 2025.

#### Blockquotes

```markdown
> This filter bar controls all charts on the sheet.
> Select a region to drill down.
```

Blockquotes render with a green accent border to provide visual emphasis.

#### Headings

```markdown
### Section Heading (h3)

#### Sub-heading (h4)

##### Smaller heading (h5)

###### Smallest heading (h6)
```

> h1 and h2 are intentionally omitted — they're too large for popover content.

#### Horizontal Rules

```markdown
---
```

Renders as a thin separator line, useful for dividing sections within a step description.

#### Paragraphs and Line Breaks

- **Blank line** → new paragraph (with spacing)
- **Single newline** → `<br>` line break (no spacing), except before a line that starts with an HTML tag, and inside [HTML blocks](#raw-html)

```markdown
First paragraph with some context.

Second paragraph after a blank line.
This line is a <br> continuation of the second paragraph.
```

### Raw HTML

Since the converter preserves HTML tags, you can use **any HTML** directly in description fields:

```html
<span style="color: red; font-weight: bold;">Important!</span>

<div style="background: #f0f8ff; padding: 8px; border-radius: 4px;">Custom styled callout box</div>

<img src="/content/Default/onboarding/step1.png" width="250" />

<table>
    <tr>
        <td><b>KPI</b></td>
        <td><b>Target</b></td>
    </tr>
    <tr>
        <td>Revenue</td>
        <td>$1.2M</td>
    </tr>
</table>

<a href="https://help.qlik.com" target="_blank">Qlik Help →</a>

<video width="300" controls>
    <source src="/content/Default/demo.mp4" type="video/mp4" />
</video>
```

A line that starts with a block-level tag, such as `<div>`, `<table>` or `<p>`, starts an **HTML block**. So does a line that holds nothing but one tag, such as `<svg …>` or `<img … />`, when a blank line comes before it. Straight after a line of text, such a line belongs to that text's paragraph, and so does what follows it. The block runs to the next blank line. A `<pre>`, `<script>`, `<style>` or `<textarea>` block, and an `<!-- … -->` comment, run to their end instead. Inside an HTML block the converter adds no paragraphs and no line breaks, so the HTML can be indented and spread over as many lines as you like, as above. This is how [CommonMark](https://spec.commonmark.org/0.31.2/#html-blocks) treats HTML. Bold, italics, links and code still work in the text between the tags, within one element: bold can't start in one table cell and end in the next. Markdown never changes anything inside a tag, such as an image URL or a `style` attribute, or anything inside an `<svg>` or `<math>` element.

A Markdown list, heading, quote or rule inside an HTML element needs a blank line before and after it, or it shows as plain text:

```markdown
<div style="background: #f0f8ff; padding: 8px;">

- First point
- Second point

</div>
```

### Mixing Markdown and HTML

You can freely combine both in the same description:

```markdown
**Welcome to the Sales Dashboard!**

This chart shows revenue by region. Use the filters below to drill down.

<img src="data:image/png;base64,iVBORw0KGgo..." width="200" />

Key things to note:

- Click any bar to **make a selection**
- Use <kbd>Ctrl+Z</kbd> to undo
- See the [user guide](https://example.com/guide) for details

> <span style="color: #e67e22;">⚠️ Tip:</span> Hover over a bar to see the exact value.
```

### What Gets Escaped

The parser escapes `&` when it isn't part of an HTML entity, in your own HTML's attributes too (but not in a `<style>`, a `<script>` or a comment). It escapes `<` when it doesn't start an HTML tag (`<name …>`, `</name>`) or comment (`<!-- … -->`). This means:

| Input                   | Result                                          |
| ----------------------- | ----------------------------------------------- |
| `<strong>Bold</strong>` | Preserved as HTML → **Bold**                    |
| `<img src="..." />`     | Preserved as HTML → rendered image              |
| `5 < 10`                | Escaped to `5 &lt; 10` → displays as text       |
| `Sales<budget in Q3`    | Escaped to `Sales&lt;budget` → displays as text |
| `AT&T`                  | Escaped to `AT&amp;T` → displays as text        |
| `&copy;`                | Preserved → ©                                   |

As in CommonMark, a `<` followed by a name and, later, a `>` is a tag, so `x<y and y>z` loses `<y and y>`. Write `x < y` with spaces, or `x &lt; y`, when text like that comes from a formula.

### Complete Example

A real-world step description combining multiple features:

```markdown
### Revenue by Region

This bar chart shows **quarterly revenue** broken down by sales region.

![Legend](data:image/png;base64,iVBORw0KGgo...)

**How to interact:**

1. Click a bar to select that region
2. All other charts on this sheet will filter accordingly
3. Use _Ctrl+Click_ to select multiple regions

> 💡 **Pro tip:** Right-click any bar for additional options
> including "Exclude" and "Select possible".

---

<small style="color: #888;">
  Data source: SAP BW · Updated daily at 06:00 UTC
</small>
```

### Embedding Videos

You can embed videos in step descriptions using raw HTML. Use the **Large** or **X-Large** dialog size preset (or a **Custom** size) for steps that contain video embeds — videos need horizontal space to look good.

#### Self-hosted / Content server (`<video>` tag)

On **Qlik Sense Enterprise on Windows (client-managed)**, files uploaded via the QMC content library are served at `/content/Default/<filename>`:

```html
<video width="400" controls>
    <source src="/content/Default/demo.mp4" type="video/mp4" />
</video>
```

On **Qlik Cloud** or any platform, use a full HTTPS URL:

```html
<video width="400" controls>
    <source src="https://cdn.example.com/videos/tour-intro.mp4" type="video/mp4" />
</video>
```

#### YouTube / Vimeo (`<iframe>` embed)

```html
<iframe width="400" height="225" src="https://www.youtube.com/embed/VIDEO_ID" allowfullscreen>
</iframe>
```

> **Note:** `<iframe>` embeds are subject to the browser Content Security Policy (CSP).
> On Qlik Cloud, the tenant's CSP may block external iframe sources.
> On client-managed Qlik Sense, admins control CSP via the proxy configuration.

#### Fallback: clickable thumbnail

If CSP blocks iframes, a clickable thumbnail that opens the video in a new tab is a universally compatible alternative:

```html
<a href="https://www.youtube.com/watch?v=VIDEO_ID" target="_blank">
    <img src="https://img.youtube.com/vi/VIDEO_ID/hqdefault.jpg" width="300" />
    <br /><small>▶ Click to watch the tutorial</small>
</a>
```

---

## Tour Import & Export

Onboard.qs lets you selectively export tours — optionally including theme and widget settings — to a JSON file, and import them back into the same or a different Qlik app. This is useful for:

- **Sharing** tour configurations across apps or tenants
- **Backing up** tours before making major changes
- **Migrating** from development to production environments

### How It Works

```mermaid
sequenceDiagram
    participant User
    participant TE as Tour Editor
    participant IO as tour-io.js
    participant FS as File System

    Note over User,FS: Export
    User->>TE: Click "Export" button
    TE->>TE: Show export dialog
    User->>TE: Select tours & toggle theme
    TE->>IO: exportToursAndTheme(options)
    IO->>IO: Serialize selected tours + theme to JSON
    IO->>FS: Trigger browser download<br/>(onboard-qs-tours.json)

    Note over User,FS: Import
    User->>TE: Click "Import" button
    TE->>IO: importFromFile()
    IO->>FS: Open file picker
    FS-->>IO: Selected JSON file
    IO->>IO: Parse & validate (validateImportData)
    IO-->>TE: Validated { tours, theme, widget }
    TE->>User: Show import dialog<br/>(merge mode + theme toggle)
    User->>TE: Choose merge mode
    TE->>IO: mergeTours(existing, imported, mode)
    IO-->>TE: Merged tours array
    TE->>TE: model.setProperties()
```

### Exporting Tours

Clicking the **Export** button in the Tour Editor opens a dialog where you can specific which tours you want to save. Instead of always exporting all tours, you can select only the ones relevant to your needs.

If your dashboard includes customized theme or widget styling, an **Include theme & widget settings** checkbox will appear. This allows you to bundle styling with your tours, making it easier to migrate visual configurations between apps perfectly alongside the content.

<p align="center">
  <img src="docs/screenshots/onboard-qs_developer-ux_export-dialog.png" alt="The Export Tours dialog: Select all, a checkbox for each of three tours with its number of steps, and Include theme & widget settings" width="420" />
</p>

### Import Merge Modes

| Mode             | Behaviour                                                                                         |
| ---------------- | ------------------------------------------------------------------------------------------------- |
| Replace Matching | Replace tours whose name matches an imported tour; keep all other existing tours; append new ones |
| Replace All      | Delete all existing tours and replace with the imported set                                       |
| Add to Existing  | Append all imported tours as new entries (duplicates are allowed)                                 |

During import, an optional **Import theme settings** toggle lets you also overwrite the current theme/widget configuration with the values from the import file.

Tour names, step titles and button texts keep their characters on import, `<`, `>` and `&` included. HTML tags in them are removed, so a `<` directly followed by a letter starts a tag: `Actual<Budget` is imported as `Actual`. Write `Actual < Budget` instead.

[Step actions](#step-actions) are exported and imported with their steps, and **When the tour ends** with its tour. The variables, fields and bookmarks they use aren't: if the app you import into doesn't have them, the tour skips those actions. A bookmark is found by its ID, which belongs to the app the tour came from. So after an import into another app, choose the bookmark again in each `Apply bookmark` action, also if that app has one with the same name. An action of a type this version doesn't know is kept and skipped.

Up to version 1.10.2, a name or text that contained a `<` was imported with `&lt;`, `&gt;` and `&amp;` in place of those characters, and the tour menus show them that way. To repair such a tour, import the same file again with **Replace Matching**: it recognises the old name and replaces the tour. Or retype the text.

---

## Standalone Dialog Steps

Not every tour step needs to point at a specific element. **Standalone Dialog** steps display a centered popover with no highlighted target — perfect for:

- **Welcome / intro messages** at the start of a tour
- **Summary / conclusion** steps at the end
- **General explanations** about the sheet, app, or data model
- **Instructions** that don't relate to a single object

### How to Create a Standalone Step

1. In the tour editor, click **+ Add Step**.
2. Set **Target Type** to **Standalone Dialog (no target)**.
3. Enter a title and description (Markdown/HTML supported).
4. The step will appear as a centered modal during the tour.

<p align="center">
  <img src="docs/screenshots/onboard-qs_enduser-ux_standalone-step.png" alt="A standalone dialog in the middle of a darkened sheet: Welcome to Ptarmigan Coffee, with a strip of 10 origins, 27 days at sea, Gothenburg and 10 cafés, step 1 of 4" width="800" />
</p>

_The coffee demo app's welcome tour starts by itself on a first visit, with a standalone dialog. The figures in its strip are Qlik expressions._

### Example Tour Structure

A typical onboarding tour mixing standalone and targeted steps:

| #   | Target Type         | Title                       | Purpose                               |
| --- | ------------------- | --------------------------- | ------------------------------------- |
| 1   | Standalone Dialog   | Welcome to Sales Analytics! | Intro — explain what the sheet is for |
| 2   | Sheet Object        | Revenue by Region           | Highlight the main KPI chart          |
| 3   | Sheet Object        | Filter Bar                  | Show how to filter data               |
| 4   | Custom CSS Selector | Help Button                 | Point out where to get help           |
| 5   | Standalone Dialog   | You're all set!             | Summary — encourage exploration       |

---

## Targeting Non-Object Elements

The **Custom CSS Selector** target type lets you highlight any DOM element on the page, not just Qlik sheet objects. Examples:

| Target                                 | CSS Selector                                               |
| -------------------------------------- | ---------------------------------------------------------- |
| Help button (Ptarmigan Labs extension) | `#helpbutton-qs` or inspect the DOM for the exact selector |
| Sheets button (client-managed)         | `[data-tid="assets-button-sheets"]`                        |
| Bookmarks button (client-managed)      | `[data-tid="assets-button-bookmarks"]`                     |
| Sheet title                            | `.sheet-title-container`                                   |
| Any element by ID                      | `#my-custom-id`                                            |

<p align="center">
  <img src="docs/screenshots/onboard-qs_enduser-ux_css-selector-step.png" alt="A tour step pointing at the Sense toolbar's Sheets button, which is highlighted. The step's text lists the app's three sheets" width="560" />
</p>

_A step on Sense's own Sheets button, with the selector `[data-tid="assets-button-sheets"]`._

To find the right selector: right-click the element in the browser → **Inspect** → look for an `id`, `data-tid`, `data-testid` or `tid` attribute. These are the same in every UI language. Avoid `title` attributes, which are translated, and generated classes such as `css-1x2y3z`, which can change with any Sense release. The [demo app tutorial](docs/DEMO-APP-TUTORIAL.md#techniques-worth-copying) shows the selectors its welcome tour uses for Sense's toolbar.

A step whose selector matches nothing is shown as a dialog in the middle of the screen. So is a step whose selector isn't valid CSS: a typo, a selector that ends in `>`, or an ID that starts with a digit, such as `#2024` from a formula. The property panel and the tour editor warn about a selector they can't parse. A selector built by a formula can only be checked when the tour runs.

How a step finds what it points at, for each target type:

```mermaid
flowchart TD
    S([A step is shown]) --> T(Target type?)
    T -- Sheet Object --> O[Look for the object on the sheet.<br/>In a tab container: switch to its tab,<br/>and wait for it up to 2 s]
    T -- Custom CSS Selector --> V(Valid CSS?)
    V -- yes --> Q[Look for the first element it matches]
    O --> F(Found?)
    Q --> F
    F -- yes --> H[Highlight it, with the step beside it]
    F -- no --> C[Dialog in the middle of the screen]
    V -- no --> C
    T -- Standalone Dialog --> C
```

A step with no target at all, a sheet object step with no object chosen or a CSS step with an empty selector, is left out of the tour.

---

## Documentation & Resources

- [Release blog post](https://ptarmiganlabs.com/interactive-onboarding-tours-for-qlik-sense/) — overview and demo of Onboard.qs
- [Tutorial](docs/DEMO-APP-TUTORIAL.md) — learn Onboard.qs from the demo apps, one sheet at a time
- [CHANGELOG](CHANGELOG.md) — version history and release notes

### For Developers

If you want to build the extension from source, contribute, or understand the internals, see the [Development Guide](docs/DEVELOPMENT.md). It covers:

- Building from source (prerequisites, npm scripts)
- Project structure and architecture
- Platform detection internals
- Links to detailed design docs

---

## License

MIT — see [LICENSE](LICENSE).

---

## Author

Ptarmigan Labs - [ptarmiganlabs.com](https://ptarmiganlabs.com)
