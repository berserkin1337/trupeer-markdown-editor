import { useEffect, useState } from 'react';
import { Download, FileDown, List, Loader2 } from 'lucide-react';
import { pdfExports } from '../api';
import { CONFLICT_BLOCKED_MESSAGE } from '../lib/docDraft';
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

function triggerDownload(url: string): void {
  // Use a hidden iframe so the attachment download works even after the async export wait.
  const iframe = document.createElement('iframe');
  iframe.style.display = 'none';
  iframe.setAttribute('aria-hidden', 'true');
  iframe.src = url;
  document.body.append(iframe);
  window.setTimeout(() => iframe.remove(), 60_000);
}

export default function ExportControl({
  docId,
  save,
  blocked,
}: {
  docId: string;
  save: () => Promise<boolean>;
  blocked?: () => boolean;
}) {
  const [starting, setStarting] = useState(false);
  const [jobs, setJobs] = useState<PdfExport[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll() {
      try {
        const latest = await pdfExports.list();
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

  async function waitForDownload(id: string): Promise<void> {
    for (let attempt = 0; attempt < 120; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      let latest: PdfExport[];
      try {
        latest = await pdfExports.list();
      } catch {
        // A failed status check says nothing about the export itself; keep checking.
        continue;
      }
      setJobs(latest);
      const job = latest.find((entry) => entry.id === id);
      if (!job) throw new Error('Export job was not found.');
      if (job.status === 'ready' && job.downloadUrl) {
        triggerDownload(job.downloadUrl);
        toast.success('PDF downloaded.');
        return;
      }
      if (job.status === 'failed') throw new Error(job.error ?? 'PDF export failed.');
    }
    toast.info('The PDF is still being prepared. Download it from Export history when it is ready.');
  }

  async function start() {
    if (starting) return;
    setStarting(true);
    try {
      if (!(await save())) {
        if (blocked?.()) toast.error(CONFLICT_BLOCKED_MESSAGE);
        return;
      }
      const job = await pdfExports.start(docId);
      setJobs((current) => [job, ...current.filter(({ id }) => id !== job.id)]);
      setRefresh((value) => value + 1);
      toast.info('Exporting PDF…');
      await waitForDownload(job.id);
    } catch (error) {
      toast.error(`Couldn't export the PDF. ${errorMessage(error)}`);
    } finally {
      setStarting(false);
    }
  }

  async function retry(id: string) {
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
          {pending ? <Loader2 size={17} className="spin" /> : <List size={17} />}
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
