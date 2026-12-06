import type { StBundle, StDoc } from "@cch/ingest";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { bool, int, obj, opt, str } from "@earendil-works/pi-schema";

const DEFAULT_MAX_CHARS = 4000;
const DEFAULT_CONTEXT_CHARS = 120;
const DEFAULT_MAX_RESULTS = 20;

function docById(bundle: StBundle, docId: string): StDoc | undefined {
  return bundle.docs.find((d) => d.docId === docId);
}

function text(result: string) {
  return { content: [{ type: "text" as const, text: result }], details: { length: result.length } };
}

export function listDocumentsTool(bundle: StBundle): AgentTool<typeof listDocumentsParams> {
  const listDocumentsParams = obj({});
  return {
    name: "list_documents",
    label: "Dokumentliste",
    description: "Listet alle Dokumente des Vorgangs mit doc-id, Dateiname, Typ und Status.",
    parameters: listDocumentsParams,
    execute: async () => {
      const lines = bundle.manifest.map((m) => {
        const doc = docById(bundle, m.docId);
        const sections = doc ? ` sections: ${doc.sections.map((s) => s.name).join(",")}` : "";
        return `${m.docId} | ${m.filename} | ${m.type} | ${m.size}B | ${m.status}${m.detail ? ` (${m.detail})` : ""}${sections}`;
      });
      return text(lines.join("\n") || "(keine Dokumente)");
    },
  };
}

export function readDocumentTool(bundle: StBundle): AgentTool<typeof readDocumentParams> {
  const readDocumentParams = obj({
    doc_id: str({ description: "Dokument-ID aus list_documents, z. B. doc-0000" }),
    section: opt(
      str({ description: "Abschnittsname, z. B. headers, body, page-0002, table-header" }),
    ),
    max_chars: opt(int({ description: `Maximale Zeichen (Standard ${DEFAULT_MAX_CHARS})` })),
  });
  return {
    name: "read_document",
    label: "Dokument lesen",
    description:
      "Liest einen Abschnitt eines Dokuments (strukturierte Extraktion, seitenweise bei PDFs).",
    parameters: readDocumentParams,
    execute: async (_id, params) => {
      const doc = docById(bundle, params.doc_id);
      if (!doc) {
        const known = bundle.docs.map((d) => d.docId).join(", ");
        throw new Error(`unknown doc_id „${params.doc_id}“; known: ${known || "(none)"}`);
      }
      const max = params.max_chars ?? DEFAULT_MAX_CHARS;
      const sections = params.section
        ? doc.sections.filter((s) => s.name === params.section)
        : doc.sections;
      if (sections.length === 0) {
        throw new Error(
          `unknown section „${params.section ?? ""}“ in ${doc.docId}; known: ${doc.sections.map((s) => s.name).join(", ")}`,
        );
      }
      const rendered = sections.map((s) => `[section: ${s.name}]\n${s.content}`).join("\n\n");
      const body =
        rendered.length > max
          ? `${rendered.slice(0, max)}\n[truncated: ${rendered.length} chars total]`
          : rendered;
      return text(body || "(empty section)");
    },
  };
}

export interface SearchHit {
  docId: string;
  section: string;
  line: number;
  excerpt: string;
}

export function searchText(
  bundle: StBundle,
  query: string,
  opts: { docId?: string; regex?: boolean; contextChars?: number; maxResults?: number },
): SearchHit[] {
  const contextChars = opts.contextChars ?? DEFAULT_CONTEXT_CHARS;
  const maxResults = opts.maxResults ?? DEFAULT_MAX_RESULTS;
  // Models habitually write PCRE-style inline flags; JS RegExp rejects them.
  // The search is already case-insensitive, so a leading (?i) is simply
  // dropped; other inline constructs fall back to literal matching.
  const normalized =
    query.startsWith("(?i)") || query.startsWith("(?im)")
      ? query.replace(/^\(\?[a-z]+\)/, "")
      : query;
  let matcher: RegExp;
  try {
    matcher = opts.regex
      ? new RegExp(normalized, "iu")
      : new RegExp(normalized.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
  } catch {
    throw new Error(
      `invalid regex „${query}“ — dieser Suchmodus unterstützt keine Inline-Flags wie (?i); die Suche ist ohnehin groß-/kleinschreibungsunabhängig`,
    );
  }

  const hits: SearchHit[] = [];
  for (const doc of bundle.docs) {
    if (opts.docId && doc.docId !== opts.docId) continue;
    for (const section of doc.sections) {
      const lines = section.content.split("\n");
      for (const [i, line] of lines.entries()) {
        if (matcher.test(line)) {
          const start = Math.max(0, i - 1);
          const excerpt = lines
            .slice(start, Math.min(lines.length, i + 2))
            .join(" ⏎ ")
            .slice(0, contextChars);
          hits.push({ docId: doc.docId, section: section.name, line: i + 1, excerpt });
          if (hits.length >= maxResults) return hits;
        }
      }
    }
  }
  return hits;
}

export function searchTextTool(bundle: StBundle): AgentTool<typeof searchParams> {
  const searchParams = obj({
    query: str({ description: "Suchtext oder regulärer Ausdruck (inkl. Groß/klein-unsensitiv)" }),
    doc_id: opt(str({ description: "Auf ein Dokument einschränken" })),
    regex: opt(
      bool({ description: "query als regulären Ausdruck interpretieren (Standard: Literaltext)" }),
    ),
    context_chars: opt(
      int({ description: `Kontextzeichen pro Treffer (Standard ${DEFAULT_CONTEXT_CHARS})` }),
    ),
    max_results: opt(int({ description: `Maximale Treffer (Standard ${DEFAULT_MAX_RESULTS})` })),
  });
  return {
    name: "search_text",
    label: "Textsuche",
    description:
      "Durchsucht alle Dokumente des Vorgangs (extrahierte Texte) mit Trefferliste inkl. Fundstelle.",
    parameters: searchParams,
    execute: async (_id, params) => {
      const hits = searchText(bundle, params.query, {
        docId: params.doc_id,
        regex: Boolean(params.regex),
        contextChars: params.context_chars,
        maxResults: params.max_results,
      });
      if (hits.length === 0) return text("keine Treffer");
      const lines = hits.map((h) => `${h.docId}:${h.section}:${h.line}: ${h.excerpt}`);
      const suffix =
        hits.length >= (params.max_results ?? DEFAULT_MAX_RESULTS) ? `\n[more hits truncated]` : "";
      return text(`${hits.length} Treffer:\n${lines.join("\n")}${suffix}`);
    },
  };
}
