import hmac
import os
import re as _re
import fitz as _fitz
import tempfile
from pathlib import Path

from flask import Flask, request, jsonify, send_file, send_from_directory
from flask_cors import CORS
from werkzeug.utils import secure_filename

from review_excel import parse_review_file

# Try to import compare_drawings; if python-pptx is missing, we'll handle it gracefully
try:
    from compare_drawings import run_comparison
    from compare_engine import build_visual_report_pptx, extract_part_info
except ImportError:
    run_comparison = None
    build_visual_report_pptx = None
    extract_part_info = None


def extract_data(pdf_path):
    """Extract FAI/SPC callout positions from a 2D drawing PDF.
    In Apple NX drawings, each callout has small 'FAI'/'SPC' labels
    with the bubble number as a nearby small integer (same cluster).
    """
    doc = _fitz.open(pdf_path)
    entries = []

    for page_num, page in enumerate(doc, 1):
        pw, ph = page.rect.width, page.rect.height
        blocks = page.get_text('dict', flags=_fitz.TEXT_PRESERVE_WHITESPACE)['blocks']

        # Collect all spans
        spans = []
        for block in blocks:
            for line in block.get('lines', []):
                for span in line.get('spans', []):
                    t = span['text'].strip()
                    if t:
                        spans.append({
                            'text': t,
                            'bbox': span['bbox'],
                            'size': span.get('size', 10),
                        })

        # Find small-font FAI labels (sz < 12, text == 'FAI')
        fai_spans = [s for s in spans
                     if s['text'].upper() == 'FAI' and s['size'] < 12]

        used_numbers = set()
        for fai in fai_spans:
            fx0, fy0, fx1, fy1 = fai['bbox']
            fcx = (fx0 + fx1) / 2
            fcy = (fy0 + fy1) / 2

            # Find nearest small number within 25pt
            best_num = None
            best_dist = 999
            for s in spans:
                if not _re.match(r'^\d{1,3}$', s['text']):
                    continue
                if s['size'] > 12:
                    continue
                sx0, sy0, sx1, sy1 = s['bbox']
                scx = (sx0 + sx1) / 2
                scy = (sy0 + sy1) / 2
                dist = ((scx - fcx)**2 + (scy - fcy)**2) ** 0.5
                if dist < 25 and dist < best_dist:
                    best_dist = dist
                    best_num = s

            if best_num is None:
                continue
            num_val = int(best_num['text'])
            if num_val in used_numbers:
                continue
            used_numbers.add(num_val)

            # Check for nearby SPC label
            spc_label = None
            for s in spans:
                if s['text'].upper() == 'SPC' and s['size'] < 12:
                    sx0, sy0, sx1, sy1 = s['bbox']
                    scx = (sx0 + sx1) / 2
                    scy = (sy0 + sy1) / 2
                    if abs(scx - fcx) < 50 and abs(scy - fcy) < 20:
                        spc_label = s
                        break

            # Build bbox from all components
            all_bb = [fai['bbox'], best_num['bbox']]
            if spc_label:
                all_bb.append(spc_label['bbox'])
            x0 = min(b[0] for b in all_bb)
            y0 = min(b[1] for b in all_bb)
            x1 = max(b[2] for b in all_bb)
            y1 = max(b[3] for b in all_bb)

            # Collect nearby text (within 150pt) as description
            desc_parts = []
            for s in spans:
                if s in (fai, best_num, spc_label):
                    continue
                sx0, sy0, sx1, sy1 = s['bbox']
                scx = (sx0 + sx1) / 2
                scy = (sy0 + sy1) / 2
                if abs(scx - fcx) < 150 and abs(scy - fcy) < 60:
                    if s['text'] not in ('FAI', 'SPC', best_num['text']):
                        desc_parts.append(s['text'])
            description = ' '.join(desc_parts[:6])

            callout_type = 'FAI + SPC' if spc_label else 'FAI'
            entries.append({
                'bubble_number': num_val,
                'type': callout_type,
                'page': page_num,
                'bbox': [x0, y0, x1, y1],
                'description': description,
                'spc': spc_label['text'] if spc_label else None,
            })

        # ── Datum symbols: letter in box + solid filled triangle below (pixel detection) ──
        # Datum indicator triangle: solid, contiguous, centered, wide enough (≥10pt)
        pw2, ph2 = page.rect.width, page.rect.height
        border = 80
        seen_datums = {}
        zoom4 = _fitz.Matrix(4, 4)

        for s in spans:
            if not _re.match(r'^[A-Z]$', s['text']):
                continue
            if not (9 < s['size'] < 16):
                continue
            sx0, sy0, sx1, sy1 = s['bbox']
            cx = (sx0 + sx1) / 2
            cy = (sy0 + sy1) / 2
            if cx < border or cx > pw2 - border or cy < border or cy > ph2 - border:
                continue
            label = s['text']
            if label in seen_datums:
                continue
            # Isolation: skip letters inside a tolerance frame or close to other text
            # Only single chars or numbers count as frame neighbors (not multi-word labels)
            frame_nbrs = [t for t in spans if t is not s
                          and abs((t['bbox'][1]+t['bbox'][3])/2 - cy) < 8
                          and abs((t['bbox'][0]+t['bbox'][2])/2 - cx) < 50
                          and t['text'] not in ('FAI','SPC','CTQ')
                          and (len(t['text'].strip()) == 1 or t['text'].strip()[0].isdigit())]
            if frame_nbrs:
                continue
            # Skip if letter is part of a word (adjacent text to left or right within 20pt)
            adjacent_text = [t for t in spans if t is not s
                            and abs((t['bbox'][1]+t['bbox'][3])/2 - cy) < 15
                            and abs((t['bbox'][0]+t['bbox'][2])/2 - cx) < 20]
            if adjacent_text:
                continue
            # Skip if part of tolerance frame: letters in "0.100 A B C" or "2X Ø0.77 A B C"
            # Check for dimension numbers or tolerance symbols to the left
            tol_markers = [t for t in spans if t is not s
                          and abs((t['bbox'][1]+t['bbox'][3])/2 - cy) < 15
                          and cx - (t['bbox'][0]+t['bbox'][2])/2 > 5
                          and cx - (t['bbox'][0]+t['bbox'][2])/2 < 150
                          and (_re.search(r'[\d\+\-×X∅Ø]', t['text']) or _re.match(r'^[A-Z]$', t['text']))]
            if tol_markers:
                continue
            clip_below = _fitz.Rect(cx - 35, sy1, cx + 35, sy1 + 55)
            clip_above = _fitz.Rect(cx - 35, sy0 - 45, cx + 35, sy0)
            found_tri = False
            for clip in [clip_below, clip_above]:
                if clip.y1 > ph2 or clip.y0 < 0:
                    continue
                pix = page.get_pixmap(matrix=zoom4, clip=clip)
                n = pix.n
                samp = pix.samples
                pw_img, ph_img = pix.width, pix.height
                best_dark = 0
                best_span = (0, 0)
                row_clusters = []  # track cluster widths per row for taper check
                for y in range(ph_img):
                    dark_cols = [x for x in range(pw_img)
                                 if all(samp[(y*pw_img+x)*n+c] < 80 for c in range(3))]
                    if not dark_cols:
                        row_clusters.append(0)
                        continue
                    # Find largest contiguous cluster (ignore scattered hatching)
                    clusters = []
                    rs = dark_cols[0]; re = dark_cols[0]
                    for x in dark_cols[1:]:
                        if x <= re + 2:
                            re = x
                        else:
                            clusters.append((rs, re))
                            rs = re = x
                    clusters.append((rs, re))
                    bc = max(clusters, key=lambda c: c[1]-c[0])
                    cw = bc[1] - bc[0] + 1
                    row_clusters.append(cw)
                    if cw > int(pw_img * 0.6):
                        continue  # skip full-width (part edges, frame borders)
                    cd = sum(1 for x in dark_cols if bc[0]-2 <= x <= bc[1]+2)
                    if cd > best_dark:
                        best_dark = cd
                        best_span = bc

                # Taper check: triangle has increasing width rows (narrow tip → wide base)
                # Rectangular parts show constant width. Check first significant row is narrower.
                non_zero = [w for w in row_clusters if w >= 10]
                if non_zero and max(non_zero) > 0:
                    first_w = non_zero[0] if non_zero else 0
                    max_w = max(non_zero)
                    # For triangle: first row ≤ 60% of max (strong taper)
                    # For rectangle: first row ≈ max (constant width)
                    taper_ok = first_w <= max_w * 0.6
                else:
                    taper_ok = False
                span_width = best_span[1] - best_span[0] + 1
                # Datum triangle must be very clear: solid (best_dark >= 70), very dense (≥95%), wide (≥70), strongly tapered
                if best_dark >= 70 and best_dark >= span_width * 0.95 and span_width >= 70 and taper_ok:
                    found_tri = True
                    break

            if not found_tri:
                continue
            seen_datums[label] = True
            pad = 14
            entries.append({
                'bubble_number': label,
                'type': 'Datum',
                'page': page_num,
                'bbox': [sx0 - pad, sy0 - pad, sx1 + pad, sy1 + pad],
                'description': f'Datum {label}',
                'spc': None,
            })

    doc.close()
    entries.sort(key=lambda e: (e['page'], str(e['bubble_number'])))
    return {'entries': entries, 'metadata': {'file': os.path.basename(pdf_path)}}


def find_callout_bbox_fraction(pdf_path, page_idx, fai_numbers=None, search_texts=None, zone_info=None):
    """Find exact bbox (as 0-1 fractions) of FAI callout or text on a page.
    Uses extract_data() to find precise FAI/SPC/Datum positions instead of visual estimates."""
    doc = _fitz.open(pdf_path)
    pi = min(page_idx, doc.page_count - 1)
    page = doc[pi]
    pw, ph = page.rect.width, page.rect.height

    # Priority 1: Use extract_data() to find FAI/SPC/Datum with exact pixel bbox
    try:
        extracted = extract_data(pdf_path)
        entries = extracted.get('entries', [])

        # Try to match by FAI numbers
        if fai_numbers:
            for num in fai_numbers:
                for entry in entries:
                    if entry.get('page') == pi + 1 and str(entry.get('bubble_number')) == str(num):
                        x0, y0, x1, y1 = entry['bbox']
                        doc.close()
                        return [max(0, x0/pw), max(0, y0/ph),
                                min(1, x1/pw), min(1, y1/ph)]

        # Try to match Datum by letter
        if search_texts:
            for term in search_texts:
                if not term or len(term) < 1:
                    continue
                term_str = str(term).strip().upper()
                if len(term_str) == 1 and term_str.isalpha():  # Single letter = Datum
                    for entry in entries:
                        if (entry.get('page') == pi + 1 and
                            entry.get('type') == 'Datum' and
                            str(entry.get('bubble_number')) == term_str):
                            x0, y0, x1, y1 = entry['bbox']
                            doc.close()
                            return [max(0, x0/pw), max(0, y0/ph),
                                    min(1, x1/pw), min(1, y1/ph)]
    except Exception:
        pass  # Fall back to text search if extract_data fails

    # Priority 2: Zone-based search (B3, C2, D2, etc.)
    if zone_info:
        zone_str = str(zone_info).strip().upper()
        # Search for zone pattern like "B3" or "Zone B3"
        zone_terms = [f'Zone {zone_str}', f'ZONE {zone_str}', zone_str]
        for term in zone_terms:
            hits = page.search_for(term)
            if hits:
                r = hits[0]
                pad = 150
                doc.close()
                return [max(0,(r.x0-pad)/pw), max(0,(r.y0-pad)/ph),
                        min(1,(r.x1+pad)/pw), min(1,(r.y1+pad)/ph)]

    # Priority 3: Section-based search (Y-Y, X-X, etc.)
    if search_texts:
        for term in search_texts:
            if not term or len(term) < 2:
                continue
            term_str = str(term).strip()
            # Search for section patterns like "Y-Y", "Section Y-Y"
            section_terms = [f'Section {term_str}', f'SECTION {term_str}', term_str]
            for st in section_terms:
                hits = page.search_for(st)
                if hits:
                    r = hits[0]
                    pad = 100
                    doc.close()
                    return [max(0,(r.x0-pad)/pw), max(0,(r.y0-pad)/ph),
                            min(1,(r.x1+pad)/pw), min(1,(r.y1+pad)/ph)]

    # Priority 4: FAI number text search fallback
    if fai_numbers:
        for num in fai_numbers:
            for term in [f'FAI {num}', f'FAI{num}', str(num)]:
                hits = page.search_for(term)
                if hits:
                    r = hits[0]
                    pad = 100
                    doc.close()
                    return [max(0,(r.x0-pad)/pw), max(0,(r.y0-pad)/ph),
                            min(1,(r.x1+pad)/pw), min(1,(r.y1+pad)/ph)]

    # Priority 5: General text search
    if search_texts:
        for term in search_texts:
            if not term or len(term) < 3:
                continue
            hits = page.search_for(str(term)[:50])
            if hits:
                r = hits[0]
                pad = 80
                doc.close()
                return [max(0,(r.x0-pad)/pw), max(0,(r.y0-pad)/ph),
                        min(1,(r.x1+pad)/pw), min(1,(r.y1+pad)/ph)]
    doc.close()
    return None

app = Flask(__name__, static_folder='../dist', static_url_path='')

# Electron injects these. When empty (dev: `python app.py` by hand) auth is off.
APP_TOKEN = os.environ.get('SMART2D_TOKEN', '')
PORT = int(os.environ.get('SMART2D_PORT', '5001'))

# Renderer runs from file:// (prod) or the Vite dev server. The real gate is the
# token below -- CORS alone cannot stop a plain POST from a random web page.
CORS(app, origins=['http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:8080', 'http://127.0.0.1:8080', 'http://localhost:8081', 'http://127.0.0.1:8081', 'http://localhost:3000', 'http://127.0.0.1:3000', 'file://', 'null'])

ALLOWED_PDF_EXT = {'.pdf'}
ALLOWED_EXCEL_EXT = {'.xlsx', '.xlsm'}
UPLOAD_FOLDER = tempfile.gettempdir()
MAX_FILE_SIZE = 100 * 1024 * 1024  # 100MB

app.config['MAX_CONTENT_LENGTH'] = MAX_FILE_SIZE
app.config['UPLOAD_FOLDER'] = UPLOAD_FOLDER


@app.before_request
def require_token():
    if not APP_TOKEN:
        return None
    if request.method == 'OPTIONS':
        return None
    if request.path.startswith('/static') or request.path == '/' or request.path.endswith('.html') or request.path.endswith('.js') or request.path.endswith('.css'):
        return None
    sent = request.headers.get('X-App-Token', '')
    if not hmac.compare_digest(sent, APP_TOKEN):
        return jsonify({"error": "Unauthorized"}), 401
    return None


@app.route('/')
def serve_index():
    """Serve React app index.html"""
    return send_from_directory(app.static_folder, 'index.html')


@app.route('/<path:path>')
def serve_static(path):
    """Serve static files (JS, CSS, etc.)"""
    if os.path.exists(os.path.join(app.static_folder, path)):
        return send_from_directory(app.static_folder, path)
    return send_from_directory(app.static_folder, 'index.html')


@app.route('/api/upload-pdf', methods=['POST'])
def upload_pdf():
    """Upload and extract PDF file"""
    if 'file' not in request.files:
        return jsonify({"error": "No file provided"}), 400

    file = request.files['file']
    if file.filename == '':
        return jsonify({"error": "No file selected"}), 400

    if not file.filename.lower().endswith('.pdf'):
        return jsonify({"error": "Only PDF files allowed"}), 400

    try:
        filename = secure_filename(file.filename)
        filepath = os.path.join(app.config['UPLOAD_FOLDER'], filename)
        file.save(filepath)

        result = extract_data(filepath)
        return jsonify(result)
    except Exception as e:
        app.logger.exception("PDF upload failed")
        return jsonify({"error": f"Failed to process PDF: {str(e)}"}), 500


@app.route('/api/upload-pdf-compare', methods=['POST'])
def upload_pdf_compare():
    """Upload PDF for comparison, return file path"""
    if 'file' not in request.files:
        return jsonify({"error": "No file provided"}), 400

    file = request.files['file']
    if file.filename == '':
        return jsonify({"error": "No file selected"}), 400

    if not file.filename.lower().endswith('.pdf'):
        return jsonify({"error": "Only PDF files allowed"}), 400

    try:
        filename = secure_filename(file.filename)
        filepath = os.path.join(app.config['UPLOAD_FOLDER'], filename)
        file.save(filepath)
        return jsonify({"path": filepath})
    except Exception as e:
        app.logger.exception("PDF upload failed")
        return jsonify({"error": f"Failed to upload PDF: {str(e)}"}), 500


@app.route('/api/upload-excel', methods=['POST'])
def upload_excel():
    """Upload and parse Excel files"""
    if 'files' not in request.files:
        return jsonify({"error": "No files provided"}), 400

    files_obj = request.files.getlist('files')
    if not files_obj:
        return jsonify({"error": "No files selected"}), 400

    filepaths = []
    for file in files_obj:
        if file.filename == '':
            continue
        if not file.filename.lower().endswith(('.xlsx', '.xlsm')):
            continue

        try:
            filename = secure_filename(file.filename)
            filepath = os.path.join(app.config['UPLOAD_FOLDER'], filename)
            file.save(filepath)
            filepaths.append(filepath)
        except Exception as e:
            app.logger.exception(f"Upload failed for {file.filename}")
            return jsonify({"error": f"Upload failed for {file.filename}: {str(e)}"}), 500

    if not filepaths:
        return jsonify({"error": "No valid Excel files provided"}), 400

    # Parse files
    parsed_files, errors = [], []
    for path in filepaths:
        try:
            parsed_files.append(parse_review_file(path))
        except Exception as e:
            app.logger.exception(f"Parse failed for {path}")
            errors.append({"file": os.path.basename(path), "error": str(e)})

    if not parsed_files:
        return jsonify({"error": "; ".join(f"{e['file']}: {e['error']}" for e in errors)}), 422

    return jsonify({"files": parsed_files, "errors": errors})


def _expand_excel_path(raw_path):
    """Expand path to list of Excel files. Handles both file and folder paths."""
    if not raw_path:
        return []

    path = os.path.abspath(os.path.expanduser(raw_path))

    # Check if it's a directory - find all Excel files inside
    if os.path.isdir(path):
        excel_files = []
        for f in sorted(os.listdir(path)):
            if f.lower().endswith(('.xlsx', '.xlsm')):
                full_path = os.path.join(path, f)
                if os.path.isfile(full_path):
                    excel_files.append(full_path)
        return excel_files

    # Check if it's a file with correct extension
    if os.path.isfile(path):
        ext = os.path.splitext(path)[1].lower()
        if ext in ALLOWED_EXCEL_EXT:
            return [path]

    return []


def _validate_path(raw_path, field, allowed_ext):
    """Return (abs_path, None) on success or (None, (payload, status))."""
    if not raw_path:
        return None, ({"error": f"{field} is required"}, 400)

    path = os.path.abspath(os.path.expanduser(raw_path))

    # Check if it's a directory first
    if os.path.isdir(path):
        # Try to find Excel files inside the directory
        excel_files = []
        for f in os.listdir(path):
            if f.lower().endswith(('.xlsx', '.xlsm')):
                full_path = os.path.join(path, f)
                if os.path.isfile(full_path):
                    excel_files.append(f)

        if excel_files:
            files_list = ', '.join(excel_files[:3])
            if len(excel_files) > 3:
                files_list += f', ... và {len(excel_files)-3} files khác'
            return None, ({
                "error": f"Bạn chọn folder chứ không phải file. "
                         f"Vui lòng chọn file .xlsx/.xlsm bên trong: {files_list}"
            }, 400)
        else:
            return None, ({
                "error": f"Folder không chứa file Excel (.xlsx/.xlsm)"
            }, 400)

    # Extension is checked BEFORE existence so a real .xls gets the actionable
    # "Save As .xlsx" hint instead of a generic not-found message.
    ext = os.path.splitext(path)[1].lower()
    if ext not in allowed_ext:
        expected = ', '.join(sorted(allowed_ext))
        if ext == '.xls':
            return None, ({
                "error": "Định dạng .xls không đọc được (openpyxl chỉ hỗ trợ "
                         ".xlsx/.xlsm). Vui lòng Save As sang .xlsx."
            }, 400)
        return None, ({"error": f"Định dạng {ext or '(không rõ)'} không hỗ trợ. Cần: {expected}"}, 400)

    if not os.path.isfile(path):
        return None, ({"error": f"Không tìm thấy file: {path}"}, 404)

    return path, None


@app.route('/api/health', methods=['GET'])
def health_check():
    return jsonify({"status": "ok", "message": "Backend is running", "port": PORT})


@app.route('/api/extract-pdf', methods=['POST'])
def extract_pdf():
    data = request.get_json(silent=True) or {}
    pdf_path, err = _validate_path(data.get('pdf_path'), 'pdf_path', ALLOWED_PDF_EXT)
    if err:
        return jsonify(err[0]), err[1]

    try:
        return jsonify(extract_data(pdf_path))
    except Exception as e:
        app.logger.exception("extract-pdf failed")
        return jsonify({"error": f"Lỗi đọc PDF: {e}"}), 500


@app.route('/api/extract-cpk', methods=['POST'])
def extract_cpk():
    data = request.get_json(silent=True) or {}
    excel_path, err = _validate_path(data.get('excel_path'), 'excel_path', ALLOWED_EXCEL_EXT)
    if err:
        return jsonify(err[0]), err[1]

    try:
        return jsonify(parse_data(excel_path, data.get('sheet_identifier')))
    except Exception as e:
        app.logger.exception("extract-cpk failed")
        return jsonify({"error": f"Lỗi đọc Excel: {e}"}), 500


@app.route('/api/review-excel', methods=['POST'])
def review_excel():
    """Parse one or more supplier FAI/CPK workbooks for the review tabs.
    A bad file is reported in `errors` and does not abort the other files."""
    data = request.get_json(silent=True) or {}
    paths = data.get('excel_paths') or []
    if not isinstance(paths, list) or not paths:
        return jsonify({"error": "excel_paths is required"}), 400

    files, errors = [], []
    for raw in paths:
        # Expand folder paths to find Excel files inside
        excel_files = _expand_excel_path(raw)
        if not excel_files:
            errors.append({"file": os.path.basename(str(raw)), "error": "No Excel files found (need .xlsx or .xlsm)"})
            continue

        for path in excel_files:
            try:
                files.append(parse_review_file(path))
            except Exception as e:
                app.logger.exception("review-excel failed for %s", path)
                errors.append({"file": os.path.basename(path), "error": f"Lỗi đọc Excel: {e}"})

    if not files:
        return jsonify({"error": "; ".join(f"{e['file']}: {e['error']}" for e in errors)}), 422
    return jsonify({"files": files, "errors": errors})


@app.route('/api/analyze', methods=['POST'])
def analyze():
    data = request.get_json(silent=True) or {}
    drawing_data = data.get('drawing_data')

    pdf_path, err = _validate_path(data.get('pdf_path'), 'pdf_path', ALLOWED_PDF_EXT)
    if err:
        return jsonify(err[0]), err[1]
    if not drawing_data:
        return jsonify({"error": "drawing_data is required"}), 400

    try:
        result = analyze_drawing(pdf_path, drawing_data, model=data.get('model', 'sonnet'))
        # analyze_drawing swallows its own errors -- surface them as real failures.
        if not result.get('success'):
            return jsonify({"error": result.get('error', 'AI analysis failed')}), 502
        return jsonify(result)
    except Exception as e:
        app.logger.exception("analyze failed")
        return jsonify({"error": f"Lỗi phân tích AI: {e}"}), 500


@app.route('/api/test-dimension-extract', methods=['POST'])
def test_dimension_extract():
    """Test endpoint to verify dimension extraction works"""
    from compare_drawings import _extract_dimension_parts

    test_cases = [
        "16.08 +0.06 → 16.08 +0.03",
        "0.00 CL OF CAP... → 0.65 CL OF CAP...",
        "0.00 IST SHOT ... → 0.00 IST SHOT ...",
        "Section Y-Y FAI dimension tolerance tightened from ±0.06 to ±0.03",
        "Cap ellipse datum reference changed from Datum E to Datum M",
    ]

    results = []
    print("\n🔵 DIMENSION EXTRACTION TEST")
    for test in test_cases:
        result = _extract_dimension_parts(test)
        results.append({
            'input': test,
            'output': result
        })
        print(f"  Input: {test}")
        print(f"  → Nominal={result['nominal']}, Tol={result['tolerance']}, Datum={result['datum']}")

    return jsonify({
        'status': 'test_complete',
        'results': results
    })



@app.route('/api/compare-drawings', methods=['POST'])
def compare_drawings_route():
    print("\n🟢 COMPARE ENDPOINT CALLED")
    if not run_comparison:
        print("❌ run_comparison not loaded - ImportError!")
        return jsonify({"error": "python-pptx not installed"}), 503

    data = request.get_json(silent=True) or {}
    old_path, err = _validate_path(data.get('old_pdf'), 'old_pdf', ALLOWED_PDF_EXT)
    if err: return jsonify(err[0]), err[1]
    new_path, err = _validate_path(data.get('new_pdf'), 'new_pdf', ALLOWED_PDF_EXT)
    if err: return jsonify(err[0]), err[1]
    try:
        print(f"📄 Comparing: {old_path} vs {new_path}")

        result = run_comparison(old_path, new_path)
        print(f"✅ run_comparison SUCCESS, returned type: {type(result)}")
        print(f"✅ Comparison returned {len(result.get('differences', []))} differences")

        # Debug: show what fields are in first diff
        if result.get('differences'):
            first_diff = result['differences'][0]
            print(f"📋 First diff keys: {list(first_diff.keys())}")
            if 'old_bbox' in first_diff:
                print(f"   ✅ HAS old_bbox: {first_diff.get('old_bbox')}")
            else:
                print(f"   ❌ NO old_bbox field!")
            if 'new_bbox' in first_diff:
                print(f"   ✅ HAS new_bbox: {first_diff.get('new_bbox')}")
            else:
                print(f"   ❌ NO new_bbox field!")
            if 'zone' in first_diff:
                print(f"   ✅ HAS zone: {first_diff.get('zone')}")
            else:
                print(f"   ❌ NO zone field!")

        return jsonify(result)
    except Exception as e:
        print(f"❌ EXCEPTION: {e}")
        import traceback
        traceback.print_exc()
        app.logger.exception("compare-drawings failed")
        return jsonify({"error": f"Lỗi so sánh: {e}"}), 500


@app.route('/api/compare-crop', methods=['POST'])
def compare_crop():
    """Crop PDF at bbox (fraction coords) with highlight. Falls back to text search then full page."""
    import fitz, base64
    data = request.get_json(silent=True) or {}
    old_path, err = _validate_path(data.get('old_pdf'), 'old_pdf', ALLOWED_PDF_EXT)
    if err: return jsonify(err[0]), err[1]
    new_path, err = _validate_path(data.get('new_pdf'), 'new_pdf', ALLOWED_PDF_EXT)
    if err: return jsonify(err[0]), err[1]

    page_idx   = max(0, int(data.get('page', 1)) - 1)
    bbox       = data.get('bbox')       # [x0,y0,x1,y1] as fractions 0-1
    candidates = data.get('candidates', [])

    def crop_doc(doc_path, pi, hl_color):
        doc  = fitz.open(doc_path)
        pi   = min(pi, doc.page_count - 1)
        page = doc[pi]
        pw, ph = page.rect.width, page.rect.height
        found = False

        # ── Priority 1: use Claude-provided bbox fraction ────────────────
        if bbox and len(bbox) == 4:
            try:
                x0, y0, x1, y1 = [float(v) for v in bbox]
                x0, y0 = max(0, x0), max(0, y0)
                x1, y1 = min(1, x1), min(1, y1)
                pad_f = 0.015         # 1.5% padding — tight crop
                cx0 = max(0, (x0 - pad_f) * pw)
                cy0 = max(0, (y0 - pad_f) * ph)
                cx1 = min(pw, (x1 + pad_f) * pw)
                cy1 = min(ph, (y1 + pad_f) * ph)
                crop_rect = fitz.Rect(cx0, cy0, cx1, cy1)
                hl = fitz.Rect(x0*pw, y0*ph, x1*pw, y1*ph)
                page.draw_rect(hl, color=hl_color, width=3)
                zoom = 4.5            # high zoom for tight crop
                found = True
            except Exception:
                crop_rect = None

        # ── Priority 2: text search fallback ────────────────────────────
        if not found:
            crop_rect = None
            for term in candidates:
                if not term or len(str(term).strip()) < 2:
                    continue
                hits = page.search_for(str(term).strip()[:60])
                if hits:
                    r = hits[0]
                    for h in hits[1:4]:
                        r = fitz.Rect(min(r.x0,h.x0), min(r.y0,h.y0),
                                      max(r.x1,h.x1), max(r.y1,h.y1))
                    pad = 60
                    crop_rect = fitz.Rect(max(0,r.x0-pad), max(0,r.y0-pad),
                                          min(pw,r.x1+pad), min(ph,r.y1+pad))
                    page.draw_rect(fitz.Rect(r.x0-3, r.y0-3, r.x1+3, r.y1+3),
                                   color=hl_color, width=3)
                    zoom = 2.5
                    found = True
                    break

        # ── Priority 3: full page ────────────────────────────────────────
        if not found:
            crop_rect = page.rect
            zoom = 0.7

        mat = fitz.Matrix(zoom, zoom)
        pix = page.get_pixmap(matrix=mat, clip=crop_rect)
        b64 = base64.b64encode(pix.tobytes('png')).decode()
        doc.close()
        return b64, found

    try:
        old_b64, old_found = crop_doc(old_path, page_idx, (0.85, 0.15, 0.15))
        new_b64, new_found = crop_doc(new_path, page_idx, (0.10, 0.65, 0.15))
        return jsonify({'old': old_b64, 'new': new_b64, 'found': old_found or new_found})
    except Exception as e:
        app.logger.exception("compare-crop failed")
        return jsonify({"error": str(e)}), 500



@app.route('/api/export-visual-report', methods=['POST'])
def export_visual_report():
    """Generate visual report PPTX: each difference = 1 slide with side-by-side PDFs"""
    print("\n🟢 EXPORT VISUAL REPORT ENDPOINT CALLED")

    if not run_comparison or not build_visual_report_pptx:
        print("❌ Required functions not loaded - ImportError!")
        return jsonify({"error": "python-pptx not installed"}), 503

    data = request.get_json(silent=True) or {}
    old_path, err = _validate_path(data.get('old_pdf'), 'old_pdf', ALLOWED_PDF_EXT)
    if err: return jsonify(err[0]), err[1]
    new_path, err = _validate_path(data.get('new_pdf'), 'new_pdf', ALLOWED_PDF_EXT)
    if err: return jsonify(err[0]), err[1]

    try:
        print(f"📄 Generating visual report: {old_path} vs {new_path}")

        # Run comparison to get differences
        result = run_comparison(old_path, new_path)
        diffs = result.get('differences', [])
        print(f"✅ Found {len(diffs)} differences to visualize")

        # Get PDF info
        import fitz
        old_doc = fitz.open(old_path)
        new_doc = fitz.open(new_path)
        old_info = extract_part_info(old_doc, old_path)
        new_info = extract_part_info(new_doc, new_path)

        # Create temp directory for images
        import tempfile
        out_dir = tempfile.mkdtemp(prefix='drawingiq_visual_')

        # Build visual report PPTX
        pptx_path = build_visual_report_pptx(old_doc, new_doc, old_info, new_info, diffs, out_dir)

        old_doc.close()
        new_doc.close()

        print(f"✅ Visual report generated: {pptx_path}")

        # Return file directly
        return send_file(pptx_path, as_attachment=True,
                         download_name=os.path.basename(pptx_path),
                         mimetype='application/vnd.openxmlformats-officedocument.presentationml.presentation')

    except Exception as e:
        print(f"❌ EXCEPTION: {e}")
        import traceback
        traceback.print_exc()
        app.logger.exception("export-visual-report failed")
        return jsonify({"error": f"Failed to generate report: {e}"}), 500


@app.route('/api/download-pptx', methods=['GET'])
def download_pptx():
    path = request.args.get('path', '')
    if not path or not os.path.isfile(path) or not path.endswith('.pptx'):
        return jsonify({"error": "Invalid file path"}), 400
    return send_file(path, as_attachment=True,
                     download_name=os.path.basename(path),
                     mimetype='application/vnd.openxmlformats-officedocument.presentationml.presentation')


if __name__ == '__main__':
    app.run(host='127.0.0.1', port=PORT, debug=False, threaded=True)
