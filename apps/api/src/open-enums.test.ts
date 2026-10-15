import { describe, expect, it } from "vitest";
import { openResponseEnums } from "./open-enums.ts";

const status = { type: "string", enum: ["open", "ended"] };
const doc = {
  paths: {
    "/x": {
      post: {
        requestBody: {
          content: { "application/json": { schema: { $ref: "#/components/schemas/Shared" } } },
        },
        responses: {
          "200": {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    shared: { $ref: "#/components/schemas/Shared" },
                    own: { $ref: "#/components/schemas/Own" },
                    plain: { $ref: "#/components/schemas/Plain" },
                    kind: { type: "string", enum: ["case"] },
                    inline: status,
                  },
                },
              },
            },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Shared: { type: "object", properties: { status } },
      Own: { type: "object", properties: { status } },
      Plain: { type: "object", properties: { name: { type: "string" } } },
    },
  },
};

describe("openResponseEnums", () => {
  const opened = openResponseEnums(doc);
  const schemas = opened.components.schemas as Record<string, { properties: { status?: unknown } }>;
  const response = opened.paths["/x"].post.responses["200"].content["application/json"].schema
    .properties as Record<
    string,
    { $ref?: string; enum?: string[]; "x-ofrecord-open-enum"?: boolean }
  >;

  // Marked open, so the API check takes a value added to it as an addition (tools/api-compat.ts).
  it("adds unknown to every enum a response carries, inline or in a component, and marks it open", () => {
    expect(response.inline?.enum).toEqual(["open", "ended", "unknown"]);
    expect(response.inline?.["x-ofrecord-open-enum"]).toBe(true);
    expect(schemas.Own?.properties.status).toEqual({
      ...status,
      enum: ["open", "ended", "unknown"],
      "x-ofrecord-open-enum": true,
    });
  });

  it("copies a component a request shares, so the request never lists unknown", () => {
    expect(response.shared?.$ref).toBe("#/components/schemas/SharedRead");
    expect(schemas.SharedRead?.properties.status).toMatchObject({
      enum: ["open", "ended", "unknown"],
    });
    expect(schemas.Shared?.properties.status).toEqual(status);
    expect(opened.paths["/x"].post.requestBody).toEqual(doc.paths["/x"].post.requestBody);
  });

  it("leaves a literal and a component with no enum as they are, and the input unchanged", () => {
    expect(response.kind?.enum).toEqual(["case"]);
    expect(response.kind?.["x-ofrecord-open-enum"]).toBeUndefined();
    expect(response.plain?.$ref).toBe("#/components/schemas/Plain");
    expect(schemas.PlainRead).toBeUndefined();
    expect(doc.components.schemas.Own.properties.status).toEqual(status);
  });
});
