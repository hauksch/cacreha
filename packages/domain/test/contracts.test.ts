import { readFileSync } from "node:fs";
import Ajv2020 from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { parseIff } from "../src/iff.ts";
import { buildIffJsonSchema } from "../src/iff-schema.ts";

const SCHEMA_PATH = new URL("../../../docs/contracts/iff.schema.json", import.meta.url);

function validIff() {
  return {
    iff_version: "1.0",
    work_item_id: "item-1",
    cases: [
      {
        clientno: "4711",
        existing_case_number: null,
        debtors: [
          {
            name: { first_name: "Max", name1: "Mustermann", name2: "", name3: "" },
            persontype: 1,
            legalform: "",
            address: { street: "Musterweg 1", zip: "12345", city: "Musterstadt", country: "DE" },
          },
        ],
        events: [{ code: "H05", amount: 1200, date: "2026-03-01", voucher_no: "RE-2026-041" }],
      },
    ],
  };
}

describe("published JSON Schema contract", () => {
  it("the checked-in schema is identical to the generated one (run `npm run contracts:generate` after schema changes)", () => {
    const expected = `${JSON.stringify(buildIffJsonSchema(), null, 2)}\n`;
    const actual = readFileSync(SCHEMA_PATH, "utf8");
    expect(actual).toBe(expected);
  });

  it("the published schema accepts a valid IFF document (validated with Ajv draft 2020-12)", () => {
    const schema = JSON.parse(readFileSync(SCHEMA_PATH, "utf8")) as object;
    const ajv = new Ajv2020({ strict: false, allErrors: true });
    const validate = ajv.compile(schema);
    expect(validate(validIff())).toBe(true);
    expect(validate.errors).toBeNull();
  });

  it("the published schema rejects a broken IFF document", () => {
    const schema = JSON.parse(readFileSync(SCHEMA_PATH, "utf8")) as object;
    const ajv = new Ajv2020({ strict: false, allErrors: true });
    const validate = ajv.compile(schema);
    const broken = validIff() as { cases: Array<{ events: Array<{ code: string }> }> };
    broken.cases[0]!.events[0]!.code = "WRONG";
    expect(validate(broken)).toBe(false);
  });

  it("zod parse and the published schema agree on the sample corpus", () => {
    const schema = JSON.parse(readFileSync(SCHEMA_PATH, "utf8")) as object;
    const ajv = new Ajv2020({ strict: false, allErrors: true });
    const validate = ajv.compile(schema);
    const corpus = [
      validIff(),
      { iff_version: "9.9", work_item_id: "", cases: [] },
      null,
      "string",
      {
        iff_version: "1.0",
        work_item_id: "x",
        cases: [{ clientno: "1", existing_case_number: null }],
      },
    ];
    for (const doc of corpus) {
      expect(validate(doc)).toBe(parseIff(doc).ok);
    }
  });
});
