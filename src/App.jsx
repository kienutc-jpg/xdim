import React, { useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import DrawingReview from './DrawingReview.jsx';
import ExcelReview from './ExcelReview.jsx';
import DrawingCompare from './DrawingCompare.jsx';
import CompareFAI from './CompareFAI.jsx';
import CompareCPK from './CompareCPK.jsx';
import HelpModal from './HelpModal.jsx';

const TAB_GROUPS = [
  {
    group: 'Drawing',
    tabs: [
      { id: 'drawing', label: 'Drawing Review' },
      { id: 'compare', label: 'Drawing Compare' },
    ]
  },
  {
    group: 'FAI',
    tabs: [
      { id: 'fai', label: 'FAI Review' },
      { id: 'compare-fai', label: 'FAI Compare' },
    ]
  },
  {
    group: 'CPK',
    tabs: [
      { id: 'cpk', label: 'CPK Review' },
      { id: 'compare-cpk', label: 'CPK Compare' },
    ]
  },
];

// Flatten for quick lookup
const TABS = TAB_GROUPS.flatMap(g => g.tabs);

function App() {
  const [tab, setTab] = useState('drawing');
  const [showHelp, setShowHelp] = useState(false);
  const [backendReady, setBackendReady] = useState(false);
  const [backendError, setBackendError] = useState(null);

  useEffect(() => {
    // Check if backend is ready by making a health check
    const checkBackend = async () => {
      try {
        const response = await axios.get('/api/health');
        if (response.ok || response.status === 200) {
          setBackendReady(true);
          setBackendError(null);
        }
      } catch (err) {
        setBackendError('Backend not responding. Make sure Flask server is running on port 5000.');
        setBackendReady(false);
      }
    };

    checkBackend();
    const interval = setInterval(checkBackend, 5000); // Check every 5 seconds
    return () => clearInterval(interval);
  }, []);

  const client = useMemo(() => {
    return axios.create({
      baseURL: window.location.origin,
      timeout: 300000,
    });
  }, []);

  const backend = useMemo(() => ({
    error: backendError,
    port: backendReady ? 'web' : null,
  }), [backendError, backendReady]);

  const pane = (id) => `h-full ${tab === id ? '' : 'hidden'}`;

  return (
    <div className="h-screen flex flex-col bg-gray-100 overflow-hidden">
      <div className="h-10 shrink-0 bg-gray-900 flex items-center px-3 gap-1 z-50 overflow-x-auto justify-between">
        <div className="flex items-center gap-1">
          {TAB_GROUPS.map((group, groupIdx) => (
            <div key={group.group} className="flex items-center gap-1">
              {group.tabs.map((t) => (
                <button
                  key={t.id}
                  onClick={() => setTab(t.id)}
                  className={`px-3 h-7 rounded text-sm transition-colors ${tab === t.id ? 'bg-white text-gray-900 font-medium' : 'text-gray-300 hover:bg-gray-700'}`}
                >
                  {t.label}
                </button>
              ))}
              {groupIdx < TAB_GROUPS.length - 1 && <div className="w-px h-5 bg-gray-600 mx-1" />}
            </div>
          ))}
        </div>
        <button
          onClick={() => setShowHelp(true)}
          className="px-3 h-7 rounded text-sm text-gray-300 hover:bg-gray-700 transition-colors flex items-center gap-1"
          title="Help"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          Help
        </button>
      </div>

      <div className="flex-1 min-h-0">
        <div className={pane('drawing')}>
          <DrawingReview client={client} backend={backend} backendReady={backendReady} />
        </div>
        <div className={pane('fai')}>
          <ExcelReview mode="FAI" client={client} backend={backend} backendReady={backendReady} />
        </div>
        <div className={pane('cpk')}>
          <ExcelReview mode="CPK" client={client} backend={backend} backendReady={backendReady} />
        </div>
        <div className={pane('compare')}>
          <DrawingCompare backend={{ client, ready: backendReady, error: backend.error }} />
        </div>
        <div className={pane('compare-fai')}>
          <CompareFAI client={client} backend={backend} backendReady={backendReady} />
        </div>
        <div className={pane('compare-cpk')}>
          <CompareCPK client={client} backend={backend} backendReady={backendReady} />
        </div>
      </div>

      <HelpModal isOpen={showHelp} onClose={() => setShowHelp(false)} currentTab={tab} />
    </div>
  );
}

export default App;
