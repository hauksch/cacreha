import { z } from "zod";
import { iffSchema } from "./iff.ts";

/** Build the published JSON Schema contract from the zod source of truth. */
export function buildIffJsonSchema(): Record<string, unknown> {
  const jsonSchema = z.toJSONSchema(iffSchema, { io: "input", target: "draft-2020-12" });
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://casecreationharness.invalid/contracts/iff.schema.json",
    title: "IFF — Intermediate Import Format v1.0",
    ...jsonSchema,
  };
}
