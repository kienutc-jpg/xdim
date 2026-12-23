import React, { useEffect } from 'react';

const HELP_CONTENT = {
  drawing: {
    title: 'Drawing Review Help',
    sections: [
      {
        heading: 'Overview',
        text: 'Extract FAI (First Article Inspection), SPC (Statistical Process Control), and Datum symbols from 2D engineering drawings (PDF files). The app automatically detects callout positions and descriptions.',
      },
      {
        heading: '1. Open PDF Drawing',
        text: 'Click the "Open PDF Drawing" button to select a PDF file from your computer. The app supports standard engineering drawings from CAD systems like NX, Catia, or Solidworks.',
      },
      {
        heading: '2. Auto-Extract Callouts',
        text: 'Once loaded, the app scans all pages and automatically extracts:\n• FAI callouts (blue badge)\n• SPC callouts (yellow badge)\n• Datum symbols (teal badge)\n• FAI+SPC combined (purple badge)',
      },
      {
        heading: '3. Navigate PDF',
        text: 'Left sidebar shows all extracted callouts. Click any callout to jump to that page. Use page navigation at bottom (Prev/Next). Zoom controls: use +/- buttons or scroll wheel. Pan: click and drag with mouse.',
      },
      {
        heading: '4. Filter & Search',
        text: 'Filter buttons:\n• ALL - show all callouts\n• FAI - only FAI callouts\n• SPC - only SPC callouts\n• Datum - only Datum symbols\n\nSearch box: search by bubble number or description text.',
      },
      {
        heading: '5. Callout Details',
        text: 'Each callout shows:\n• Bubble number (#1, #10, etc.) - sorted numerically\n• Type (FAI, SPC, Datum, FAI+SPC)\n• Description extracted from nearby text\n• Location on drawing (highlighted with circle)',
      },
      {
        heading: 'Tips',
        text: '• Click Datum filter to review datum references used in GD&T tolerances\n• Search by number to quickly find specific callouts\n• Use zoom to see callout details clearly\n• Hover over circle on drawing to see callout description',
      },
    ],
  },
  fai: {
    title: 'FAI Review Help',
    sections: [
      {
        heading: 'Overview',
        text: 'Review First Article Inspection (FAI) measurement data from Excel files. Compare individual measurements against specifications and analyze trends.',
      },
      {
        heading: '1. Load Excel File',
        text: 'Click "Load Vendor A/B/C" button to select an Excel file (.xlsx or .xlsm) containing FAI data. File format:\n• Each cavity = one worksheet\n• Each row = one FAI measurement item\n• Columns: FAI#, values, nominal, tolerance, USL, LSL, etc.',
      },
      {
        heading: '2. Data Table View',
        text: 'Shows a table where:\n• Rows = individual FAI items\n• Columns = cavities\n• Each cell shows: measurement value(s), status (OK/ALARM/NG)\n• Color coding: green=OK, yellow=ALARM, red=NG',
      },
      {
        heading: '3. Status Indicators',
        text: 'NG (Red): Any sample outside specification (out-of-tolerance)\nALARM (Yellow): All samples within spec, but last sample in alarm zone (65% of tolerance)\nOK (Green): All samples well within spec\nNA (Gray): No data or no specification',
      },
      {
        heading: '4. Filter by Status',
        text: 'Checkboxes at top:\n• NG - show only failed measurements\n• ALARM - show at-risk measurements\n• OK - show passing measurements\n\nCheck/uncheck to focus on problem areas.',
      },
      {
        heading: '5. View Charts',
        text: 'Click any cell to see charts:\n• Box Plot - shows distribution of all measurements\n• Scatter Plot - shows trend over time (by sample sequence)\n• Compare tolerance limits visually\n• See individual data points and outliers',
      },
      {
        heading: '6. Specification Details',
        text: 'Hover over spec info to see:\n• Nominal value ± tolerance\n• Upper/Lower spec limits (USL/LSL)\n• Reference dimensions\n• Tolerance type (bilateral, unilateral, etc.)',
      },
    ],
  },
  cpk: {
    title: 'CPK Review Help',
    sections: [
      {
        heading: 'Overview',
        text: 'Review CPK (Process Capability Index) metrics from Excel files. CPK measures whether a manufacturing process can consistently produce parts within tolerance.',
      },
      {
        heading: '1. Load Excel File',
        text: 'Click "Load Vendor A/B/C" button to select CPK data file. File contains:\n• Cpk value (process capability index)\n• Cp value (potential capability)\n• Mean/average measurement\n• Yield percentage\n• Out-of-spec count (OOT)',
      },
      {
        heading: '2. Data Table View',
        text: 'Displays CPK metrics:\n• Mean value (average of all measurements)\n• Cp (potential capability without centering)\n• Cpk (actual capability with centering shift)\n• Yield % (percentage of good parts)\n• OOT count (number of out-of-spec parts)',
      },
      {
        heading: '3. Status & Thresholds',
        text: 'Status based on:\n• NG (Red): Cpk < 1.33 OR any parts out-of-spec\n• OK (Green): Cpk ≥ 1.33 AND yield ≥ 99.5% (overrides NG)\n• NA (Gray): No data\n\nThreshold (cpkMin) default: 1.33',
      },
      {
        heading: '4. Filter by Status',
        text: 'Checkboxes at top:\n• NG - show cavities/items with low Cpk or rejects\n• OK - show capable processes\n• ALARM - (FAI mode only)\n\nQuickly identify problem areas in production.',
      },
      {
        heading: '5. View Charts',
        text: 'Click any row to see:\n• Box Plot - distribution of raw measurement values\n• Scatter Plot - measurement trend over time\n• CPK Bar Chart - Cpk values by cavity\n• CPK threshold line at 1.33\n• Visual comparison of process capability',
      },
      {
        heading: '6. Yield Analysis',
        text: 'Yield % shows percentage of parts that passed. High yield (>99.5%) indicates:\n• Process is stable\n• Tight process control\n• Good centering\n\nLow yield indicates rejects, scrap, or rework needed.',
      },
    ],
  },
  'compare-fai': {
    title: 'FAI Compare Help',
    sections: [
      {
        heading: 'Overview',
        text: 'Compare FAI measurements from multiple suppliers side-by-side. Identify differences in quality, consistency, and compliance across vendors.',
      },
      {
        heading: '1. Load Multiple Vendors',
        text: 'Click each button to load FAI files:\n• "Load Vendor A" (Blue)\n• "Load Vendor B" (Red)\n• "Load Vendor C" (Green)\n\nEach vendor can have different cavity configurations. App aligns them by cavity index.',
      },
      {
        heading: '2. Multi-Vendor Table',
        text: 'Shows same FAI item across all vendors:\n• Each column = one vendor + cavity combo\n• Color coded by vendor\n• Same measurement row = same FAI item\n• Easy to spot quality differences between suppliers',
      },
      {
        heading: '3. Status Comparison',
        text: 'Row "worst" status = worst status among all vendors:\n• If Vendor A = OK, B = NG, C = OK → row shows NG\n• Red rows = at least one vendor has issue\n• Green rows = all vendors pass\n\nHelps identify which vendor has quality problems.',
      },
      {
        heading: '4. Filter by Status',
        text: 'Filter to focus on:\n• NG rows - show only vendor quality issues\n• ALARM rows - show at-risk measurements\n• OK rows - show passing measurements\n\nCompare vendors quickly.',
      },
      {
        heading: '5. Side-by-Side Charts',
        text: 'Click any FAI row to see charts:\n• Box Plot - overlays all vendor data\n• Scatter Plot - trends by sample sequence\n• See which vendor has:\n  - Wider scatter (less consistent)\n  - Lower/higher mean\n  - Out-of-spec outliers',
      },
      {
        heading: '6. Identify Best Vendor',
        text: 'Look for:\n• Tight box plot (consistent)\n• All points within spec\n• No outliers\n• High yield %\n\nUse to source from best-performing supplier.',
      },
    ],
  },
  'compare-cpk': {
    title: 'CPK Compare Help',
    sections: [
      {
        heading: 'Overview',
        text: 'Compare CPK metrics from multiple suppliers. Assess process capability and manufacturing maturity across vendors.',
      },
      {
        heading: '1. Load Multiple Vendors',
        text: 'Click buttons:\n• "Load Vendor A" (Blue)\n• "Load Vendor B" (Red)\n• "Load Vendor C" (Green)\n\nEach vendor CPK file loaded independently. App compares same cavities.',
      },
      {
        heading: '2. CPK Metrics Table',
        text: 'Shows for each vendor:\n• Mean value\n• Cp (potential capability)\n• Cpk (actual capability)\n• Yield %\n\nSame cavity row = easy vendor comparison.',
      },
      {
        heading: '3. Status & Capability',
        text: 'NG (Red):\n• Cpk < 1.33 (insufficient process capability)\n• Any parts rejected (OOT)\n\nOK (Green):\n• Cpk ≥ 1.33\n• Stable, capable process\n• Yield ≥ 99.5%',
      },
      {
        heading: '4. Filter by Status',
        text: 'Focus on problem areas:\n• NG - show low-Cpk cavities\n• OK - show capable cavities\n\nIdentify where process improvement is needed.',
      },
      {
        heading: '5. Cpk Bar Chart',
        text: 'Visual comparison:\n• Grouped bars = one per vendor\n• Height = Cpk value\n• Red dashed line at 1.33 threshold\n• See which vendor has:\n  - Highest capability\n  - Most consistent process\n  - Best stability',
      },
      {
        heading: '6. Process Maturity',
        text: 'High Cpk (≥1.67) = world-class process\nMedium Cpk (1.33-1.67) = acceptable, controlled\nLow Cpk (<1.33) = process issues, needs improvement\n\nUse to assess supplier manufacturing maturity.',
      },
    ],
  },
};


function HelpModal({ isOpen, onClose, currentTab }) {
  if (!isOpen) return null;

  const content = HELP_CONTENT[currentTab] || HELP_CONTENT.drawing;

  // Auto-scroll to top when tab changes
  useEffect(() => {
    const scrollContainer = document.querySelector('[data-help-scroll]');
    if (scrollContainer) scrollContainer.scrollTop = 0;
  }, [currentTab]);

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
      <div className="bg-white rounded-lg shadow-xl max-w-2xl w-full max-h-[80vh] overflow-hidden flex flex-col">
        <div className="sticky top-0 bg-gradient-to-r from-blue-600 to-blue-700 text-white px-6 py-4 flex justify-between items-center">
          <h2 className="text-2xl font-bold">{content.title}</h2>
          <button
            onClick={onClose}
            className="text-white hover:bg-blue-500 rounded-full p-1 transition-colors"
          >
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="p-6 space-y-6 overflow-y-auto flex-1" data-help-scroll>
          {content.sections.map((section, idx) => (
            <div key={idx}>
              <h3 className="text-lg font-semibold text-gray-900 mb-2">{section.heading}</h3>
              <p className="text-gray-700 leading-relaxed">{section.text}</p>
            </div>
          ))}
        </div>

        <div className="bg-gray-50 px-6 py-4 border-t flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700 transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

export default HelpModal;
