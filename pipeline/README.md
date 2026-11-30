# posteriordb gallery pipeline

Samples the posteriors of [posteriordb](https://github.com/stan-dev/posteriordb) with
CmdStan and writes their draws for the gallery page (`gallery.html`).

Every posterior is sampled the same way: 4 chains, 1000 warmup + 4000 draws, seed 1.
Warmup is kept: each chain is stored as one continuous run, warmup first, so listening
plays the approach to convergence. Only a selection of quantities is stored (lp__, all
scalar parameters, the worst-mixing elements of vector parameters, and the sampler
diagnostics); see `select_quantities` in `sample.py`.

## Setup (once)

From the repository root:

```bash
python3 -m venv pipeline/.venv
pipeline/.venv/bin/pip install cmdstanpy numpy
pipeline/.venv/bin/python -c "import cmdstanpy; cmdstanpy.install_cmdstan(cores=8)"
git clone --depth 1 --filter=blob:none --sparse https://github.com/stan-dev/posteriordb.git pipeline/posteriordb
git -C pipeline/posteriordb sparse-checkout set posterior_database/posteriors posterior_database/models/stan \
  posterior_database/models/info posterior_database/data/data posterior_database/data/info
```

`pipeline/.venv/`, `pipeline/posteriordb/`, `pipeline/build/` and the output,
`gallery-data/`, are not in git.

## Sampling

```bash
pipeline/.venv/bin/python pipeline/sample.py --list pipeline/pilot.txt     # a varied first set
pipeline/.venv/bin/python pipeline/sample.py eight_schools-eight_schools_centered
pipeline/.venv/bin/python pipeline/sample.py --all --workers 4 --timeout 1800
```

Posteriors already in `gallery-data/index.json` are skipped unless `--force` is given.
Those listed in `pipeline/slow.txt` are sampled after the others.
Each posterior is written as soon as it finishes; failures and timeouts are recorded in
the index with their error.

## Publishing

The deployed gallery reads its data from the media bucket, not from this repository:

```bash
npx wrangler login                    # once, with the personal Cloudflare account
node pipeline/upload.mjs v2           # a new version after each new sampling run
```

then set `VITE_GALLERY_DATA_URL` in `.github/workflows/deploy.yml` to the printed address
(without `index.json`) and push. Uploaded versions are never changed, so they are cached
for a year.

## Listening

`npm run dev`, then open http://127.0.0.1:3000/gallery.html. The dev server serves
`gallery-data/`, and the gallery re-reads the index every 10 s, so posteriors appear as a
batch finishes them.
