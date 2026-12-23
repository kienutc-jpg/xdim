# XDim Web App - Quick Start

## Build Status: ✅ COMPLETE

React app has been built to `dist/` folder and is ready to run with Flask backend.

## Quick Start - Local Testing

### Step 1: Setup Backend

```bash
cd /Users/kientran/Documents/04.\ AI\ Tool/Daily\ task/PDF\ drawing\ review/APP-HTML/backend

# Activate virtual env
source venv/bin/activate

# Start Flask server
python app.py
```

The server will start at `http://localhost:5001`

### Step 2: Open in Browser

```
http://localhost:5001
```

### Step 3: Test Features

1. **Drawing Review Tab**
   - Click "Open PDF Drawing"
   - Select a PDF file
   - Should extract FAI/SPC callouts

2. **FAI Review Tab**
   - Click "Open FAI Excel"
   - Select an Excel file (.xlsx/.xlsm)
   - Should display FAI data table

3. **CPK Review Tab**
   - Click "Open CPK Excel"
   - Select an Excel file
   - Should display CPK metrics

4. **Drawing Compare Tab**
   - Upload Old PDF and New PDF
   - Click "Compare" button
   - Should show differences

## Build Files

```
APP-HTML/
├── dist/                    # Built React app (HTML/JS/CSS)
│   ├── index.html          # Entry point
│   └── assets/
│       ├── *.js            # JavaScript bundles
│       ├── *.css           # Stylesheets
│       └── pdf.worker.js   # PDF.js worker
├── backend/                # Flask server
│   ├── app.py              # Main Flask app
│   ├── review_excel.py     # Excel parser
│   └── venv/               # Python virtual env
└── src/                    # React source (for reference)
```

## Deployment to Shruti

```bash
# Copy built app to Shruti
scp -r /Users/kientran/Documents/04.\ AI\ Tool/Daily\ task/PDF\ drawing\ review/APP-HTML shruti:/opt/xdim

# On Shruti, run:
cd /opt/xdim/backend
python app.py --host 0.0.0.0 --port 5000
```

Access: `http://shruti:5000`

## Troubleshooting

### "Backend not responding"
- Make sure Flask server is running
- Check port 5001 is not in use: `lsof -i :5001`

### File upload fails
- Check file format (PDF for Drawing, XLSX/XLSM for Excel)
- File size < 100MB
- Check browser console for errors

### App doesn't load
- Clear browser cache (Cmd+Shift+Delete)
- Check Flask logs for errors
- Verify dist/ folder has index.html

## Next Steps

✓ React build complete
✓ Backend ready
⏳ **User to test locally**
⏳ Deploy to Shruti
⏳ Team access via browser
