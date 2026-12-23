#!/usr/bin/env python3
"""
Parse supplier FAI / CPK Excel reports into a uniform structure for review.

Two report families are supported (auto-detected from the header row):
  * "FAI Data Sheet"          -> few samples per dimension (usually 3), no Cpk column
  * "Enhanced Cpk Data Sheet" -> 32+ samples per dimension, has a Cpk column

Columns are located by header text, never by fixed position, because suppliers
ship slightly different templates (sample range AI:BN vs AI:ED, CAV 1-8 vs a
single "Cav 1" sheet, ...).  Every visible sheet that contains a "FAI#" header is
treated as one cavity.

Status logic (alarm %, Cpk threshold) is intentionally NOT applied here: the
frontend applies the thresholds so they can be tweaked instantly.  This module
supplies the raw facts: spec limits, samples, per-sample tolerance utilisation
(`ratios`), out-of-tolerance count and a recomputed Cpk.
"""

import math
import os
import re
import statistics

import openpyxl

META_LABELS = {
    'part_number': re.compile(r'^part number'),
    'part_description': re.compile(r'^part description'),
    'revision': re.compile(r'^revision'),
    'supplier': re.compile(r'^supplier'),
    'inspector': re.compile(r'^inspector'),
    'date': re.compile(r'^(manufacturing )?date'),
    'tool': re.compile(r'^tool #'),
}

SUB_ROW_RE = re.compile(r'[._]')  # Match . or _ suffix (catches .1, .P2, _1, _P2, etc.)


def _norm(v):
    return re.sub(r'\s+', ' ', str(v if v is not None else '')).strip().lower()


def _num(v):
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v) if math.isfinite(v) else None
    if isinstance(v, str):
        s = v.strip()
        if not s:
            return None
        try:
            f = float(s)
            return f if math.isfinite(f) else None
        except ValueError:
            return None
    return None


def _text(v):
    if v is None:
        return ''
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    if hasattr(v, 'strftime'):
        return v.strftime('%Y-%m-%d')
    return str(v).strip()


def _find_header_row(rows):
    for r, row in enumerate(rows[:40]):
        for c, v in enumerate(row[:8]):
            if _norm(v) in ('fai#', 'item'):
                return r
    return None


def _map_columns(rows, hr):
    head = rows[hr]
    above = rows[hr - 1] if hr > 0 else []
    cols = {}

    def setc(key, c):
        cols.setdefault(key, c)

    # Detect format: check if PAGE contains "FAI" (PMP) vs ITEM contains "FAI" (JABIL)
    page_col = None
    item_col = None
    for c in range(len(head)):
        h = _norm(head[c])
        if h == 'page':
            page_col = c
        elif h in ('fai#', 'item'):
            item_col = c

    # Detect if PMP format (PAGE contains FAI data)
    is_pmp_format = False
    if page_col is not None and len(rows) > hr + 1:
        page_sample = _norm(rows[hr + 1][page_col]) if page_col < len(rows[hr + 1]) else ''
        is_pmp_format = 'fai' in page_sample

    for c in range(max(len(head), len(above))):
        h = _norm(head[c]) if c < len(head) else ''
        a = _norm(above[c]) if c < len(above) else ''

        # PMP format: PAGE = FAI#, ITEM = index
        if is_pmp_format and h == 'page':
            setc('fai', c)
        # JABIL format: ITEM = FAI#, PAGE = page number
        elif not is_pmp_format and h in ('fai#', 'item'):
            setc('fai', c)
        # Both formats use PAGE for page info in some cases
        elif not is_pmp_format and h == 'page':
            setc('page', c)
        elif h in ('spc', 'spc #', 'spc no'):
            setc('spc', c)
        elif h == 'location':
            setc('loc', c)
        elif h == 'description':
            setc('desc', c)
        elif h == 'dimension type':
            setc('type', c)
        elif h == 'nominal':
            setc('nominal', c)
        elif h.startswith('+tol') or h == 'tol+':
            setc('tol_plus', c)
        elif h.startswith('-tol') or h == 'tol-':
            setc('tol_minus', c)
        elif h == 'target cpk':
            setc('target', c)
        elif h == 'cpk':
            setc('cpk_file', c)
        elif h == 'cp':
            setc('cp_file', c)
        elif h == 'yield':
            setc('yield_file', c)
        elif h == 'notes':
            setc('notes', c)
        elif h == 'supplier comment':
            setc('comment', c)
        if h == 'usl' or a == 'usl':
            setc('usl', c)
        if h == 'lsl' or a == 'lsl':
            setc('lsl', c)

    # first run of numeric headers (1, 2, 3 ...) = measured samples.
    # Stop if the sequence resets (e.g. 3→1) to avoid including calculated
    # columns (deviation, % tolerance) that repeat the same 1,2,3 numbering.
    group = None
    prev_num = None
    for c, v in enumerate(head):
        is_idx = isinstance(v, (int, float)) and not isinstance(v, bool) or (
            isinstance(v, str) and v.strip().isdigit())
        if is_idx:
            num = float(v) if not isinstance(v, str) else float(v.strip())
            if group is None:
                group = [c, c]
                prev_num = num
            elif num <= prev_num:
                break  # sequence reset (e.g. 3→1): new section, stop here
            else:
                group[1] = c
                prev_num = num
        elif group is not None:
            break
    cols['samples'] = tuple(group) if group else None
    return cols


def _parse_meta(rows, hr):
    meta = {}
    for r in range(min(hr, 8)):
        row = rows[r]
        for c, v in enumerate(row):
            t = _norm(v)
            if not t or not (t.endswith(':') or 'tool #' in t):
                continue
            for key, rx in META_LABELS.items():
                if key in meta or not rx.match(t):
                    continue
                for k in range(c + 1, len(row)):
                    if row[k] is not None and row[k] != '':
                        meta[key] = _text(row[k])
                        break
    return meta


def _categorize_sub_rows(items):
    """Post-process items to properly distinguish sub-row types:
    - Type 1 (GD&T sub-measurements): Parent has type=GD&T, followed by suffixed subs (.1, .P2, etc)
    - Type 2 (Independent dimensions): Each entry has real Nominal value, not dependent on parent

    Returns updated items list with 'sub_type' field: None (not a sub), 'gdt' (GD&T sub), 'independent'.

    Handles 3-level hierarchy: FAI2.1 (parent) → FAI2.1_1 (child)"""
    if not items:
        return items

    def extract_parent(fai_str):
        """Extract parent FAI from child FAI string.
        FAI2.1_1 → FAI2.1 (remove underscore suffix first)
        FAI2.1 → FAI2 (then remove dot suffix)"""
        # First, remove underscore suffix if present
        if '_' in fai_str:
            return fai_str.rsplit('_', 1)[0]
        # Then, remove dot suffix if present
        if '.' in fai_str:
            return fai_str.rsplit('.', 1)[0]
        return None

    # Build map of parent FAIs (type=GD&T)
    parents = {}  # {parent_fai: idx}
    for idx, item in enumerate(items):
        fai = _norm(item['fai'])
        dim_type = _norm(item.get('type', ''))

        # Identify parent FAIs (marked GD&T)
        if dim_type == 'gd&t':
            parents[fai] = idx

    # Categorize each item
    for idx, item in enumerate(items):
        fai = _norm(item['fai'])
        nominal = item.get('nominal')

        # Check if this is a sub-row (has . or _ suffix)
        if SUB_ROW_RE.search(re.sub(r'^fai\s*', '', item['fai'], flags=re.I)):
            parent = extract_parent(fai)

            # If it has parent in parents map and nominal=0, it's GD&T sub-measurement
            if parent and parent in parents and nominal == 0:
                item['sub_type'] = 'gdt'
                item['parent_fai'] = parent
            # If it has real nominal or is from independent sequence, it's independent
            elif nominal and nominal != 0:
                item['sub_type'] = 'independent'
            else:
                # Default: treat as GD&T sub if follows parent pattern, otherwise independent
                item['sub_type'] = 'gdt' if (parent and parent in parents) else 'independent'
        else:
            # Non-suffixed items are standalone (unless marked otherwise)
            item['sub_type'] = None

    return items



def _create_missing_parents(items):
    """Create synthetic parent items for missing parent FAIs.

    Only creates parents for GD&T sub-measurements (sub_type='gdt').
    Independent dimensions (sub_type='independent') are NOT grouped under a parent."""
    if not items:
        return items

    def extract_parent(fai_str):
        """Extract parent FAI from child FAI string.
        FAI2.1_1 → FAI2.1 (remove underscore suffix first)
        FAI2.1 → FAI2 (then remove dot suffix)"""
        if '_' in fai_str:
            return fai_str.rsplit('_', 1)[0]
        if '.' in fai_str:
            return fai_str.rsplit('.', 1)[0]
        return None

    # Find all existing FAI names (normalized)
    existing_fai = {_norm(item['fai']) for item in items}

    # Find all parent FAI names referenced by GD&T sub-items only
    missing_parents = {}  # {parent_fai: [children]}
    for item in items:
        fai = _norm(item['fai'])
        sub_type = item.get('sub_type')

        # Only create parents for GD&T subs, NOT for independent dimensions
        if sub_type != 'gdt':
            continue

        parent = extract_parent(fai)

        # If parent exists, is different from fai, and is not already in items
        if parent and parent != fai and parent not in existing_fai:
            if parent not in missing_parents:
                missing_parents[parent] = []
            missing_parents[parent].append(item)

    # Create synthetic parent items
    for parent_fai, children in missing_parents.items():
        # Use max tolerance from children
        max_tol_plus = None
        max_tol_minus = None
        for child in children:
            tol_plus = child.get('tol_plus')
            tol_minus = child.get('tol_minus')
            if tol_plus is not None:
                max_tol_plus = max(max_tol_plus or 0, abs(tol_plus))
            if tol_minus is not None:
                max_tol_minus = max(max_tol_minus or 0, abs(tol_minus))

        # Double the tolerance (GD&T rule: parent = 2 × child)
        if max_tol_plus is not None:
            max_tol_plus *= 2
        if max_tol_minus is not None:
            max_tol_minus *= 2

        parent_item = {
            'fai': parent_fai,
            'desc': f'{parent_fai} (parent)',
            'type': 'GD&T',
            'nominal': None,
            'tol_plus': max_tol_plus,
            'tol_minus': max_tol_minus,
            'usl': None,
            'lsl': None,
            'values': [],
            'n': 0,
            'mean': None,
            'min': None,
            'max': None,
            'has_spec': max_tol_plus is not None or max_tol_minus is not None,
            'sub_type': None,
            'loc': None,
        }
        items.append(parent_item)

    return items





def _validate_gdt_tolerance(items):
    """Validate GD&T tolerance rule: child tolerance should be ~1/2 of parent tolerance.

    Marks items as 'gdt' (GD&T sub-measurement) or 'independent' based on tolerance relationship.
    Tolerance tolerance = 10% (child should be between 0.4x and 0.6x of parent)."""
    if not items:
        return items

    # Build lookup of items by normalized FAI
    fai_map = {}
    for item in items:
        fai_norm = _norm(item['fai'])
        fai_map[fai_norm] = item

    def get_tolerance_width(item):
        """Get tolerance width (USL - LSL or max(tol_plus, abs(tol_minus)))."""
        if item.get('usl') is not None and item.get('lsl') is not None:
            return item['usl'] - item['lsl']
        tol_plus = item.get('tol_plus') or 0
        tol_minus = item.get('tol_minus') or 0
        return max(abs(tol_plus), abs(tol_minus))

    # Validate each item with a parent
    for item in items:
        fai = _norm(item['fai'])

        # Only check items with decimals (potential sub-items)
        if '.' not in fai:
            continue

        # Extract parent
        parent_fai = re.sub(r'[._].*$', '', fai)
        if parent_fai not in fai_map:
            continue

        parent = fai_map[parent_fai]
        child_tol = get_tolerance_width(item)
        parent_tol = get_tolerance_width(parent)

        # Check if child tolerance ≈ 1/2 parent tolerance (within ±20%)
        if parent_tol > 0 and child_tol > 0:
            ratio = child_tol / parent_tol
            if 0.4 <= ratio <= 0.6:  # Child is ~1/2 of parent
                item['sub_type'] = 'gdt'
            else:
                item['sub_type'] = 'independent'
        else:
            # If no valid tolerance data, check by name pattern (fallback)
            item['sub_type'] = 'gdt' if item.get('sub_type') == 'gdt' else 'independent'

    return items




def _resolve_spec(dim_type, nominal, tol_plus, tol_minus, usl_cell, lsl_cell):
    """Return (usl, lsl, ref).  `ref` is the centre of the tolerance zone used
    for the %-of-tolerance maths, or None when no meaningful zone exists
    (one-sided MIN/MAX dimensions)."""
    dtype = _norm(dim_type)
    usl = lsl = ref = None

    if nominal is not None:
        ref = nominal
        if tol_plus is not None:
            usl = nominal + abs(tol_plus) if tol_plus is not None else nominal
        if tol_minus is not None and not (nominal == 0 and tol_minus == 0):
            lsl = nominal - abs(tol_minus) if tol_minus is not None else nominal
    else:
        usl = tol_plus
        lsl = tol_minus
        if dtype == 'gd&t':
            ref = 0.0

    if usl is None and nominal is None:
        usl = usl_cell
    if lsl is None and nominal is None:
        lsl = lsl_cell
    return usl, lsl, ref


def _ratios(values, ref, tol_plus, tol_minus, dim_type):
    """Per-sample tolerance utilisation: 0 = on nominal, 1 = on a limit, >1 = out.
    Measured on whichever side of the nominal the sample sits."""
    if ref is None:
        return None
    gdt = _norm(dim_type) == 'gd&t'
    out = []
    for v in values:
        d = v - ref
        if d >= 0:
            out.append(d / tol_plus if tol_plus else None)
        elif tol_minus and not gdt:
            out.append(d / tol_minus)
        else:
            out.append(0.0)
    return out


def _calc_cpk(values, usl, lsl):
    if len(values) < 2:
        return None, None, None
    mean = statistics.fmean(values)
    sd = statistics.stdev(values)
    if sd <= 0:
        return mean, sd, None
    parts = []
    if usl is not None:
        parts.append((usl - mean) / (3 * sd))
    if lsl is not None:
        parts.append((mean - lsl) / (3 * sd))
    return mean, sd, (min(parts) if parts else None)


def _calc_cp(sd, usl, lsl):
    """Cp = (USL-LSL)/(6σ) for two-sided; equals Cpk for one-sided specs."""
    if sd is None or sd <= 0:
        return None
    if usl is not None and lsl is not None:
        return (usl - lsl) / (6 * sd)
    return None  # one-sided: Cp not meaningful (use Cpk)


def _r(v, nd=6):
    return None if v is None else round(v, nd)


# ---------------------------------------------------------------------------
# Apple CPK Data Sheet parser (transposed: dimensions=columns, samples=rows)
# ---------------------------------------------------------------------------
_ACP_LABEL_COL = 14  # column where all row-labels appear

_ACP_LABELS = {
    'spc':      'dim. no.',
    'desc':     'dimension description',
    'type':     'dimension type',
    'point':    'point number',
    'nominal':  'nominal dim.',
    'tol_plus': 'tol. max. (+)',
    'tol_minus':'tol. min. (-)',
    'usl':      'usl',
    'lsl':      'lsl',
    'sd':       'std dev',
    'mean_r':   'mean',
    'cp':       'cp',
    'cpk':      'cpk',
    'yield_r':  'projected yields',
}


def _find_apple_cpk(rows):
    """Return row-index of 'Dim. No.' row if this is an Apple CPK transposed sheet."""
    for r, row in enumerate(rows[:10]):
        v = _norm(row[_ACP_LABEL_COL]) if _ACP_LABEL_COL < len(row) else ''
        if v == 'dim. no.':
            return r
    return None


def _extract_acp_stats(rows):
    """Extract per-dim stats from an Apple CPK stats-only sheet (no raw data section).
    Returns {dim_code: {cp, cpk, yield_, mean, sd}}."""
    spc_r = _find_apple_cpk(rows)
    if spc_r is None:
        return {}
    lmap = {}
    for r, row in enumerate(rows[:45]):
        v = _norm(row[_ACP_LABEL_COL]) if _ACP_LABEL_COL < len(row) else ''
        for key, label in _ACP_LABELS.items():
            if v == label or v.startswith(label):
                lmap[key] = r
    spc_row_data = rows[spc_r] if spc_r < len(rows) else []
    result = {}
    for c in range(_ACP_LABEL_COL + 1, len(spc_row_data)):
        code = _text(spc_row_data[c])
        if not code:
            continue
        def gcell(key, _c=c):
            r = lmap.get(key)
            return (rows[r][_c] if _c < len(rows[r]) else None) if r is not None and r < len(rows) else None
        cp    = _num(gcell('cp'))
        cpk   = _num(gcell('cpk'))
        yield_= _num(gcell('yield_r'))
        mean  = _num(gcell('mean_r'))
        sd    = _num(gcell('sd'))
        if cpk is not None or cp is not None:
            result[code] = {'cp': cp, 'cpk': cpk, 'yield_': yield_, 'mean': mean, 'sd': sd}
    return result


def _parse_apple_cpk_sheet(rows, sheet_name, spc_summary=None):
    spc_r = _find_apple_cpk(rows)
    if spc_r is None:
        return None

    # Locate labeled rows
    lmap = {}
    for r, row in enumerate(rows[:45]):
        v = _norm(row[_ACP_LABEL_COL]) if _ACP_LABEL_COL < len(row) else ''
        for key, label in _ACP_LABELS.items():
            if v == label or v.startswith(label):
                lmap[key] = r

    if 'usl' not in lmap:
        return None

    # Find data start: first row where label-col == 1 (sample 1)
    data_start = None
    for r in range(35, min(55, len(rows))):
        v = rows[r][_ACP_LABEL_COL] if _ACP_LABEL_COL < len(rows[r]) else None
        if isinstance(v, (int, float)) and not isinstance(v, bool) and v == 1:
            data_start = r
            break
    if data_start is None:
        return None

    # Count samples
    data_end = data_start
    for r in range(data_start, len(rows)):
        v = rows[r][_ACP_LABEL_COL] if _ACP_LABEL_COL < len(rows[r]) else None
        if isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0:
            data_end = r
        else:
            break

    # Dimension columns: any col beyond label-col with a non-empty SPC label
    spc_row_data = rows[spc_r] if spc_r < len(rows) else []
    dim_cols = [c for c in range(_ACP_LABEL_COL + 1, len(spc_row_data))
                if spc_row_data[c] is not None and str(spc_row_data[c]).strip()]
    if not dim_cols:
        return None

    def gcell(key, col):
        r = lmap.get(key)
        if r is None or r >= len(rows):
            return None
        row = rows[r]
        return row[col] if col < len(row) else None

    def _make_item(c, fai, is_sub, values, usl, lsl, tol_plus, tol_minus, nominal,
                   dim_type, desc, mean_f=None, sd_f=None, cpk_f=None, cp_f=None, yield_f=None):
        mean = mean_f if mean_f is not None else (statistics.fmean(values) if values else None)
        sd   = sd_f   if sd_f   is not None else (statistics.stdev(values) if len(values) > 1 else None)
        if cpk_f is None and values:
            _, _, cpk_f = _calc_cpk(values, usl, lsl)
        if cp_f is None:
            cp_f = _calc_cp(sd, usl, lsl)
        oot = sum(1 for v in values if
                  (usl is not None and v > usl + 1e-12) or
                  (lsl is not None and v < lsl - 1e-12))
        ref = nominal if nominal is not None else (0.0 if _norm(dim_type) == 'gd&t' else None)
        ratios = _ratios(values, ref, tol_plus, tol_minus, dim_type) if (ref is not None and values) else None
        max_ratio = max((x for x in ratios if x is not None), default=None) if ratios else None
        return {
            'row': c,
            'fai': fai,
            'sub': is_sub,
            'spc': _text(gcell('spc', c)) if not is_sub else fai.rsplit('_', 1)[0] if '_' in fai else fai,
            'loc': '',
            'desc': desc,
            'type': dim_type,
            'nominal': _r(nominal),
            'tol_plus': _r(tol_plus),
            'tol_minus': _r(tol_minus),
            'usl': _r(usl),
            'lsl': _r(lsl),
            'ref': _r(ref),
            'has_spec': usl is not None or lsl is not None,
            'method': '',
            'notes': '',
            'n': len(values),
            'values': [_r(v) for v in values],
            'mean': _r(mean),
            'sd': _r(sd),
            'min': _r(min(values)) if values else None,
            'max': _r(max(values)) if values else None,
            'ratios': [_r(x, 4) if x is not None else None for x in ratios] if ratios else None,
            'max_ratio': _r(max_ratio, 4),
            'oot': oot,
            'cpk': _r(cpk_f, 3),
            'cpk_file': _r(cpk_f, 3),
            'cp': _r(cp_f, 3),
            'cp_file': _r(cp_f, 3),
            'yield_file': _r(yield_f, 6),
            'target': None,
        }

    # Group columns by SPC group (preserve order)
    from collections import OrderedDict
    groups = OrderedDict()
    for c in dim_cols:
        spc_group = _text(gcell('spc', c))
        if not spc_group:
            continue
        if spc_group not in groups:
            groups[spc_group] = []
        groups[spc_group].append(c)

    items = []
    for spc_group, cols_in_group in groups.items():
        # Collect per-column data
        sub_data = []
        for c in cols_in_group:
            point_no = gcell('point', c)
            point_str = _text(point_no) if point_no is not None else ''
            fai_sub = f"{spc_group}_{point_str}" if point_str else spc_group
            usl  = _num(gcell('usl', c))
            lsl  = _num(gcell('lsl', c))
            tol_plus  = _num(gcell('tol_plus', c))
            tol_minus = _num(gcell('tol_minus', c))
            nominal   = _num(gcell('nominal', c))
            dim_type  = _text(gcell('type', c))
            desc      = _text(gcell('desc', c))
            values = [n for n in (
                _num(rows[r][c]) for r in range(data_start, data_end + 1)
                if c < len(rows[r])
            ) if n is not None]
            if not values:
                continue
            cpk_f   = _num(gcell('cpk', c))
            cp_f    = _num(gcell('cp', c))
            yield_f = _num(gcell('yield_r', c))
            sub_data.append((c, fai_sub, values, usl, lsl, tol_plus, tol_minus,
                              nominal, dim_type, desc, cpk_f, cp_f, yield_f))

        if not sub_data:
            continue

        if len(sub_data) == 1:
            # Single sub-point → no parent needed
            c, fai_sub, values, usl, lsl, tp, tm, nom, dt, desc, cpk_f, cp_f, yield_f = sub_data[0]
            items.append(_make_item(c, spc_group, False, values, usl, lsl, tp, tm, nom,
                                    dt, desc, cpk_f=cpk_f, cp_f=cp_f, yield_f=yield_f))
        else:
            # Multiple sub-points: create parent row (combined) + sub-rows
            c0, _, vals0, usl, lsl, tp, tm, nom, dt, desc, _, _, _ = sub_data[0]
            # Filter combined values to spec range (exclude sub-points measuring a different dimension)
            tol_range = (usl - lsl) if (usl is not None and lsl is not None) else (tp or 0.1) * 2
            combined_values = [
                v for _, _, vals, sub_usl, sub_lsl, *_ in sub_data for v in vals
                if (sub_usl is None or abs(v - (sub_usl + (sub_lsl or 0)) / 2) <= tol_range * 3)
                and (usl is None or v <= usl + tol_range)
                and (lsl is None or v >= lsl - tol_range)
            ]
            _, _, combined_cpk = _calc_cpk(combined_values, usl, lsl) if combined_values else (None, None, None)
            # Parent row: prefer Cpk Summary values, fall back to combined computation
            # Also try stripping "RAW-" prefix and normalizing separators
            # e.g. "RAW-SPC-D" → "SPC-D" → "SPC D"
            summ_key = spc_group
            if spc_summary and summ_key not in spc_summary:
                alt = re.sub(r'^RAW-', '', summ_key, flags=re.I).replace('-', ' ')
                if alt in spc_summary:
                    summ_key = alt
            if spc_summary and summ_key in spc_summary:
                summ = spc_summary[summ_key]
                parent_cpk   = summ['cpk']
                parent_cp    = summ['cp']
                parent_yield = summ['yield_']
                # Use actual values for mean/sd (summary mean may come from different sheet mapping)
                parent_mean  = None
                parent_sd    = None
            else:
                parent_cpk   = combined_cpk
                parent_cp    = None
                sub_yields   = [y for *_, y in sub_data if y is not None]
                parent_yield = min(sub_yields) if sub_yields else None
                parent_mean  = None
                parent_sd    = None
            items.append(_make_item(c0, spc_group, False, combined_values, usl, lsl, tp, tm, nom,
                                    dt, desc, cpk_f=parent_cpk, cp_f=parent_cp,
                                    yield_f=parent_yield, mean_f=parent_mean, sd_f=parent_sd))
            # Sub-rows
            for c, fai_sub, values, usl, lsl, tp, tm, nom, dt, desc, cpk_f, cp_f, yield_f in sub_data:
                items.append(_make_item(c, fai_sub, True, values, usl, lsl, tp, tm, nom,
                                        dt, desc, cpk_f=cpk_f, cp_f=cp_f, yield_f=yield_f))

    if not items:
        return None

    return {
        'sheet': sheet_name,
        'kind': 'CPK',
        'meta': _parse_meta(rows, spc_r),
        'items': items,
    }



def _parse_cpk_summary_sheet(rows):
    """Parse 'Cpk Summary' sheet → {cav_num: {spc_name: {cp, cpk, yield_, mean, sd}}}"""
    if len(rows) < 6:
        return {}
    # Row 3 (index 2): cavity headers like "1 -  Cavity 1" starting at col 2
    cav_start = {}  # {cav_num(1-based): start_col}
    for c, v in enumerate(rows[2]):
        if v is None:
            continue
        s = str(v).strip()
        try:
            cav_num = int(s.split()[0].rstrip('-').strip())
            cav_start[cav_num] = c
        except (ValueError, IndexError):
            pass
    if not cav_start:
        return {}
    # Column offsets within each cavity block (Nominal+0, +Tol+1, -Tol+2, Stdev+3, Mean+4, Cp+5, Cpk+6, Yield+7)
    OFF = {'sd': 3, 'mean': 4, 'cp': 5, 'cpk': 6, 'yield_': 7}
    result = {}
    for row in rows[5:]:
        spc = _text(row[0]) if row else ''
        if not spc or _norm(spc) in ('spc', ''):
            continue
        for cav_num, start in cav_start.items():
            data = {k: (_num(row[start + off]) if start + off < len(row) else None)
                    for k, off in OFF.items()}
            if data['cpk'] is not None:
                result.setdefault(cav_num, {})[spc] = data
    return result


def _parse_sheet(rows, sheet_name, spc_summary=None):
    # Try standard row-based format first (FAI# / ITEM header)
    hr = _find_header_row(rows)
    if hr is None:
        # Fallback: Apple CPK transposed format (dimensions=columns, samples=rows)
        return _parse_apple_cpk_sheet(rows, sheet_name, spc_summary=spc_summary)
    cols = _map_columns(rows, hr)
    if 'fai' not in cols or cols['samples'] is None:
        print(f'[WARNING] Sheet "{sheet_name}": Missing required columns. Found: {list(cols.keys())}')
        return None
    kind = 'CPK' if 'cpk_file' in cols else 'FAI'
    s0, s1 = cols['samples']

    items = []
    for r in range(hr + 1, len(rows)):
        row = rows[r]
        fai = _text(row[cols['fai']]) if cols['fai'] < len(row) else ''
        if not fai:
            continue

        def cell(key):
            c = cols.get(key)
            return row[c] if c is not None and c < len(row) else None

        values = [n for n in (_num(row[c]) for c in range(s0, min(s1 + 1, len(row)))) if n is not None]
        dim_type = _text(cell('type'))
        nominal = _num(cell('nominal'))
        tol_plus = _num(cell('tol_plus'))
        tol_minus = _num(cell('tol_minus'))
        if not dim_type and not values and tol_plus is None:
            continue

        usl, lsl, ref = _resolve_spec(dim_type, nominal, tol_plus, tol_minus,
                                      _num(cell('usl')), _num(cell('lsl')))
        has_spec = usl is not None or lsl is not None

        # description: Description col (CPK) or first free-text cell right of
        # the comment column (FAI sheets keep it in an unlabeled column)
        desc = _text(cell('desc'))
        if not desc and 'comment' in cols:
            for c in range(cols['comment'] + 1, len(row)):
                if isinstance(row[c], str) and row[c].strip():
                    desc = row[c].strip()
                    break

        oot = sum(1 for v in values
                  if (usl is not None and v > usl + 1e-12) or (lsl is not None and v < lsl - 1e-12))
        ratios = _ratios(values, ref, tol_plus, tol_minus, dim_type) if values else None
        max_ratio = None
        if ratios:
            valid = [x for x in ratios if x is not None]
            max_ratio = max(valid) if valid else None

        mean, sd, cpk = _calc_cpk(values, usl, lsl) if values else (None, None, None)
        cp = _calc_cp(sd, usl, lsl)
        if kind != 'CPK':
            cpk = None
            cp = None

        items.append({
            'row': r + 1,
            'fai': fai,
            'sub': bool(SUB_ROW_RE.search(re.sub(r'^fai\s*', '', fai, flags=re.I))) or _norm(desc) == 'deviation',
            'spc': _text(cell('spc')),
            'loc': _text(cell('loc')),
            'desc': desc,
            'type': dim_type,
            'nominal': _r(nominal),
            'tol_plus': _r(tol_plus),
            'tol_minus': _r(tol_minus),
            'usl': _r(usl),
            'lsl': _r(lsl),
            'ref': _r(ref),
            'has_spec': has_spec,
            'method': _text(cell('method')),
            'notes': _text(cell('notes')) or _text(cell('comment')),
            'n': len(values),
            'values': [_r(v) for v in values],
            'mean': _r(mean),
            'sd': _r(sd),
            'min': _r(min(values)) if values else None,
            'max': _r(max(values)) if values else None,
            'ratios': [None if x is None else _r(x, 4) for x in ratios] if ratios else None,
            'max_ratio': _r(max_ratio, 4),
            'oot': oot,
            'cpk': _r(cpk, 3),
            'cpk_file': _r(_num(cell('cpk_file')), 3),
            'cp': _r(cp, 3),
            'cp_file': _r(_num(cell('cp_file')), 3),
            'yield_file': _r(_num(cell('yield_file')), 6),
            'target': _r(_num(cell('target')), 3),
        })

    # Categorize sub-rows for GTK and other formats
    items = _categorize_sub_rows(items)

    # Create missing parent items for sub-items
    items = _create_missing_parents(items)

    # Update old 'sub' field for backward compatibility: true only for GD&T sub-measurements
    for item in items:
        item['sub'] = item.get('sub_type') == 'gdt'

    return {
        'sheet': sheet_name,
        'kind': kind,
        'meta': _parse_meta(rows, hr),
        'items': items,
    }


def parse_review_file(excel_path):
    if not os.path.isfile(excel_path):
        raise FileNotFoundError(f'File not found: {excel_path}')

    wb = openpyxl.load_workbook(excel_path, data_only=True, read_only=True)
    cavities, skipped = [], []
    try:
        # Read all visible sheets upfront
        all_sheets = [(ws.title, [list(r) for r in ws.iter_rows(values_only=True)])
                      for ws in wb.worksheets if ws.sheet_state == 'visible']

        # Pass 1: global Cpk Summary sheet
        cpk_summary = {}
        for title, rows in all_sheets:
            if 'cpk summary' in title.lower() or 'cpk data summary' in title.lower():
                cpk_summary = _parse_cpk_summary_sheet(rows)
                break

        # Pass 2: Apple CPK stats-only sheets (Dim. No. row but no raw data block)
        acp_stats_by_cav = {}  # {cav_num: {dim_code: stats}}
        for title, rows in all_sheets:
            if _find_apple_cpk(rows) is None:
                continue
            has_raw = any(
                isinstance(rows[r][_ACP_LABEL_COL], (int, float))
                and not isinstance(rows[r][_ACP_LABEL_COL], bool)
                and rows[r][_ACP_LABEL_COL] == 1
                for r in range(35, min(55, len(rows)))
                if _ACP_LABEL_COL < len(rows[r])
            )
            if not has_raw:
                m = re.search(r'\d+', title)
                if m:
                    stats = _extract_acp_stats(rows)
                    if stats:
                        acp_stats_by_cav[int(m.group())] = stats

        # Pass 3: parse actual data sheets
        cav_counter = 0
        for title, rows in all_sheets:
            tl = title.lower().strip()
            # Skip non-data sheets
            if any(x in tl for x in ('summary', 'data', 'raw data', 'setup', 'config', 'info', 'metadata')):
                skipped.append(title)
                continue
            m = re.search(r'\d+', title)
            cav_num = int(m.group()) if m else (cav_counter + 1)
            # Per-cavity stats override global summary
            spc_summ = {**cpk_summary.get(cav_num, {}), **acp_stats_by_cav.get(cav_num, {})}
            try:
                parsed = _parse_sheet(rows, title, spc_summary=spc_summ)
                if parsed and any(it['n'] for it in parsed['items']):
                    cavities.append(parsed)
                    cav_counter += 1
                else:
                    skipped.append(title)
            except Exception as e:
                print(f'[WARNING] Failed to parse sheet "{title}": {e}')
                skipped.append(title)
                continue
    finally:
        wb.close()

    if not cavities:
        raise ValueError('Không tìm thấy sheet FAI/CPK nào có dữ liệu đo '
                         '(cần cột "FAI#" và các cột mẫu 1, 2, 3...).')

    kinds = {c['kind'] for c in cavities}
    return {
        'file': os.path.basename(excel_path),
        'kind': 'CPK' if kinds == {'CPK'} else ('FAI' if kinds == {'FAI'} else 'MIXED'),
        'meta': cavities[0]['meta'],
        'cavities': cavities,
        'skipped_sheets': skipped,
    }


if __name__ == '__main__':
    import json
    import sys
    out = parse_review_file(sys.argv[1])
    print(json.dumps({k: v for k, v in out.items() if k != 'cavities'}, indent=2, default=str))
    for cav in out['cavities']:
        print(cav['sheet'], cav['kind'], len(cav['items']), 'items')
