# XDim Web App - Conversion from Electron

## Overview
Converting XDim from Electron desktop app to web application for easier distribution and team access.

## Architecture Changes

### Before (Electron)
- Electron main process (Chromium + Node.js)
- Native file dialogs via `window.electronAPI.openFile()`
- Local file access via path
- DMG distribution

### After (Web App)
- React frontend + Flask backend
- File upload via HTML `<input type="file">`
- Temporary file storage in `/tmp`
- Deploy on Shruti server
- Access via browser URL

## Setup

### Prerequisites
- Python 3.12+
- Node.js 18+
- Flask, Flask-CORS, openpyxl, pymupdf

### Install Dependencies

```bash
# Frontend dependencies
npm install

# Backend dependencies
npm run setup:backend
```

### Development

```bash
# Start Vite dev server (port 5173)
npm run dev

# In separate terminal, start backend (port 5001)
cd backend
source venv/bin/activate
python app.py
```

Access: `http://localhost:5173`

### Build for Production

```bash
# Build React app to dist/
npm run build

# Backend serves dist/ folder
cd backend && python app.py
```

Access: `http://localhost:5001`

## Deployment to Shruti

### 1. Build the app
```bash
npm run build
```

### 2. Copy to Shruti server
```bash
scp -r . shruti:/path/to/xdim/
```

### 3. Run on Shruti
```bash
cd /path/to/xdim/backend
python app.py --host 0.0.0.0 --port 5000
```

### 4. Team access
```
http://shruti:5000
```

## API Endpoints

### File Upload
- `POST /api/upload-pdf` - Upload PDF file
- `POST /api/upload-excel` - Upload Excel files

### Original Endpoints (unchanged)
- `POST /api/extract-pdf` - Extract callouts from PDF path
- `POST /api/review-excel` - Parse Excel from path
- `POST /api/extract-cpk` - Extract CPK data
- `GET /api/health` - Health check

## Changes to React Components

### File Dialogs
Before:
```js
const filePath = await window.electronAPI.openFile();
```

After:
```js
// Use HTML file input
<input type="file" onChange={handleFileUpload} />
```

### File Upload Handler
```js
async function handleFileUpload(event) {
  const file = event.target.files[0];
  const formData = new FormData();
  formData.append('file', file);
  
  const response = await client.post('/api/upload-pdf', formData);
  // Process response
}
```

## Component Updates Needed

1. **DrawingReview.jsx** - Replace `openFile()` with file input
2. **ExcelReview.jsx** - Replace `openExcelMulti()` with file input
3. **DrawingCompare.jsx** - Replace file dialogs with upload

## Security Considerations

- File uploads limited to 100MB
- Only PDF and Excel files accepted
- Files stored in temp directory (auto-cleanup)
- CORS configured for Shruti server

## Troubleshooting

### File upload fails
- Check backend is running
- Check file size < 100MB
- Check file format (PDF/XLSX)

### Frontend can't connect to backend
- Check CORS settings in `backend/app.py`
- Check backend port is accessible

### React app not loading
- Check `npm run build` completed
- Check `dist/` folder exists
- Check Flask serving static files correctly
