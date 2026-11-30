"""Sample posteriordb posteriors with CmdStan and write their draws for the gallery.

Each posterior is sampled with fixed settings (4 chains, 1000 warmup + 4000 draws, seed
1). Warmup draws are kept: every chain is stored as one continuous run, warmup first, so
listening plays the approach to convergence. Only a selection of quantities is stored
(see select_quantities); together with every chain they make a few MB per posterior.

Output, under gallery-data/ at the repository root (served at /gallery-data/ by the dev
server):
  index.json                 one entry per posterior: status and summary statistics
  posteriors/<name>/meta.json  settings, model code, stored quantities and their stats,
                               default channels
  posteriors/<name>/draws.f32  float32 little-endian draws, [quantity][chain][draw]

Each posterior is written as soon as it finishes, and index.json is rewritten after each,
so the gallery can be browsed (and listened to) while a batch is running.

Usage (from the repository root):
  pipeline/.venv/bin/python pipeline/sample.py --list pipeline/pilot.txt
  pipeline/.venv/bin/python pipeline/sample.py eight_schools-eight_schools_centered
  pipeline/.venv/bin/python pipeline/sample.py --all --workers 4 --timeout 1800
Posteriors already in the index are skipped unless --force is given.
"""

import argparse
import json
import math
import os
import shutil
import sys
import time
import traceback
import zipfile
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
PDB = ROOT / 'pipeline' / 'posteriordb' / 'posterior_database'
BUILD = ROOT / 'pipeline' / 'build'   # compiled models and CmdStan output (not kept)
OUT = ROOT / 'gallery-data'

CHAINS = 4
WARMUP = 1000
SAMPLING = 4000
SEED = 1

MAX_SCALARS = 40          # scalar parameters stored (all of them, up to this many)
MAX_ELEMENTS = 30         # elements of vector/array parameters stored, the most "interesting"
MAX_PER_VARIABLE = 3      # ...at least this many allowed per variable (more when there are few variables)
NUM_CHANNELS = 6
DIAGNOSTICS = ['accept_stat__', 'stepsize__', 'treedepth__', 'n_leapfrog__', 'divergent__', 'energy__']


def posterior_names():
    return sorted(p.stem for p in (PDB / 'posteriors').glob('*.json'))


def finite(x):
    return x if x is not None and math.isfinite(x) else None


def select_quantities(stats, kinds, n_draws):
    """Which quantities to store, and the default channels.

    Candidates are the elements of the model's parameters and transformed parameters.
    Scalars are all kept (usually the interesting hyperparameters). Elements of vectors
    and arrays are ranked by how badly they mix (high R-hat, low bulk ESS) and the worst
    are kept, a few per variable so that one long vector does not fill the selection.
    Default channels: lp__, then the worst-mixing stored quantities, at most two per
    variable, filled up with scalars.
    """
    def badness(n):
        s = stats.get(n, {})
        rhat, ess = s.get('rhat'), s.get('ess_bulk')
        r = (rhat - 1) * 100 if rhat is not None else 0
        e = n_draws / ess if ess else 0
        return r + e

    scalars, elements = [], {}
    for name, kind in kinds.items():
        if '[' in name:
            elements.setdefault(name.split('[')[0], []).append(name)
        else:
            scalars.append(name)
    scalars = scalars[:MAX_SCALARS]
    ranked = sorted((n for ns in elements.values() for n in ns), key=badness, reverse=True)
    cap = max(MAX_PER_VARIABLE, math.ceil(MAX_ELEMENTS / max(1, len(elements))))
    chosen, per = [], {}
    for n in ranked:
        v = n.split('[')[0]
        if per.get(v, 0) < cap:
            chosen.append(n)
            per[v] = per.get(v, 0) + 1
        if len(chosen) == MAX_ELEMENTS:
            break
    stored = ['lp__'] + scalars + chosen

    channels, per = ['lp__'], {}
    for n in sorted(scalars + chosen, key=badness, reverse=True):
        v = n.split('[')[0]
        if per.get(v, 0) < 2:
            channels.append(n)
            per[v] = per.get(v, 0) + 1
        if len(channels) == NUM_CHANNELS:
            break
    return stored, channels


def run_one(name, timeout):
    """Compile and sample one posterior; write its files. Returns its index entry."""
    import cmdstanpy
    import logging
    # Divergences and rejected proposals are recorded in the index; CmdStan's per-run
    # warnings about them would only flood the console.
    cmdstanpy.utils.get_logger().setLevel(logging.ERROR)

    info = json.loads((PDB / 'posteriors' / f'{name}.json').read_text())
    model_name, data_name = info['model_name'], info['data_name']
    entry = {
        'name': name, 'model': model_name, 'data': data_name,
        'keywords': info.get('keywords') or [], 'urls': info.get('urls') or '',
        'dimensions': info.get('dimensions') or {},
    }
    t_start = time.time()
    try:
        work = BUILD / name
        if work.exists():
            shutil.rmtree(work)
        work.mkdir(parents=True)
        code = (PDB / 'models' / 'stan' / f'{model_name}.stan').read_text()
        stan_file = work / f'{model_name}.stan'
        stan_file.write_text(code)
        with zipfile.ZipFile(PDB / 'data' / 'data' / f'{data_name}.json.zip') as z:
            data_json = z.read(z.namelist()[0])
        data_file = work / 'data.json'
        data_file.write_bytes(data_json)

        t0 = time.time()
        model = cmdstanpy.CmdStanModel(stan_file=str(stan_file))
        entry['compile_seconds'] = round(time.time() - t0, 1)
        src = model.src_info()
        kinds_vars = {**{v: 'parameter' for v in src.get('parameters', {})},
                      **{v: 'transformed' for v in src.get('transformed parameters', {})}}

        t0 = time.time()
        fit = model.sample(
            data=str(data_file), chains=CHAINS, parallel_chains=CHAINS, seed=SEED,
            iter_warmup=WARMUP, iter_sampling=SAMPLING, save_warmup=True,
            output_dir=str(work / 'out'), show_progress=False, timeout=timeout,
        )
        entry['sample_seconds'] = round(time.time() - t0, 1)

        columns = list(fit.column_names)
        draws = fit.draws(inc_warmup=True)          # (draws, chains, columns)
        per_chain = draws.shape[0]

        # Post-warmup summary statistics (CmdStan's stansummary).
        summ = fit.summary()
        stats = {}
        for n in summ.index:
            row = summ.loc[n]
            stats[n] = {
                'mean': finite(float(row.get('Mean', float('nan')))),
                'sd': finite(float(row.get('StdDev', float('nan')))),
                'rhat': finite(float(row.get('R_hat', float('nan')))),
                'ess_bulk': finite(float(row.get('ESS_bulk', float('nan')))),
                'ess_tail': finite(float(row.get('ESS_tail', float('nan')))),
            }

        # Element names (CmdStan style, e.g. beta[93]) of parameters and transformed parameters.
        kinds = {c: kinds_vars[c.split('[')[0]] for c in columns if c.split('[')[0] in kinds_vars}
        stored, channels = select_quantities(stats, kinds, CHAINS * SAMPLING)
        stored += [d for d in DIAGNOSTICS if d in columns]

        idx = [columns.index(n) for n in stored]
        arr = np.ascontiguousarray(draws[:, :, idx].transpose(2, 1, 0), dtype='<f4')  # [q][chain][draw]

        post = draws[WARMUP:, :, :]
        div = post[:, :, columns.index('divergent__')].sum(axis=0).astype(int).tolist() if 'divergent__' in columns else None
        td = post[:, :, columns.index('treedepth__')] if 'treedepth__' in columns else None
        param_stats = [stats[n] for n in kinds if n in stats]
        rhats = [s['rhat'] for s in param_stats if s['rhat'] is not None]
        esss = [s['ess_bulk'] for s in param_stats if s['ess_bulk'] is not None]
        entry.update({
            'status': 'ok',
            'chains': CHAINS, 'warmup': WARMUP, 'sampling': SAMPLING, 'draws_per_chain': per_chain,
            'num_parameters': len(kinds),
            'stored': len(stored),
            'max_rhat': max(rhats) if rhats else None,
            'min_ess_bulk': min(esss) if esss else None,
            'divergences': int(sum(div)) if div is not None else None,
            'mean_treedepth': round(float(td.mean()), 2) if td is not None else None,
            'max_treedepth_hits': int((td >= 10).sum()) if td is not None else None,
        })

        dest = OUT / 'posteriors' / name
        tmp = OUT / 'posteriors' / f'.{name}.tmp'
        if tmp.exists():
            shutil.rmtree(tmp)
        tmp.mkdir(parents=True)
        arr.tofile(tmp / 'draws.f32')
        meta = {
            **entry,
            'chains': CHAINS, 'warmup': WARMUP, 'sampling': SAMPLING, 'seed': SEED,
            'draws_per_chain': per_chain,
            'quantities': stored,
            'quantity_stats': {n: stats.get(n) for n in stored},
            'channels': channels,
            'divergences_per_chain': div,
            'code': code,
            'stan_version': '.'.join(str(v) for v in cmdstanpy.cmdstan_version() or ()),
        }
        (tmp / 'meta.json').write_text(json.dumps(meta, indent=1))
        if dest.exists():
            shutil.rmtree(dest)
        tmp.rename(dest)
    except Exception as e:  # noqa: BLE001 - record any failure in the index
        msg = str(e)
        entry.update({'status': 'timeout' if 'timeout' in msg.lower() else 'error',
                      'error': msg[-2000:], 'trace': traceback.format_exc()[-2000:]})
    entry['total_seconds'] = round(time.time() - t_start, 1)
    shutil.rmtree(BUILD / name / 'out', ignore_errors=True)
    return entry


def load_index():
    f = OUT / 'index.json'
    return json.loads(f.read_text()) if f.exists() else {'posteriors': []}


def save_index(index):
    OUT.mkdir(parents=True, exist_ok=True)
    index['posteriors'].sort(key=lambda e: e['name'])
    index['updated'] = time.strftime('%Y-%m-%dT%H:%M:%S')
    tmp = OUT / '.index.json.tmp'
    tmp.write_text(json.dumps(index, indent=1))
    tmp.replace(OUT / 'index.json')


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('names', nargs='*', help='posterior names')
    ap.add_argument('--list', help='file with one posterior name per line')
    ap.add_argument('--all', action='store_true', help='every posterior in posteriordb')
    ap.add_argument('--workers', type=int, default=4, help='posteriors sampled at once (each runs 4 chains)')
    ap.add_argument('--timeout', type=int, default=1800, help='seconds allowed for sampling one posterior')
    ap.add_argument('--force', action='store_true', help='resample posteriors already in the index')
    args = ap.parse_args()

    names = list(args.names)
    if args.list:
        names += [l.strip() for l in Path(args.list).read_text().splitlines() if l.strip() and not l.startswith('#')]
    if args.all:
        names += posterior_names()
    known = set(posterior_names())
    unknown = [n for n in names if n not in known]
    if unknown:
        sys.exit(f'unknown posteriors: {unknown}')
    names = list(dict.fromkeys(names))

    index = load_index()
    done = {e['name'] for e in index['posteriors']}
    todo = [n for n in names if args.force or n not in done]
    # Known slow posteriors go last, so the quick ones reach the gallery first.
    slow = Path(__file__).with_name('slow.txt')
    slow = {l.strip() for l in slow.read_text().splitlines() if l.strip() and not l.startswith('#')} if slow.exists() else set()
    todo.sort(key=lambda n: n in slow)
    print(f'{len(todo)} to sample ({len(names) - len(todo)} already done)', flush=True)
    with ProcessPoolExecutor(max_workers=args.workers) as pool:
        futures = {pool.submit(run_one, n, args.timeout): n for n in todo}
        for f in as_completed(futures):
            e = f.result()
            index['posteriors'] = [x for x in index['posteriors'] if x['name'] != e['name']] + [e]
            save_index(index)
            extra = (f"R̂max {e['max_rhat']:.3f}, ESSmin {e['min_ess_bulk']:.0f}, div {e['divergences']}, "
                     f"{e['sample_seconds']} s" if e['status'] == 'ok' and e.get('max_rhat') else e.get('error', '')[:200])
            print(f"{e['status']:7} {e['name']}: {extra}", flush=True)


if __name__ == '__main__':
    main()
