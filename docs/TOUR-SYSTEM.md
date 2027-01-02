# Tour System

The tour system is the core feature of Onboard.qs. It allows Qlik Sense app developers to create interactive, step-by-step tours that highlight objects on a sheet with informational popovers, powered by [driver.js](https://driverjs.com/).

## Tour data model

Tours are stored in the extension's QAE properties (`layout.tours`). Each tour is an object with the following structure:

```mermaid
classDiagram
    class ExtensionLayout {
        +Array~Tour~ tours
        +Widget widget
        +Theme theme
        +TourState tourState
        +Object buttonBgColor
        +Object buttonTextColor
        +Object buttonHoverBgColor
        +Object buttonBorderColor
        +Object popoverBgColor
        +Object popoverTextColor
        +Object popoverTitleColor
        +Object popoverButtonBgColor
        +Object popoverButtonTextColor
        +Object popoverButtonHoverBgColor
        +Object popoverPrevBgColor
        +Object popoverPrevTextColor
        +Object popoverPrevHoverBgColor
        +Object progressBarColor
        +Object menuBgColor
        +Object menuTextColor
        +Object menuHoverBgColor
    }

    class Tour {
        +string tourId
        +string tourName
        +number tourVersion
        +boolean autoStart
        +boolean showOnce
        +string seenScope
        +boolean allowKeyboard
        +boolean showProgress
        +boolean reevaluateEachStep
        +string whenTourEnds
        +string overlayColor
        +number overlayOpacity
        +number stagePadding
        +number stageRadius
        +string nextBtnText
        +string prevBtnText
        +string doneBtnText
        +string progressText
        +Array~Step~ steps
    }

    class Step {
        +string targetObjectId
        +string selectorType
        +string customCssSelector
        +string popoverTitle
        +string popoverDescription
        +string popoverSide
        +string popoverAlign
        +boolean disableInteraction
        +string dialogSize
        +number customDialogWidth
        +number customDialogHeight
        +Array~Action~ actions
        +boolean waitForRedraw
    }

    class Action {
        +string type
        +string variable
        +string field
        +string value
        +string bookmarkId
        +string bookmarkName
    }

    class Widget {
        +boolean showButton
        +string buttonText
        +string buttonStyle
        +string horizontalAlign
        +string verticalAlign
        +string buttonWidth
        +string buttonHeight
        +boolean fillWidget
        +boolean hideHoverMenu
        +boolean hideContextMenu
    }

    class Theme {
        +string preset
        +string fontFamily
        +string buttonFontSize
        +string buttonBorderRadius
        +string buttonFontWeight
        +string popoverFontSize
        +string popoverBorderRadius
    }

    class TourState {
        +boolean publish
        +string prefix
    }

    ExtensionLayout --> Tour : tours[]
    ExtensionLayout --> Widget : widget
    ExtensionLayout --> Theme : theme
    ExtensionLayout --> TourState : tourState
    Tour --> Step : steps[]
    Step --> Action : actions[]
```

### Step selector types

Each step targets a DOM element using one of three selector strategies:

| `selectorType`       | Behavior                                                                                           |
| -------------------- | -------------------------------------------------------------------------------------------------- |
| `'object'` (default) | Uses `targetObjectId` → resolved via `getObjectSelectorSync()` to a `.qv-object-{id}` CSS selector |
| `'css'`              | Uses `customCssSelector` directly. A selector the browser can't parse matches nothing              |
| `'none'`             | No element — driver.js shows a centered modal dialog                                               |

## Tour execution flow

```mermaid
sequenceDiagram
    participant User
    participant IX as index.js
    participant WR as widget-renderer.js
    participant TR as tour-runner.js
    participant TB as tab-switcher.js
    participant PI as platform/index.js
    participant SE as selectors.js
    participant DJ as driver.js
    participant TS as tour-storage.js
    participant LS as localStorage
    participant QE as Qlik engine

    User->>WR: Clicks "Start Tour"
    WR->>TR: runTour(tourConfig, {platformType, codePath, appId, sheetId})
    TR->>TR: buildDriverSteps(tourConfig, platformType, codePath)

    loop Each step
        alt selectorType = 'none'
            TR->>TR: Create popover-only step (no element)
        else selectorType = 'css'
            TR->>TR: Use customCssSelector directly
        else selectorType = 'object'
            TR->>PI: getObjectSelectorSync(platformType, objectId, codePath)
            PI->>SE: getSelectors(platformType, codePath)
            SE-->>PI: selector set
            PI-->>TR: ".qv-object-{objectId}"
        end
    end

    opt The object publishes its tours' state, or the first step has actions
        TR->>QE: Publish the step and run its actions, as for a later step
    end
    TR->>TB: ensureTabVisible(firstStep.objectId) [if in tab container]
    Note over TB: Click tab button + poll DOM until element appears
    TR->>DJ: driver({steps, ...config})
    TR->>DJ: driverObj.drive()
    DJ->>User: Shows overlay + first popover

    loop User navigates steps
        User->>DJ: Next / Previous / Close
        DJ->>TR: onNextClick / onPrevClick callback
        opt Previous, and the step being left has actions
            TR->>QE: Put back what they changed
        end
        opt reevaluateEachStep is on
            TR->>QE: getLayout() of the tour's object
            QE-->>TR: Tours evaluated with the current selections
            TR->>TR: buildDriverSteps(current tour), find the step to move to
        end
        opt The object publishes its tours' state
            TR->>QE: setStringValue() of the state variable, without waiting
        end
        opt The step has actions, and they are not in effect already
            loop Each action, in order
                TR->>QE: checkExpression(), evaluate() [if the value is a formula]
                TR->>QE: Read what the action is about to change: the variable, or all selections
                TR->>TR: Note it in the undo log
                TR->>QE: Set the variable, change the selections or apply the bookmark
            end
        end
        opt The step was published
            QE-->>TR: Answer to the set of the state variable
        end
        opt reevaluateEachStep is on, and something was published or set
            TR->>QE: getLayout() again, for the step's new text
        end
        TR->>TB: ensureTabVisible(nextStep.objectId) [if in tab container]
        Note over TB: Switch tab + wait for element before advancing
        opt Something was published or set, and the step has waitForRedraw
            TR->>QE: getObject(target).getLayout()
            Note over TR: Wait until the target's DOM is still
        end
        opt reevaluateEachStep is on
            TR->>DJ: setConfig({...config, steps, button and progress texts})
        end
        TR->>DJ: moveTo(index of the step to move to)
        DJ->>DJ: Lazy element resolution via () => document.querySelector(css)
    end

    opt reevaluateEachStep is on, while a step is shown
        QE-->>IX: New layout after a selection (the object renders again)
        IX->>TR: refreshRunningTour(layout)
        TR->>DJ: setConfig({...config, steps}), moveTo(same step) if its popover changes
    end

    DJ->>TR: onDestroyStarted callback
    TR->>DJ: destroy()
    opt The tour has changed something, and doesn't keep its changes
        TR->>QE: Put it back
    end
    opt The object publishes its tours' state
        TR->>QE: Set the state variable to idle
    end
    TR->>TS: markTourSeen(appId, seenScopeId&#40;tour, sheetId&#41;, tourId, tourVersion)
    TS->>LS: Set key with timestamp
```

### The end of a tour

Every end of a tour goes through the `destroy()` of its driver.js instance, which `createDriver()` replaces with one that also calls `runTour()`'s `onEnd()`, once. That puts back what the tour changed, stops [publishing its state](#tour-state-variables), marks the tour as seen and calls `onComplete`.

- The user's ways of ending a tour (**Done**, the close button, Esc, a click on the dimmed area) reach `destroy()` through `onDestroyStarted`. Leaving the sheet does through `closeTourForSheet()`, and a step that driver.js fails to show through `abandonDriver()`.
- driver.js's own `onDestroyed` isn't used: driver.js doesn't call it for a tour closed during the first step's animation, its first 0.4 seconds.
- A tour that driver.js fails to show at all puts back what it changed, but doesn't count as seen, and `onComplete` isn't called.
- driver.js keeps one state for all its instances, so an instance's `destroy()` closes whatever is on screen. That's why a second `destroy()` does nothing, and why `createDriver()` first ends the instance before it, if that hasn't ended.
- The tour editor's step preview uses `createDriver()` too: `highlightStep()` calls its `onClosed` when the highlight is closed, also when the step can't be shown.

### Tours and step previews

Only one of them is open at a time. The tour editor calls `openPreview()` at the click on **Preview This Step**, before the step's actions run, and what that returns when the preview closes. Meanwhile:

- **No tour starts.** `somethingElseOpen()` is asked at the start of `runTour()` and right before the tour is shown, so a tour that was waiting for something when the preview opened isn't shown either. It puts back what its first step changed. A tour with **Auto-start** on isn't tried again on that visit to the sheet.
- **What was there gives way.** `openPreview()` closes a tour on screen, which counts as closing it for **Show only once**, and gives up a start under way. Both put back what they changed before the preview's actions run, so those don't take the tour's values for the user's own.
- **Leaving the sheet closes the preview,** through `closeTourForSheet()`, or when a tour is about to start on another sheet.

### Updating expressions at each step

Step titles, descriptions and show conditions, and the tour's button and progress texts, can be Qlik expressions. The engine evaluates them in the extension's layout, so `runTour()` receives them already evaluated, with the selections that were active when the tour started. By default the tour keeps those values to the end.

With the tour's **Update expressions at each step** setting (`reevaluateEachStep`) on, the tour reads itself again during the run, so a step that invites the user to make a selection can be followed by steps that respond to it. It does so at two moments.

**At each move.** `onNextClick` and `onPrevClick` both call `move()`, which reads the tour again before moving:

1. It calls `getLayout()` on the object the tour belongs to, and finds the tour in it by `tourId`. `index.js` passes that function, with the object's ID, to `renderWidget()` and to `registerToolbarTours()`, so tours started from the toolbar button read the object they came from. The call goes to the engine directly instead of waiting for the object to render again, because a user can click **Next** before that render arrives. After `LAYOUT_TIMEOUT_MS` (5 seconds) without an answer, the move goes ahead with the steps the tour has.
2. It builds the steps again with `buildDriverSteps()`, which leaves out the steps whose show condition is now false. Each step carries `_configIndex`, its position in the tour's step list, and the step moved to is the first visible step after the one being left (or the last one before it, for **Previous**).
3. It gives driver.js the new steps with `setConfig()`, not `setSteps()`, which would clear the state of the running tour. driver.js reads its steps array each time it shows a step, so the progress counter, the **Done** label and the disabled **Previous** button follow the new list.

**While a step is shown.** The object renders again whenever its layout changes, for example after a selection, and `index.js` then passes the new layout to `refreshRunningTour()`. If the running tour belongs to that object, it builds its steps from the layout the same way and, when anything in the open popover would change, shows the step again: its text, the step count and the **Next** or **Done** label follow the selection in place. A step that the selection has hidden stays on screen until the user moves on. A move under way reads the layout itself, so a refresh that arrives meanwhile is skipped.

Moving past either end does what the popover offered when the user clicked:

- **Done** ends the tour. If a selection made a later step visible, the open popover has usually already changed to **Next**; only a click that beats the new layout ends the tour instead.
- **Next** ends the tour if every later step has been hidden by then.
- **Previous** shows the current step again, with **Previous** disabled, if every earlier step has been hidden. If the current step is hidden too, the tour stays where it is.

driver.js keeps one state for all its instances, so after every await `move()` checks that its tour is still the one running (`activeTour` and `isActive()`), not one the user started after closing it. An error while preparing a move is logged, and the tour moves with the steps it has rather than stay on the current one. If the layout can't be read, or no longer has the tour, the tour keeps the steps it had. The tour's own show condition is not checked again: a running tour isn't closed because it would now be hidden.

### Step actions

A step can change the app before it is shown. Its `actions` are a list, run in order:

```json
{
    "popoverTitle": "Margin",
    "targetObjectId": "abc123",
    "actions": [
        { "type": "setVariable", "variable": "vMeasure", "value": "Sum(Margin)" },
        { "type": "selectValues", "field": "Region", "value": "North; South" }
    ],
    "waitForRedraw": true
}
```

Which fields an action has depends on its type. `ACTION_FIELDS` in `tour/step-actions.js` lists them, and the import goes by that list too:

| `type`           | Fields                       | Label in the editor      | How it is carried out                                     |
| ---------------- | ---------------------------- | ------------------------ | --------------------------------------------------------- |
| `setVariable`    | `variable`, `value`          | Set variable             | The variable's `setStringValue()`                         |
| `selectValues`   | `field`, `value`             | Select values in a field | `findValues()`, then the field's `lowLevelSelect()`       |
| `selectMatching` | `field`, `value`             | Select matching values   | `findsAnything()`, then the field's `select()`            |
| `clearField`     | `field`                      | Clear a field            | The field's `clear()`                                     |
| `clearAll`       |                              | Clear all selections     | The app's `clearAll()`, which covers all alternate states |
| `applyBookmark`  | `bookmarkId`, `bookmarkName` | Apply bookmark           | The app's `applyBookmark()`                               |

A bookmark is applied by its ID, since names aren't unique. Its name is stored for the texts and warnings only.

| Module                    | What it does                                                                                                                                                                                                                 |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tour/step-actions.js`    | `runStepActions()` runs a step's actions, with one function per action type in `runners`. Also the panel's summary                                                                                                           |
| `tour/wait-for-redraw.js` | `waitForRedraw()` waits for the target object's new layout, and then until its DOM has been still for 250 ms. `waitForTarget()` waits for a target to be on the page at all                                                  |
| `tour/undo-log.js`        | `createUndoLog()` remembers what the actions of one tour or preview changed, and puts it back                                                                                                                                |
| `tour/when-tour-ends.js`  | The tour setting **When the tour ends**: its values, and its texts in both editors                                                                                                                                           |
| `tour/step-preview.js`    | `prepareStepPreview()` does the same for one step, for the tour editor's preview                                                                                                                                             |
| `tour/selections.js`      | Reads the selections and puts them back, and finds the values an action is to select. See [Selections and bookmarks in step actions](#selections-and-bookmarks-in-step-actions)                                              |
| `tour/engine-calls.js`    | `withRetries()` makes a call again that the engine dropped, and `askSessionObject()` asks something through a [session object that is kept](#selections-and-bookmarks-in-step-actions). Used by the tour state variables too |
| `tour/app-lists.js`       | `listVariables()`, `listFields()` and `listBookmarks()` give what the tour editor can offer. `bookmarkChangesLayout()` says whether a bookmark was saved with chart layout                                                   |
| `tour/with-timeout.js`    | `withTimeout()` gives up on an engine call that doesn't answer                                                                                                                                                               |

**Formulas.** A value starting with `=` is stored as plain text, not as a `qStringExpression`. The engine would evaluate that in the layout, before the step's turn, and the result would no longer say it came from a formula. `runStepActions()` evaluates it when the step is about to be shown, as Qlik's own button does. It calls `checkExpression()` first, because `evaluate()` returns the error message of a formula it can't parse as if it were the result, and that text would end up in the variable, or be selected. The check gives no error message for a field the app doesn't have, but lists it in `qBadFieldNames`, and the action is then skipped too. Names of variables and master measures aren't listed there. The engine doesn't list a misspelt field in a set modifier, or in a formula with a `$(…)`, so such a formula is evaluated. A stored action value that is an expression object anyway, written through the engine API, is shown as `=text` in the editor, and saved that way.

**When they run.** `move()` and the start of the tour both use `prepareStep()`. It runs the actions once the step to show is known, so a step hidden by its show condition runs none. With `reevaluateEachStep` on, it then reads the tour again, and the step shows the text its own actions gave it. After a wait for a redraw it reads the tour once more, for a selection made in the meantime. A step that hides itself that way is still shown, since its actions have already been run. The first step's actions run before `drive()`. A step that `refreshRunningTour()` shows again runs none.

`runTour()` keeps the positions of the steps whose changes are in effect in `inEffect`: their actions have run, and **Previous** has not undone them. Such a step doesn't run its actions again, and `buildSteps()` keeps it in the tour whatever its show condition says now, so **Previous** can't go past it and leave its changes behind.

**Putting back.** Right before an action changes something, it notes in the run's undo log how to put that back. Each variable has a key of its own there, and all selections together have one. `putBack(step)` undoes the changes of that step and later ones. For each key only the oldest of those changes counts, so each thing is put back once, and all of it is sent before `putBack()` returns. The engine handles calls in the order they are sent, so a put-back wins over a change it hasn't answered yet. A put-back that fails, or gets no answer within `PUT_BACK_TIMEOUT_MS` (5 seconds), is logged and stays in the log, so the end of the tour tries again. A tour that ends while **Previous** is still undoing something sends that again too.

- **Previous** undoes the step being left before it reads the tour again, so show conditions and texts see the old values. If the earlier step has no actions of its own, it still waits for its object to redraw when the step being left has `waitForRedraw`. If something couldn't be put back, the earlier step's actions are run again. **Previous** past the first step, with the keyboard, ends the tour and undoes nothing by itself.
- **The end of the tour** puts back everything, unless the tour's `whenTourEnds` is `'keep'`. See [The end of a tour](#the-end-of-a-tour).
- **A start that is given up** puts back whatever `whenTourEnds` says, since nobody has seen the tour.
- **A preview** has a log of its own, and always puts back when it closes.
- **The next tour or preview** waits in `runStepActions()` until everything being put back is done, so it doesn't take the last tour's values for the user's own.

How a variable is put back depends on what it held. `getProperties()` always gives the stored definition, not what the user has set since, so `readVariable()` reads two other things: `getRawContent()`, which gives a formula as written, and for anything else the layout, which gives its text and number. The layout of a formula would make the engine calculate it, within the action's 5 seconds. The text and the number are copied at once: the Sense client keeps one layout object for a variable, and updates it the next time anyone asks for the layout.

| The variable held | Put back with                   |
| ----------------- | ------------------------------- |
| A formula         | `setStringValue(raw content)`   |
| A number          | `setDualValue(text, number)`    |
| Any other text    | `setStringValue(layout's text)` |

**When something goes wrong.** An action that fails is logged and skipped, and so is one with an unknown type or a missing field. `context.warn()` logs a problem that doesn't keep the action from being carried out, such as some values the field doesn't have. An action with no answer after `ACTION_TIMEOUT_MS` (5 seconds) is given up, with the rest of that step's actions, and the step is shown, with what the actions before it changed. Closing the tour, or leaving the sheet, stops the actions not yet run: whether the step is still wanted is checked before each engine call that changes something.

**Starting.** While the first step's actions run, nothing is on screen, so `somethingElseOpen()` can't see the tour through driver.js. `startClaim` stands for it meanwhile, so no other tour starts on top. Only the start that made the claim releases it, whether it succeeds, fails or times out. `closeTourForSheet()` cancels it when its sheet is left, `endAutoStartVisit()` when the sheet goes into edit mode, `openPreview()` when a step preview opens, and a claim whose sheet is no longer open blocks nothing. Each of them calls `giveUpStart()`, which also puts back what the start has changed. A first step that is only [published](#tour-state-variables) makes a claim too.

**The app.** The actions use `extensionState.app`, taken once when the tour starts. If it is missing, or isn't the app the tour belongs to, the tour runs without its actions and logs one warning.

To add an action type, add its function to `runners`, its fields to `ACTION_FIELDS`, its label to `ACTION_TYPE_OPTIONS` and its text to `describeAction()` in `tour/step-actions.js`, and its hint to `ACTION_HINTS` in `ui/tour-editor.js`. A field that no other type has also needs an input in `buildActionFields()` there. The import keeps any field that holds text. One that is to be cleaned or converted goes into `cleanActionField()` in `tour/tour-io.js`. Right before the action changes something, it must call `context.note()` with a `key` that says what it changes, a `name` for the log, and a `putBack()` function, with no `await` between that and the change. If the engine then refuses the change, the action calls the function that `note()` returned, which takes the note back. An action that changes selections does all of this through `changeSelections()`. The undo log knows nothing about variables or selections, so an action that changes something else needs only its own key and function.

**Sense's Back button.** Each set of a variable, each change of selections and each bookmark applied adds a step to the engine's Back history, also one that changes nothing, such as setting the value a variable already has. One that the engine refuses adds none. A put-back adds one for each variable, and for the selections one, plus one for each field and each lock. Each **Back** undoes one of them, so after a tour, the first clicks go through what the tour did. The engine keeps 100 steps. The layout and `evaluate()` show the value in use. `getRawContent()` doesn't follow **Back**: it keeps giving the last text set.

### Selections and bookmarks in step actions

The engine behaviour in this section was measured through the engine API on Qlik engines 12.2759 (Qlik Sense May 2026) and 12.2941 (November 2026), which gave the same answers. What the code relies on was checked again on Qlik Cloud, engine 12.3056, in January 2027, with the same result: selecting, locks, "always one selected value" fields, bookmarks, texts that Qlik can read as something else, and soft patches on a session object. There a call took about 40 ms. A step with one action made 21 calls, some of them at the same time: the longest chain of calls that wait for each other was about 15.

**Why the selected values are noted, and not a bookmark.** Four ways of putting selections back were compared, each with 22 states before the tour and 7 things a tour can do to them, 154 cases in all:

| Way                                                | Cases with the right values | Drawback                                                                                       |
| -------------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------- |
| A temporary bookmark                               | —                           | Client-managed Sense doesn't have them                                                         |
| An ordinary bookmark, created, applied and removed | 143                         | It evaluates a search by expression again, which can give other values. It is saved in the app |
| The engine's Back, until the count is as before    | 154                         | It also undoes variables, the published state and what the user did. The count stops at 100    |
| The selected values, noted and selected again      | 154                         | The selections bar shows the values instead of the search that selected them                   |

The last one is used. It leaves nothing in the app, and makes only calls that selecting makes too.

**All selections are one change.** Selecting in one field can change what is selected in another, so every field in every alternate state is noted and put back, under the key `selections`. What the user selects after the tour's first change of them is therefore lost at the end.

**Noting.** `changeSelections()` calls `readSelections()` right before each change:

1. `abortModal(true)` confirms a selection that is open in a chart. Until then every call that selects fails with error 6003.
2. It reads the selections bar of all states, from one session object and so from one moment, and for each field in it the selected values by element number, with the calls that will select and lock them. A selected value that another selection excludes counts as selected. A calculated field appears in the bar as a formula, and one from a calendar can do so too. `getField()` doesn't know that name, so the field is selected through a list object, which is kept until the session ends.
3. It reads the bar again. If that differs, also in the values that it shows, or a field gave another number of values than the bar says, the user selected something meanwhile, and all of it is read again, up to `READ_ROUNDS` times in all. The bar names up to six values of a field, and only counts more than that. So one thing isn't noticed: one value instead of another in a field with more than six selected, after that field was read.

The note and the change are then made with no `await` in between. If the selections can't be read, the action is skipped, since nothing could be put back. So it is if more than `MAX_NOTED_VALUES` (100,000) values are selected in a field: reading takes about 0.15 s for each 10,000, and the action has 5 seconds.

**Putting back.** `putSelectionsBack()` makes all its calls in one tick, and reads nothing first:

1. `abortModal(false)` drops a selection that is open in a chart. It was made after the tour's change.
2. `clearAll(true)` clears all fields, locked ones too, and then the fields with "always one selected value" are selected. They come first because selecting a value that another selection excludes clears that selection, so it could undo what has just been put back. With several of them, this is done once for each: two that exclude each other's values keep `clearAll()` from doing anything, and it doesn't say so.
3. The other fields are selected, and those that were locked are locked again.

One tick is enough because the engine makes changes of selections in the order they come, also of several fields and states: measured in the Sense client on 2026-05 and 2026-11, in 700 put-backs. So a put-back also wins over a change that hasn't been answered, leaving the sheet doesn't have to wait for it, and nothing a later tour does gets in between.

**Whether it worked** is read afterwards, and only then. The engine answers `false` when it refuses a call, and that is logged. With two or more fields with "always one selected value", the selections bar is compared as well, because of the `clearAll()` that does nothing. Then a `false` counts for nothing by itself. It is also the answer for a field that is still locked, where the comparison tells, and for two such fields that excluded each other before the tour too, although they have their values. So the values of each refused field are read. What is read counts for nothing once a later put-back has been sent. Two cases can't be put back this way, and are logged: two such fields whose present values refuse both old ones, and one such field together with a locked one, if their old values exclude each other. Only a bookmark gets them there.

**Session objects.** What is selected, and which values a field has, can only be read through session objects. In the Sense client one takes about 0.04 s to make on 2026-05 and 0.1 s on 2026-11, much longer than it takes to ask it something, and an action asks two to four things, and one more for each field with a selection. With an object for each question, an action took 0.6 to 1.1 s longer. So `askSessionObject()` keeps two for each app, and gives them another definition each time:

- **With soft patches**, as in `applyPatches(patches, true)`, and `clearSoftPatches()` afterwards. `setProperties()` would light up **Undo** in edit mode. If the engine refuses the patches, each question gets an object of its own, as long as the session lasts.
- **One question at a time, and not before the engine has answered that the object is empty.** Unlike changes of selections, these calls aren't always made in the order they come. Measured on both engines: of a definition and a read sent together, the read often gave an empty layout, or the one from before. Of an emptying and a definition sent together, the object was sometimes emptied last. So each call waits for the answer to the one before it. Nothing waits for the emptying but the next question for that object.
- **After a failure, the object is removed**, and the next try gets another one. A layout without the part that belongs to the definition, such as `qSelectionObject`, is a failure too: the engine answers a patch that it can't read as if it had been done. It must never count as "nothing is selected" or as an empty list.
- **After `TURN_MS` (1 second) without an answer**, the object no longer counts as one of the two, so a call that is never answered can't stop all others. An object that isn't emptied by then is removed.
- **No layout is kept or returned.** The Sense client has one layout for each object, and changes it when the object is used again. So whoever asks takes out what it needs while it has its turn.

**Error 15.** When something is selected or set, the engine drops other calls it is working on, with error 15. In the measurements it often dropped calls that read, such as `getField()`, `getBookmark()`, a list's layout and `evaluateEx()`, and on 12.2941 also `createSessionObject()`, but never one that changes something: selecting, clearing, locking, applying a bookmark or `abortModal()`. So what is read before a change of selections goes through `withRetries()`, and the change itself is made once.

**What the engine answers** decides what has to be checked first:

| Call                                                                                  | Answer                                                                                                        | What the action does                                                        |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Select a value that isn't there, or with a search that finds nothing or can't be read | `true`, and the field is cleared                                                                              | Looks for the values first, and is skipped if there are none                |
| Select or clear in a locked field                                                     | `false`                                                                                                       | Takes the note back, and is skipped                                         |
| Clear a field with "always one selected value", or select several values in it        | `false`                                                                                                       | The same                                                                    |
| Select the value such a field already has                                             | `false`, unless the value is sent twice                                                                       | Compares with the noted values first, and counts as done                    |
| Select one value that is the field's only selected one still possible                 | `true`, and the field is cleared, unless the value is sent twice                                              | `selectInstead()` sends it twice                                            |
| `clearAll()` with locked or "always one selected value" fields                        | No error, and they keep their selections. Two that exclude each other's values keep it from clearing anything | Logs which ones. With two or more of the second kind, it reads what is left |
| Apply a bookmark over a locked field                                                  | `true`, and the field's selections are replaced                                                               | Logs which ones. Putting back locks them again                              |
| Apply a bookmark without exactly one value for an "always one selected value" field   | `true`, the field keeps its value, and selections that can't be seen with it are left out                     | Nothing                                                                     |

Taking the note back matters: without it, the end of a tour whose only selection was refused would undo what the user has selected since.

**Finding the field.** A name can be typed with or without brackets. `getField()` in `tour/step-actions.js` asks for the name without them first, and then as it is written, since a field's own name can have brackets too.

**Finding values.** `findValues()` looks for each value by its text, and then by its number if it has one: a plain number such as `2000`, or the result of a formula. It asks a hypercube with a set expression, whatever is selected. Even in quotes, a set modifier reads a text in parentheses, such as `(blank)`, as a group of searches, and one that starts with `=` as an expression. `inSet()` therefore lets any character stand for the first one, and for a `^`, which a search doesn't take as itself. The texts of what it finds are compared afterwards. That finds neither a date by its number nor a text with `$(` in it, so what is still missing is compared with each of the field's values. `findsAnything()` counts what a search finds in the same way, excluded values included: they are selected if the search finds no others. A set modifier knows no quotes, while selecting does: `"New York"` is the same search without them, and `'x*y'` the value with that very text. So `readSearch()` takes them off first. A text in single quotes is then looked up and selected as in _Select values_, since selecting with `'(a|b)'` would select `a` and `b`. When selecting, a bracket at the start is a quote too, and a space at either end doesn't count, so a search with one of those is put in double quotes. In a set modifier the engine also expands `$(` as a variable, which selecting only does in a formula. Any character is counted instead, and the search in a list object then has to find something too. That one can't be used alone: it also finds single words of a text. In a search by expression, the engine uses the current selections, also those in the field itself.

**Bookmarks.** The bookmark's layout lists the variables it holds. Those that `applyBookmark()` would change are noted with the same keys as in `setVariable()`, so a variable that an earlier step set goes back to what it had before that step. The engine leaves a variable alone that holds a formula at the time, or held one when the bookmark was saved. In the layout such an item has `qIsNumeric`, but neither text nor number. That keeps the five formulas of the [tour state variables](#tour-state-variables), but not the state variable itself. `tourState.holdsState()` recognises that one, and `publishAgain()` sets it in the same tick as the bookmark is applied. Chart layout in a bookmark (`qPatches`, `qGroupStates`, `qCyclicGroupStates`) stays after Back, after clearing and after another bookmark, so the tour doesn't try to put it back.

**What was tested.** 300 random combinations of selections and tours, with locks, "always one selected value", two alternate states, calendar, calculated and hidden fields, searches and bookmarks: after the put-back every value of every field was as before. In random tours run with the extension's own code, nothing was wrong either, except in the two cases above. With a pair of "always one selected value" fields in every tour, and bookmarks as a third of the actions, 23 of 488 put-backs left a difference on 12.2759 and 8 of 83 on 12.2941, and each of them was logged.

**What isn't handled.** The values are noted by element number, so if the app is reloaded while a tour is open, the numbers can stand for other values.

### Tour state variables

With `tourState.publish` on, an Onboard.qs object publishes the running tour in session variables. `tour/tour-state.js` does that. The [README](../README.md#tour-state-variables) lists the variables and how an app developer uses them.

**One variable is set, and five read it.** `<prefix>State` holds the step index, the step count, the tour's ID and its name as one text, with the control character 31 between them. The five variables that expressions use are formulas on it, such as `=Num#(SubField(vOnboardState, Chr(31), 1))`, and are never set. So a step costs one step of the **Back** button rather than five, and no chart sees the new name with the old index.

**When they are created.** `followTourState()` creates them, idle, when the object loads, in both modes. They last until the session ends. Creating a session variable empties the user's Back and Forward history, so they are never removed and made again. In edit mode the setting must have been left alone for `SETTLE_MS` (2 seconds) first, or each stage of a prefix being typed could give the app six more. If the setting is turned off or gets another prefix while the names are being checked, or the object is deleted or its sheet is left, nothing is created, unless another object, a tour or a preview still publishes there.

- **Names.** `checkExpression()` says which of the six names the app doesn't know. If it knows any, each is looked up: one of ours has the ID `onboard-qs-<name>`, and is used again. A name that is taken although no variable was found is looked up once more, because another tab can have created ours in between. Anything else, and nothing is created and nothing published. The engine itself refuses to create a session variable with another variable's name, but not one with a field's name, which would then hide the field.
- **One publisher per app object and prefix.** Objects with the same prefix share it. It isn't kept by app ID, so a new connection to the same app starts afresh.
- **After a page refresh** the session, and so the state, can still be there. The first object that loads sets it to idle, if it isn't and no tour has published since. It waits for `extensionState.tabContainerMapReady`, because a set makes the engine drop the layout calls it is working on. For the same reason `buildTabContainerMap()` tries each of its calls once more, and if an object can't be read after that, keeps what it found earlier about the tab containers in it.

**When it is set.** `prepareStep()` publishes the step first, before its actions and before the tour is read again, so both see the new state. The engine handles calls in the order they come, so the actions don't wait for the set. What comes after them does: `answered()` waits for the engine's answer, for up to `ANSWER_TIMEOUT_MS` (5 seconds). Until then the Sense client gives the layout of an object from a copy of its own, and that is the old one, for the step's text, the target and the tab container alike. A set that fails is logged, and the step is shown. `prepareStepPreview()` does the same for the editor's preview. A tour name that is a formula is evaluated for that as it is in the editor, saved or not.

- **The values can't loop.** Index and count are the step's place in `tour.steps`, not what the show conditions leave, and a new layout never publishes anything.
- **The target may have to appear first.** Its show condition can depend on the state just published. So `prepareStep()` waits up to 2 seconds for a target that isn't on the page, and `ensureTabVisible()` for a tab container to [redraw its tabs](#tab-switching-flow). After either wait, a tour with `reevaluateEachStep` on is read once more. `waitForRedraw` works without actions too.
- **At the end** the state goes to idle after everything has been put back, also for a tour that keeps its changes.
- **Only the one that published last can do that.** `openTourState()` gives each tour and preview an owner of its own, so the late end of an old one never clears what a newer one has published.
- **If the variables aren't there yet,** the tour waits for them once, for up to `READY_TIMEOUT_MS` (5 seconds). The engine finishes a chart it is calculating before it creates them. After that the tour goes on, and what it shows by then is published when they come.
- **If the engine drops a call,** it is made again: at once, and then after 50, 100 and 200 ms (`RETRY_PAUSES_MS` in `tour/engine-calls.js`). A selection, or a variable being set, often makes the engine drop a session variable it is creating. Before each new try the variable is looked up, as another tab can have created it meanwhile. An answer that another try won't change, such as no access, isn't asked for again.
- **If they still can't be created,** the tour runs as if the setting were off, and the next tour, preview or load of an object tries again. A warning is logged the first time only. Only a name that the app uses itself is final until the page is loaded again.

To find out whether the state is idle, read the state variable's layout. `getProperties()` and `getRawContent()` don't follow **Back**. For that reason too it is only ever set with `setStringValue()`: `setProperties()` does nothing when the definition is the one it already has.

## Auto-start tours

Tours with `autoStart: true` are triggered automatically when the sheet loads in analysis mode.

```mermaid
flowchart TD
    A[renderWidget called] --> B[handleAutoStart&#40;tours&#41;]
    B --> C{tour.autoStart?}
    C -- No --> D[Skip]
    C -- Yes --> V{Auto-started already<br/>on this sheet visit?}
    V -- Yes --> W[Skip — once per visit]
    V -- No --> E{Show only once on?<br/>showOnce !== false}
    E -- No --> G[Start tour after 500ms delay]
    E -- Yes --> F{hasSeenTour?}
    F -- Yes --> H[Skip — already seen]
    F -- No --> G
```

The 500ms delay ensures Qlik objects have finished rendering before the tour overlay appears.

`renderWidget()` runs again every time the object gets a new layout. If any of the object's
properties is an expression, that happens on every selection, every **Clear all** and every step
back or forward. So `tour-helpers.js` records the tours auto-started during the current visit to
the sheet, and `handleAutoStart()` skips them. The record belongs to the sheet, not to the object,
because Qlik can destroy and re-create an object while the user stays on the sheet, for example
when a tab container switches tabs. A visit ends when the user switches to edit mode, or when an
object unmounts and the URL shows another sheet. A tour that its show condition hides when the
sheet opens auto-starts the first time it becomes visible.

A re-render or unmount cancels the auto-starts that haven't fired yet, so a burst of layout changes
gives one start, 500ms after the last of them.

`runTour()` doesn't start a tour while another one is running, or while a [step preview](#tours-and-step-previews) is open. driver.js runs one tour at a time,
and a second `drive()` would replace the running tour rather than add to it. `runTour()` checks on
entry, and again just before `drive()` with no `await` in between, because waiting for the
tab-container metadata can take a while on a large sheet. The second check also drops a tour whose
sheet the user has left during that wait.

A tour that is already running when its sheet goes away is closed. The tour overlay blocks most
clicks, but a step can leave a button or link that goes to another sheet clickable. When an object
unmounts and the URL shows another sheet, `closeTourForSheet()` closes the tour started on the old
sheet, and that counts as closing it for **Show only once**. Otherwise the old tour would stay on screen, pointing at objects that
are gone, and keep the new sheet's auto-start tour from starting.

So only one auto-start tour runs per visit. When two are due at once, the first to fire runs (on
one object, the first in its tour list) and the other is skipped for that visit. With **Show only
once** on, the other one auto-starts on a later visit, once the first is marked as seen. With it
off, the first one wins every time, so give a sheet only one auto-start tour with **Show only
once** off.

## "Show once" gating (tour-storage.js)

Tour completion is tracked in `localStorage` under keys with the format:

```text
onboard-qs:{appId}:{sheetId}:{tourId}:v{tourVersion}
```

A tour whose `seenScope` is `'app'` (**Remember "seen" for**: _The whole app_) is tracked for the
whole app instead, with `app` in place of the sheet ID:

```text
onboard-qs:{appId}:app:{tourId}:v{tourVersion}
```

`seenScopeId(tour, sheetId)` in `seen-scope.js` gives `'app'` or the sheet ID, and the callers
pass it as `sheetId`: `handleAutoStart()` when it checks, and `runTour()` when it
marks a tour as seen. A tour without `seenScope`, or with any other value, is tracked per sheet.
Sheet IDs are GUIDs, so `app` can't clash with one.

| Function                                         | Purpose                        |
| ------------------------------------------------ | ------------------------------ |
| `hasSeenTour(appId, sheetId, tourId, version)`   | Check if a key exists          |
| `markTourSeen(appId, sheetId, tourId, version)`  | Write key with timestamp JSON  |
| `resetTourSeen(appId, sheetId, tourId, version)` | Remove a single key            |
| `clearAllTourData()`                             | Remove all `onboard-qs:*` keys |

The version dimension allows re-showing a tour when the developer bumps `tourVersion`.

## Step element resolution

driver.js supports both static elements and lazy-evaluated functions. The extension uses **lazy evaluation** — each step's `element` is a function:

```javascript
element: () => document.querySelector(cssSelector);
```

This is critical because:

1. Qlik objects may not be in the DOM when the tour starts (e.g., objects below the fold that render lazily).
2. The DOM can change between step transitions in Qlik Sense.
3. Objects inside tab containers only exist in the DOM when their tab is active (see [Tab container support](#tab-container-support) below).

## Tab container support

Qlik Sense's **tab container** (`sn-tabbed-container`) presents a challenge: inactive tab panels are **lazy-rendered** — their child objects have no DOM elements until the tab is activated. This means `document.querySelector('.qv-object-{id}')` returns `null` for objects on inactive tabs.

Onboard.qs handles this transparently via the `util/tab-switcher.js` module.

### Tab container metadata

At startup (analysis mode), `buildTabContainerMap(app, adapter)` scans the current sheet's objects via the Engine API. For each `sn-tabbed-container` it finds, it reads `qChildList.qItems[]` and builds a lookup map:

```text
extensionState.tabContainerMap = {
    [childObjectId]: {
        containerId: 'parent-tab-container-id',
        tabCId:      'child-ref-id',    // from qData.childRefId
        tabLabel:    'Tab display name'
    }
}
```

This map is stored in `extensionState` (shared mutable state) and consulted by the tour runner before each step.

### Tab switching flow

```mermaid
flowchart TD
    A[Tour step targets objectId] --> B{objectId in tabContainerMap?}
    B -- No --> C[Regular step — no tab switching needed]
    B -- Yes --> R{Did the step change something?}
    R -- No --> D{DOM element exists?}
    R -- Yes --> T[Wait until the container has redrawn its tabs, up to 2s]
    T --> D
    D -- Yes --> E[Tab already active — proceed]
    D -- No --> F[Look up tabCId from metadata]
    F --> G["querySelector('[data-testid=container-tab-{tabCId}]')"]
    G -- On the page --> H[Click tab button]
    G -- Missing, and the step changed something --> W[Poll DOM for the button, for the rest of the 2s]
    W -- Appeared --> H
    W -- Timeout --> L
    G -- Missing otherwise --> L
    H --> I[Poll DOM every 50ms up to 2s]
    I --> J{Element appeared?}
    J -- Yes --> K[Proceed with step]
    J -- No --> L[Timeout — step may show centered]
```

**Waiting for the tabs.** A tab can have a show condition, and a step can change its result: by the [state it publishes](#tour-state-variables), by its [actions](#step-actions), or because Previous put something back. Sense then redraws the tab bar about 100 ms later. If the open tab is gone, none is open for about 50 ms, and then the first one is. A click made before that is lost, and can leave the container in a state where its tabs don't react to clicks. So when something changed just now, `ensureTabVisible()` first reads the container's layout, which has the results of the conditions in `objects[].condition`. The caller has waited for the engine's answer to the change by then, because the Sense client gives the old results until it has that. The click waits until the tab buttons match them and one tab is open, plus 100 ms. If they match by the time the layout is there, the click comes at once, or after the 100 ms if any of them changed in the meantime. If the layout can't be read, or the container shows an open tab's chart but no buttons, it waits 200 ms instead. Without either, all tabs can have been hidden before the change, so it waits for the buttons to come, up to 2 seconds.

**While the sheet is edited,** Sense also shows the tabs that their condition hides, with an eye icon, so the buttons say nothing about the conditions. Step previews run then, and so do tours started from the toolbar button. A click is still lost until Sense has changed the icons, so `ensureTabVisible()` reads the layout as above and then always waits 200 ms. `src/index.js` puts the sheet's mode in `extensionState.isEditMode` each time it renders. A step preview doesn't go by that, because the editor is only there while editing, also for an object too small to render.

### Key functions

| Function                                                      | Type  | Description                                                                                                                                                                                            |
| ------------------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `buildTabContainerMap(app, adapter)`                          | async | Scans sheet for tab containers, populates `extensionState.tabContainerMap`                                                                                                                             |
| `getTabInfo(objectId)`                                        | sync  | Looks up tab metadata for a child object (returns `null` if not in a tab container)                                                                                                                    |
| `waitForElement(selector, timeout?, interval?)`               | async | Polls the DOM until a matching element appears or timeout expires                                                                                                                                      |
| `ensureTabVisible(objectId, platformType, codePath, options)` | async | Checks if tab switch is needed, clicks the tab button, waits for the DOM element to appear. With `changedApp`, first waits for the container to redraw its tabs, and for a button that isn't there yet |
| `ensureTabVisibleSync(objectId, platformType, codePath)`      | sync  | Synchronous variant used inside driver.js `element()` callbacks (best-effort, no wait)                                                                                                                 |

### Integration with tour runner

Tab switching is integrated at three points in `tour-runner.js`:

1. **First step** — Before creating the driver.js instance with `driver()` and calling `drive()`, `runTour()` calls `await ensureTabVisible()` for the first step, after its [actions](#step-actions). This is critical because driver.js's `element()` function is synchronous and cannot wait for async tab rendering.

2. **Step navigation** — `onNextClick` and `onPrevClick` both call the async `move()`. It finds the step to move to, runs its actions, calls `await ensureTabVisible()` for it, then calls `moveTo(index)` once the element is in the DOM.

3. **Element resolution fallback** — Each step's `element()` function calls `ensureTabVisibleSync()` as a best-effort synchronous fallback. This handles edge cases like keyboard navigation where the async callbacks may not fire.

### Property panel integration

In the property panel's **Target object** dropdown (populated by `getObjectList()` in `ext/tours-section.js`), objects inside tab containers are labeled with a suffix:

```text
My Chart (barchart) — Tab: Revenue
Pivot Table (pivot-table) — Tab: Details
```

This helps tour authors identify which tab an object belongs to when configuring steps.

The tour editor's object dropdown has no such suffix. It lists the objects from `adapter.getSheetObjects()` as title and type only (see [Object picker](#object-picker) below).

## Tour editor (edit mode)

The tour editor is a full-screen modal overlay (`ui/tour-editor.js`) that opens when the user clicks "Edit Tours" in the extension placeholder, or "Open tour editor" at the top of the property panel's Tours section. "Edit in tour editor", under a step's **Step Actions** in the property panel, opens it at that step.

```mermaid
flowchart TD
    subgraph "Tour Editor Modal"
        H[Header: Export / Import / Save / Cancel]
        TL[Tour List Panel<br/>Add, rename, delete tours]
        SL[Step List Panel<br/>Add, reorder, delete steps]
        SF[Step Form Panel<br/>Title, description, target object,<br/>selector type, popover settings,<br/>step actions]
        PV[Live Preview<br/>highlightStep&#40;&#41;]
    end

    TL --> SL
    SL --> SF
    SF --> PV
    PV --> |driver.js highlight| DOM[Qlik Sheet DOM]
```

### Editor workflow

1. **Open** — Deep-clones `layout.tours` to avoid mutating live properties.
2. **Edit** — User adds/removes tours and steps, configures each step's target object, title, description, popover position.
3. **Preview** — "Preview This Step" hides the editor and calls `highlightStep()`, which creates a temporary driver.js highlight on the actual Qlik object. Auto-dismisses after 5 seconds, or at the user's first click or Escape; the click from code that opens the object's tab doesn't count. The editor comes back whenever the highlight is closed, also when driver.js closes it by itself or fails to show the step. A highlight still waiting for its tab to open is then never shown. A step with actions runs them first, and the 5 seconds start once it is shown. Dismissing the preview meanwhile stops the actions not yet run. When the preview closes, what the actions changed is put back, and a note under the button says so.
4. **Save** — Writes the modified tours back via `model.getProperties()` → mutate → `model.setProperties()`.
5. **Cancel** — Closes the editor without saving. Cancel and Escape both ask for confirmation first if there are unsaved changes: tours that differ from when the editor opened, or an imported theme not yet saved. Confirming discards the changes.

### Keyboard and focus

Qlik Sense listens for keys on the document. In edit mode **Delete** removes the selected object from the sheet, and after **Edit Tours** that is the Onboard.qs object itself, with all its tours. So no key may get past the editor ([#415](https://github.com/ptarmiganlabs/onboard.qs/issues/415)).

`holdKeys(root, { onEscape })` in `ui/keyboard-guard.js` sees to that, and returns a function that lets go of the keys. The editor uses it, and so do its import, export and unsaved-changes dialogs, the step preview, a step being dragged, the Markdown editor dialog and the About dialog. They stack: the last one has the keys.

It listens on the `window` in the capture phase for `keydown`, `keypress`, `keyup`, `cut`, `copy` and `paste`, so it gets them before the page does:

- **The focus is outside the dialog on top**, as it is on `body` when a control that had it is gone: the event stops there, and the focus moves to the dialog. The browser doesn't act on the key either, so Enter clicks nothing behind the editor.
- **The focus is inside it:** the event goes on to the field, and stops at the dialog's root on its way up. Typing, the browser's own copy, paste and undo, and the Markdown shortcuts work as anywhere. A listener on the document in the capture phase would still get these.
- **Esc** goes no further in either case, and calls `onEscape` of the dialog on top, once however long the key is held.
- **Tab** goes round inside the dialog.
- **The browser's own shortcuts** (with Ctrl, Cmd or Alt, and the F keys) stay the browser's.
- **Undo and redo** don't change a field outside the dialog on top. `beforeinput` stops them, also when they're chosen in the browser's menu. The browser has one undo list for the whole page, so Cmd+Z in a dialog would otherwise take back what was typed in the editor behind it.
- **A tour on top of the editor** keeps its keys.

When the last dialog closes, the listeners go. A key that is still down then is kept from Sense until it is released, or a held Enter on **Cancel** would open the editor again.

The focus is on the editor itself when it opens, not on a control, so a key meant for something else does nothing. `render()` draws the panels again, and gives the focus to the same control as before, or to the moved step's button. If that is disabled now, or after a delete, the editor itself gets it. When a dialog or the editor closes, the focus goes back to where it was. A new dialog needs a call to `holdKeys()` before it takes the focus. Take it off the page before letting go of the keys. A dialog that goes without doing so, as the export dialog does when the editor around it closes after a slow save, loses the keys at the next event. Sense is never left without them.

### Object picker

The step form includes a dropdown of all objects on the current sheet. The list is populated by calling `adapter.getSheetObjects(app)`, which uses the Engine API to enumerate objects and enrich their titles.

## Tour import & export

The tour editor includes **Export** and **Import** buttons (in the editor header) powered by `tour/tour-io.js`. This allows tour configurations to be shared across apps, backed up, or migrated between environments.

### Export

Clicking the **Export** button opens a dialog where the user can choose which tours to include and whether to bundle theme/widget settings.

`exportToursAndTheme(layout, options)` serializes the selected tours to a JSON file:

| Field        | Content                                               |
| ------------ | ----------------------------------------------------- |
| `version`    | Schema version (currently `1`)                        |
| `exportedAt` | ISO 8601 timestamp                                    |
| `tours`      | Selected tours (or all, if none are deselected)       |
| `theme`      | Theme configuration (when "Include theme" is checked) |
| `widget`     | Widget settings (when "Include theme" is checked)     |

The export dialog provides:

- **Per-tour checkboxes** — select individual tours to export
- **Select all** toggle — quickly check/uncheck every tour
- **Include theme & widget settings** toggle — optionally omit theme data

The file is downloaded as `onboard-qs-tours.json` via a temporary `<a>` element.

### Import

`importFromFile()` opens a file picker, reads the selected JSON file, and validates it with `validateImportData()`:

- Must be a JSON object with a `tours` array
- Each tour must have a `tourName` (string) and `tourId` (string)
- Each tour must have a `steps` array

An import file can hold anything, so `sanitizeImportData()` then cleans its texts. In a step's `actions` it drops what isn't an object. Of the fields that belong to an action's type, it removes those that hold something they can't, turns numbers and expression objects in `value` into text, and removes HTML from a bookmark's name. An action of an unknown type is kept as it is, for a later version, and skipped by the tour. Variable names, field names, values and searches keep every character: they have to match what the app has, and are never shown as HTML. A bookmark's ID is kept too, although it belongs to the app the tour came from. If the app doesn't have it, the tour skips the action. The tour's `whenTourEnds` is kept as it is too, and any value other than `'keep'` puts the changes back.

After validation, the tour editor shows an **import dialog** where the user selects a merge mode and optionally toggles **Import theme settings**.

### Merge modes

`mergeTours(existingTours, importedTours, mode)` combines tours according to the selected strategy:

```mermaid
flowchart TD
    A[Import validated] --> B{Merge mode?}
    B -- Replace Matching --> C[Match by tourName]
    C --> C1[Replace matched tours<br/>keeping existing tourId]
    C --> C2[Append unmatched imports<br/>with new tourId]
    B -- Replace All --> D[Delete all existing tours]
    D --> D1[Import all with new tourIds]
    B -- Add to Existing --> E[Append all imports<br/>with new tourIds]
```

### Tour step dialog sizes

Each tour step can choose a predefined dialog size, or stay dynamic so driver.js decides the best fit:

| Size             | CSS class                   | Dimensions                                                    |
| ---------------- | --------------------------- | ------------------------------------------------------------- |
| Dynamic          | `onboard-qs-dialog-dynamic` | Fit content                                                   |
| Small            | `onboard-qs-dialog-small`   | 320 × 220 px                                                  |
| Medium (default) | `onboard-qs-dialog-medium`  | 480 × 320 px                                                  |
| Large            | `onboard-qs-dialog-large`   | 640 × 420 px                                                  |
| Extra Large      | `onboard-qs-dialog-x-large` | 800 × 520 px                                                  |
| Custom           | `onboard-qs-dialog-custom`  | User-specified via `customDialogWidth` / `customDialogHeight` |

Custom dimensions are applied via `onPopoverRender` as inline styles on the popover wrapper. Existing attached
steps remain dynamic by default for backwards compatibility, while standalone dialogs still default to medium.

## Markdown support in descriptions

Step descriptions support a subset of Markdown, converted to HTML by `util/markdown.js`:

| Syntax              | Rendered as     |
| ------------------- | --------------- |
| `**bold**`          | **bold**        |
| `*italic*`          | _italic_        |
| `[text](url)`       | hyperlink       |
| `![alt](url)`       | image           |
| `` `code` ``        | inline code     |
| `### Heading`       | h3–h6           |
| `> quote`           | blockquote      |
| `---`               | horizontal rule |
| `- item` / `* item` | unordered list  |
| `1. item`           | ordered list    |
| blank line          | paragraph break |
| single newline      | `<br>`          |

Raw HTML passes through as well. A line that starts with a block-level tag such as `<div>` or `<table>`, or that holds nothing but one tag after a blank line, starts an HTML block, as in CommonMark. The block runs to the next blank line, and the converter adds no paragraphs and no line breaks inside it. Inline Markdown (bold, italics, links, code) still works in the text between the tags, but block Markdown (lists, headings, quotes, rules) inside an HTML element needs a blank line before and after it, or it shows as plain text. This has been the rule since 1.10.1; earlier versions converted lists inside HTML but also broke tables and SVG ([#317](https://github.com/ptarmiganlabs/onboard.qs/issues/317)).

The converter is intentionally minimal, with no dependency besides DOMPurify, to keep the bundle small. Its HTML output is sanitised through [DOMPurify](https://github.com/cure53/DOMPurify) before reaching the DOM, preventing cross-site scripting (XSS) attacks.

### Embedded videos

Step descriptions also support embedded videos via raw HTML. The DOMPurify configuration whitelists `<video>`, `<iframe>`, and `<source>` tags along with their common attributes (`controls`, `autoplay`, `muted`, `loop`, `poster`, `allowfullscreen`, `allow`, etc.).

Use the **Large** or **X-Large** dialog size preset for steps containing video — CSS ensures `max-width: 100%` so videos scale responsively within the popover.

```html
<!-- Self-hosted video -->
<video width="400" controls>
    <source src="/content/Default/demo.mp4" type="video/mp4" />
</video>

<!-- YouTube embed -->
<iframe
    width="400"
    height="225"
    src="https://www.youtube.com/embed/VIDEO_ID"
    allowfullscreen
></iframe>
```

> **Note:** `<iframe>` embeds are subject to the browser Content Security Policy (CSP). The tenant or proxy CSP configuration may block external iframe sources.

### Markdown editing features

All Markdown-editable textareas (in the tour editor and the standalone Markdown editor dialog) include:

- **Tabbed Write / Preview** — switch between editing and a live HTML preview
- **Formatting toolbar** — buttons for Bold, Italic, Code, Link, Heading (H3/H4), Bullet list, Numbered list, Blockquote, and Horizontal rule
- **Keyboard shortcuts** — GitHub-style shortcuts (Ctrl on Windows/Linux, Cmd on macOS):

| Shortcut             | With selection        | Without selection           |
| -------------------- | --------------------- | --------------------------- |
| Ctrl/Cmd + B         | `**selected**`        | `**bold**` (placeholder)    |
| Ctrl/Cmd + I         | `*selected*`          | `*italic*` (placeholder)    |
| Ctrl/Cmd + E         | `` `selected` ``      | `` `code` `` (placeholder)  |
| Ctrl/Cmd + K         | `[selected](url)`     | `[text](url)` (placeholder) |
| Ctrl/Cmd + Shift + 7 | Toggle ordered list   | Toggle ordered list         |
| Ctrl/Cmd + Shift + 8 | Toggle unordered list | Toggle unordered list       |
| Ctrl/Cmd + Shift + . | Toggle blockquote     | Toggle blockquote           |

Line-level shortcuts (lists, blockquotes) support toggle behavior — pressing again removes the prefix. They also handle multi-line selections correctly.

The property panel also includes an **"Edit in Markdown editor"** button next to the Popover Description field, which opens a larger modal editor with the same features.

## driver.js configuration

The extension configures driver.js with the following settings. Some are configurable per tour (via the property panel or tour editor), while others are hardcoded.

### Configurable per tour

| Setting                | Default                      | Configured in                | Notes                                                                                                                                        |
| ---------------------- | ---------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `showProgress`         | `true`                       | Property panel + Tour editor | "1 of 5" progress text                                                                                                                       |
| `allowKeyboardControl` | `true`                       | Property panel + Tour editor | Arrow-key / Escape navigation                                                                                                                |
| `reevaluateEachStep`   | `false`                      | Property panel + Tour editor | Not a driver.js setting: read the tour again during the run, see [Updating expressions at each step](#updating-expressions-at-each-step)     |
| `whenTourEnds`         | `'restore'`                  | Property panel + Tour editor | Not a driver.js setting: `'keep'` leaves the changes made by [step actions](#step-actions) when the tour ends. Shown when a step has actions |
| `overlayColor`         | `rgba(0,0,0,0.6)`            | Property panel + Tour editor | Semi-transparent backdrop                                                                                                                    |
| `overlayOpacity`       | `60` (%)                     | Property panel + Tour editor | Opacity percentage (0–100)                                                                                                                   |
| `stagePadding`         | `8`                          | Property panel + Tour editor | Padding around highlighted element (px)                                                                                                      |
| `stageRadius`          | `5`                          | Property panel + Tour editor | Border radius of the highlight cutout (px)                                                                                                   |
| `nextBtnText`          | `'Next'`                     | Property panel + Tour editor | Label for the Next button (expression-enabled)                                                                                               |
| `prevBtnText`          | `'Previous'`                 | Property panel + Tour editor | Label for the Previous button (expression-enabled). Not shown when the tour has only one step to show                                        |
| `doneBtnText`          | `'Done'`                     | Property panel + Tour editor | Label for the final step's button (expression-enabled)                                                                                       |
| `progressText`         | `'{{current}} of {{total}}'` | Property panel + Tour editor | Progress counter template; driver.js fills in the first `{{current}}` and the first `{{total}}` (expression-enabled)                         |

### Fixed (not user-configurable)

| Setting        | Value                                                 | Notes                                                                  |
| -------------- | ----------------------------------------------------- | ---------------------------------------------------------------------- |
| `animate`      | `true`                                                | Smooth transitions between steps                                       |
| `smoothScroll` | `true`                                                | Scrolls to off-screen elements                                         |
| `allowClose`   | `true`                                                | User can always dismiss the tour                                       |
| `popoverClass` | `'onboard-qs-popover onboard-qs-popover--<objectId>'` | Custom CSS class for Qlik Sense styling, plus the object's theme class |
| `showButtons`  | `['next', 'previous', 'close']`                       | All navigation buttons shown                                           |

### CSS theming

All visual styling is driven by **CSS custom properties** (variables) generated by the theme resolver (`theme/resolve.js`). When the extension renders:

1. `resolveTheme(layout)` merges the selected preset's defaults with any per-property overrides from the layout.
2. The resulting CSS variable map is applied to the widget container via `applyThemeToElement()`.
3. For driver.js popovers (attached to `document.body`), `injectPopoverTheme()` writes each object's variables to a `<style>` element of its own, scoped to `.onboard-qs-popover.onboard-qs-popover--<objectId>` (the class comes from `popoverThemeClass()`). The object's tours put that class on their dialogs, so each tour uses its own object's theme even with several Onboard.qs objects on one sheet. A dialog without the class gets only `style.css`'s fallback values.

Four built-in presets are available: **Default**, **The Lean Green Machine**, **Corporate Blue**, and **Corporate Gold**. Each preset defines a complete set of colors, font sizes, border radii, and font family. Individual overrides (via color pickers and text inputs in the property panel) take precedence over the preset.

Cloud-specific z-index overrides ensure the overlay renders above the Cloud MUI toolbar:

```css
.driver-active .driver-overlay {
    z-index: 99999 !important;
}
.driver-active .driver-popover {
    z-index: 100000 !important;
}
```
