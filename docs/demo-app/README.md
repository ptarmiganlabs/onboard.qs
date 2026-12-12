# Onboard.qs demo apps

Four Qlik Sense apps that show what Onboard.qs can do:

| File                              | Language | What it shows                                      |
| --------------------------------- | -------- | -------------------------------------------------- |
| `Onboard.qs demo (EN).qvf`        | English  | One sheet and one style of tour at a time          |
| `Onboard.qs demo (SE).qvf`        | Swedish  | The same app in Swedish                            |
| `Onboard.qs demo Coffee (EN).qvf` | English  | Tours that tell a story with the app's own figures |
| `Onboard.qs demo Coffee (SE).qvf` | Swedish  | The coffee app in Swedish                          |

Each app comes in English and Swedish. The two versions of an app have the same sheets, objects and
tours; only the language differs.

The coffee app is the one in the README's video. Ptarmigan Coffee is a made-up roastery that buys
green coffee from ten origins and serves it in ten Nordic cafés. Its three sheets have a map, KPIs and
charts, and its tours read like infographics: their titles and texts are Qlik expressions, worked out
from the data model as the tour runs. One of them works its figures out again at each step, so it
follows what you click on the map.

The Swedish coffee app shows what a translation involves when the texts are expressions. Its field
names and values are Swedish too (`Ursprung`, `Kafé`, _Sålda koppar_), so the expressions name
different fields. Its `Num()` formats use a decimal comma and a space between thousands, such as
`'# ##0,0'` and `'0 %'`, because the load script sets those separators.

All four include their data, which the load script generates, so there are no data connections to
set up and nothing to reload.

To use them:

1. Install Onboard.qs 1.9.0 or later, as described in the README's
   [Getting Started](../../README.md#getting-started).
2. Import one or more of the files in the QMC (**Apps** › **Import**).
3. Open the app from the hub and go to sheet 1. The welcome tour starts by itself.

The [demo app tutorial](../DEMO-APP-TUTORIAL.md) walks through how every tour in
`Onboard.qs demo (EN)` and `Onboard.qs demo (SE)` is built.
