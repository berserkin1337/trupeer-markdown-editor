import { useEffect, useState } from 'react';
import { Download, FileDown, History, Loader2 } from 'lucide-react';
import { pdfExports } from '../api';
import { toast } from '../lib/toast';
import { errorMessage, type PdfExport } from '../types';

const labels: Record<PdfExport['status'], string> = {
  queued: 'Queued',
  rendering: 'Rendering',
  ready: 'Ready',
  failed: 'Failed',
};

function isPending(job: PdfExport): boolean {
  return job.status === 'queued' || job.status === 'rendering';
}

export default function ExportControl({ docId, save }: { docId: string; save: () => Promise<boolean> }) {
  const [starting, setStarting] = useState(false);
  const [jobs, setJobs] = useState<PdfExport[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    const api = pdfExports;
    if (!api) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll() {
      if (!api) return;
      try {
        const latest = await api.list();
        if (cancelled) return;
        setJobs(latest);
        setLoadError(false);
        if (latest.some(isPending)) timer = setTimeout(() => { void poll(); }, 1_000);
      } catch {
        if (cancelled) return;
        setLoadError(true);
        timer = setTimeout(() => { void poll(); }, 3_000);
      }
    }
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [refresh]);

  async function start() {
    if (!pdfExports || starting) return;
    setStarting(true);
    try {
      if (!(await save())) return;
      const job = await pdfExports.start(docId);
      setJobs((current) => [job, ...current.filter(({ id }) => id !== job.id)]);
      setRefresh((value) => value + 1);
      toast.info('PDF export queued. You can keep editing.');
    } catch (error) {
      toast.error(`Couldn't start the export. ${errorMessage(error)}`);
    } finally {
      setStarting(false);
    }
  }

  async function retry(id: string) {
    if (!pdfExports) return;
    try {
      const job = await pdfExports.retry(id);
      setJobs((current) => current.map((previous) => previous.id === id ? job : previous));
      setRefresh((value) => value + 1);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  const pending = jobs.filter(isPending).length;
  return (
    <div className="pdf-export-actions">
      <button type="button" className="tb-btn" aria-label="Export PDF" title="Export PDF" disabled={starting} onClick={() => void start()}>
        {starting ? <Loader2 size={17} className="spin" /> : <FileDown size={17} />}
        <span className="pdf-export-label">Export PDF</span>
      </button>
      <details className="pdf-history" onToggle={(event) => {
        if (event.currentTarget.open) setRefresh((value) => value + 1);
      }}>
        <summary className="tb-btn" aria-label={`PDF exports${pending ? `, ${pending} in progress` : ''}`} title="PDF exports">
          {pending ? <Loader2 size={17} className="spin" /> : <History size={17} />}
        </summary>
        <section className="pdf-history-panel" aria-label="PDF exports">
          <h2>PDF exports</h2>
          {loadError && <p>Export status is temporarily unavailable.</p>}
          {!loadError && jobs.length === 0 && <p>Export a document to download a PDF here.</p>}
          {jobs.length > 0 && (
            <ul>
              {jobs.map((job) => (
                <li key={job.id}>
                  <div>
                    <strong>{job.title.trim() || 'Untitled document'}</strong>
                    <span>{job.error ?? labels[job.status]}</span>
                  </div>
                  {job.downloadUrl && (
                    <a className="btn btn-secondary btn-sm" href={job.downloadUrl} aria-label={`Download PDF for ${job.title}`} download>
                      <Download size={14} aria-hidden="true" /> Download
                    </a>
                  )}
                  {job.status === 'failed' && <button type="button" className="btn btn-secondary btn-sm" onClick={() => void retry(job.id)}>Retry</button>}
                </li>
              ))}
            </ul>
          )}
        </section>
      </details>
    </div>
  );
}
