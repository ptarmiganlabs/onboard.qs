# Recipe: a "What's new" dialog that shows once per release

This recipe shows an app's release notes in a dialog that:

- opens by itself the first time a user opens the app after a release;
- stays away once the user has closed it, whichever sheet they go to;
- comes back by itself, once, when a reload brings in the next release.

The notes come from the load script, so they can live wherever they already are: Jira, Confluence,
GitHub releases, a file or a database. The idea came from
[discussion #372](https://github.com/ptarmiganlabs/onboard.qs/discussions/372).

## 1. Load the release notes

Load the notes as a table of their own, sharing no field with the rest of the data model, so
selections elsewhere never filter it. One row per release:

| Field         | Holds                                     |
| ------------- | ----------------------------------------- |
| `ReleaseSeq`  | 1, 2, 3 …: one number higher each release |
| `Version`     | The version shown to users, such as `2.2` |
| `ReleaseDate` | The release date                          |
| `Notes`       | Markdown, such as one `- bullet` per line |

An inline table is enough to try it out:

```text
Changelog:
LOAD
    ReleaseSeq,
    Version,
    Date(Date#(ReleaseDate, 'YYYY-MM-DD')) as ReleaseDate,
    Replace(NotesRaw, ' / ', Chr(10))      as Notes;
LOAD * INLINE [
ReleaseSeq|Version|ReleaseDate|NotesRaw
1|2.0|2026-10-01|- New sheet: Organisation / - Sales trend now shows twelve months
2|2.1|2026-11-15|- Margin % added to the product table / - Faster loading of the customer sheet
] (delimiter is '|');
```

## 2. Make the tour

Add an Onboard.qs object, and give it one tour with one step whose target is **Standalone Dialog
(no target)**.

**Settings for the tour**, in the property panel:

| Setting                      | Value                     |
| ---------------------------- | ------------------------- |
| Show condition               | `=Count({1} Version) > 0` |
| Auto-start                   | On                        |
| Show only once per user      | On                        |
| Remember "seen" for          | The whole app             |
| Version (increment to reset) | `=Max({1} ReleaseSeq)`    |
| Done button text             | `Got it`                  |

Set **Version (increment to reset)** in the property panel, with its formula button (fx). The tour
editor has no field for it.

**Step title:**

```text
='What''s new in version ' & FirstSortedValue({1} Version, -ReleaseSeq)
```

**Step description**, which shows the two latest releases:

```text
=Concat({1<ReleaseSeq={">=$(=Max({1} ReleaseSeq)-1)"}>}
    '### ' & Version & ' · ' & Date(ReleaseDate, 'D MMM YYYY') & Chr(10) & Notes,
    Chr(10) & Chr(10), -ReleaseSeq)
```

`{1}` keeps the user's selections from emptying the dialog. Change `-1` to `-2` to show three
releases.

## 3. Put it on every sheet

Drag the Onboard.qs object to **Master items**, and put the master visualization on every sheet
users can land on. The copies share one tour, with one tour ID, so **The whole app** treats them
as the same tour: a user who closes the dialog on one sheet doesn't see it on the others.

Edit the tour through the master item (master item, **Edit**, then **Edit Tours**). On a copy on
a sheet, **Edit Tours** shows the tour read-only and says so
([#375](https://github.com/ptarmiganlabs/onboard.qs/issues/375)).

Use the master item rather than copies of the object. An object pasted with **Copy** and **Paste**
gets tour IDs of its own, as does a tour created again from scratch on another sheet, so each is a
different tour with its own "seen" flag
([#389](https://github.com/ptarmiganlabs/onboard.qs/issues/389)).

## Why it comes back for each release

Onboard.qs remembers "seen" per tour version. The tour version is `=Max({1} ReleaseSeq)`, so when
a reload adds a release, the version goes up by one. Every user's "seen" flag belongs to the old
version, so the dialog opens again, once.

## Limits

- "Seen" is kept in the browser's `localStorage`. A user on another browser or computer, or who
  clears the site's data, sees the latest notes again.
- The tour doesn't know when a user last visited, so it can't show "everything since your last
  visit". Showing the latest one or two releases, as above, covers most users.
- Changing **Remember "seen" for** can show the dialog again to users who have seen it. Switching
  to _The whole app_ shows it once more; switching back to _This sheet_ shows it once on each sheet.
