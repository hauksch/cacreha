import { useCallback, useEffect, useState } from "react";
import { api, type DocSections, type GridData, type ManifestEntry } from "../api.ts";

interface DocInfo {
  docId: string;
  filename: string;
  type: string;
  notes: string[];
}

/**
 * Review viewer for one document. PDFs and images use the browser's builtin
 * viewers via the authenticated content endpoint; mail renders the extracted
 * text (React-escaped) with an optional HTML view inside a fully sandboxed
 * iframe (no scripts, no same-origin — untrusted mail HTML cannot execute);
 * csv/xlsx render as server-built grids; everything else shows the
 * structured-text sections.
 */
/** The per-type viewer content, embeddable inline (review pane) or in the modal. */
export function FileViewerBody({
  itemId,
  doc,
  manifest,
  onOpenDoc,
}: {
  itemId: string;
  doc: DocInfo;
  manifest: ManifestEntry[];
  onOpenDoc: (docId: string) => void;
}) {
  return (
    <div>
      <div className="right" style={{ marginBottom: 8 }}>
        <strong>{doc.filename}</strong>
        <span className="badge">{doc.type}</span>
        {doc.notes.length > 0 && <span className="kv">{doc.notes.join("; ")}</span>}
        <span className="spacer" style={{ flex: 1 }} />
        <a
          className="buttonlike"
          href={api.fileContentUrl(itemId, doc.docId)}
          target="_blank"
          rel="noreferrer"
        >
          Original öffnen
        </a>
      </div>
      <div className="viewer-body">
        <ViewerContent itemId={itemId} doc={doc} manifest={manifest} onOpenDoc={onOpenDoc} />
      </div>
    </div>
  );
}

/** Modal wrapper around {@link FileViewerBody}. */
export function FileViewer({
  itemId,
  doc,
  manifest,
  onClose,
  onOpenDoc,
}: {
  itemId: string;
  doc: DocInfo;
  manifest: ManifestEntry[];
  onClose: () => void;
  onOpenDoc: (docId: string) => void;
}) {
  return (
    <div className="viewer-overlay" onClick={onClose}>
      <div className="viewer-modal panel" onClick={(e) => e.stopPropagation()}>
        <div className="right">
          <strong>Dokumentvorschau</strong>
          <span className="spacer" style={{ flex: 1 }} />
          <button type="button" className="icon" onClick={onClose} title="Schließen">
            ✕
          </button>
        </div>
        <FileViewerBody itemId={itemId} doc={doc} manifest={manifest} onOpenDoc={onOpenDoc} />
      </div>
    </div>
  );
}

function ViewerContent({
  itemId,
  doc,
  manifest,
  onOpenDoc,
}: {
  itemId: string;
  doc: DocInfo;
  manifest: ManifestEntry[];
  onOpenDoc: (docId: string) => void;
}) {
  switch (doc.type) {
    case "pdf":
      return (
        <iframe
          className="viewer-frame"
          src={api.fileContentUrl(itemId, doc.docId)}
          title={doc.filename}
        />
      );
    case "image":
      return (
        <img
          className="viewer-image"
          src={api.fileContentUrl(itemId, doc.docId)}
          alt={doc.filename}
        />
      );
    case "eml":
      return <MailView itemId={itemId} doc={doc} manifest={manifest} onOpenDoc={onOpenDoc} />;
    case "csv":
    case "xlsx":
      return <GridView itemId={itemId} doc={doc} />;
    case "xml":
    case "json":
    case "txt":
    case "zip":
      return <SectionsView itemId={itemId} docId={doc.docId} />;
    default:
      return (
        <div>
          <p className="muted">Keine Vorschau für diesen Typ. Nutzen Sie „Original öffnen“.</p>
          <SectionsView itemId={itemId} docId={doc.docId} />
        </div>
      );
  }
}

function MailView({
  itemId,
  doc,
  manifest,
  onOpenDoc,
}: {
  itemId: string;
  doc: DocInfo;
  manifest: ManifestEntry[];
  onOpenDoc: (docId: string) => void;
}) {
  const [sections, setSections] = useState<DocSections | null>(null);
  const [htmlMode, setHtmlMode] = useState(false);
  const [hasHtml, setHasHtml] = useState(false);

  useEffect(() => {
    setSections(null);
    setHtmlMode(false);
    setHasHtml(false);
    api
      .fetchDocSections(itemId, doc.docId)
      .then(setSections)
      .catch(() => {});
  }, [itemId, doc.docId]);

  const toggleHtml = useCallback(() => {
    if (!hasHtml) {
      // Probe once: the endpoint 404s when no HTML alternative exists.
      api.fetchMailHtml(itemId, doc.docId).then((body) => {
        setHasHtml(body !== null);
        setHtmlMode(body !== null);
      });
      return;
    }
    setHtmlMode((v) => !v);
  }, [itemId, doc.docId, hasHtml]);

  const entry = manifest.find((m) => m.docId === doc.docId);
  const attachmentDocs = (entry?.children ?? [])
    .map((childId) => manifest.find((m) => m.docId === childId))
    .filter((m): m is ManifestEntry => m !== undefined);

  const headers = sections?.sections.find((s) => s.name === "headers")?.content ?? "";
  const body = sections?.sections.find((s) => s.name === "body")?.content ?? "";

  return (
    <div>
      <div className="right" style={{ marginBottom: 8 }}>
        <button type="button" onClick={toggleHtml}>
          {htmlMode ? "Textansicht" : "HTML-Ansicht"}
        </button>
        <span className="kv">
          HTML wird in einem skriptfreien, isolierten Rahmen dargestellt (keine Skripte, kein
          Seitenzugriff, eigene CSP).
        </span>
      </div>
      {htmlMode ? (
        // Loaded from the endpoint (not srcDoc): the mail document carries its
        // own response CSP; the sandbox strips scripts and origin entirely.
        <iframe
          className="viewer-frame"
          sandbox=""
          src={api.mailHtmlUrl(itemId, doc.docId)}
          title={`${doc.filename} (HTML)`}
        />
      ) : (
        <div className="mail-view">
          <pre className="json mail-headers">{headers}</pre>
          <pre className="mail-body">{body}</pre>
        </div>
      )}
      {attachmentDocs.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <strong>Anhänge</strong>
          <ul className="filelist">
            {attachmentDocs.map((att) => (
              <li key={att.docId}>
                <button type="button" onClick={() => onOpenDoc(att.docId)}>
                  {att.filename}
                </button>{" "}
                <span className="kv">
                  {att.type}, {att.status}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function GridView({ itemId, doc }: { itemId: string; doc: DocInfo }) {
  const [sheet, setSheet] = useState<string | undefined>(undefined);
  const [start, setStart] = useState(1);
  const [grid, setGrid] = useState<GridData | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    setGrid(null);
    setError("");
    api
      .fetchGrid(itemId, doc.docId, { sheet, start, max: 100 })
      .then(setGrid)
      .catch((err: Error) => setError(err.message));
  }, [itemId, doc.docId, sheet, start]);

  if (error) return <div className="findings error">{error}</div>;
  if (!grid) return <p className="muted">lädt…</p>;

  const from = start;
  const to = start + grid.rows.length - 1;
  const hasPrev = start > 1;
  const hasNext = to < grid.totalRows;

  return (
    <div>
      {grid.sheetNames && grid.sheetNames.length > 1 && (
        <div className="right" style={{ marginBottom: 8 }}>
          <select value={sheet ?? grid.sheetNames[0]} onChange={(e) => setSheet(e.target.value)}>
            {grid.sheetNames.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="grid-scroll">
        <table className="list grid-table">
          <thead>
            <tr>
              <th className="kv">#</th>
              {grid.columns.map((c, i) => (
                <th key={i}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grid.rows.map((row, ri) => (
              <tr key={ri}>
                <td className="kv">{start + ri}</td>
                {row.map((cell, ci) => (
                  <td key={ci}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="right" style={{ marginTop: 8 }}>
        <span className="kv">
          Zeilen {from}–{to} von {grid.totalRows}
        </span>
        <button
          type="button"
          disabled={!hasPrev}
          onClick={() => setStart(Math.max(1, start - 100))}
        >
          ← zurück
        </button>
        <button type="button" disabled={!hasNext} onClick={() => setStart(to + 1)}>
          weiter →
        </button>
      </div>
    </div>
  );
}

function SectionsView({ itemId, docId }: { itemId: string; docId: string }) {
  const [sections, setSections] = useState<DocSections | null>(null);

  useEffect(() => {
    setSections(null);
    api
      .fetchDocSections(itemId, docId)
      .then(setSections)
      .catch(() => {});
  }, [itemId, docId]);

  if (!sections) return <p className="muted">lädt…</p>;
  return (
    <div>
      {sections.notes.length > 0 && <div className="kv">{sections.notes.join("; ")}</div>}
      {sections.sections.map((s) => (
        <div key={s.name} style={{ marginBottom: 10 }}>
          <strong>{s.name}</strong>
          <pre className="json" style={{ maxHeight: 320 }}>
            {s.content}
          </pre>
        </div>
      ))}
    </div>
  );
}
