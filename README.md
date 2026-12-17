# Visual search task

A browser-based visual search experiment (spot-the-difference) built with jsPsych.

Participants compare a reference image with a current image and click the differences. The
site is static (plain HTML, JavaScript and CSS, no build step), runs on GitHub Pages and saves
data through [DataPipe](https://pipe.jspsych.org) to a private Zenodo project.

```
index.html              start page: device check, link parameters, starts the task
config.js               all settings (session profile, timings, seeds, DataPipe ID)
js/                     task code (stimuli, assistant marks, task screen, questionnaires, timeline, texts)
css/                    styles
analysis/               Python scripts: simulated data, tables and statistics (see analysis/README.md)
tests/                  unit tests (node) and test helpers
```

## Run locally

From the repository folder:

```bash
python -m http.server
```

Then open <http://localhost:8000/?debug=1>.

The `?debug=1` link shows a red "DEBUG MODE" banner and a short notice. Click
**Enter debug mode** to start; this extra click makes it hard to enter debug mode by accident. In
debug mode:

- pairs last 10 seconds, and an overlay shows where the differences are;
- every screen has a **Skip** button;
- nothing is uploaded (the data can still be downloaded at the end);
- every data row carries `debug = 1`, and the analysis excludes these rows unless
  `--include-debug` is given.

Link parameters can be combined, for example
<http://localhost:8000/?debug=1&cell=3&pid=T01>. Without `?debug=1` the local site runs exactly
as participants see it.

## Session length

The default profile takes **about 15 minutes**. Profiles are set in `config.js`; change the one
line `ACTIVE_PROFILE`:

| `ACTIVE_PROFILE` | Pairs per block | Seconds per pair | Practice pair (s) | Break (s) | Expected length |
|---|---|---|---|---|---|
| `short15` (default) | 4 | 40 | 30 | 20 | about 15 minutes |
| `pilot30` | 6 | 60 | 60 | 60 | roughly half an hour |
| `full40` | 12 | 60 | 60 | 60 | about 40 minutes |

The information letter takes the duration from the active profile. The analysis works out the
number of pairs per block from the data.

## Participant link

Everyone gets the same link:

<https://artemshash410.github.io/visual-search-study/>

- **Order (assisted or unassisted first).** When the link has no `cell`, the task asks DataPipe
  for the next cell. DataPipe hands out cells 1, 2, 3, 4, 1, 2, ... in turn, so the four cells
  (block order x which image set gets the assistant marks) stay balanced. If DataPipe does not
  answer within 5 seconds, a cell is drawn at random instead. The data say which happened:
  `cell_source` is `datapipe` or `random`.
- **Participant code.** A random 8-character code (for example `k7r4mzq2`) is made for each
  session. It is shown on the debrief page for withdrawal requests and names the data file.
- **Participant number.** The analysis numbers complete sessions 1, 2, 3, ... in the order they
  were submitted (`submission_number` in `participant.csv`, from the time on the `session_end`
  row). Debug and incomplete sessions get no number.

### One-time DataPipe setup

1. Open the experiment at [pipe.jspsych.org](https://pipe.jspsych.org) (ID `wwBdRhMDfwFW`).
2. Turn on **condition assignment** and set **How many conditions?** to **4**.
3. Do one test run with the plain link and check that the first rows of the file say
   `cell_source = datapipe`. If they say `random`, condition assignment is off or set wrongly.

Every visit with the plain link takes the next cell, also a visit where the person then declines
consent, so the balance holds over starts rather than over completed sessions. For your own test
runs use `?debug=1` or a fixed `?cell=N`; these do not take a cell from DataPipe. To always draw
at random instead, set `ASSIGN_CELL_VIA_DATAPIPE: false` in `config.js`.

`?cell=N` (1-4) and `?pid=CODE` still work, for example to test one order.

## Analysis

1. Install the Python packages and run the analysis:

   ```bash
   python -m pip install -r analysis/requirements.txt   # pandas>=1.5, numpy>=1.23, scipy>=1.9 (+ optional statsmodels)
   python analysis/analyze.py data/raw/ --out data/processed/
   ```

This writes `participant.csv`, `block.csv`, `clicklog.csv` and `results.md` to
`data/processed/`.

Column meanings, exclusion rules and options: [analysis/README.md](analysis/README.md).