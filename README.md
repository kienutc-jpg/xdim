# XDim - Drawing & FAI/CPK Analysis Tool

Web-based application for reviewing and comparing engineering drawings (PDFs), FAI data sheets, and CPK metrics across multiple vendors.

## Features

- 📄 **Drawing Review** - Extract FAI/SPC callouts from PDFs
- 📊 **FAI Review** - View and analyze FAI data from Excel files
- 📈 **CPK Review** - Analyze CPK metrics and statistical data
- 🔄 **Drawing Compare** - Compare two PDF drawings with difference highlighting
- 📋 **FAI Compare** - Multi-vendor FAI comparison (up to 3 vendors)
- 📊 **CPK Compare** - Multi-vendor CPK metrics comparison
- 📄 **Visual Report** - Export comparison results as PPTX

## Tech Stack

- **Frontend**: React + Vite + Tailwind CSS
- **Backend**: Flask (Python)
- **PDF Processing**: react-pdf, PyMuPDF
- **Excel Parsing**: openpyxl
- **Charting**: Plotly.js

## Deployment

Frontend deployed on GitHub Pages:
```
https://YOUR_USERNAME.github.io/xdim/
```

## Local Development

```bash
# Install dependencies
npm install

# Build React app
npm run build

# Start Flask backend
cd backend
source venv/bin/activate
python app.py
```

Open http://localhost:5001

## Requirements

- Python 3.9+
- Node.js 16+
- Flask, openpyxl, PyMuPDF (backend)

## Note

For full file analysis functionality, run the Flask backend locally.
