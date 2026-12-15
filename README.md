# Visual search task

A browser-based visual search experiment (spot-the-difference) built with jsPsych.

Participants compare a reference image with a current image and click the differences. The
site is static (plain HTML, JavaScript and CSS, no build step), runs on GitHub Pages and saves
data through [DataPipe](https://pipe.jspsych.org) to a private OSF project.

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

## Deploy on GitHub Pages

1. Merge the work into the `main` branch and push it to GitHub.
2. On GitHub open **Settings -> Pages**. Under "Build and deployment" choose
   **Deploy from a branch**, branch **`main`**, folder **`/ (root)`**, then **Save**.
3. After a minute or two the site is live at `https://<user>.github.io/<repo>/`, here
   <https://artemshash410.github.io/visual-search-study/>.

Every push to `main` updates the site. Do not change anything in `main` while people are taking
part.

## Data saving (DataPipe and OSF)

1. Create a project on [OSF](https://osf.io) and keep it **private**.
2. Sign in at [pipe.jspsych.org](https://pipe.jspsych.org) and connect your OSF account (DataPipe
   asks for an OSF personal access token).
3. In DataPipe create a new experiment linked to the OSF project. DataPipe shows an experiment ID.
4. Paste that ID into `config.js`:

   ```js
   DATAPIPE_EXPERIMENT_ID: 'your-experiment-id',
   ```

   (it is `'REPLACE_ME'` until then; with `REPLACE_ME` nothing is uploaded and participants are
   offered the download instead).
5. In DataPipe **enable data collection** for the experiment.
6. Commit and push, then do one complete test run *without* `?debug=1` and check that a file
   appears in the OSF project. The task counts an upload as saved only when DataPipe answers
   with its success message (or "Data received", when DataPipe queues the upload itself); any
   other answer leads to the download page. If the test run ends on the download page, check
   the experiment ID and that data collection is enabled.

Each session is saved once, at the end, as `<participant_id>_<UTC time>.csv`. If the upload
does not work, the participant sees **Download my data** and **Copy my data** buttons with a
request to send the file to the researcher.

The saved data contain no names, e-mail addresses or IP addresses. The site uses no cookies,
analytics, trackers or external fonts.

## Participant links

Send each person one link. `cell` sets the block order and image set (cells 1-4 are balanced);
`pid` is the participant code (one or two letters and two or three digits, never a name).

| Cell | Link |
|---|---|
| 1 | <https://artemshash410.github.io/visual-search-study/?cell=1&pid=F01> |
| 2 | <https://artemshash410.github.io/visual-search-study/?cell=2&pid=F02> |
| 3 | <https://artemshash410.github.io/visual-search-study/?cell=3&pid=F03> |
| 4 | <https://artemshash410.github.io/visual-search-study/?cell=4&pid=F04> |

For a fork or another repository name use `https://<user>.github.io/<repo>/?cell=N&pid=F0N`.
Without `cell` a cell is drawn at random (recorded as `cell_source = random`); without `pid` a
random 8-character code is generated from consonants and the digits 2-9 (at least two of each,
for example `k7r4mzq2`), so it can never spell a name. A `pid` in the link must be either one or
two letters plus two or three digits (`F01`) or such an 8-character code. Links with an invalid
`cell`, `pid` or `debug` value show an error page.

## Analysis

1. In the OSF project, open the data component that DataPipe created, download its files (OSF
   offers a zip of the whole folder) and put all CSV files, plus any file a participant sent by
   e-mail, in `data/raw/`. The `data/` folder is in
   `.gitignore`; never commit data.
2. Install the Python packages and run the analysis:

   ```bash
   python -m pip install -r analysis/requirements.txt   # pandas>=1.5, numpy>=1.23, scipy>=1.9 (+ optional statsmodels)
   python analysis/analyze.py data/raw/ --out data/processed/
   ```

This writes `participant.csv`, `block.csv`, `clicklog.csv` and `results.md` to
`data/processed/`. To try the pipeline before collecting data:

```bash
python analysis/simulate.py --n 8 --seed 1 --out data/simulated
python analysis/analyze.py data/simulated --out data/processed-sim
```

Column meanings, exclusion rules and options: [analysis/README.md](analysis/README.md).

## Tests

Unit tests use node's built-in test runner (Node 22 or newer, nothing to install). They check
the image pairs, the assistant mark schedule, the settings, the participant text and the
repository (wording, no tracking, no unexpected network use):

```bash
npm test
```

Analysis checks (Python 3 with pandas, numpy and scipy): simulated files are analysed and every
table is rebuilt independently and compared with the output.

```bash
python3 -m unittest discover -s tests -p "test_analysis.py" -v
```

### Browser tests

The browser tests drive the task in Chromium with [Playwright](https://playwright.dev). Playwright
is not a dependency of the task itself; install it once (it is not added to `package.json`):

```bash
npm install --no-save playwright
npx playwright install chromium
```

Then, from the repository root:

```bash
node tests/e2e/run.js            # task screen, all four cells, saving paths, analysis of the browser files (~3 min)
node tests/e2e/run.js --long     # also plays one session in real time to check its length (~14 min more)
node tests/e2e/run.js plugin     # only the task screen tests (or: site)
```

The tests start their own local server (`python3 -m http.server`), so Python 3 must be on the
path (set `VSS_PYTHON` to use another command). Uploads to DataPipe are always intercepted and
answered by the test; nothing is sent to pipe.jspsych.org. jsPsych is loaded from the CDNs; set
`VSS_VENDOR_DIR` to a `node_modules` folder that contains `jspsych`, `@jspsych/*` and
`@jspsych-contrib/plugin-pipe` to work offline. Raw files, screenshots and the session length
report are written to `data/test-output/` (gitignored).
