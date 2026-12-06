import { runInNewContext, Script } from "node:vm";
import { deriveSgDebtor, type Iff, type SerializeResult } from "@cch/domain";
import { XmlDocument, XmlValidateError, XsdValidator } from "libxml2-wasm";

/**
 * Admin-configured IFF → Fachanwendung conversion. The script is plain JS
 * (executed in a bare VM context, no require/process/console I/O) that
 * exposes `convert(iff)` — directly or via `module.exports`. An uploaded XSD
 * validates the produced XML. Both are stored in the config table; without a
 * script the placeholder adapter remains active.
 */

const TIMEOUT_MS = 5000;
const MAX_LOGS = 50;

export interface ExportAdapterConfig {
  script: string | null;
  xsd: string | null;
  /** Free-form label shown in exports/monitoring (defaults to file-derived). */
  name: string | null;
}

export interface ConversionRun {
  files: Array<{ name: string; content: string }>;
  logs: string[];
}

/** Pure-JS helpers handed to the conversion script's sandbox. */
const HELPERS = {
  /** Deterministic „Schuldnermeinschaft“ composite main debtor (or null). */
  sgDebtor: (debtors: unknown) => deriveSgDebtor(debtors as Iff["cases"][number]["debtors"]),
  xmlEscape: (value: unknown): string =>
    String(value).replace(/[<>&"']/g, (c) =>
      c === "<"
        ? "&lt;"
        : c === ">"
          ? "&gt;"
          : c === "&"
            ? "&amp;"
            : c === '"'
              ? "&quot;"
              : "&apos;",
    ),
};

const SANDBOX_BUILTINS: Record<string, unknown> = {
  JSON,
  Math,
  Number,
  String,
  Boolean,
  Array,
  Object,
  Date,
  RegExp,
  Error,
  isNaN,
  parseInt,
  parseFloat,
};

/**
 * Runs the conversion script for one IFF. The script may return the XML
 * string directly or `{ files: [{ name, content }] }` for multi-file
 * exports. Throws on missing convert function, runtime errors and timeouts.
 */
export function runConversionScript(script: string, iff: Iff): ConversionRun {
  const logs: string[] = [];
  const sandbox: Record<string, unknown> = {
    ...SANDBOX_BUILTINS,
    module: { exports: {} as unknown },
    iff,
    helpers: HELPERS,
    console: {
      log: (...args: unknown[]) => {
        if (logs.length < MAX_LOGS) logs.push(args.map((a) => stringify(a)).join(" "));
      },
      warn: (...args: unknown[]) => {
        if (logs.length < MAX_LOGS) logs.push(args.map((a) => stringify(a)).join(" "));
      },
      error: (...args: unknown[]) => {
        if (logs.length < MAX_LOGS) logs.push(args.map((a) => stringify(a)).join(" "));
      },
    },
  };
  const source = `
${script}
;const __convert = (typeof module === "object" && module.exports && typeof module.exports.convert === "function")
  ? module.exports.convert
  : (typeof convert === "function" ? convert : null);
if (!__convert) throw new Error("keine convert-Funktion gefunden (expected function convert(iff) or module.exports.convert)");
__convert(iff);
`;
  const raw: unknown = runInNewContext(source, sandbox, {
    timeout: TIMEOUT_MS,
    filename: "export-adapter.js",
  });
  return { files: normalizeFiles(raw, iff), logs };
}

/** Syntax check without executing (used before saving a draft). */
export function compileScript(script: string): void {
  new Script(script, { filename: "export-adapter.js" });
}

function stringify(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function normalizeFiles(raw: unknown, iff: Iff): Array<{ name: string; content: string }> {
  if (typeof raw === "string") {
    return [{ name: `${iff.work_item_id}.xml`, content: raw }];
  }
  if (typeof raw === "object" && raw !== null && Array.isArray((raw as SerializeResult).files)) {
    return (raw as SerializeResult).files.map((f) => {
      if (typeof f?.name !== "string" || typeof f?.content !== "string")
        throw new Error("convert result files[] entries need { name, content } strings");
      return { name: f.name, content: f.content };
    });
  }
  throw new Error(
    "convert must return the XML string or { files: [{ name, content }] }; got " + typeof raw,
  );
}

export interface XsdCheck {
  /** XSD itself parsed and instantiated. */
  schemaOk: boolean;
  /** Target XML was well-formed enough to validate. */
  wellFormed: boolean;
  valid: boolean;
  errors: string[];
}

/** Validates produced XML against the configured XSD (schema errors reported too). */
export function validateAgainstXsd(xml: string, xsd: string): XsdCheck {
  let validator: XsdValidator;
  try {
    const xsdDoc = XmlDocument.fromString(xsd);
    validator = XsdValidator.fromDoc(xsdDoc);
  } catch (error) {
    return {
      schemaOk: false,
      wellFormed: true,
      valid: false,
      errors: [`XSD unbrauchbar: ${errorMessage(error)}`],
    };
  }
  try {
    let doc: XmlDocument;
    try {
      doc = XmlDocument.fromString(xml);
    } catch (error) {
      return {
        schemaOk: true,
        wellFormed: false,
        valid: false,
        errors: [`XML nicht wohlgeformt: ${errorMessage(error)}`],
      };
    }
    try {
      try {
        validator.validate(doc);
        return { schemaOk: true, wellFormed: true, valid: true, errors: [] };
      } catch (error) {
        if (error instanceof XmlValidateError) {
          return {
            schemaOk: true,
            wellFormed: true,
            valid: false,
            errors: error.details.map((d) => d.message),
          };
        }
        throw error;
      }
    } finally {
      doc.dispose();
    }
  } finally {
    validator.dispose();
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
